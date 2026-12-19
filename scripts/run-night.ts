// Runs real batches end to end: solve, verify, receipt, PR. With --prs-only it reruns just the PR step.
import { realpathSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { loadConfig, type PawlConfig } from "../src/config.ts";
import { Ledger, LEDGER_FILE } from "../src/ledger.ts";
import { PLAN_FILE, plural } from "../src/planner.ts";
import { GitHubClient, openBatchPr, type FileChange, type OpenPrResult } from "../src/prs.ts";
import { BatchQueue, jobsFromPlan, type BatchJob } from "../src/queue.ts";
import { buildReceipt, readReceipts, writeReceipt, type Receipt } from "../src/receipts.ts";
import { WebApiSource, type SonarSource } from "../src/sonar/client.ts";
import { removeWorktree, SolverError, solveBatch, vortexSettingsFromEnv, type SolveOptions, type SolveOutcome } from "../src/solver.ts";
import { defaultPorts, verifyBatch, VerifierError, withBaseCheckout, withNodeOnPath, type Verification } from "../src/verifier.ts";
import { BudgetExceededError, SpendGuard, ToolFirewall } from "../src/workflow.ts";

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
      batches: z.array(z.looseObject({ id: z.string(), files: z.array(z.string()).min(1), violations: z.number().int() })),
    }),
  ),
});

export interface NightIo {
  readonly out: (line: string) => void;
  readonly env: NodeJS.ProcessEnv;
  readonly now?: () => Date;
  /** Fakes for the outside systems in tests. */
  readonly solve?: (options: SolveOptions) => Promise<SolveOutcome>;
  readonly verify?: (job: BatchJob, solve: SolveOutcome, patch: string, config: PawlConfig) => Promise<Verification>;
  readonly github?: GitHubClient;
  readonly local?: SonarSource;
  readonly cleanup?: (repo: string, solve: SolveOutcome) => Promise<void>;
}

function flag(argv: readonly string[], name: string): string | undefined {
  const at = argv.indexOf(name);
  return at === -1 ? undefined : argv[at + 1];
}

function batchDir(nightDir: string, batch: string): string {
  return join(nightDir, "batches", batch);
}

async function readChanges(nightDir: string, batch: string): Promise<Changes> {
  return changesSchema.parse(JSON.parse(await readFile(join(batchDir(nightDir, batch), CHANGES_FILE), "utf8")));
}

interface Context {
  readonly io: NightIo;
  readonly env: Env;
  readonly config: PawlConfig;
  readonly nightDir: string;
  readonly runId: string;
  readonly ledger: Ledger;
  readonly firewall: ToolFirewall;
  readonly local: SonarSource;
  readonly github: GitHubClient;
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
        firewall: ctx.firewall,
        ledger: ctx.ledger,
        ports: defaultPorts({
          env: withNodeOnPath(ctx.io.env),
          sonar: { source: ctx.local, hostUrl: ctx.env.SONAR_LOCAL_URL, token: ctx.env.SONAR_LOCAL_TOKEN, project: ctx.env.SONAR_LOCAL_VERIFY_PROJECT_KEY },
          stateDir: batchDir(ctx.nightDir, job.batchId),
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
  await writeFile(join(batchDir(ctx.nightDir, job.batchId), CHANGES_FILE), `${JSON.stringify(changes, null, 2)}\n`);
}

/** One batch from lease to receipt. Worktrees are always removed. */
async function runBatch(ctx: Context, job: BatchJob, spend: SpendGuard): Promise<Receipt> {
  const outDir = batchDir(ctx.nightDir, job.batchId);
  await mkdir(outDir, { recursive: true });
  const files = new Set(job.files);
  const issues = (await ctx.local.searchIssues(ctx.env.SONAR_LOCAL_PROJECT_KEY, { rules: [job.rule] })).filter((i) => files.has(i.file));
  const vortex = vortexSettingsFromEnv(ctx.io.env);
  const solve = await (ctx.io.solve ?? solveBatch)({
    job,
    issues,
    repo: ctx.env.TARGET_APP_PATH,
    runId: ctx.runId,
    outDir,
    ...(vortex === undefined ? {} : { vortex }),
    env: ctx.io.env,
    firewall: ctx.firewall,
    ledger: ctx.ledger,
    keepWorktree: true,
  });
  try {
    spend.charge(job.rule, solve.costUsd ?? 0);
    let verification: Verification | null = null;
    if (solve.verdict === "fixed") {
      const patch = await readFile(join(outDir, "diff.patch"), "utf8");
      verification = await (ctx.io.verify ?? realVerify(ctx))(job, solve, patch, ctx.config);
      if (verification.accepted) await saveChanges(ctx, job, solve);
      else await ctx.ledger.log("refusal", ctx.runId, { batch: job.batchId, rule: job.rule, reason: verification.reason ?? "" });
    }
    const receipt = buildReceipt({ solve, verification, omegaRunId: ctx.runId, ...(ctx.io.now === undefined ? {} : { now: ctx.io.now }) });
    await writeReceipt(ctx.nightDir, receipt);
    return receipt;
  } finally {
    await (ctx.io.cleanup ?? ((repo, s) => removeWorktree(repo, s.worktree)))(ctx.env.TARGET_APP_PATH, solve);
  }
}

async function prStep(ctx: Context): Promise<OpenPrResult[]> {
  const results: OpenPrResult[] = [];
  for (const receipt of await readReceipts(ctx.nightDir)) {
    if (receipt.verdict !== "accepted") continue;
    const changes = await readChanges(ctx.nightDir, receipt.batch);
    // Every rule is on probation until the trust ladder moves it.
    const result = await openBatchPr({
      client: ctx.github,
      receipt,
      ruleName: changes.ruleName,
      notes: changes.notes,
      files: changes.files,
      baseSha: changes.baseSha,
      baseBranch: BASE_BRANCH,
      trust: "probation",
      firewall: ctx.firewall,
      ledger: ctx.ledger,
    });
    if (receipt.prUrl !== result.pr.url) await writeReceipt(ctx.nightDir, { ...receipt, prUrl: result.pr.url });
    ctx.io.out(`${receipt.batch}: PR ${result.status === "created" ? "opened" : "already open, none made"} ${result.pr.url}`);
    results.push(result);
  }
  return results;
}

async function solveAll(ctx: Context, planPath: string, count: number): Promise<void> {
  const file = planPath.endsWith(".json") ? planPath : join(planPath, PLAN_FILE);
  const jobs = jobsFromPlan(planSchema.parse(JSON.parse(await readFile(file, "utf8"))));
  const queue = BatchQueue.open(ctx.nightDir);
  const spend = new SpendGuard(ctx.config.budget);
  try {
    queue.enqueue(jobs);
    for (let done = 0; done < count; done += 1) {
      const lease = queue.lease(ctx.runId);
      if (lease === undefined) break;
      const { job } = lease;
      ctx.io.out(`${job.batchId}: solving ${job.rule} in ${plural(job.files.length, "file")}`);
      try {
        const receipt = await runBatch(ctx, job, spend);
        queue.complete(lease.leaseId, { verdict: receipt.verdict, reason: receipt.reason ?? "" });
        const why = receipt.reason === null ? "" : `, ${receipt.reason}`;
        ctx.io.out(`${job.batchId}: ${receipt.verdict}${why}`);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (error instanceof BudgetExceededError) {
          queue.fail(lease.leaseId, message, false);
          await ctx.ledger.log("budget.limit", ctx.runId, { batch: job.batchId, reason: message });
          ctx.io.out(`${job.batchId}: stopped, ${message}`);
          break;
        }
        queue.fail(lease.leaseId, message, error instanceof SolverError || error instanceof VerifierError);
        ctx.io.out(`${job.batchId}: error, ${message}`);
      }
    }
  } finally {
    queue.close();
  }
}

export async function main(argv: readonly string[], io: NightIo): Promise<number> {
  const missing = REQUIRED.filter((key) => (io.env[key] ?? "").trim() === "");
  if (missing.length > 0) {
    io.out(`Missing settings in .env: ${missing.join(", ")}`);
    return 1;
  }
  const env = Object.fromEntries(REQUIRED.map((key) => [key, (io.env[key] ?? "").trim()])) as Env;
  const nightDir = flag(argv, "--night");
  const planPath = flag(argv, "--plan");
  const prsOnly = argv.includes("--prs-only");
  if (nightDir === undefined || (!prsOnly && planPath === undefined)) {
    io.out("Usage: npm run night -- --night <night folder> (--plan <plan> [--batches 3] | --prs-only)");
    return 1;
  }
  const count = Number(flag(argv, "--batches") ?? 3);
  const stamp = (io.now?.() ?? new Date()).toISOString().replace(/[:.]/g, "-");
  const config = await loadConfig();
  await mkdir(nightDir, { recursive: true });
  const ctx: Context = {
    io,
    env,
    config,
    nightDir,
    runId: `night-${stamp}`,
    ledger: new Ledger(join(nightDir, LEDGER_FILE)),
    firewall: new ToolFirewall(config.toolFirewall),
    local: io.local ?? new WebApiSource({ name: "local SonarQube", baseUrl: env.SONAR_LOCAL_URL, token: env.SONAR_LOCAL_TOKEN }),
    github: io.github ?? new GitHubClient({ token: env.GITHUB_TOKEN, repo: env.TARGET_REPO }),
  };
  await ctx.ledger.log(prsOnly ? "run.resumed" : "run.started", ctx.runId, { step: prsOnly ? "prs" : "all" });
  try {
    if (!prsOnly && planPath !== undefined) await solveAll(ctx, planPath, count);
    const prs = await prStep(ctx);
    const receipts = await readReceipts(nightDir);
    const accepted = receipts.filter((r) => r.verdict === "accepted").length;
    io.out(`${plural(receipts.length, "receipt")}, ${accepted} accepted, ${plural(prs.filter((p) => p.status === "created").length, "PR")} opened`);
    await ctx.ledger.log("run.completed", ctx.runId, { receipts: receipts.length, accepted });
    return 0;
  } catch (error) {
    await ctx.ledger.log("run.failed", ctx.runId, { reason: error instanceof Error ? error.message : String(error) });
    throw error;
  } finally {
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
