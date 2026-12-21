// Runs one real batch from a plan through the queue and the solver, then prints the result.
import { realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { loadConfig } from "../src/config.ts";
import { Ledger, LEDGER_FILE } from "../src/ledger.ts";
import { PLAN_FILE, plural } from "../src/planner.ts";
import { BatchQueue, jobsFromPlan, type BatchJob } from "../src/queue.ts";
import { WebApiSource, type SonarSource } from "../src/sonar/client.ts";
import { SolverError, solveBatch, vortexSettingsFromEnv, type SolveOptions, type SolveOutcome } from "../src/solver.ts";
import { ToolFirewall } from "../src/workflow.ts";

export interface SolveOneIo {
  readonly out: (line: string) => void;
  readonly env: NodeJS.ProcessEnv;
  /** Tests pass fakes for the two outside systems. */
  readonly local?: SonarSource;
  readonly solve?: (options: SolveOptions) => Promise<SolveOutcome>;
  readonly now?: () => Date;
}

const REQUIRED = ["TARGET_APP_PATH", "SONAR_LOCAL_URL", "SONAR_LOCAL_TOKEN", "SONAR_LOCAL_PROJECT_KEY"] as const;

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

function flag(argv: readonly string[], name: string): string | undefined {
  const at = argv.indexOf(name);
  return at === -1 ? undefined : argv[at + 1];
}

async function readPlan(path: string): Promise<BatchJob[]> {
  const file = path.endsWith(".json") ? path : join(path, PLAN_FILE);
  return jobsFromPlan(planSchema.parse(JSON.parse(await readFile(file, "utf8"))));
}

function money(usd: number): string {
  return `$${usd.toFixed(2)}`;
}

function formatOutcome(outcome: SolveOutcome, outDir: string): string[] {
  const v = outcome.vortex;
  const count = (n: number | null): string => (n === null ? "not reported" : String(n));
  const reason = outcome.reason === null ? "" : `, ${outcome.reason}`;
  const outside = outcome.diff.outsideBatch.length > 0 ? `, outside the batch: ${outcome.diff.outsideBatch.join(", ")}` : "";
  const cost = outcome.costUsd === null ? "unknown" : money(outcome.costUsd);
  const covered = outcome.subscriptionCoveredUsd === null ? "" : `, covered by the plan ${money(outcome.subscriptionCoveredUsd)}`;
  return [
    `Verdict: ${outcome.verdict}${reason}`,
    `Tirion session ${outcome.tirionSessionId ?? "none"}, exit ${outcome.exitCode}, ${plural(outcome.attempts, "attempt")}, model ${outcome.model ?? "unknown"}`,
    `Diff: ${plural(outcome.diff.files.length, "file")}, +${outcome.diff.added} -${outcome.diff.removed}${outside}`,
    `Vortex ${v.phase}: ${plural(v.analyses, "analysis", "analyses")}, introduced ${count(v.introduced)}, solved by Vortex ${count(v.solvedByVortex)}, left ${count(v.remaining)}`,
    `Cost ${cost}${covered}`,
    `Files in ${outDir}`,
  ];
}

/** Solves one batch for real. The diff stays in the output folder and nothing is pushed. */
export async function main(argv: readonly string[], io: SolveOneIo): Promise<number> {
  const missing = REQUIRED.filter((key) => (io.env[key] ?? "").trim() === "");
  if (missing.length > 0) {
    io.out(`Missing settings in .env: ${missing.join(", ")}`);
    return 1;
  }
  const planPath = flag(argv, "--plan");
  if (planPath === undefined) {
    io.out("Usage: npm run solve-one -- --plan <night folder or plan.json> [--batch <id>] [--out <folder>] [--keep-worktree]");
    return 1;
  }
  const jobs = await readPlan(planPath);
  const batchId = flag(argv, "--batch");
  const job = batchId === undefined ? jobs[0] : jobs.find((j) => j.batchId === batchId);
  if (job === undefined) {
    io.out(batchId === undefined ? "The plan has no queued batches" : `Batch ${batchId} is not queued in the plan`);
    return 1;
  }

  const env = io.env;
  const stamp = (io.now?.() ?? new Date()).toISOString().replace(/[:.]/g, "-");
  const runId = `solve-one-${stamp}`;
  const outDir = flag(argv, "--out") ?? join(tmpdir(), "pawl-solve-one", runId);
  const vortex = vortexSettingsFromEnv(env);
  if (vortex === undefined) io.out("Vortex off, VORTEX_TOKEN is not set");

  const queue = BatchQueue.open(outDir);
  const local: SonarSource =
    io.local ??
    new WebApiSource({ name: "local SonarQube", baseUrl: env.SONAR_LOCAL_URL ?? "", token: env.SONAR_LOCAL_TOKEN ?? "" });
  try {
    queue.enqueue(jobs);
    const lease = queue.lease("solve-one", job.idempotencyKey);
    if (lease === undefined) {
      io.out(`Batch ${job.batchId} is not available in the queue`);
      return 1;
    }
    const files = new Set(job.files);
    const issues = (await local.searchIssues(env.SONAR_LOCAL_PROJECT_KEY ?? "", { rules: [job.rule] })).filter((i) => files.has(i.file));
    io.out(`Solving ${job.batchId}: ${job.rule}, ${plural(job.files.length, "file")}, ${plural(issues.length, "violation")}`);

    const config = await loadConfig();
    try {
      const outcome = await (io.solve ?? solveBatch)({
        job,
        issues,
        repo: (env.TARGET_APP_PATH ?? "").trim(),
        runId,
        outDir,
        ...(vortex === undefined ? {} : { vortex }),
        env,
        firewall: new ToolFirewall(config.toolFirewall),
        ledger: new Ledger(join(outDir, LEDGER_FILE)),
        keepWorktree: argv.includes("--keep-worktree"),
      });
      queue.complete(lease.leaseId, { verdict: outcome.verdict, reason: outcome.reason ?? "", session: outcome.tirionSessionId ?? "" });
      for (const line of formatOutcome(outcome, outDir)) io.out(line);
      return outcome.verdict === "fixed" ? 0 : 2;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      queue.fail(lease.leaseId, message, error instanceof SolverError);
      io.out(`Solver error: ${message}`);
      return 1;
    }
  } finally {
    queue.close();
    await local.close?.();
  }
}

function isEntryPoint(): boolean {
  const entry = process.argv[1];
  return entry !== undefined && realpathSync(entry) === fileURLToPath(import.meta.url);
}

if (isEntryPoint()) {
  process.exitCode = await main(process.argv.slice(2), { out: (line) => { console.log(line); }, env: process.env });
}
