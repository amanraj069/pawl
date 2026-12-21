import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileDurableRunStore } from "@future-agi/omega-core";
import { describe, expect, it, vi } from "vitest";
import { dryRunSteps, formatReport, runChild, runDryRun, WORKFLOW_ID } from "../scripts/dry-run.ts";
import { parseConfig, type PawlConfig } from "../src/config.ts";
import { Ledger, LEDGER_FILE } from "../src/ledger.ts";
import type { Tracing } from "../src/tracing.ts";
import {
  agentPrincipal,
  BudgetExceededError,
  CREW_AGENT_IDS,
  CREW_AGENTS,
  DEFAULT_NIGHT_WINDOW,
  isInNightWindow,
  nightWindowFromEnv,
  RUN_STORE_FILE,
  runDurableWorkflow,
  SpendGuard,
  ToolDeniedError,
  ToolFirewall,
  type WorkflowStep,
} from "../src/workflow.ts";

const CONFIG: PawlConfig = parseConfig(`
allowedPaths: ["src/**"]
maxPrsPerNight: 15
maxLinesPerPr: 200
budget:
  maxRunUsdPerNight: 8
  maxRunUsdPerRule: 2
toolFirewall:
  default: deny
  allow: [worktree.write, git.commit, github.draftPr.create, sonar.read]
  morningOnly: [github.activationPr.create]
pauseLabel: pawl-pause
`);

// 01:00 IST and 10:00 IST.
const NIGHT = new Date("2026-12-21T19:30:00.000Z");
const DAY = new Date("2026-12-22T04:30:00.000Z");

async function tempDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), "pawl-workflow-"));
}

async function actions(ledger: Ledger): Promise<string[]> {
  return (await ledger.entries()).map((e) => e.authorization.action);
}

describe("isInNightWindow", () => {
  it("covers 23:00 to 07:00 in Asia/Kolkata across midnight", () => {
    const ist = (time: string): Date => new Date(`2026-12-21T${time}:00.000+05:30`);
    expect(isInNightWindow(ist("22:59"))).toBe(false);
    expect(isInNightWindow(ist("23:00"))).toBe(true);
    expect(isInNightWindow(ist("03:00"))).toBe(true);
    expect(isInNightWindow(ist("06:59"))).toBe(true);
    expect(isInNightWindow(ist("07:00"))).toBe(false);
    expect(isInNightWindow(ist("12:00"))).toBe(false);
  });

  it("handles a window that does not cross midnight", () => {
    const window = { start: "01:00", end: "05:00", timeZone: "UTC" };
    expect(isInNightWindow(new Date("2026-12-21T00:59:00Z"), window)).toBe(false);
    expect(isInNightWindow(new Date("2026-12-21T01:00:00Z"), window)).toBe(true);
    expect(isInNightWindow(new Date("2026-12-21T05:00:00Z"), window)).toBe(false);
  });

  it("rejects a malformed time", () => {
    expect(() => isInNightWindow(NIGHT, { start: "11pm", end: "07:00", timeZone: "UTC" })).toThrow("HH:MM");
  });
});

describe("nightWindowFromEnv", () => {
  it("reads the window from the environment", () => {
    expect(nightWindowFromEnv({ NIGHT_START: "22:30", NIGHT_END: "06:30", TZ: "UTC" })).toEqual({ start: "22:30", end: "06:30", timeZone: "UTC" });
  });

  it("falls back to the defaults for unset or blank values", () => {
    expect(nightWindowFromEnv({ NIGHT_START: " " })).toEqual(DEFAULT_NIGHT_WINDOW);
  });

  it("rejects a bad value early", () => {
    expect(() => nightWindowFromEnv({ NIGHT_END: "7am" })).toThrow("HH:MM");
  });
});

describe("ToolFirewall", () => {
  it("allows listed tools and denies everything else by default", () => {
    const firewall = new ToolFirewall(CONFIG.toolFirewall, { now: () => NIGHT });
    expect(firewall.check("git.commit").decision).toBe("allow");
    const denied = firewall.check("shell.exec");
    expect(denied.decision).toBe("deny");
    expect(denied.reasons.join(" ")).toContain("default deny");
  });

  it("gives each agent its own identity and only the tools its job needs", () => {
    const firewall = new ToolFirewall(CONFIG.toolFirewall, { now: () => NIGHT });
    const solver = firewall.as("solver").check("worktree.write");
    expect(solver.decision).toBe("allow");
    expect(solver.principalId).toBe(agentPrincipal("solver"));
    expect(solver.matchedRole).toBe("solver-night");
    // Allowed for the crew, but not this agent's job.
    expect(firewall.as("solver").check("github.draftPr.create").decision).toBe("deny");
    expect(firewall.as("verifier").check("worktree.write").decision).toBe("deny");
    expect(firewall.as("reporter").check("github.draftPr.create").decision).toBe("allow");
    expect(firewall.as("planner").check("sonar.read").decision).toBe("allow");
    expect(firewall.as("planner").check("scan.local").decision).toBe("deny");
  });

  it("keeps an agent's morning only tools shut at night", () => {
    const night = new ToolFirewall(CONFIG.toolFirewall, { now: () => NIGHT });
    const day = new ToolFirewall(CONFIG.toolFirewall, { now: () => DAY });
    expect(night.as("keeper").check("github.activationPr.create").decision).toBe("deny");
    expect(day.as("keeper").check("github.activationPr.create").decision).toBe("allow");
    expect(day.as("keeper").check("github.activationPr.create").matchedRole).toBe("keeper-day");
    expect(day.as("solver").check("github.activationPr.create").decision).toBe("deny");
  });

  it("never gives an agent a tool the safety file does not allow", () => {
    const strict = { ...CONFIG.toolFirewall, allow: ["sonar.read"], morningOnly: [] };
    const firewall = new ToolFirewall(strict, { now: () => DAY });
    for (const id of CREW_AGENT_IDS) {
      for (const tool of CREW_AGENTS[id].tools) {
        expect(firewall.as(id).check(tool).decision).toBe(tool === "sonar.read" ? "allow" : "deny");
      }
    }
  });

  it("leaves no tool of the shipped safety file without an agent", async () => {
    const shipped = parseConfig(await readFile(join(import.meta.dirname, "..", "pawl.config.yaml"), "utf8")).toolFirewall;
    const owned = new Set<string>(CREW_AGENT_IDS.flatMap((id) => [...CREW_AGENTS[id].tools]));
    for (const tool of [...shipped.allow, ...shipped.morningOnly]) expect(owned.has(tool), tool).toBe(true);
  });

  it("never allows a SonarQube write at night", () => {
    const firewall = new ToolFirewall(CONFIG.toolFirewall, { now: () => NIGHT });
    expect(firewall.check("sonar.read").decision).toBe("allow");
    expect(firewall.check("sonar.profile.write").decision).toBe("deny");
  });

  it("holds morning only tools until the night window closes", () => {
    expect(new ToolFirewall(CONFIG.toolFirewall, { now: () => NIGHT }).check("github.activationPr.create").decision).toBe("deny");
    expect(new ToolFirewall(CONFIG.toolFirewall, { now: () => DAY }).check("github.activationPr.create").decision).toBe("allow");
  });

  it("keeps the metadata on the decision", () => {
    const decision = new ToolFirewall(CONFIG.toolFirewall).check("git.commit", { runId: "r1" });
    expect(decision.metadata).toEqual({ runId: "r1" });
  });
});

describe("SpendGuard", () => {
  it("charges costs inside the budgets", () => {
    const guard = new SpendGuard(CONFIG.budget);
    guard.charge("S2259", 1.5);
    guard.charge("S1854", 2);
    expect(guard.snapshot()).toEqual({ nightUsd: 3.5, byRule: { S2259: 1.5, S1854: 2 } });
  });

  it("blocks a cost that would break the per rule budget", () => {
    const guard = new SpendGuard(CONFIG.budget);
    guard.charge("S2259", 1.5);
    expect(() => { guard.charge("S2259", 1); }).toThrow(BudgetExceededError);
    expect(() => { guard.charge("S2259", 1); }).toThrow("rule S2259");
    expect(guard.snapshot().nightUsd).toBe(1.5);
    const error = (() => { try { guard.charge("S2259", 1); } catch (e) { return e; } return null; })();
    expect((error as BudgetExceededError).scope).toBe("rule");
  });

  it("blocks a cost that would break the night budget", () => {
    const guard = new SpendGuard(CONFIG.budget, { nightUsd: 7.5, byRule: {} });
    expect(() => { guard.charge("S1", 1); }).toThrow("Budget limit hit for the night");
    expect(new BudgetExceededError("x", { status: "blocked" } as never).scope).toBe("night");
  });

  it("rejects negative or invalid costs", () => {
    const guard = new SpendGuard(CONFIG.budget);
    expect(() => { guard.charge("S1", -1); }).toThrow("non negative");
    expect(() => { guard.charge("S1", Number.NaN); }).toThrow("non negative");
  });
});

describe("runDurableWorkflow", () => {
  function recordingSteps(names: readonly string[], calls: string[]): WorkflowStep[] {
    return names.map((name) => ({
      name,
      run: (ctx) => {
        calls.push(name);
        return Promise.resolve({ step: name, seen: Object.keys(ctx.outputs) });
      },
    }));
  }

  it("runs every step in order, checkpoints each one and logs the run", async () => {
    const dir = await tempDir();
    const ledger = new Ledger(join(dir, LEDGER_FILE));
    const calls: string[] = [];
    const result = await runDurableWorkflow({ workflowId: "w1", runDir: dir, steps: recordingSteps(["plan", "fix"], calls), config: CONFIG, ledger });

    expect(calls).toEqual(["plan", "fix"]);
    expect(result).toMatchObject({ resumed: false, ranSteps: ["plan", "fix"], skippedSteps: [] });
    expect(result.outputs["fix"]).toEqual({ step: "fix", seen: ["plan"] });
    expect(await actions(ledger)).toEqual(["run.started", "step.started", "step.completed", "step.started", "step.completed", "run.completed"]);

    const [run] = await new FileDurableRunStore(join(dir, RUN_STORE_FILE)).list();
    expect(run?.status).toBe("succeeded");
    expect(run?.checkpoints.filter((c) => c.metadata?.["state"] === "completed").map((c) => c.metadata?.["step"])).toEqual(["plan", "fix"]);
  });

  it("resumes after a failure without repeating finished steps", async () => {
    const dir = await tempDir();
    const ledger = new Ledger(join(dir, LEDGER_FILE));
    const calls: string[] = [];
    let failOnce = true;
    const steps: WorkflowStep[] = [
      { name: "plan", run: () => { calls.push("plan"); return Promise.resolve({ rules: 2 }); } },
      {
        name: "fix",
        run: (ctx) => {
          calls.push("fix");
          if (failOnce) {
            failOnce = false;
            return Promise.reject(new Error("worker lost"));
          }
          return Promise.resolve({ planned: ctx.outputs["plan"] ?? null });
        },
      },
    ];

    await expect(runDurableWorkflow({ workflowId: "w1", runDir: dir, steps, config: CONFIG, ledger })).rejects.toThrow("worker lost");
    const result = await runDurableWorkflow({ workflowId: "w1", runDir: dir, steps, config: CONFIG, ledger });

    expect(calls).toEqual(["plan", "fix", "fix"]);
    expect(result).toMatchObject({ resumed: true, ranSteps: ["fix"], skippedSteps: ["plan"] });
    expect(result.outputs["fix"]).toEqual({ planned: { rules: 2 } });
    expect(await actions(ledger)).toContain("run.failed");
    expect(await actions(ledger)).toContain("run.resumed");
    await expect(ledger.verify()).resolves.toMatchObject({ ok: true });
  });

  it("does nothing for a workflow that already finished", async () => {
    const dir = await tempDir();
    const ledger = new Ledger(join(dir, LEDGER_FILE));
    const calls: string[] = [];
    await runDurableWorkflow({ workflowId: "w1", runDir: dir, steps: recordingSteps(["plan"], calls), config: CONFIG, ledger });
    const again = await runDurableWorkflow({ workflowId: "w1", runDir: dir, steps: recordingSteps(["plan"], calls), config: CONFIG, ledger });
    expect(calls).toEqual(["plan"]);
    expect(again).toMatchObject({ resumed: false, ranSteps: [], skippedSteps: ["plan"] });
    expect(again.outputs["plan"]).toEqual({ step: "plan", seen: [] });
  });

  it("keeps separate workflows apart in one store", async () => {
    const dir = await tempDir();
    const ledger = new Ledger(join(dir, LEDGER_FILE));
    const calls: string[] = [];
    await runDurableWorkflow({ workflowId: "night-1", runDir: dir, steps: recordingSteps(["plan"], calls), config: CONFIG, ledger });
    await runDurableWorkflow({ workflowId: "night-2", runDir: dir, steps: recordingSteps(["plan"], calls), config: CONFIG, ledger });
    expect(calls).toEqual(["plan", "plan"]);
  });

  it("stores undefined step output as null", async () => {
    const dir = await tempDir();
    const result = await runDurableWorkflow({
      workflowId: "w1", runDir: dir, config: CONFIG, ledger: new Ledger(join(dir, LEDGER_FILE)),
      steps: [{ name: "quiet", run: () => Promise.resolve(undefined) }],
    });
    expect(result.outputs["quiet"]).toBeNull();
  });

  it("logs firewall decisions and refuses a denied tool with its reason", async () => {
    const dir = await tempDir();
    const ledger = new Ledger(join(dir, LEDGER_FILE));
    const firewall = new ToolFirewall(CONFIG.toolFirewall, { now: () => NIGHT });
    const steps: WorkflowStep[] = [
      {
        name: "fix",
        run: async (ctx) => {
          await ctx.useTool("git.commit");
          await ctx.useTool("github.activationPr.create");
          return null;
        },
      },
    ];
    const run = runDurableWorkflow({ workflowId: "w1", runDir: dir, steps, config: CONFIG, ledger, firewall });
    await expect(run).rejects.toThrow(ToolDeniedError);

    const decisions = (await ledger.entries()).filter((e) => e.authorization.resource === "tool");
    expect(decisions.map((e) => [e.authorization.action, e.authorization.decision])).toEqual([
      ["git.commit", "allow"],
      ["github.activationPr.create", "deny"],
    ]);
    expect(decisions[1]?.authorization.metadata).toMatchObject({ step: "fix" });
    const failed = (await ledger.entries()).find((e) => e.authorization.action === "run.failed");
    expect(failed?.authorization.metadata?.["reason"]).toContain("Firewall denied github.activationPr.create");
  });

  it("logs a budget limit and keeps spend across a restart", async () => {
    const dir = await tempDir();
    const ledger = new Ledger(join(dir, LEDGER_FILE));
    const steps: WorkflowStep[] = [
      { name: "batch-1", run: async (ctx) => { await ctx.spend("S2259", 1.5); return null; } },
      { name: "batch-2", run: async (ctx) => { await ctx.spend("S2259", 1); return null; } },
    ];
    await expect(runDurableWorkflow({ workflowId: "w1", runDir: dir, steps, config: CONFIG, ledger })).rejects.toThrow(BudgetExceededError);
    // The restart still knows 1.50 USD went to the rule, so the second batch is refused again.
    await expect(runDurableWorkflow({ workflowId: "w1", runDir: dir, steps, config: CONFIG, ledger })).rejects.toThrow("rule S2259");
    expect((await actions(ledger)).filter((a) => a === "budget.limit")).toHaveLength(2);
  });

  it("passes other step errors through without a budget entry", async () => {
    const dir = await tempDir();
    const ledger = new Ledger(join(dir, LEDGER_FILE));
    const steps: WorkflowStep[] = [{ name: "bad", run: async (ctx) => { await ctx.spend("S1", -1); return null; } }];
    await expect(runDurableWorkflow({ workflowId: "w1", runDir: dir, steps, config: CONFIG, ledger })).rejects.toThrow("non negative");
    expect(await actions(ledger)).not.toContain("budget.limit");
  });

  it("wraps each step in a tracing span", async () => {
    const dir = await tempDir();
    const span = vi.fn((_name: string, _attrs: unknown, fn: (s: { setAttribute: () => void }) => Promise<unknown>) => fn({ setAttribute: () => undefined }));
    const tracing = { enabled: true, reason: "test", span, shutdown: () => Promise.resolve() } as unknown as Tracing;
    await runDurableWorkflow({
      workflowId: "w1", runDir: dir, config: CONFIG, ledger: new Ledger(join(dir, LEDGER_FILE)), tracing,
      steps: [{ name: "plan", run: () => Promise.resolve(1) }],
    });
    expect(span).toHaveBeenCalledWith("pawl.step.plan", { runId: expect.any(String) as string, step: "plan", workflowId: "w1" }, expect.any(Function));
  });
});

describe("dry run", () => {
  it("runs both steps in process when nothing is killed", async () => {
    const dir = await tempDir();
    await runChild(dir, 10);
    expect((await readFile(join(dir, "first-step-runs.log"), "utf8")).trim().split("\n")).toHaveLength(1);
    expect(dryRunSteps(dir, 10).map((s) => s.name)).toEqual(["first", "second"]);
    const [run] = await new FileDurableRunStore(join(dir, RUN_STORE_FILE)).list();
    expect(run?.metadata?.["workflowId"]).toBe(WORKFLOW_ID);
  });

  it("is killed mid run, restarts and finishes without repeating the first step", async () => {
    const report = await runDryRun({ holdMs: 1500, runsDir: await tempDir() });
    expect(report.checks.map((c) => [c.name, c.pass])).toEqual([
      ["Killed mid run", true],
      ["Restart finished", true],
      ["First step not repeated", true],
      ["Resume logged", true],
      ["Chain verified", true],
    ]);
    expect(report.pass).toBe(true);
    expect(formatReport(report)).toContain("Dry run passed.");
  });

  it("prints a failing report clearly", () => {
    const text = formatReport({ runsDir: "runs-dir", pass: false, checks: [{ name: "Chain verified", pass: false, detail: "0 ledger entries" }] });
    expect(text).toContain("Chain verified  FAIL  0 ledger entries");
    expect(text).toContain("Dry run failed.");
  });
});
