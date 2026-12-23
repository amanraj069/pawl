// Runs the crew: solve, verify, receipt and PR for each batch, then the morning report.
//   --scheduled                the real night in runs/<morning date>, working NIGHT_START to NIGHT_END IST
//                              (23:00 to 07:00 when unset), with the report at 07:00
//   --trial <minutes>          a supervised trial window that starts now
//   --label <name>             with --trial, a second trial on the same day gets its own folder
//   --paced                    with --trial, spread the batches over the trial as a real night does
//   --hand-off-at <time>       with --scheduled or --trial, stop starting batches at this ISO time and
//                              leave the night for the next start, on this machine or another one
//   --night <dir> --plan <p>   a few batches by hand, with --batches N
//   --night <dir> --prs-only   reruns only the PR step
import { realpathSync } from "node:fs";
import { access, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { loadConfig, type PawlConfig } from "../src/config.ts";
import {
  ACTIVATION_TOOL,
  activationCandidates,
  checkoutMain,
  defaultActivationPorts,
  ENFORCED_PROFILE,
  enforcedRulesIn,
  ESLINT_CONFIG,
  mergedFixesByRule,
  PLUGIN_VERSION,
  PROFILE_TOOL,
  proveReadyRule,
  syncLadderWithMain,
  syncProfile,
  type ActivationProof,
  type ProfileWriter,
  type ProveInput,
} from "../src/activation.ts";
import { fetchMainLadder, mergeLadders } from "../src/decisions.ts";
import { phoneFromEnv, sendPhoneSummary } from "../src/notify.ts";
import { applyTrajectory, evaluateTrajectory, measureTrajectory, readTirionResult, thresholdsFrom, type TrajectoryResult } from "../src/evals/trajectory.ts";
import { canFix, demoteForFailedCheck, ensureRule, LADDER_FILE, loadLadder, movesBetween, reviewBetweenNights, saveLadder, stateOf, trustFor, type Ladder } from "../src/ladder.ts";
import { Ledger, LEDGER_FILE } from "../src/ledger.ts";
import { linkModules } from "../src/modules.ts";
import { PLAN_FILE, plural } from "../src/planner.ts";
import { GitHubClient, openActivationPr, openBatchPr, repoSlug, type FileChange, type OpenPrResult } from "../src/prs.ts";
import { BatchQueue, jobsFromPlan, type BatchJob } from "../src/queue.ts";
import { initTracing, type TraceSpan, type Tracing } from "../src/tracing.ts";
import { buildReceipt, readReceipts, receiptPath, writeReceipt, type Receipt } from "../src/receipts.ts";
import { buildReport, publishReport, wholeNight, writeReportFile, type ActivationSummary } from "../src/reporter.ts";
import { inNightWindow, nightWindowFor, paceSlot, quietHoursEnd, realSleep, runWindow, trialWindow, waitUntil, workHoursFromEnv, type NightWindow, type StepResult, type WindowSummary } from "../src/scheduler.ts";
import { scrubFromEnv, scrubJson, stateDir, type Scrub } from "../src/scrub.ts";
import { pollAnalysis, startAnalysis, WebApiSource, type CommandRunner, type SonarSource } from "../src/sonar/client.ts";
import { removeWorktree, SolverError, solveBatch, vortexSettingsFromEnv, type SolveOptions, type SolveOutcome } from "../src/solver.ts";
import { defaultPorts, verifyBatch, VerifierError, withBaseCheckout, withNodeOnPath, type Verification } from "../src/verifier.ts";
import { BudgetExceededError, SpendGuard, ToolDeniedError, ToolFirewall, type SpendSnapshot } from "../src/workflow.ts";
import { main as planMain } from "./plan.ts";
import { writeFileAtomic } from "../src/atomicFile.ts";

const REQUIRED = [
  "TARGET_APP_PATH",
  "TARGET_REPO",
  "GITHUB_TOKEN",
  "SONAR_LOCAL_URL",
  "SONAR_LOCAL_TOKEN",
  "SONAR_LOCAL_PROJECT_KEY",
  "SONAR_LOCAL_VERIFY_PROJECT_KEY",
] as const;
type Env = Record<(typeof REQUIRED)[number], string>;

const BASE_BRANCH = "main";
const CHANGES_FILE = "changes.json";
/** Batch files copied into the committed night folder, with the target's name scrubbed. */
const PUBLIC_FILES = ["diff.patch", "outcome.json", "vortex.json", "stream.jsonl", "stderr.txt"] as const;

const changesSchema = z.strictObject({
  baseSha: z.string(),
  ruleName: z.string(),
  notes: z.string(),
  files: z.array(z.strictObject({ path: z.string(), content: z.string().nullable() })),
});
type Changes = z.infer<typeof changesSchema>;

const planSchema = z.looseObject({
  rules: z.array(
    z.looseObject({
      key: z.string(),
      name: z.string(),
      queuedBatches: z.number().int().nonnegative(),
      queued: z.array(z.string()).optional(),
      batches: z.array(z.looseObject({ id: z.string(), files: z.array(z.string()).min(1), violations: z.number().int() })),
    }),
  ),
});

export interface NightIo {
  readonly out: (line: string) => void;
  readonly env: NodeJS.ProcessEnv;
  readonly now?: () => Date;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly ladderPath?: string;
  /** Fakes for the outside systems in tests. */
  readonly solve?: (options: SolveOptions) => Promise<SolveOutcome>;
  readonly verify?: (job: BatchJob, solve: SolveOutcome, patch: string, config: PawlConfig) => Promise<Verification>;
  readonly github?: GitHubClient;
  readonly reportGithub?: GitHubClient;
  readonly local?: SonarSource;
  readonly cleanup?: (repo: string, solve: SolveOutcome) => Promise<void>;
  readonly plan?: (nightDir: string) => Promise<void>;
  readonly config?: PawlConfig;
  /** Proves cleared rules ready on a fresh checkout of main. Tests pass a fake. */
  readonly prove?: (input: Pick<ProveInput, "rules" | "enforced" | "mergedFixes">) => Promise<ActivationProof[]>;
  readonly profiles?: ProfileWriter;
  /** fetch for Telegram, in tests. */
  readonly phoneFetch?: typeof fetch;
  /** Tracing to Future AGI Observe. Defaults to the real one, which is off without its keys. */
  readonly tracing?: Tracing;
  /** Analyses main into the candidates project before planning. Tests pass a fake. */
  readonly refresh?: () => Promise<Refreshed>;
  /** Runs the SonarScanner for the refresh. Tests pass a fake. */
  readonly scanRunner?: CommandRunner;
}

/** A fresh analysis of the target app's main in the candidates project. */
export interface Refreshed {
  readonly taskId: string;
  readonly baseSha: string;
}

function flag(argv: readonly string[], name: string): string | undefined {
  const at = argv.indexOf(name);
  return at === -1 ? undefined : argv[at + 1];
}

interface Context {
  readonly io: NightIo;
  readonly env: Env;
  readonly config: PawlConfig;
  readonly nightDir: string;
  readonly state: string;
  readonly runId: string;
  readonly ledger: Ledger;
  readonly firewall: ToolFirewall;
  readonly local: SonarSource;
  readonly github: GitHubClient;
  readonly scrub: Scrub;
  readonly ladderPath: string;
  readonly now: () => Date;
  readonly budget: BudgetState;
  readonly tracing: Tracing;
}

/** What the night's budget allows from here on. */
interface BudgetState {
  /** The largest real batch cost tonight, the estimate for the next batch. */
  estimate: number;
  /** Rules whose budget is spent, with the reason. */
  readonly spentRules: Map<string, string>;
  /** Set once the night's budget is spent. */
  night: string | null;
}

/** Raw outputs of a batch, kept out of git. */
function rawDir(ctx: Context, batch: string): string {
  return join(ctx.state, "batches", batch);
}

/** The evidence of a batch that is committed. */
function publicDir(ctx: Context, batch: string): string {
  return join(ctx.nightDir, "batches", batch);
}

/** True for a file or a folder. */
async function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  );
}

async function readChanges(ctx: Context, batch: string): Promise<Changes> {
  return changesSchema.parse(JSON.parse(await readFile(join(rawDir(ctx, batch), CHANGES_FILE), "utf8")));
}

function realVerify(ctx: Context): NonNullable<NightIo["verify"]> {
  return (job, solve, patch, config) =>
    withBaseCheckout(ctx.env.TARGET_APP_PATH, solve.worktree.baseSha, `${solve.worktree.dir}-base`, (baseDir) =>
      verifyBatch({
        job,
        patch,
        changedFiles: solve.diff.files,
        addedLines: solve.diff.added,
        removedLines: solve.diff.removed,
        baseDir,
        fixDir: solve.worktree.dir,
        config,
        runId: `${ctx.runId}:${job.batchId}`,
        firewall: ctx.firewall.as("verifier"),
        ledger: ctx.ledger,
        checkpointFile: join(rawDir(ctx, job.batchId), "checks.json"),
        ports: defaultPorts({
          env: withNodeOnPath(ctx.io.env),
          sonar: { source: ctx.local, hostUrl: ctx.env.SONAR_LOCAL_URL, token: ctx.env.SONAR_LOCAL_TOKEN, project: ctx.env.SONAR_LOCAL_VERIFY_PROJECT_KEY },
          stateDir: rawDir(ctx, job.batchId),
          onScanRestart: (reason) => ctx.ledger.log("step.completed", ctx.runId, { step: "analysis", outcome: "restarted", batch: job.batchId, reason }).then(() => undefined),
        }),
      }),
    );
}

async function saveChanges(ctx: Context, job: BatchJob, solve: SolveOutcome): Promise<void> {
  const files: FileChange[] = [];
  for (const path of solve.diff.files) {
    let content: string | null;
    try {
      content = await readFile(join(solve.worktree.dir, path), "utf8");
    } catch {
      content = null;
    }
    files.push({ path, content });
  }
  const changes: Changes = { baseSha: solve.worktree.baseSha, ruleName: job.ruleName, notes: solve.finalText, files };
  await writeFileAtomic(join(rawDir(ctx, job.batchId), CHANGES_FILE), `${JSON.stringify(changes, null, 2)}\n`);
}

/** Copies the batch's evidence into the night folder with the target's name scrubbed. */
async function publishEvidence(ctx: Context, batch: string): Promise<void> {
  const to = publicDir(ctx, batch);
  await mkdir(to, { recursive: true });
  for (const name of PUBLIC_FILES) {
    const text = await readFile(join(rawDir(ctx, batch), name), "utf8").catch(() => null);
    if (text !== null) await writeFile(join(to, name), ctx.scrub(text));
  }
}

async function updateLadder(ctx: Context, change: (ladder: Ladder) => Ladder): Promise<Ladder> {
  const before = await loadLadder(ctx.ladderPath);
  const after = change(before);
  if (after !== before) await saveLadder(ctx.ladderPath, after);
  return after;
}

/** Records a budget limit. A spent rule gets no more batches tonight, a spent night gets no more work. */
async function noteLimit(ctx: Context, job: BatchJob, error: BudgetExceededError): Promise<void> {
  const message = error.message;
  if (error.scope === "night") ctx.budget.night = message;
  else ctx.budget.spentRules.set(job.rule, message);
  await ctx.ledger.log("budget.limit", ctx.runId, { batch: job.batchId, rule: job.rule, scope: error.scope, reason: message });
  ctx.io.out(`${job.batchId}: budget limit, ${message}`);
}

/** The cost is already spent when Tirion finishes, so a batch over the limit still finishes its checks. */
async function chargeBatch(ctx: Context, spend: SpendGuard, job: BatchJob, usd: number): Promise<void> {
  ctx.budget.estimate = Math.max(ctx.budget.estimate, usd);
  try {
    spend.charge(job.rule, usd);
  } catch (error) {
    if (!(error instanceof BudgetExceededError)) throw error;
    await noteLimit(ctx, job, error);
  }
}

/** Checks the next batch against the budget before Tirion runs, using the largest cost seen tonight. */
async function fitsBudget(ctx: Context, spend: SpendGuard, job: BatchJob): Promise<boolean> {
  if (ctx.budget.estimate === 0) return true;
  try {
    new SpendGuard(ctx.config.budget, spend.snapshot()).charge(job.rule, ctx.budget.estimate);
    return true;
  } catch (error) {
    if (!(error instanceof BudgetExceededError)) throw error;
    await noteLimit(ctx, job, error);
    return false;
  }
}

/** Why no new batch may start, or null when one may. */
async function stopReason(ctx: Context): Promise<string | null> {
  if (ctx.budget.night !== null) return `the night budget was spent: ${ctx.budget.night}`;
  const accepted = (await readReceipts(ctx.nightDir)).filter((r) => r.verdict === "accepted").length;
  return accepted >= ctx.config.maxPrsPerNight ? `the PR cap of ${ctx.config.maxPrsPerNight} was reached` : null;
}

// Rule activation

const ACTIVATION_DIR = "activation";

function proofFile(rule: string): string {
  return `${rule.replace(/[^A-Za-z0-9]+/g, "-")}.json`;
}

/** One proof, raw in the state folder and scrubbed in the night folder, the public one without file contents. */
interface PublicProof extends Omit<ActivationProof, "files"> {
  readonly files: readonly string[];
  readonly prNumber: number | null;
}

async function writeProof(ctx: Context, proof: ActivationProof, prNumber: number | null = null): Promise<void> {
  const raw = join(ctx.state, ACTIVATION_DIR);
  const pub = join(ctx.nightDir, ACTIVATION_DIR);
  await mkdir(raw, { recursive: true });
  await mkdir(pub, { recursive: true });
  await writeFile(join(raw, proofFile(proof.rule)), `${JSON.stringify(proof, null, 2)}\n`);
  const shown: PublicProof = { ...proof, files: proof.files.map((f) => f.path), prNumber };
  await writeFile(join(pub, proofFile(proof.rule)), `${JSON.stringify(scrubJson(shown, ctx.scrub), null, 2)}\n`);
}

async function readProofs<T>(dir: string): Promise<T[]> {
  let names: string[];
  try {
    names = (await readdir(dir)).filter((n) => n.endsWith(".json")).sort((a, b) => a.localeCompare(b));
  } catch {
    return [];
  }
  return Promise.all(names.map(async (n) => JSON.parse(await readFile(join(dir, n), "utf8")) as T));
}

/** Logs a failed side step, so the night goes on and the log says why. */
async function sideStepFailed(ctx: Context, stepName: string, error: unknown, line: string): Promise<void> {
  const reason = ctx.scrub(error instanceof Error ? error.message : String(error));
  await ctx.ledger.log("step.completed", ctx.runId, { step: stepName, outcome: "failed", reason });
  ctx.io.out(`${line}: ${reason}`);
}

function localProfiles(ctx: Context): ProfileWriter {
  return new WebApiSource({ name: "local SonarQube", baseUrl: ctx.env.SONAR_LOCAL_URL, token: ctx.env.SONAR_LOCAL_TOKEN });
}

/** Before the night: follow the ESLint config on main, then keep the local enforced profile in step. */
async function enforcementStep(ctx: Context): Promise<void> {
  try {
    const sync = syncLadderWithMain(await loadLadder(ctx.ladderPath), await ctx.github.readFile(ESLINT_CONFIG), await ctx.github.mergedPulls(), ctx.now());
    if (sync.changes.length > 0) await saveLadder(ctx.ladderPath, sync.ladder);
    for (const line of sync.changes) ctx.io.out(line);
    const enforced = Object.entries(sync.ladder.rules).filter(([, e]) => e.state === "enforced").map(([rule]) => rule);
    if (enforced.length === 0 && sync.changes.length === 0) return;
    const decision = ctx.firewall.as("keeper").check(PROFILE_TOOL, { rules: enforced.length });
    await ctx.ledger.recordDecision(decision);
    if (decision.decision !== "allow") return;
    const done = await syncProfile(ctx.io.profiles ?? localProfiles(ctx), enforced);
    for (const rule of done.activated) ctx.io.out(`${rule} added to the ${ENFORCED_PROFILE} profile`);
    for (const rule of done.deactivated) ctx.io.out(`${rule} taken out of the ${ENFORCED_PROFILE} profile`);
  } catch (error) {
    await sideStepFailed(ctx, "enforcement", error, "Could not follow the ESLint config on main");
  }
}

function realProve(ctx: Context): NonNullable<NightIo["prove"]> {
  return async (input) => {
    const workDir = await mkdtemp(join(tmpdir(), "pawl-activation-"));
    const checkout = await checkoutMain({ repo: ctx.env.TARGET_APP_PATH, workDir }, ctx.now());
    try {
      const env = withNodeOnPath(ctx.io.env);
      const sonar = { source: ctx.local, hostUrl: ctx.env.SONAR_LOCAL_URL, token: ctx.env.SONAR_LOCAL_TOKEN, project: ctx.env.SONAR_LOCAL_VERIFY_PROJECT_KEY };
      const tests = defaultPorts({ env, sonar, stateDir: join(ctx.state, ACTIVATION_DIR) });
      const ports = defaultActivationPorts({ repo: ctx.env.TARGET_APP_PATH, workDir, env, sonar, tests, pluginVersion: PLUGIN_VERSION });
      return await proveReadyRule({ ...input, checkout, ports, now: ctx.now });
    } finally {
      await checkout.cleanup();
      await rm(workDir, { recursive: true, force: true });
    }
  };
}

/** Inside the window: proves at most one cleared rule ready to switch on. */
async function activationStep(ctx: Context): Promise<void> {
  try {
    // A night that was started again keeps the proofs it made. The proof runs the whole test suite, so it runs once.
    if ((await readProofs<ActivationProof>(join(ctx.state, ACTIVATION_DIR))).length > 0) return;
    const candidates = activationCandidates(await loadLadder(ctx.ladderPath));
    if (candidates.length === 0) return;
    if ((await ctx.github.openKeys()).some((k) => k.endsWith(":activate"))) {
      ctx.io.out("An activation PR is still open, so no rule is checked for switching on tonight");
      return;
    }
    const mergedFixes = mergedFixesByRule(await ctx.github.mergedPulls());
    const rules = candidates.filter((r) => mergedFixes.has(r));
    if (rules.length === 0) return;
    const decision = ctx.firewall.as("keeper").check("scan.local", { step: "activation" });
    await ctx.ledger.recordDecision(decision);
    if (decision.decision !== "allow") return;
    const enforced = enforcedRulesIn((await ctx.github.readFile(ESLINT_CONFIG)) ?? "");
    for (const proof of await (ctx.io.prove ?? realProve(ctx))({ rules, enforced, mergedFixes })) {
      await writeProof(ctx, proof);
      await ctx.ledger.log("step.completed", ctx.runId, { step: "activation", rule: proof.rule, ready: proof.ready });
      ctx.io.out(proof.ready ? `${proof.rule}: ready to switch on` : `${proof.rule}: not ready to switch on, ${ctx.scrub(proof.reason ?? "")}`);
    }
  } catch (error) {
    await sideStepFailed(ctx, "activation", error, "Could not check rules for switching on");
  }
}

/** After the window: opens the activation PR for a rule proved ready. A morning only tool. */
async function activationPrStep(ctx: Context): Promise<void> {
  const shown = new Map((await readProofs<PublicProof>(join(ctx.nightDir, ACTIVATION_DIR))).map((p) => [p.rule, p]));
  for (const proof of await readProofs<ActivationProof>(join(ctx.state, ACTIVATION_DIR))) {
    if (!proof.ready || shown.get(proof.rule)?.prNumber != null) continue;
    try {
      const opened = await openActivationPr({ client: ctx.github, proof, ruleName: proof.eslintRule ?? proof.rule, baseBranch: BASE_BRANCH, firewall: ctx.firewall.as("keeper"), ledger: ctx.ledger });
      await writeProof(ctx, proof, opened.pr.number);
      ctx.io.out(`${proof.rule}: target app activation PR #${opened.pr.number} ${opened.status === "created" ? "opened" : "already open"}`);
    } catch (error) {
      const why = error instanceof ToolDeniedError ? `the firewall denied ${ACTIVATION_TOOL}` : error;
      await sideStepFailed(ctx, "activation PR", why, `${proof.rule}: no activation PR`);
    }
  }
}

async function activationSummaries(ctx: Context): Promise<ActivationSummary[]> {
  return (await readProofs<PublicProof>(join(ctx.nightDir, ACTIVATION_DIR))).map((p) => ({ rule: p.rule, eslintRule: p.eslintRule, ready: p.ready, reason: p.reason, prNumber: p.prNumber, tests: p.tests }));
}

/** The GitHub client for the Pawl repo, where reports and decisions live. */
function reportClient(ctx: Context): GitHubClient {
  return ctx.io.reportGithub ?? new GitHubClient({ token: ctx.env.GITHUB_TOKEN, repo: (ctx.io.env.REPORT_REPO ?? "").trim() });
}

/** Joins your decisions, recorded on main by the record decisions workflow, into the local ladder. */
async function pullDecisions(ctx: Context, client: GitHubClient): Promise<void> {
  try {
    const remote = await fetchMainLadder(client);
    if (remote === null) return;
    await updateLadder(ctx, (local) => mergeLadders(local, remote));
  } catch (error) {
    // The night still runs on the local ladder, and the log says why.
    const reason = ctx.scrub(error instanceof Error ? error.message : String(error));
    await ctx.ledger.log("step.completed", ctx.runId, { step: "pull decisions", outcome: "failed", reason });
    ctx.io.out(`Could not read decisions from main: ${reason}`);
  }
}

/** The violation counts a fresh analysis gave, if it ran. */
function freshCounts(v: Verification | null): { before: number | null; after: number | null } {
  return { before: v?.sonar?.delta.ruleBefore ?? null, after: v?.sonar?.delta.ruleAfter ?? null };
}

/** Scores the Tirion run from its evidence, against the thresholds in the safety file. */
async function trajectoryFor(ctx: Context, solve: SolveOutcome, violations: ReturnType<typeof freshCounts>, outDir: string): Promise<TrajectoryResult> {
  const measures = measureTrajectory({ solve, violations, tirion: await readTirionResult(outDir), ledger: await ctx.ledger.entries() });
  return evaluateTrajectory(measures, thresholdsFrom(ctx.config));
}

/** One batch from lease to receipt. Worktrees are always removed. */
const CHECKPOINT_FILE = "checkpoint.json";

/** A batch's finished steps, so a restart after a crash goes on from the step it was in. */
interface Checkpoint {
  readonly solve?: SolveOutcome;
  readonly verification?: Verification | null;
}

async function loadCheckpoint(outDir: string): Promise<Checkpoint> {
  try {
    return JSON.parse(await readFile(join(outDir, CHECKPOINT_FILE), "utf8")) as Checkpoint;
  } catch {
    return {};
  }
}

async function saveCheckpoint(outDir: string, checkpoint: Checkpoint): Promise<void> {
  await writeFileAtomic(join(outDir, CHECKPOINT_FILE), `${JSON.stringify(checkpoint)}\n`);
}

/** A solve from before a crash, when its worktree is still there to verify. */
async function solvedBefore(ctx: Context, job: BatchJob, checkpoint: Checkpoint): Promise<SolveOutcome | null> {
  const solve = checkpoint.solve;
  if (solve === undefined) return null;
  if (!(await exists(solve.worktree.dir))) return null;
  await ctx.ledger.log("run.resumed", ctx.runId, { batch: job.batchId, from: "verify" });
  ctx.io.out(`${job.batchId}: resumed after a crash, Tirion's change is kept`);
  return solve;
}

async function solveFresh(ctx: Context, job: BatchJob, outDir: string): Promise<SolveOutcome> {
  const files = new Set(job.files);
  const issues = (await ctx.local.searchIssues(ctx.env.SONAR_LOCAL_PROJECT_KEY, { rules: [job.rule] })).filter((i) => files.has(i.file));
  const vortex = vortexSettingsFromEnv(ctx.io.env);
  return (ctx.io.solve ?? solveBatch)({
    job,
    issues,
    repo: ctx.env.TARGET_APP_PATH,
    runId: ctx.runId,
    outDir,
    ...(vortex === undefined ? {} : { vortex }),
    env: ctx.io.env,
    firewall: ctx.firewall.as("solver"),
    ledger: ctx.ledger,
    keepWorktree: true,
  });
}

/** The receipt of a batch that finished before a crash, if any. */
async function receiptBefore(ctx: Context, job: BatchJob): Promise<Receipt | null> {
  return (await readReceipts(ctx.nightDir)).find((r) => r.batch === job.batchId) ?? null;
}

async function runBatch(ctx: Context, job: BatchJob, spend: SpendGuard): Promise<Receipt> {
  const finished = await receiptBefore(ctx, job);
  if (finished !== null) return finished;
  // One trace per batch in Future AGI Observe. It carries ids and numbers only, never code or file names.
  return ctx.tracing.span("pawl.batch", { rule: job.rule, batch: job.batchId, omegaRunId: ctx.runId }, (span) => tracedBatch(ctx, job, spend, span));
}

/** What a batch's trace says about it: ids and numbers that link it to its receipt. */
function describeBatch(span: TraceSpan, receipt: Receipt, scrub: Scrub): void {
  const facts: Record<string, string | number | null> = {
    verdict: receipt.verdict,
    reason: receipt.reason === null ? null : scrub(receipt.reason.split("\n")[0] ?? "").slice(0, 200),
    "violations.before": receipt.violations.before,
    "violations.after": receipt.violations.after,
    costUsd: receipt.costUsd,
    trajectoryScore: receipt.trajectoryScore,
    tirionSessionId: receipt.tirionSessionId,
    sonarAnalysisId: receipt.sonarAnalysisId,
  };
  for (const [key, value] of Object.entries(facts)) if (value !== null) span.setAttribute(key, value);
}

async function tracedBatch(ctx: Context, job: BatchJob, spend: SpendGuard, span: TraceSpan): Promise<Receipt> {
  const outDir = rawDir(ctx, job.batchId);
  await mkdir(outDir, { recursive: true });
  const checkpoint = await loadCheckpoint(outDir);
  let solve = await solvedBefore(ctx, job, checkpoint);
  if (solve === null) {
    solve = await solveFresh(ctx, job, outDir);
    await saveCheckpoint(outDir, { solve });
  }
  try {
    await chargeBatch(ctx, spend, job, solve.costUsd ?? 0);
    let verification: Verification | null = checkpoint.solve === undefined ? null : (checkpoint.verification ?? null);
    if (solve.verdict === "fixed" && checkpoint.verification === undefined) {
      const patch = await readFile(join(outDir, "diff.patch"), "utf8");
      verification = await (ctx.io.verify ?? realVerify(ctx))(job, solve, patch, ctx.config);
      await saveCheckpoint(outDir, { solve, verification });
    }
    const receipt = applyTrajectory(buildReceipt({ solve, verification, omegaRunId: ctx.runId, observeTraceId: span.traceId, now: ctx.now }), await trajectoryFor(ctx, solve, freshCounts(verification), outDir));
    if (receipt.verdict === "accepted") await saveChanges(ctx, job, solve);
    else if (verification !== null) {
      const reason = receipt.reason ?? "a check failed";
      await ctx.ledger.log("refusal", ctx.runId, { batch: job.batchId, rule: job.rule, reason });
      await updateLadder(ctx, (l) => demoteForFailedCheck(l, job.rule, receiptPath(ctx.nightDir, job.batchId), reason, ctx.now()));
    }
    describeBatch(span, receipt, ctx.scrub);
    await writeReceipt(ctx.nightDir, receipt, ctx.scrub);
    await publishEvidence(ctx, job.batchId);
    return receipt;
  } finally {
    await (ctx.io.cleanup ?? ((repo, s) => removeWorktree(repo, s.worktree)))(ctx.env.TARGET_APP_PATH, solve);
  }
}

async function prStep(ctx: Context): Promise<OpenPrResult[]> {
  const ladder = await loadLadder(ctx.ladderPath);
  const results: OpenPrResult[] = [];
  for (const receipt of await readReceipts(ctx.nightDir)) {
    // A receipt with a PR number is done. Asking again would reopen a fix someone closed on purpose.
    // A crash between opening the PR and saving its number still recovers, through the key on the open PR.
    if (receipt.verdict !== "accepted" || receipt.prNumber !== null) continue;
    const changes = await readChanges(ctx, receipt.batch);
    const result = await openBatchPr({
      client: ctx.github,
      receipt,
      ruleName: changes.ruleName,
      notes: changes.notes,
      files: changes.files,
      baseSha: changes.baseSha,
      baseBranch: BASE_BRANCH,
      trust: trustFor(stateOf(ladder, receipt.rule)),
      firewall: ctx.firewall.as("reporter"),
      ledger: ctx.ledger,
    });
    await writeReceipt(ctx.nightDir, { ...receipt, prNumber: result.pr.number }, ctx.scrub);
    ctx.io.out(`${receipt.batch}: target app PR #${result.pr.number} ${result.status === "created" ? "opened" : "already open, none made"}`);
    results.push(result);
  }
  return results;
}

async function readPlanJobs(planPath: string): Promise<BatchJob[]> {
  let file = planPath;
  if (!planPath.endsWith(".json")) {
    // Prefer the raw plan. The copy in the night folder has the target's name scrubbed from its paths.
    const raw = join(stateDir(planPath), PLAN_FILE);
    file = (await exists(raw)) ? raw : join(planPath, PLAN_FILE);
  }
  return jobsFromPlan(planSchema.parse(JSON.parse(await readFile(file, "utf8"))));
}

/** Why a batch gets no work tonight, or null when it may run. */
async function skipReason(ctx: Context, job: BatchJob): Promise<string | null> {
  const state = stateOf(await loadLadder(ctx.ladderPath), job.rule);
  if (!canFix(state)) return `${job.rule} is ${state}`;
  if (ctx.budget.spentRules.has(job.rule)) return `the budget for ${job.rule} is spent`;
  // Fixed on an earlier night and still waiting for review: never solve it twice.
  const open = await ctx.github.findOpenPr(job.idempotencyKey);
  return open === undefined ? null : `target app PR #${open.number} is already open for it`;
}

/** Leases and runs one batch. Says whether there is more to do. */
async function step(ctx: Context, queue: BatchQueue, spend: SpendGuard): Promise<StepResult> {
  const stop = await stopReason(ctx);
  if (stop !== null) return { more: false, reason: stop };
  const lease = queue.lease(ctx.runId);
  if (lease === undefined) return { more: false, reason: "no batch was left in the queue" };
  const { job } = lease;
  const skip = await skipReason(ctx, job);
  if (skip !== null) {
    queue.complete(lease.leaseId, { verdict: "skipped", reason: skip });
    ctx.io.out(`${job.batchId}: skipped, ${skip}`);
    return { more: true };
  }
  if (!(await fitsBudget(ctx, spend, job))) {
    // A rule over budget is skipped. A night over budget leaves the batch queued and stops.
    if (ctx.budget.night === null) queue.complete(lease.leaseId, { verdict: "skipped", reason: ctx.budget.spentRules.get(job.rule) ?? "" });
    else queue.fail(lease.leaseId, ctx.budget.night, true);
    return { more: true };
  }
  ctx.io.out(`${job.batchId}: solving ${job.rule} in ${plural(job.files.length, "file")}`);
  // A batch on a slow machine can outlast one lease: Tirion, the full test suite and a fresh analysis.
  const stopRenewing = queue.keepAlive(lease.leaseId);
  let accepted: boolean;
  try {
    const receipt = await runBatch(ctx, job, spend);
    stopRenewing();
    queue.complete(lease.leaseId, { verdict: receipt.verdict, reason: receipt.reason ?? "" });
    const why = receipt.reason === null ? "" : `, ${ctx.scrub(receipt.reason)}`;
    ctx.io.out(`${job.batchId}: ${receipt.verdict}${why}`);
    accepted = receipt.verdict === "accepted";
  } catch (error) {
    stopRenewing();
    const message = ctx.scrub(error instanceof Error ? error.message : String(error));
    queue.fail(lease.leaseId, message, error instanceof SolverError || error instanceof VerifierError);
    ctx.io.out(`${job.batchId}: error, ${message}`);
    return { more: true };
  }
  if (accepted) await openPrs(ctx);
  return { more: true };
}

/**
 * Opens the PRs of proven fixes. The batch is already settled here, so a failure is not the batch's.
 * It is logged, and the fix keeps its receipt without a PR number, so the next pass opens its PR.
 */
async function openPrs(ctx: Context): Promise<void> {
  try {
    await prStep(ctx);
  } catch (error) {
    await sideStepFailed(ctx, "open PRs", error, "A pull request was not opened and will be tried again");
  }
}

const LOCK_FILE = "crew.lock";

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * One crew per night. A lock left by a crew that was killed is taken over, and so is a lock from
 * another machine, whose process number means nothing here: the night folder was carried over.
 */
async function takeLock(state: string, runId: string): Promise<() => Promise<void>> {
  const file = join(state, LOCK_FILE);
  try {
    const held = JSON.parse(await readFile(file, "utf8")) as { pid?: number; host?: string };
    const here = held.host === undefined || held.host === hostname();
    if (here && typeof held.pid === "number" && held.pid !== process.pid && alive(held.pid)) throw new Error(`Another crew (process ${held.pid}) is running this night`);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("Another crew")) throw error;
  }
  await writeFile(file, `${JSON.stringify({ pid: process.pid, host: hostname(), runId })}\n`);
  return () => rm(file, { force: true });
}

/**
 * Omega's ledger lock, left behind when a crew is killed mid write. Omega's advice is to stop every
 * writer, then move the lock aside. The crew lock means no other writer runs, so it is moved into the
 * state folder for inspection, unless a live process still holds it.
 */
export async function setAsideLedgerLock(nightDir: string, out: (line: string) => void): Promise<boolean> {
  const lock = join(nightDir, `${LEDGER_FILE}.lock`);
  let text: string;
  try {
    text = await readFile(lock, "utf8");
  } catch {
    return false;
  }
  let holder: unknown;
  try {
    holder = (JSON.parse(text) as { pid?: unknown }).pid;
  } catch {
    holder = undefined;
  }
  if (typeof holder === "number" && holder !== process.pid && alive(holder)) throw new Error(`The ledger is locked by process ${String(holder)}, which is still running`);
  await rename(lock, join(stateDir(nightDir), `ledger-lock-set-aside-${new Date().toISOString().replace(/[:.]/g, "-")}.json`));
  out("Set aside the ledger lock a stopped crew left");
  return true;
}

/** What the night has spent so far, from its receipts, so a restart keeps the budget. */
async function spentSoFar(ctx: Context): Promise<SpendSnapshot> {
  const byRule: Record<string, number> = {};
  let nightUsd = 0;
  for (const r of await readReceipts(ctx.nightDir)) {
    nightUsd += r.costUsd ?? 0;
    byRule[r.rule] = (byRule[r.rule] ?? 0) + (r.costUsd ?? 0);
  }
  return { nightUsd, byRule };
}

async function withQueue<T>(ctx: Context, fn: (queue: BatchQueue, spend: SpendGuard) => Promise<T>): Promise<T> {
  const queue = BatchQueue.open(ctx.state);
  try {
    const recovered = queue.recoverAbandoned();
    if (recovered > 0) {
      await ctx.ledger.log("run.resumed", ctx.runId, { recoveredLeases: recovered });
      ctx.io.out(`Recovered ${plural(recovered, "batch", "batches")} a stopped crew left leased`);
    }
    return await fn(queue, new SpendGuard(ctx.config.budget, await spentSoFar(ctx)));
  } finally {
    queue.close();
  }
}

async function enqueuePlan(ctx: Context, queue: BatchQueue, planPath: string): Promise<void> {
  const jobs = await readPlanJobs(planPath);
  await updateLadder(ctx, (l) => jobs.reduce((acc, j) => ensureRule(acc, j.rule, ctx.now()), l));
  queue.enqueue(jobs);
}

async function solveByHand(ctx: Context, planPath: string, count: number): Promise<void> {
  await withQueue(ctx, async (queue, spend) => {
    await enqueuePlan(ctx, queue, planPath);
    for (let done = 0; done < count; done += 1) {
      if (!(await step(ctx, queue, spend)).more) break;
    }
  });
}

async function report(ctx: Context, window: NightWindow, lastStart: WindowSummary): Promise<void> {
  const reportRepo = (ctx.io.env.REPORT_REPO ?? "").trim();
  const ladder = await loadLadder(ctx.ladderPath);
  const ledger = await ctx.ledger.entries();
  const summary = wholeNight(lastStart, ledger);
  const built = buildReport({
    window,
    summary,
    receipts: await readReceipts(ctx.nightDir),
    ladder,
    moves: movesBetween(ladder, new Date(summary.openedAt), new Date(summary.closedAt)),
    ledger,
    reportRepo: repoSlug(reportRepo),
    prCap: ctx.config.maxPrsPerNight,
    activations: await activationSummaries(ctx),
  });
  const clean = { title: ctx.scrub(built.title), markdown: ctx.scrub(built.markdown), phone: ctx.scrub(built.phone) };
  await writeReportFile(ctx.nightDir, clean);
  const client = reportClient(ctx);
  const published = await publishReport({
    client,
    night: window.name,
    report: clean,
    firewall: ctx.firewall.as("reporter"),
    recordDecision: (d) => ctx.ledger.recordDecision(d),
  });
  ctx.io.out(`Morning report ${published.status}: ${published.url}`);
  const phone = clean.phone.replace("<issue link>", published.url);
  ctx.io.out(phone);
  // With the voice note on, the handover goes out once, as the caption of the audio note that follows.
  if (ctx.io.env.PAWL_PHONE_VIA === "voice") {
    ctx.io.out("The phone handover goes out with the voice note");
    return;
  }
  const sent = await sendPhoneSummary({
    settings: phoneFromEnv(ctx.io.env),
    text: phone,
    firewall: ctx.firewall.as("reporter"),
    recordDecision: (d) => ctx.ledger.recordDecision(d),
    ...(ctx.io.phoneFetch === undefined ? {} : { fetch: ctx.io.phoneFetch }),
  });
  if (sent.status === "sent") ctx.io.out("Phone summary sent");
  if (sent.status === "failed") await sideStepFailed(ctx, "phone summary", new Error(sent.error), "Phone summary not sent");
}

function realRefresh(ctx: Context): () => Promise<Refreshed> {
  return async () => {
    const workDir = await mkdtemp(join(tmpdir(), "pawl-refresh-"));
    const checkout = await checkoutMain({ repo: ctx.env.TARGET_APP_PATH, workDir }, ctx.now());
    try {
      // Type aware rules need the app's types, as in the first analysis.
      await linkModules(ctx.env.TARGET_APP_PATH, checkout.dir);
      const taskId = await startAnalysis({
        projectDir: checkout.dir,
        projectKey: ctx.env.SONAR_LOCAL_PROJECT_KEY,
        hostUrl: ctx.env.SONAR_LOCAL_URL,
        token: ctx.env.SONAR_LOCAL_TOKEN,
        workDir: join(workDir, "scan"),
        ...(ctx.io.scanRunner === undefined ? {} : { run: ctx.io.scanRunner }),
      });
      const task = await pollAnalysis(ctx.local, taskId);
      if (task.status !== "SUCCESS") throw new Error(`analysis ${taskId} ended ${task.status}`);
      return { taskId, baseSha: checkout.baseSha };
    } finally {
      await checkout.cleanup();
      await rm(workDir, { recursive: true, force: true });
    }
  };
}

/** Analyses main again before planning, so the plan never holds violations that merged fixes removed. */
async function refreshCandidates(ctx: Context): Promise<void> {
  const decision = ctx.firewall.as("planner").check("scan.local", { step: "refresh" });
  await ctx.ledger.recordDecision(decision);
  if (decision.decision !== "allow") return;
  try {
    const fresh = await (ctx.io.refresh ?? realRefresh(ctx))();
    await ctx.ledger.log("step.completed", ctx.runId, { step: "refresh", sonarTaskId: fresh.taskId, baseSha: fresh.baseSha });
    ctx.io.out(`Analysed main at ${fresh.baseSha.slice(0, 7)} again before planning, task ${fresh.taskId}`);
  } catch (error) {
    // Planning goes on with the last analysis. Fixes already in review are still left out.
    await sideStepFailed(ctx, "refresh", error, "Could not analyse main again, so the plan uses the last analysis");
  }
}

async function planOrThrow(ctx: Context, nightDir: string): Promise<void> {
  const code = await planMain(["--write", nightDir], { out: ctx.io.out, env: ctx.io.env });
  if (code !== 0) throw new Error(`Planning the night failed with exit code ${code}`);
}

/** How often a crew waiting for the local SonarQube asks it again. */
export const SONAR_POLL_MS = 60_000;

/** A night started while the local SonarQube is down. */
export class SonarDownError extends Error {}

/** Why the local SonarQube cannot be used now, or null when it is up. */
async function sonarDown(ctx: Context): Promise<string | null> {
  if (ctx.local.status === undefined) return null;
  try {
    const status = await ctx.local.status();
    return status === "UP" ? null : `it says ${status}`;
  } catch (error) {
    return ctx.scrub(error instanceof Error ? error.message : String(error));
  }
}

/** Inside the window: waits for the local SonarQube until it is up or the window closes. Asks nobody. */
async function waitForSonar(ctx: Context, window: NightWindow): Promise<string | null> {
  let reason = await sonarDown(ctx);
  if (reason === null) return null;
  const since = ctx.now().toISOString();
  await ctx.ledger.log("step.completed", ctx.runId, { step: "sonar check", outcome: "waiting", reason });
  ctx.io.out(`The local SonarQube is not up (${reason}), so the crew waits for it`);
  const sleep = ctx.io.sleep ?? realSleep;
  for (let left = window.end.getTime() - ctx.now().getTime(); left > 0; left = window.end.getTime() - ctx.now().getTime()) {
    await sleep(Math.min(left, SONAR_POLL_MS));
    reason = await sonarDown(ctx);
    if (reason === null) {
      await ctx.ledger.log("step.completed", ctx.runId, { step: "sonar check", outcome: "up", waitedSince: since });
      ctx.io.out("The local SonarQube is up again, so the night goes on");
      return null;
    }
  }
  return `the local SonarQube was down from ${since} until the window closed (${reason})`;
}

const PACE_FILE = "pace.json";

/**
 * The hours the batches are spread over. Saved on the first start, because a trial that goes on
 * after a hand over gets a new, shorter window and must still keep the pace of the first one.
 */
async function paceHours(ctx: Context, window: NightWindow): Promise<Pick<NightWindow, "start" | "end">> {
  const path = join(ctx.state, PACE_FILE);
  try {
    const saved = z.object({ start: z.iso.datetime(), end: z.iso.datetime() }).parse(JSON.parse(await readFile(path, "utf8")));
    return { start: new Date(saved.start), end: new Date(saved.end) };
  } catch {
    await mkdir(ctx.state, { recursive: true });
    await writeFile(path, JSON.stringify({ start: window.start.toISOString(), end: window.end.toISOString() }));
    return { start: window.start, end: window.end };
  }
}

/** When the next batch may start on a paced night. Undefined once nothing is waiting, so the night can end. */
function nextBatchSlot(window: Pick<NightWindow, "start" | "end">, queue: BatchQueue): Date | undefined {
  const counts = queue.counts();
  const waiting = counts.queued + counts.failed + counts.leased;
  if (waiting === 0) return undefined;
  const finished = counts.done + counts.dead;
  return paceSlot(window, finished, finished + waiting);
}

async function runScheduled(ctx: Context, window: NightWindow, handOffAt: Date | undefined, pacedTrial = false): Promise<void> {
  // A real night is paced when the safety file says so. A trial is short and watched, so it is paced only when asked.
  const paced = ctx.config.pace === "spread" && (!window.trial || pacedTrial);
  const hours = paced ? await paceHours(ctx, window) : undefined;
  // Set when the local SonarQube stayed down until the window closed, so the report says why nothing ran.
  let blocked: string | null = null;
  const sonarStep = async (queue: BatchQueue, spend: SpendGuard): Promise<StepResult> => {
    blocked = await waitForSonar(ctx, window);
    return blocked === null ? step(ctx, queue, spend) : { more: false, reason: blocked };
  };
  await withQueue(ctx, async (queue, spend) => {
    await runWindow({
      window,
      now: ctx.now,
      // A real night never reports before 07:00, so nothing asks a human for input inside the window.
      holdUntilClose: !window.trial,
      ...(ctx.io.sleep === undefined ? {} : { sleep: ctx.io.sleep }),
      ...(handOffAt === undefined ? {} : { handOffAt }),
      beforeWindow: async () => {
        // Someone is still at the machine before 23:00, so a down SonarQube stops the crew now, not at the window.
        const down = await sonarDown(ctx);
        if (down !== null) throw new SonarDownError(`The local SonarQube is not up (${down}). Start it, then start the night again`);
        // Started after 23:00 but before the work hours: the changes between nights wait for tomorrow.
        if (!window.trial && inNightWindow(ctx.now())) {
          ctx.io.out("Started inside the quiet hours, so decisions and promotions wait until after 07:00");
          return;
        }
        await pullDecisions(ctx, reportClient(ctx));
        await enforcementStep(ctx);
        const result = reviewBetweenNights(await loadLadder(ctx.ladderPath), ctx.now());
        if (result.moves.length > 0) await saveLadder(ctx.ladderPath, result.ladder);
        for (const m of result.moves) ctx.io.out(`${m.rule} moved to ${m.to}: ${m.reason}`);
      },
      open: async () => {
        blocked = await waitForSonar(ctx, window);
        if (blocked !== null) return;
        // A restart inside the window keeps the plan it made, so finished work is never redone.
        if (await exists(join(ctx.state, PLAN_FILE))) await ctx.ledger.log("run.resumed", ctx.runId, { night: window.name });
        else {
          await refreshCandidates(ctx);
          await (ctx.io.plan ?? ((dir) => planOrThrow(ctx, dir)))(ctx.nightDir);
        }
        await enqueuePlan(ctx, queue, ctx.nightDir);
        await activationStep(ctx);
      },
      step: () => sonarStep(queue, spend),
      ...(hours === undefined ? {} : { nextStartAt: () => nextBatchSlot(hours, queue) }),
      close: async (summary) => {
        await prStep(ctx);
        // Work may end before 07:00. The activation PR and the report ask a human, so they wait for the morning.
        if (!window.trial) await waitUntil(quietHoursEnd(ctx.now()), ctx.now, ctx.io.sleep ?? realSleep);
        await activationPrStep(ctx);
        await report(ctx, window, blocked === null ? summary : { ...summary, reason: blocked });
      },
      handOff: async (summary) => {
        await prStep(ctx);
        ctx.io.out(`Handed the night over at ${summary.closedAt} after ${plural(summary.steps, "batch", "batches")}. Start it again with this night folder to go on`);
      },
      log: async (event, details) => {
        await ctx.ledger.log("step.completed", ctx.runId, { step: event, ...details });
      },
    });
  });
}

function windowFromArgs(argv: readonly string[], now: Date, env: NightIo["env"]): NightWindow | undefined {
  const trial = flag(argv, "--trial");
  if (trial !== undefined) return trialWindow(now, Number(trial), flag(argv, "--label"));
  return argv.includes("--scheduled") ? nightWindowFor(now, workHoursFromEnv(env)) : undefined;
}

function handOffFromArgs(argv: readonly string[]): Date | undefined {
  const at = flag(argv, "--hand-off-at");
  if (at === undefined) return undefined;
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) throw new Error(`--hand-off-at needs an ISO time such as 2026-12-22T22:25:00Z, got "${at}"`);
  return date;
}

/** The night folder, or undefined when the arguments do not make sense. */
function nightDirFrom(argv: readonly string[], window: NightWindow | undefined): string | undefined {
  if (window !== undefined) return join(flag(argv, "--runs") ?? "runs", window.name);
  const byHand = argv.includes("--prs-only") || flag(argv, "--plan") !== undefined;
  return byHand ? flag(argv, "--night") : undefined;
}

export async function main(argv: readonly string[], io: NightIo): Promise<number> {
  const now = io.now ?? (() => new Date());
  let window: NightWindow | undefined;
  let handOffAt: Date | undefined;
  try {
    window = windowFromArgs(argv, now(), io.env);
    handOffAt = handOffFromArgs(argv);
  } catch (error) {
    io.out(error instanceof Error ? error.message : String(error));
    return 1;
  }
  if (handOffAt !== undefined && window === undefined) {
    io.out("--hand-off-at works only with --scheduled or --trial");
    return 1;
  }
  const needs = window === undefined ? REQUIRED : [...REQUIRED, "REPORT_REPO" as const];
  const missing = needs.filter((key) => (io.env[key] ?? "").trim() === "");
  if (missing.length > 0) {
    io.out(`Missing settings in .env: ${missing.join(", ")}`);
    return 1;
  }
  const env = Object.fromEntries(REQUIRED.map((key) => [key, (io.env[key] ?? "").trim()])) as Env;
  const nightDir = nightDirFrom(argv, window);
  const planPath = flag(argv, "--plan");
  const prsOnly = argv.includes("--prs-only");
  if (nightDir === undefined) {
    io.out("Usage: npm run night -- (--scheduled | --trial <minutes> [--label <name>] [--paced]) [--hand-off-at <time>] | --night <dir> (--plan <plan> [--batches 3] | --prs-only)");
    return 1;
  }
  await mkdir(stateDir(nightDir), { recursive: true });
  const stamp = now().toISOString().replace(/[:.]/g, "-");
  // The crew lock comes first, so nothing else writes this night while a stale ledger lock is cleared.
  const release = await takeLock(stateDir(nightDir), `night-${stamp}`);
  try {
    await setAsideLedgerLock(nightDir, io.out);
    return await runNight(io, {
      env,
      config: io.config ?? (await loadConfig()),
      nightDir,
      window,
      handOffAt,
      pacedTrial: argv.includes("--paced"),
      planPath,
      prsOnly,
      batches: Number(flag(argv, "--batches") ?? 3),
      stamp,
      now,
    });
  } finally {
    await release();
  }
}

interface NightArgs {
  readonly env: Env;
  readonly config: PawlConfig;
  readonly nightDir: string;
  readonly window: NightWindow | undefined;
  readonly handOffAt: Date | undefined;
  readonly pacedTrial: boolean;
  readonly planPath: string | undefined;
  readonly prsOnly: boolean;
  readonly batches: number;
  readonly stamp: string;
  readonly now: () => Date;
}

async function runNight(io: NightIo, args: NightArgs): Promise<number> {
  const { env, config, nightDir, window, planPath, prsOnly, stamp, now } = args;
  const scrub = scrubFromEnv(io.env);
  const ctx: Context = {
    io,
    env,
    config,
    nightDir,
    state: stateDir(nightDir),
    runId: `night-${stamp}`,
    ledger: new Ledger(join(nightDir, LEDGER_FILE), { scrub, now }),
    firewall: new ToolFirewall(config.toolFirewall, { now }),
    local: io.local ?? new WebApiSource({ name: "local SonarQube", baseUrl: env.SONAR_LOCAL_URL, token: env.SONAR_LOCAL_TOKEN }),
    github: io.github ?? new GitHubClient({ token: env.GITHUB_TOKEN, repo: env.TARGET_REPO }),
    scrub,
    ladderPath: io.ladderPath ?? LADDER_FILE,
    now,
    budget: { estimate: 0, spentRules: new Map(), night: null },
    tracing: io.tracing ?? (await initTracing({ env: io.env, log: io.out })),
  };
  const mode = window === undefined ? { step: prsOnly ? "prs" : "all" } : { step: "window", night: window.name };
  await ctx.ledger.log(prsOnly ? "run.resumed" : "run.started", ctx.runId, mode);
  try {
    if (window !== undefined) await runScheduled(ctx, window, args.handOffAt, args.pacedTrial);
    else {
      if (!prsOnly && planPath !== undefined) await solveByHand(ctx, planPath, args.batches);
      await prStep(ctx);
    }
    const receipts = await readReceipts(nightDir);
    const accepted = receipts.filter((r) => r.verdict === "accepted");
    const opened = accepted.filter((r) => r.prNumber !== null).length;
    io.out(`${plural(receipts.length, "receipt")}, ${accepted.length} accepted, ${plural(opened, "PR")} open`);
    await ctx.ledger.log("run.completed", ctx.runId, { receipts: receipts.length, accepted: accepted.length });
    return 0;
  } catch (error) {
    await ctx.ledger.log("run.failed", ctx.runId, { reason: error instanceof Error ? error.message : String(error) });
    if (!(error instanceof SonarDownError)) throw error;
    io.out(error.message);
    return 1;
  } finally {
    await ctx.tracing.shutdown();
    await ctx.local.close?.();
  }
}

function isEntryPoint(): boolean {
  const entry = process.argv[1];
  return entry !== undefined && realpathSync(entry) === fileURLToPath(import.meta.url);
}

if (isEntryPoint()) {
  process.exitCode = await main(process.argv.slice(2), { out: (line) => { console.log(line); }, env: process.env });
}
