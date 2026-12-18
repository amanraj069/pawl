// Two step dry run for the Stage 1 check: kill mid run, restart, finish without
// repeating the first step. Writes only to a temp folder, never to runs/.
import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { appendFile, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { FileDurableRunStore } from "@future-agi/omega-core";
import { loadConfig } from "../src/config.ts";
import { Ledger, LEDGER_FILE, verifyLedgerFile } from "../src/ledger.ts";
import { initTracing } from "../src/tracing.ts";
import { RUN_STORE_FILE, runDurableWorkflow, type WorkflowStep } from "../src/workflow.ts";

export const WORKFLOW_ID = "dry-run";
const NIGHT_FOLDER = "dry-run";
const FIRST_STEP_LOG = "first-step-runs.log";
const SECOND_STEP_MARKER = "second-step-started";

export function dryRunSteps(nightDir: string, holdMs: number): WorkflowStep[] {
  return [
    {
      name: "first",
      run: async () => {
        await appendFile(join(nightDir, FIRST_STEP_LOG), `${new Date().toISOString()}\n`);
        return { wrote: FIRST_STEP_LOG };
      },
    },
    {
      name: "second",
      run: async () => {
        await writeFile(join(nightDir, SECOND_STEP_MARKER), new Date().toISOString());
        await sleep(holdMs);
        return { heldMs: holdMs };
      },
    },
  ];
}

/** The crew side of the dry run, run in a child process so it can be killed. */
export async function runChild(nightDir: string, holdMs: number, configPath = "pawl.config.yaml"): Promise<void> {
  const config = await loadConfig(configPath);
  const tracing = await initTracing({ projectName: "pawl-dry-run" });
  const ledger = new Ledger(join(nightDir, LEDGER_FILE));
  try {
    await runDurableWorkflow({ workflowId: WORKFLOW_ID, runDir: nightDir, steps: dryRunSteps(nightDir, holdMs), config, ledger, tracing });
  } finally {
    await tracing.shutdown();
  }
}

interface Child {
  readonly exit: Promise<number | null>;
  kill(): void;
}

function startChild(nightDir: string, holdMs: number): Child {
  const child = spawn(
    process.execPath,
    ["--disable-warning=ExperimentalWarning", fileURLToPath(import.meta.url), "--child", nightDir, String(holdMs)],
    { stdio: ["ignore", "inherit", "inherit"] },
  );
  const exit = new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code) => { resolve(code); });
  });
  return { exit, kill: () => child.kill("SIGKILL") };
}

async function waitForFile(path: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      await readFile(path);
      return;
    } catch {
      await sleep(50);
    }
  }
  throw new Error(`Timed out waiting for ${path}`);
}

export interface DryRunCheck {
  readonly name: string;
  readonly pass: boolean;
  readonly detail: string;
}

export interface DryRunReport {
  readonly runsDir: string;
  readonly checks: readonly DryRunCheck[];
  readonly pass: boolean;
}

/** Runs the whole kill and restart check and returns a pass table. */
export async function runDryRun(options: { holdMs?: number; runsDir?: string } = {}): Promise<DryRunReport> {
  const holdMs = options.holdMs ?? 3000;
  const runsDir = options.runsDir ?? (await mkdtemp(join(tmpdir(), "pawl-dry-run-")));
  const nightDir = join(runsDir, NIGHT_FOLDER);
  await mkdir(nightDir, { recursive: true });

  const first = startChild(nightDir, holdMs);
  await waitForFile(join(nightDir, SECOND_STEP_MARKER), 30_000);
  first.kill();
  const killedCode = await first.exit;

  const second = startChild(nightDir, holdMs);
  const exitCode = await second.exit;

  const firstRuns = (await readFile(join(nightDir, FIRST_STEP_LOG), "utf8")).trim().split("\n").length;
  const run = (await new FileDurableRunStore(join(nightDir, RUN_STORE_FILE)).list()).find((r) => r.metadata?.["workflowId"] === WORKFLOW_ID);
  const summary = await verifyLedgerFile(join(nightDir, LEDGER_FILE));
  const resumes = summary.runs[0]?.resumes ?? 0;

  const checks: DryRunCheck[] = [
    { name: "Killed mid run", pass: killedCode === null, detail: `first process ended by SIGKILL during step two` },
    { name: "Restart finished", pass: exitCode === 0 && run?.status === "succeeded", detail: `exit code ${exitCode}, run ${run?.status ?? "missing"}` },
    { name: "First step not repeated", pass: firstRuns === 1, detail: `first step ran ${firstRuns} time(s)` },
    { name: "Resume logged", pass: resumes === 1, detail: `${resumes} run.resumed entries` },
    { name: "Chain verified", pass: summary.chain.ok, detail: `${summary.chain.length} ledger entries` },
  ];
  return { runsDir, checks, pass: checks.every((c) => c.pass) };
}

export function formatReport(report: DryRunReport): string {
  const width = Math.max(...report.checks.map((c) => c.name.length));
  const rows = report.checks.map((c) => `  ${c.name.padEnd(width)}  ${c.pass ? "pass" : "FAIL"}  ${c.detail}`);
  return [
    "Dry run, two steps, killed mid run and restarted",
    ...rows,
    report.pass ? "Dry run passed." : "Dry run failed.",
    `Ledger written to ${report.runsDir}. Check it with: npm run verify-log -- --runs-dir ${report.runsDir}`,
  ].join("\n");
}

function isEntryPoint(): boolean {
  const entry = process.argv[1];
  return entry !== undefined && realpathSync(entry) === fileURLToPath(import.meta.url);
}

if (isEntryPoint()) {
  const args = process.argv.slice(2);
  if (args[0] === "--child" && args[1] !== undefined) {
    await runChild(args[1], Number(args[2] ?? "3000"));
  } else {
    const report = await runDryRun();
    console.log(formatReport(report));
    process.exitCode = report.pass ? 0 : 1;
  }
}
