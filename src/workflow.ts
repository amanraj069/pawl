import { join } from "node:path";
import {
  authorizeOmegaOperation,
  evaluateSpendBudget,
  FileDurableRunStore,
  ZERO_SPEND,
  type AgentSpec,
  type DurableRunRecord,
  type JsonObject,
  type JsonValue,
  type OmegaAccessPolicy,
  type OmegaOperationAuthorization,
  type OmegaSpendBudgetDecision,
} from "@future-agi/omega-core";
import type { PawlConfig } from "./config.ts";
import { CREW_PRINCIPAL, type Ledger } from "./ledger.ts";
import type { Tracing } from "./tracing.ts";

export const RUN_STORE_FILE = "run-store.json";

// The night window

export interface NightWindow {
  readonly start: string;
  readonly end: string;
  readonly timeZone: string;
}

export const DEFAULT_NIGHT_WINDOW: NightWindow = { start: "23:00", end: "07:00", timeZone: "Asia/Kolkata" };

function minutesOf(time: string): number {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
  if (match === null) throw new Error(`Night window time must look like HH:MM, got "${time}"`);
  return Number(match[1]) * 60 + Number(match[2]);
}

/** Reads NIGHT_START, NIGHT_END and TZ, falling back to 23:00 to 07:00 in Asia/Kolkata. */
export function nightWindowFromEnv(env: NodeJS.ProcessEnv): NightWindow {
  const pick = (key: string, fallback: string): string => {
    const value = env[key]?.trim();
    return value === undefined || value === "" ? fallback : value;
  };
  const window = {
    start: pick("NIGHT_START", DEFAULT_NIGHT_WINDOW.start),
    end: pick("NIGHT_END", DEFAULT_NIGHT_WINDOW.end),
    timeZone: pick("TZ", DEFAULT_NIGHT_WINDOW.timeZone),
  };
  minutesOf(window.start);
  minutesOf(window.end);
  return window;
}

/** True when the given moment falls inside the night window, in the window's time zone. */
export function isInNightWindow(at: Date, window: NightWindow = DEFAULT_NIGHT_WINDOW): boolean {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: window.timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const hour = Number(parts.find((p) => p.type === "hour")?.value);
  const minute = Number(parts.find((p) => p.type === "minute")?.value);
  const now = hour * 60 + minute;
  const start = minutesOf(window.start);
  const end = minutesOf(window.end);
  return start > end ? now >= start || now < end : now >= start && now < end;
}

// The default deny tool firewall

export class ToolDeniedError extends Error {
  readonly authorization: OmegaOperationAuthorization;

  constructor(authorization: OmegaOperationAuthorization) {
    super(`Firewall denied ${authorization.action}: ${authorization.reasons.join("; ")}`);
    this.name = "ToolDeniedError";
    this.authorization = authorization;
  }
}

// The crew's agents. Each one has its own Omega identity and only the tools its job needs.

export const CREW_AGENTS = {
  planner: { name: "Planner", job: "Ranks the candidate rules and cuts tonight's work into batches.", tools: ["sonar.read", "scan.local"] },
  solver: { name: "Solver", job: "Runs Tirion on one batch in its own worktree.", tools: ["worktree.write", "git.commit"] },
  verifier: { name: "Verifier", job: "Proves a fix with a fresh SonarQube analysis, the tests and the quality gate.", tools: ["sonar.read", "scan.local"] },
  reporter: {
    name: "Reporter",
    job: "Opens the draft PR for a verified fix, then the morning report and the phone summary.",
    tools: ["github.draftPr.create", "github.pr.create", "github.report.write", "notify.phone"],
  },
  keeper: {
    name: "Keeper",
    job: "Proves a rule is clear on main, asks to switch it on and keeps the enforced profile in step.",
    tools: ["sonar.read", "scan.local", "github.activationPr.create", "sonar.profile.write"],
  },
} as const satisfies Record<string, { name: string; job: string; tools: readonly string[] }>;

export type CrewAgentId = keyof typeof CREW_AGENTS;
export const CREW_AGENT_IDS = Object.keys(CREW_AGENTS) as CrewAgentId[];

/** The Omega principal id an agent acts under, as it shows in the run log. */
export function agentPrincipal(agent: CrewAgentId): string {
  return `pawl-${agent}`;
}

export interface FirewallOptions {
  readonly window?: NightWindow;
  readonly now?: () => Date;
  /** The agent this firewall decides for. Without one it decides for the crew as a whole. */
  readonly agent?: CrewAgentId;
}

/** Omega access policy built from the safety file. Anything not listed is denied. */
export class ToolFirewall {
  private readonly firewall: PawlConfig["toolFirewall"];
  private readonly policy: OmegaAccessPolicy;
  private readonly window: NightWindow;
  private readonly now: () => Date;
  private readonly agent: CrewAgentId | undefined;

  constructor(firewall: PawlConfig["toolFirewall"], options: FirewallOptions = {}) {
    this.firewall = firewall;
    this.window = options.window ?? DEFAULT_NIGHT_WINDOW;
    this.now = options.now ?? (() => new Date());
    this.agent = options.agent;
    const night = [...firewall.allow];
    const day = [...firewall.allow, ...firewall.morningOnly];
    this.policy = {
      roles: [
        { role: "crew-night", grants: [{ resource: "tool", actions: night }] },
        { role: "crew-day", grants: [{ resource: "tool", actions: day }] },
        // An agent gets a tool only when the safety file allows it and its job needs it.
        ...CREW_AGENT_IDS.flatMap((id) => {
          const own: readonly string[] = CREW_AGENTS[id].tools;
          return [
            { role: `${id}-night`, grants: [{ resource: "tool", actions: night.filter((tool) => own.includes(tool)) }] },
            { role: `${id}-day`, grants: [{ resource: "tool", actions: day.filter((tool) => own.includes(tool)) }] },
          ];
        }),
      ],
      defaultDecision: firewall.default,
    };
  }

  /** The same firewall, deciding for one agent of the crew. */
  as(agent: CrewAgentId): ToolFirewall {
    return new ToolFirewall(this.firewall, { window: this.window, now: this.now, agent });
  }

  /** Decides one tool call. The decision is returned, never thrown, so it can be logged first. */
  check(tool: string, metadata: JsonObject = {}): OmegaOperationAuthorization {
    const at = this.now();
    const shift = isInNightWindow(at, this.window) ? "night" : "day";
    return authorizeOmegaOperation(
      { id: this.agent === undefined ? CREW_PRINCIPAL : agentPrincipal(this.agent), roles: [`${this.agent ?? "crew"}-${shift}`] },
      { action: tool, resource: "tool" },
      this.policy,
      { at: at.toISOString(), metadata },
    );
  }
}

// Spend budgets

export interface SpendSnapshot {
  readonly nightUsd: number;
  readonly byRule: Readonly<Record<string, number>>;
}

export class BudgetExceededError extends Error {
  readonly decision: OmegaSpendBudgetDecision;
  /** Which budget was hit: the whole night's or one rule's. */
  readonly scope: "night" | "rule";

  constructor(scope: string, decision: OmegaSpendBudgetDecision, kind: "night" | "rule" = "night") {
    super(`Budget limit hit for ${scope}: ${decision.reason ?? "over maxRunUsd"}`);
    this.name = "BudgetExceededError";
    this.decision = decision;
    this.scope = kind;
  }
}

/** Omega maxRunUsd budgets for the whole night and for each rule. */
export class SpendGuard {
  private readonly budget: PawlConfig["budget"];
  private nightUsd: number;
  private readonly byRule: Map<string, number>;

  constructor(budget: PawlConfig["budget"], spent?: SpendSnapshot) {
    this.budget = budget;
    this.nightUsd = spent?.nightUsd ?? 0;
    this.byRule = new Map(Object.entries(spent?.byRule ?? {}));
  }

  private static decide(maxRunUsd: number, spentUsd: number, usd: number): OmegaSpendBudgetDecision {
    return evaluateSpendBudget({
      policy: { maxRunUsd, mode: "block" },
      spent: { ...ZERO_SPEND, usd: spentUsd },
      estimate: { inputTokens: 0, reservedOutputTokens: 0, totalTokens: 0, usd },
    });
  }

  /** Throws BudgetExceededError when the cost would break the night or rule budget. */
  charge(rule: string, usd: number): void {
    if (!Number.isFinite(usd) || usd < 0) throw new Error(`Cost must be a non negative number, got ${usd}`);
    const ruleSpent = this.byRule.get(rule) ?? 0;
    const night = SpendGuard.decide(this.budget.maxRunUsdPerNight, this.nightUsd, usd);
    if (night.status !== "ok") throw new BudgetExceededError("the night", night, "night");
    const perRule = SpendGuard.decide(this.budget.maxRunUsdPerRule, ruleSpent, usd);
    if (perRule.status !== "ok") throw new BudgetExceededError(`rule ${rule}`, perRule, "rule");
    this.nightUsd += usd;
    this.byRule.set(rule, ruleSpent + usd);
  }

  snapshot(): SpendSnapshot {
    return { nightUsd: this.nightUsd, byRule: Object.fromEntries(this.byRule) };
  }
}

// The durable workflow

const CREW_AGENT: AgentSpec = {
  id: CREW_PRINCIPAL,
  name: "Pawl crew",
  instructions: "Plain code night workflow. Its steps make no model calls of their own.",
  model: "none",
};

export interface StepContext {
  readonly runId: string;
  readonly step: string;
  /** Outputs of the steps that finished before this one, also across restarts. */
  readonly outputs: Readonly<Record<string, JsonValue>>;
  /** Asks the firewall. Logs the decision and throws ToolDeniedError on deny. */
  useTool(tool: string): Promise<void>;
  /** Charges a cost to the budgets. Logs and throws BudgetExceededError when over. */
  spend(rule: string, usd: number): Promise<void>;
}

export interface WorkflowStep {
  readonly name: string;
  run(ctx: StepContext): Promise<JsonValue | undefined>;
}

export interface RunWorkflowOptions {
  readonly workflowId: string;
  readonly runDir: string;
  readonly steps: readonly WorkflowStep[];
  readonly config: PawlConfig;
  readonly ledger: Ledger;
  readonly tracing?: Tracing;
  readonly firewall?: ToolFirewall;
}

export interface WorkflowResult {
  readonly runId: string;
  readonly resumed: boolean;
  readonly ranSteps: readonly string[];
  readonly skippedSteps: readonly string[];
  readonly outputs: Readonly<Record<string, JsonValue>>;
}

interface CompletedStep {
  readonly output: JsonValue;
  readonly spend: SpendSnapshot;
}

function completedSteps(run: DurableRunRecord): Map<string, CompletedStep> {
  const done = new Map<string, CompletedStep>();
  for (const checkpoint of run.checkpoints) {
    const meta = checkpoint.metadata;
    if (meta?.["state"] !== "completed" || typeof meta["step"] !== "string") continue;
    done.set(meta["step"], {
      output: meta["output"] ?? null,
      spend: (meta["spend"] as unknown as SpendSnapshot | undefined) ?? { nightUsd: 0, byRule: {} },
    });
  }
  return done;
}

async function openRun(store: FileDurableRunStore, workflowId: string): Promise<{ run: DurableRunRecord; created: boolean }> {
  const isSame = (r: DurableRunRecord): boolean => r.metadata?.["workflowId"] === workflowId;
  const created = await store.createIfAbsent(
    { agent: CREW_AGENT, input: { input: workflowId }, metadata: { workflowId } },
    (records) => records.some(isSame),
  );
  if (created !== undefined) return { run: created, created: true };
  const existing = (await store.list()).find(isSame);
  if (existing === undefined) throw new Error(`Run for workflow ${workflowId} vanished from the store`);
  return { run: existing, created: false };
}

/**
 * Runs the steps in order on Omega's file run store. Each finished step is checkpointed,
 * so a run that is killed and started again skips the steps it already finished.
 */
export async function runDurableWorkflow(options: RunWorkflowOptions): Promise<WorkflowResult> {
  const { workflowId, steps, ledger, config } = options;
  const store = new FileDurableRunStore(join(options.runDir, RUN_STORE_FILE));
  const firewall = options.firewall ?? new ToolFirewall(config.toolFirewall);
  const { run, created } = await openRun(store, workflowId);
  const runId = run.id;
  const done = completedSteps(run);
  const outputs: Record<string, JsonValue> = {};
  for (const [name, step] of done) outputs[name] = step.output;

  if (run.status === "succeeded") {
    return { runId, resumed: false, ranSteps: [], skippedSteps: steps.map((s) => s.name), outputs };
  }

  if (created) await ledger.log("run.started", runId, { workflowId });
  else await ledger.log("run.resumed", runId, { workflowId, finishedSteps: [...done.keys()] });
  await store.update(runId, { status: "running", startedAt: run.startedAt ?? new Date().toISOString() });

  const lastSpend = [...done.values()].at(-1)?.spend;
  const guard = new SpendGuard(config.budget, lastSpend);
  const ranSteps: string[] = [];
  const skippedSteps: string[] = [];

  for (const step of steps) {
    if (done.has(step.name)) {
      skippedSteps.push(step.name);
      continue;
    }
    await store.checkpoint(runId, { status: "running", reason: `step ${step.name} started`, metadata: { step: step.name, state: "started" } });
    await ledger.log("step.started", runId, { step: step.name });

    const ctx: StepContext = {
      runId,
      step: step.name,
      outputs: { ...outputs },
      useTool: async (tool) => {
        const decision = firewall.check(tool, { runId, step: step.name });
        await ledger.recordDecision(decision);
        if (decision.decision !== "allow") throw new ToolDeniedError(decision);
      },
      spend: async (rule, usd) => {
        try {
          guard.charge(rule, usd);
        } catch (error) {
          if (error instanceof BudgetExceededError) {
            await ledger.log("budget.limit", runId, { step: step.name, rule, usd, reason: error.message });
          }
          throw error;
        }
      },
    };

    let output: JsonValue;
    try {
      const run = (): Promise<JsonValue | undefined> => step.run(ctx);
      const result = options.tracing
        ? await options.tracing.span(`pawl.step.${step.name}`, { runId, step: step.name, workflowId }, run)
        : await run();
      output = result ?? null;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      await store.update(runId, { status: "failed", error: reason });
      await ledger.log("run.failed", runId, { step: step.name, reason });
      throw error;
    }

    const spend = guard.snapshot();
    await store.checkpoint(runId, {
      status: "running",
      reason: `step ${step.name} completed`,
      metadata: { step: step.name, state: "completed", output, spend: { nightUsd: spend.nightUsd, byRule: { ...spend.byRule } } },
    });
    await ledger.log("step.completed", runId, { step: step.name });
    outputs[step.name] = output;
    ranSteps.push(step.name);
  }

  await store.update(runId, { status: "succeeded", endedAt: new Date().toISOString() });
  await ledger.log("run.completed", runId, { workflowId, ranSteps, skippedSteps });
  return { runId, resumed: !created, ranSteps, skippedSteps, outputs };
}
