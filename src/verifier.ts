// Every check from the plan, run as one Omega verified task tree. A batch counts only when every check passes.
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { access, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { connect } from "node:net";
import { availableParallelism, tmpdir } from "node:os";
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { runVerifiedTaskTree, type CertifyResult, type JsonObject, type TaskNode } from "@future-agi/omega-core";
import { checkGaming, formatViolation } from "./antiGaming.ts";
import type { PawlConfig } from "./config.ts";
import type { Ledger } from "./ledger.ts";
import { isAllowedPath, plural } from "./planner.ts";
import type { BatchJob } from "./queue.ts";
import { pollAnalysis, SonarApiError, startAnalysis, type AnalysisTask, type PollOptions, type SonarIssue, type SonarSource } from "./sonar/client.ts";
import { ToolDeniedError, type ToolFirewall } from "./workflow.ts";
import { writeFileAtomic } from "./atomicFile.ts";

const execFileAsync = promisify(execFile);

export const CHECKS = ["anti-gaming", "scope", "build", "tests", "sonarqube"] as const;
export type CheckName = (typeof CHECKS)[number];
export type CheckStatus = "passed" | "failed" | "skipped";

export interface CheckResult {
  readonly name: CheckName;
  readonly status: CheckStatus;
  readonly evidence: string;
}

export class VerifierError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "VerifierError";
  }
}

// What the checks need from the outside world. Tests pass fakes, the night run uses defaultPorts.

export interface CommandOutcome {
  readonly ok: boolean;
  readonly output: string;
}

/** Flaky means it failed, then passed on a retry. A real break fails every attempt. */
export type TestOutcome = "passed" | "flaky" | "failed" | "skipped";

/** Test id to its outcome. */
export type SpecResults = ReadonlyMap<string, TestOutcome>;

/** Retries for a failing test, so a slow first page compile is not taken for a broken fix. */
export const PLAYWRIGHT_RETRIES = 2;

/** Time one try of a test may take: Playwright's default 30 s test timeout plus the page setup. */
const TRY_SECONDS = 40;

/**
 * Time one Playwright run may take, never under 15 minutes. Every try of every test may run out its
 * timeout, as tests that already fail on main do, spread over the workers that run spec files side by side.
 */
export function playwrightTimeoutMs(tests: number, retries: number, parallel: number): number {
  const seconds = (tests * (retries + 1) * TRY_SECONDS) / Math.max(1, parallel);
  return Math.max(15, Math.ceil(seconds / 60)) * 60_000;
}

/** Playwright's own default: one worker for every two CPU cores. */
const playwrightWorkers = (): number => Math.max(1, Math.floor(availableParallelism() / 2));

const ran = (outcome: TestOutcome | undefined): boolean => outcome === "passed" || outcome === "flaky";

export interface ScanResult {
  readonly taskId: string;
  readonly analysisId: string | null;
  readonly issues: readonly SonarIssue[];
}

export interface VerifierPorts {
  typecheck(dir: string): Promise<CommandOutcome>;
  lint(dir: string, files: readonly string[]): Promise<CommandOutcome>;
  specFiles(dir: string): Promise<string[]>;
  listTests(dir: string): Promise<number>;
  /** Runs these spec files, each failing test tried again up to retries times (PLAYWRIGHT_RETRIES unless given). */
  runSpecs(dir: string, specs: readonly string[], retries?: number): Promise<SpecResults>;
  scan(dir: string, files: readonly string[], label: "before" | "after"): Promise<ScanResult>;
}

// Picking the specs for a change

const GENERIC_SEGMENTS = new Set(["src", "app", "dashboard", "components", "component", "lib", "page", "layout", "index", "utils", "hooks", "api"]);

function segments(file: string): string[] {
  return file
    .replace(/\.[cm]?[jt]sx?$/, "")
    .split(/[/[\]()]+/)
    .flatMap((part) => part.split(/(?=[A-Z])|[-_.]/))
    .map((part) => part.toLowerCase())
    .filter((part) => part.length > 2 && !GENERIC_SEGMENTS.has(part));
}

/** Specs whose name shares a route segment with a changed file. Every spec when none match. */
export function specsFor(changed: readonly string[], specs: readonly string[]): string[] {
  const words = new Set(changed.flatMap(segments));
  const matched = specs.filter((spec) => {
    const name = spec.split("/").pop() ?? spec;
    return name
      .replace(/\.spec\.[cm]?[jt]sx?$/, "")
      .split(/[-_.]/)
      .some((part) => words.has(part.toLowerCase()));
  });
  return matched.length > 0 ? matched : [...specs];
}

// Comparing two analyses

export interface IssueDelta {
  readonly ruleBefore: number;
  readonly ruleAfter: number;
  /** "rule in file: before to after" for every rule and file that got worse. */
  readonly newIssues: readonly string[];
}

function countBy(issues: readonly SonarIssue[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const issue of issues) {
    const key = `${issue.rule} in ${issue.file}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

/** Counts by rule and file, because line numbers move when code changes. */
export function compareIssues(rule: string, before: readonly SonarIssue[], after: readonly SonarIssue[]): IssueDelta {
  const was = countBy(before);
  const newIssues = [...countBy(after)]
    .filter(([key, count]) => count > (was.get(key) ?? 0))
    .map(([key, count]) => `${key}: ${was.get(key) ?? 0} to ${count}`);
  return {
    ruleBefore: before.filter((i) => i.rule === rule).length,
    ruleAfter: after.filter((i) => i.rule === rule).length,
    newIssues,
  };
}

// The checks

export interface VerifyInput {
  readonly job: BatchJob;
  readonly patch: string;
  readonly changedFiles: readonly string[];
  readonly addedLines: number;
  readonly removedLines: number;
  /** A checkout of the base commit, for before numbers. */
  readonly baseDir: string;
  /** The worktree with Tirion's change. */
  readonly fixDir: string;
  readonly config: Pick<PawlConfig, "allowedPaths" | "deniedPaths" | "maxLinesPerPr">;
  readonly ports: VerifierPorts;
  readonly runId?: string;
  /** Fresh analyses go through the tool firewall as scan.local. */
  readonly firewall?: ToolFirewall;
  readonly ledger?: Ledger;
  /** Where finished checks are saved, so a restart after a crash does not run them again. */
  readonly checkpointFile?: string;
}

export interface Verification {
  readonly accepted: boolean;
  readonly reason: string | null;
  readonly checks: readonly CheckResult[];
  readonly treeVerified: boolean;
  readonly treeRunId: string | null;
  readonly sonar: { readonly before: ScanResult; readonly after: ScanResult; readonly delta: IssueDelta } | null;
  readonly tests: { readonly specsRun: number; readonly testsRun: number; readonly passed: number } | null;
}

interface CheckState {
  sonar: Verification["sonar"];
  tests: Verification["tests"];
}

const pass = (name: CheckName, evidence: string): CheckResult => ({ name, status: "passed", evidence });
const fail = (name: CheckName, evidence: string): CheckResult => ({ name, status: "failed", evidence });

async function antiGamingCheck(input: VerifyInput): Promise<CheckResult> {
  const [before, after] = [await input.ports.listTests(input.baseDir), await input.ports.listTests(input.fixDir)];
  const report = checkGaming({ patch: input.patch, testCount: { before, after } });
  if (!report.passed) return fail("anti-gaming", report.violations.map(formatViolation).join(", "));
  return pass("anti-gaming", `no suppressions, no any types, no test changes, ${after} Playwright tests before and after`);
}

/** The first few items, then how many more, so a receipt stays readable. */
export function listSome(items: readonly string[], max = 5): string {
  const shown = items.slice(0, max).join(", ");
  return items.length > max ? `${shown} and ${items.length - max} more` : shown;
}

function scopeCheck(input: VerifyInput): CheckResult {
  const listed = new Set(input.job.files);
  const outside = input.changedFiles.filter((f) => !listed.has(f));
  const denied = input.changedFiles.filter((f) => !isAllowedPath(f, input.config));
  const lines = input.addedLines + input.removedLines;
  const problems = [
    ...(outside.length > 0 ? [`changes files outside the batch: ${outside.join(", ")}`] : []),
    ...(denied.length > 0 ? [`changes files outside the allowed paths: ${denied.join(", ")}`] : []),
    ...(lines > input.config.maxLinesPerPr ? [`changes ${lines} lines, over the cap of ${input.config.maxLinesPerPr}`] : []),
    ...(input.changedFiles.length === 0 ? ["changes no file"] : []),
  ];
  if (problems.length > 0) return fail("scope", problems.join(", "));
  return pass("scope", `${plural(input.changedFiles.length, "file")} from the batch, ${lines} of ${input.config.maxLinesPerPr} lines`);
}

async function buildCheck(input: VerifyInput): Promise<CheckResult> {
  const files = input.changedFiles;
  const [baseTypes, fixTypes] = [await input.ports.typecheck(input.baseDir), await input.ports.typecheck(input.fixDir)];
  const [baseLint, fixLint] = [await input.ports.lint(input.baseDir, files), await input.ports.lint(input.fixDir, files)];
  const problems: string[] = [];
  if (baseTypes.ok && !fixTypes.ok) problems.push(`typecheck fails after the fix: ${fixTypes.output.trim().slice(0, 400)}`);
  if (baseLint.ok && !fixLint.ok) problems.push(`lint fails after the fix: ${fixLint.output.trim().slice(0, 400)}`);
  if (problems.length > 0) return fail("build", problems.join(", "));
  const note = !baseTypes.ok || !baseLint.ok ? ", the base already failed one of them" : "";
  return pass("build", `typecheck and lint on ${plural(files.length, "file")} pass${note}`);
}

async function testsCheck(input: VerifyInput, state: CheckState): Promise<CheckResult> {
  const specs = specsFor(input.changedFiles, await input.ports.specFiles(input.fixDir));
  const before = await input.ports.runSpecs(input.baseDir, specs);
  const after = await input.ports.runSpecs(input.fixDir, specs);
  const outcomes = [...after.values()];
  const passed = outcomes.filter(ran).length;
  state.tests = { specsRun: specs.length, testsRun: after.size, passed };
  const broken = [...before].filter(([id, outcome]) => ran(outcome) && !ran(after.get(id))).map(([id]) => id);
  if (after.size === 0) return fail("tests", `no Playwright test ran for ${specs.join(", ")}`);
  if (broken.length > 0) return fail("tests", `${plural(broken.length, "test")} passed before the fix and fail after it: ${listSome(broken)}`);
  const already = [...before.values()].filter((outcome) => outcome === "failed").length;
  const flaky = [...after].filter(([, outcome]) => outcome === "flaky").map(([id]) => id);
  const notes = [
    ...(already > 0 ? [`${already} already failed on the base`] : []),
    ...(flaky.length > 0 ? [`${plural(flaky.length, "test")} passed only on a retry: ${listSome(flaky)}`] : []),
  ];
  return pass("tests", [`${passed} of ${after.size} tests in ${plural(specs.length, "spec")} pass`, ...notes].join(", "));
}

async function sonarCheck(input: VerifyInput, state: CheckState): Promise<CheckResult> {
  const files = input.changedFiles;
  if (input.firewall !== undefined) {
    const decision = input.firewall.check("scan.local", { batch: input.job.batchId, rule: input.job.rule });
    await input.ledger?.recordDecision(decision);
    if (decision.decision !== "allow") throw new ToolDeniedError(decision);
  }
  const before = await input.ports.scan(input.baseDir, files, "before");
  const after = await input.ports.scan(input.fixDir, files, "after");
  const delta = compareIssues(input.job.rule, before.issues, after.issues);
  state.sonar = { before, after, delta };
  const problems = [
    ...(delta.ruleAfter > 0 ? [`${input.job.rule} still has ${plural(delta.ruleAfter, "violation")}`] : []),
    ...(delta.newIssues.length > 0 ? [`new issues: ${delta.newIssues.join(", ")}`] : []),
  ];
  if (problems.length > 0) return fail("sonarqube", problems.join(", "));
  return pass("sonarqube", `${input.job.rule} went from ${delta.ruleBefore} to 0 in a fresh analysis, with no new issues`);
}

function runCheck(name: CheckName, input: VerifyInput, state: CheckState): Promise<CheckResult> {
  switch (name) {
    case "anti-gaming":
      return antiGamingCheck(input);
    case "scope":
      return Promise.resolve(scopeCheck(input));
    case "build":
      return buildCheck(input);
    case "tests":
      return testsCheck(input, state);
    case "sonarqube":
      return sonarCheck(input, state);
  }
}

function isCheckName(goal: string): goal is CheckName {
  return (CHECKS as readonly string[]).includes(goal);
}

function certifyRoot(node: TaskNode): CertifyResult {
  // Before it splits, the root has nothing to check yet, so it goes down to one node per check.
  if (!Array.isArray(node.output)) return { verdict: "insufficient", evidence: "split into one node per check", certificateKind: "none" };
  const children = node.output as unknown as { goal: string; output: CheckResult }[];
  const allPassed = children.length === CHECKS.length && children.every((c) => c.output.status === "passed");
  return { verdict: allPassed ? "pass" : "fail", evidence: `${children.length} checks composed`, certificateKind: "execute" };
}

/** Runs every check once, in order. After a failure the rest are skipped, never passed. */
interface SavedChecks {
  readonly results: Partial<Record<CheckName, CheckResult>>;
  readonly state: CheckState;
}

async function loadChecks(file: string | undefined): Promise<SavedChecks | null> {
  if (file === undefined) return null;
  try {
    return JSON.parse(await readFile(file, "utf8")) as SavedChecks;
  } catch {
    return null;
  }
}

export async function verifyBatch(input: VerifyInput): Promise<Verification> {
  const results = new Map<CheckName, CheckResult>();
  // Checks that passed before a crash are not run again. Their results come from the checkpoint file.
  const saved = await loadChecks(input.checkpointFile);
  const state: CheckState = saved?.state ?? { sonar: null, tests: null };
  const save = async (): Promise<void> => {
    if (input.checkpointFile === undefined) return;
    await writeFileAtomic(input.checkpointFile, `${JSON.stringify({ results: Object.fromEntries(results), state })}\n`);
  };
  let failedCheck: CheckName | null = null;

  const tree = await runVerifiedTaskTree(`Accept batch ${input.job.batchId} for ${input.job.rule}`, {
    solve: async (node) => {
      if (!isCheckName(node.goal)) return { output: { batch: input.job.batchId } };
      const earlier = saved?.results[node.goal];
      let result: CheckResult;
      if (failedCheck !== null) result = { name: node.goal, status: "skipped", evidence: `not run because ${failedCheck} failed` };
      else if (earlier?.status === "passed") result = earlier;
      else result = await runCheck(node.goal, input, state);
      if (result.status === "failed") failedCheck = node.goal;
      results.set(node.goal, result);
      await save();
      return { output: result as unknown as JsonObject, claim: result.evidence };
    },
    certify: (node) => {
      if (!isCheckName(node.goal)) return Promise.resolve(certifyRoot(node));
      const result = results.get(node.goal);
      const verdict = result?.status === "passed" ? "pass" : "fail";
      return Promise.resolve({ verdict, evidence: result?.evidence ?? "no result", certificateKind: "execute" });
    },
    decompose: (node) => Promise.resolve({ subgoals: node.depth === 0 ? CHECKS.map((goal) => ({ goal })) : [] }),
    maxDepth: 1,
    maxAttemptsPerNode: 1,
    deadRouteThreshold: 1,
    concurrency: 1,
    ...(input.runId === undefined ? {} : { runId: input.runId }),
  });

  const checks = CHECKS.map((name) => results.get(name) ?? { name, status: "skipped" as const, evidence: "not run" });
  const firstFailure = checks.find((c) => c.status === "failed");
  const accepted = tree.verified && checks.every((c) => c.status === "passed");
  let reason: string | null = null;
  if (firstFailure !== undefined) reason = `${firstFailure.name}: ${firstFailure.evidence}`;
  else if (!accepted) reason = tree.reason ?? "the verified task tree did not verify";
  return {
    accepted,
    reason,
    checks,
    treeVerified: tree.verified,
    treeRunId: tree.runId ?? null,
    sonar: state.sonar,
    tests: state.tests,
  };
}

// A checkout of the base commit

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function git(cwd: string, args: readonly string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", ["-c", "core.hooksPath=/dev/null", ...args], { cwd, maxBuffer: 64 * 1024 * 1024 });
  return stdout;
}

/** Runs fn with a detached checkout of baseSha next to the worktrees, then removes it. */
export async function withBaseCheckout<T>(repo: string, baseSha: string, dir: string, fn: (dir: string) => Promise<T>): Promise<T> {
  // A crew stopped mid check leaves its base checkout behind. Clear it so the restart can check out again.
  if (await pathExists(dir)) {
    await git(repo, ["worktree", "remove", "--force", dir]).catch(() => rm(dir, { recursive: true, force: true }));
    await git(repo, ["worktree", "prune"]);
  }
  await git(repo, ["worktree", "add", "--quiet", "--detach", dir, baseSha]);
  try {
    try {
      await access(join(repo, "node_modules"));
      await symlink(join(repo, "node_modules"), join(dir, "node_modules"), "dir");
    } catch {
      // No node_modules to link.
    }
    return await fn(dir);
  } finally {
    await git(repo, ["worktree", "remove", "--force", dir]);
  }
}

// The real ports, for a Next.js target with Playwright and a local SonarQube

// The npx next to the Node that runs Pawl, by full path, so no other npx on PATH is picked up.
const NPX = join(dirname(process.execPath), "npx");

const TARGET_ENV_KEYS = ["HOME", "USER", "LOGNAME", "LANG", "PATH", "TMPDIR", "PW_CHROME"] as const;

/** The target app's own code runs here, so it gets no token from Pawl's environment. */
export function targetEnv(base: NodeJS.ProcessEnv): Record<string, string> {
  const env: Record<string, string> = { NEXT_TELEMETRY_DISABLED: "1", CI: "1" };
  for (const key of TARGET_ENV_KEYS) {
    const value = base[key];
    if (value !== undefined && value !== "") env[key] = value;
  }
  return env;
}

async function run(command: string, args: readonly string[], cwd: string, env: Record<string, string>, timeoutMs = 600_000): Promise<CommandOutcome> {
  try {
    const { stdout, stderr } = await execFileAsync(command, args, { cwd, env, timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 });
    return { ok: true, output: `${stdout}${stderr}` };
  } catch (error) {
    const e = error as { stdout?: string; stderr?: string; message: string };
    return { ok: false, output: `${e.stdout ?? ""}${e.stderr ?? ""}` || e.message };
  }
}

export function portOpen(port: number, host = "127.0.0.1"): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ port, host });
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => {
      resolve(false);
    });
  });
}

interface PlaywrightSpec {
  readonly title: string;
  readonly ok: boolean;
  readonly file: string;
  readonly tests?: readonly { readonly status?: string }[];
}

function outcomeOf(spec: PlaywrightSpec): TestOutcome {
  const statuses = (spec.tests ?? []).map((t) => t.status);
  if (!spec.ok) return "failed";
  if (statuses.includes("flaky")) return "flaky";
  if (statuses.length > 0 && statuses.every((status) => status === "skipped")) return "skipped";
  return "passed";
}
interface PlaywrightSuite {
  readonly title: string;
  readonly specs?: readonly PlaywrightSpec[];
  readonly suites?: readonly PlaywrightSuite[];
}

export interface ReportDirs {
  /** The folder Playwright reports file paths against, the wrapper config's folder. */
  readonly rootDir: string;
  /** The checkout's test folder. Ids are relative to it, so the base and the fix name a test the same way. */
  readonly testDir: string;
}

/** Test id to outcome, from Playwright's JSON report. Pass real paths, with symlinks resolved. */
export function parsePlaywrightReport(text: string, dirs?: ReportDirs): Map<string, TestOutcome> {
  const report = JSON.parse(text) as { suites?: readonly PlaywrightSuite[] };
  const out = new Map<string, TestOutcome>();
  const name = (file: string): string => {
    if (dirs === undefined) return file;
    const inside = relative(dirs.testDir, resolve(dirs.rootDir, file));
    return inside.startsWith("..") || isAbsolute(inside) ? file : inside.split(sep).join("/");
  };
  const walk = (suite: PlaywrightSuite, path: readonly string[]): void => {
    for (const spec of suite.specs ?? []) out.set([name(spec.file), ...path, spec.title].join(" › "), outcomeOf(spec));
    for (const child of suite.suites ?? []) walk(child, [...path, child.title]);
  };
  // The top suite of each file is titled with the file name, so it is not repeated in the id.
  for (const file of report.suites ?? []) walk(file, []);
  return out;
}

export interface DefaultPortsOptions {
  readonly env: NodeJS.ProcessEnv;
  readonly sonar: { readonly source: SonarSource; readonly hostUrl: string; readonly token: string; readonly project: string };
  /** Where task ids are saved, so a restart polls the same analysis instead of starting another. */
  readonly stateDir: string;
  readonly devPort?: number;
  /** Told why a saved analysis was started again, for the ledger. */
  readonly onScanRestart?: (reason: string) => Promise<void>;
}

export interface ResumableScanOptions {
  readonly source: SonarSource;
  /** Where task ids are saved, so a restart polls the same analysis instead of starting another. */
  readonly stateDir: string;
  /** Starts one analysis and returns its compute task id. */
  readonly start: (dir: string, files: readonly string[]) => Promise<string>;
  readonly poll?: PollOptions;
  readonly onRestart?: (reason: string) => Promise<void>;
  /** The SonarQube project the fresh analyses land in. */
  readonly sonarProject: string;
}

/** What is saved for one analysis. starts counts every analysis begun for it. */
export interface SavedAnalysis {
  readonly taskId: string;
  readonly fingerprint: string;
  readonly starts: number;
}

async function savedAnalysis(file: string, fingerprint: string): Promise<SavedAnalysis | null> {
  try {
    const saved = JSON.parse(await readFile(file, "utf8")) as Partial<SavedAnalysis>;
    if (saved.fingerprint !== fingerprint || typeof saved.taskId !== "string") return null;
    return { taskId: saved.taskId, fingerprint, starts: saved.starts ?? 1 };
  } catch {
    return null;
  }
}

/** A task the server no longer knows, for example one dropped from its history. */
function taskGone(error: unknown): error is SonarApiError {
  return error instanceof SonarApiError && /HTTP 404/.test(error.message);
}

/**
 * Scans with the compute task id saved before polling. After a crash the same task is polled.
 * Only when the server has dropped it does exactly one new analysis run, and the reason is logged.
 */
export function resumableScan(options: ResumableScanOptions): VerifierPorts["scan"] {
  return async (dir, files, label) => {
    await mkdir(options.stateDir, { recursive: true });
    const stateFile = join(options.stateDir, `analysis-${label}.json`);
    const fingerprint = createHash("sha256").update([dir, ...files].join("\n")).digest("hex").slice(0, 16);
    const saved = await savedAnalysis(stateFile, fingerprint);
    let starts = saved?.starts ?? 0;
    const start = async (): Promise<string> => {
      const id = await options.start(dir, files);
      starts += 1;
      await writeFileAtomic(stateFile, `${JSON.stringify({ taskId: id, fingerprint, starts } satisfies SavedAnalysis)}\n`);
      return id;
    };
    let taskId = saved?.taskId ?? (await start());
    let task: AnalysisTask;
    try {
      task = await pollAnalysis(options.source, taskId, options.poll);
    } catch (error) {
      if (saved === null || !taskGone(error)) throw error;
      await options.onRestart?.(`analysis ${taskId} was no longer on the server, so one new analysis ran`);
      taskId = await start();
      task = await pollAnalysis(options.source, taskId, options.poll);
    }
    if (task.status !== "SUCCESS") throw new VerifierError(`analysis ${taskId} ended ${task.status}: ${task.error ?? "no error given"}`);
    const wanted = new Set(files);
    const issues = (await options.source.searchIssues(options.sonarProject)).filter((i) => wanted.has(i.file));
    return { taskId, analysisId: task.analysisId, issues };
  };
}

async function waitForServer(port: number, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      await fetch(`http://localhost:${port}/`, { signal: AbortSignal.timeout(30_000) });
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
  throw new VerifierError(`the dev server did not answer on port ${port} within ${timeoutMs / 1000} s`);
}

async function stopServer(pid: number | undefined): Promise<void> {
  if (pid === undefined) return;
  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    return;
  }
  for (let i = 0; i < 50; i += 1) {
    try {
      process.kill(-pid, 0);
    } catch {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // Already gone.
  }
}

export function defaultPorts(options: DefaultPortsOptions): VerifierPorts {
  const env = targetEnv(options.env);
  const port = options.devPort ?? 3000;
  const npx = (args: readonly string[], cwd: string, timeoutMs?: number): Promise<CommandOutcome> => run(NPX, ["--no-install", ...args], cwd, env, timeoutMs);
  return {
    typecheck: (dir) => npx(["tsc", "--noEmit"], dir),
    lint: (dir, files) => npx(["next", "lint", ...files.flatMap((f) => ["--file", f])], dir),
    specFiles: async (dir) => (await readdir(join(dir, "e2e"))).filter((f) => /\.spec\.[cm]?[jt]sx?$/.test(f)).map((f) => `e2e/${f}`).sort((a, b) => a.localeCompare(b)),
    listTests: async (dir) => {
      const outcome = await npx(["playwright", "test", "--list"], dir);
      const total = /Total: (\d+) tests?/.exec(outcome.output)?.[1];
      if (total === undefined) throw new VerifierError(`could not count the Playwright tests: ${outcome.output.trim().slice(-300)}`);
      return Number(total);
    },
    runSpecs: async (dir, specs, retries = PLAYWRIGHT_RETRIES) => {
      if (await portOpen(port)) throw new VerifierError(`port ${port} is in use, so the dev server cannot start`);
      const work = await mkdtemp(join(tmpdir(), "pawl-playwright-"));
      const reportFile = join(work, "report.json");
      // The target's own config with Pawl's report and output folders. The test files stay as they are.
      await writeFile(
        join(work, "pawl.config.ts"),
        [
          `import base from ${JSON.stringify(join(dir, "playwright.config"))};`,
          `export default { ...base, testDir: ${JSON.stringify(join(dir, "e2e"))}, outputDir: ${JSON.stringify(join(work, "out"))},`,
          `  reporter: [["json", { outputFile: ${JSON.stringify(reportFile)} }]] };`,
        ].join("\n"),
      );
      const server = spawn(NPX, ["--no-install", "next", "dev", "-p", String(port)], { cwd: dir, env, detached: true, stdio: "ignore" });
      try {
        const config = join(work, "pawl.config.ts");
        const files = specs.map((s) => s.replace(/^e2e\//, ""));
        // The time limit follows the number of tests, so a spec full of tests that fail on main still finishes.
        const listed = await npx(["playwright", "test", "--list", "--config", config, ...files], dir);
        const tests = /Total: (\d+) tests?/.exec(listed.output)?.[1];
        if (tests === undefined) throw new VerifierError(`could not count the Playwright tests in ${plural(specs.length, "spec")}: ${listed.output.trim().slice(-300)}`);
        await waitForServer(port, 180_000);
        const limit = playwrightTimeoutMs(Number(tests), retries, Math.min(playwrightWorkers(), specs.length));
        const outcome = await npx(["playwright", "test", "--config", config, `--retries=${String(retries)}`, ...files], dir, limit);
        const dirs = { rootDir: await realpath(work), testDir: await realpath(join(dir, "e2e")) };
        const report = await readFile(reportFile, "utf8").catch(() => null);
        // No report means Playwright was stopped or never started. Say which, with its last words.
        if (report === null) {
          throw new VerifierError(`Playwright wrote no report for ${plural(Number(tests), "test")} in ${plural(specs.length, "spec")} within ${String(limit / 60_000)} minutes: ${outcome.output.trim().slice(-300) || "no output"}`);
        }
        return parsePlaywrightReport(report, dirs);
      } catch (error) {
        if (error instanceof VerifierError) throw error;
        throw new VerifierError(`Playwright did not produce a report: ${(error as Error).message}`);
      } finally {
        await stopServer(server.pid);
        await rm(work, { recursive: true, force: true });
      }
    },
    scan: resumableScan({
      source: options.sonar.source,
      sonarProject: options.sonar.project,
      stateDir: options.stateDir,
      start: async (dir, files) => {
        const workDir = await mkdtemp(join(tmpdir(), "pawl-scan-"));
        try {
          return await startAnalysis({ projectDir: dir, projectKey: options.sonar.project, hostUrl: options.sonar.hostUrl, token: options.sonar.token, workDir, inclusions: files });
        } finally {
          await rm(workDir, { recursive: true, force: true });
        }
      },
      ...(options.onScanRestart === undefined ? {} : { onRestart: options.onScanRestart }),
    }),
  };
}

/** PATH with the Node that runs Pawl first, so npx in the target uses the same Node. */
export function withNodeOnPath(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const nodeDir = dirname(process.execPath);
  return { ...env, PATH: [nodeDir, env.PATH ?? ""].filter(Boolean).join(delimiter) };
}
