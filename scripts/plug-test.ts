// The pull the plug test: kills the crew at named points, restarts it, and checks that nothing ran twice.
// Quick mode swaps Tirion, SonarQube and GitHub for labelled test doubles. Everything else is the real crew.
import { spawn, type ChildProcess } from "node:child_process";
import { randomInt, randomUUID } from "node:crypto";
import { appendFileSync, closeSync, existsSync, mkdirSync, readdirSync, openSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { writeFileAtomic } from "../src/atomicFile.ts";
import { LEDGER_FILE, verifyLedgerFile } from "../src/ledger.ts";
import { plural } from "../src/planner.ts";
import { GitHubClient, keyOf } from "../src/prs.ts";
import { BatchQueue, idempotencyKey } from "../src/queue.ts";
import { readReceipts } from "../src/receipts.ts";
import { stateDir } from "../src/scrub.ts";
import { PLUG_TEST_FILE, type PlugTestResult } from "../src/site.ts";
import { SonarApiError, type AnalysisTask, type SonarIssue, type SonarSource } from "../src/sonar/client.ts";
import type { SolveOptions, SolveOutcome } from "../src/solver.ts";
import { resumableScan, verifyBatch, type SavedAnalysis, type Verification } from "../src/verifier.ts";
import { main as nightMain, type NightIo } from "./run-night.ts";

export const KILL_POINTS = ["mid Tirion run", "between verify and PR", "analysis pending", "PR creation", "random"] as const;
export type KillPoint = (typeof KILL_POINTS)[number];

/** Every name a double uses says it is a double, so nothing it makes can pass for real work. */
export const DOUBLE_RULE = "typescript:S3358";
export const DOUBLE_RULE_NAME = "Plug test double rule";
export const DOUBLE_BATCHES = ["plug-test-double-01", "plug-test-double-02", "plug-test-double-03"] as const;
/** The batch each named point is aimed at, so one batch has finished before the kill. */
export const TARGET_BATCH = DOUBLE_BATCHES[1];
const LOCAL_PROJECT = "plug-test-double-local";
const VERIFY_PROJECT = "plug-test-double-verify";
const PENDING_POLLS = 4;
const POLL_MS = 100;
const TIRION_MS = 700;
const PR_RESPONSE_MS = 800;
/** Like the network: each write of commit data takes a moment, which is the gap between verify and PR. */
const GIT_WRITE_MS = 300;
const WATCH_MS = 20;
const RANDOM_MAX_MS = 9000;
const CHILD_TIMEOUT_MS = 120_000;

const filesOf = (batch: string): string[] => [`app/plug-test-double/${batch}.ts`];

// The round folder

export interface RoundPaths {
  readonly root: string;
  readonly runs: string;
  readonly ladder: string;
  readonly github: string;
  readonly sonar: string;
  readonly calls: string;
  readonly worktrees: string;
}

export function roundPaths(root: string): RoundPaths {
  return {
    root,
    runs: join(root, "runs"),
    ladder: join(root, "ladder.json"),
    github: join(root, "double-github.json"),
    sonar: join(root, "double-sonar.json"),
    calls: join(root, "double-calls.jsonl"),
    worktrees: join(root, "worktrees"),
  };
}

/** The one night folder a round makes. */
export function nightDirIn(runs: string): string | null {
  if (!existsSync(runs)) return null;
  const nights = readdirSync(runs).filter((n) => !n.startsWith("."));
  return nights.length === 1 && nights[0] !== undefined ? join(runs, nights[0]) : null;
}

function batchDir(nightDir: string, batch: string): string {
  return join(stateDir(nightDir), "batches", batch);
}

function readJson<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return fallback;
  }
}

function writeJson(file: string, data: unknown): void {
  // Renamed into place, so a kill never leaves half a file for the restart.
  const tmp = `${file}.${String(process.pid)}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(data)}\n`);
  renameSync(tmp, file);
}

/** What the doubles were asked to do, in order. The checks count these. */
export interface DoubleCall {
  readonly kind: "tirion" | "typecheck" | "lint" | "listTests" | "runSpecs" | "scan";
  readonly batch: string;
}

function logCall(paths: RoundPaths, call: DoubleCall): void {
  appendFileSync(paths.calls, `${JSON.stringify(call)}\n`);
}

export function readCalls(paths: RoundPaths): DoubleCall[] {
  if (!existsSync(paths.calls)) return [];
  return readFileSync(paths.calls, "utf8")
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => JSON.parse(l) as DoubleCall);
}

/** The batch a worktree or base checkout belongs to. */
export function batchOfDir(dir: string): string {
  return DOUBLE_BATCHES.find((b) => basename(dir).startsWith(`${b}-`)) ?? basename(dir);
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });

// Labelled test doubles

export function doublePlan(): object {
  return {
    rules: [
      {
        key: DOUBLE_RULE,
        name: DOUBLE_RULE_NAME,
        queuedBatches: DOUBLE_BATCHES.length,
        batches: DOUBLE_BATCHES.map((id) => ({ id, files: filesOf(id), violations: 1 })),
      },
    ],
  };
}

function doubleIssues(): SonarIssue[] {
  return DOUBLE_BATCHES.flatMap((b) => filesOf(b).map((file) => ({ key: `double-${b}`, rule: DOUBLE_RULE, file, line: 1, message: "test double violation", status: "OPEN" })));
}

interface SonarStore {
  next: number;
  tasks: Record<string, { readonly batch: string; readonly label: "before" | "after"; polls: number }>;
  lastDone: "before" | "after" | null;
}

/** A test double for SonarQube. Each analysis stays pending for a few polls, like a real one. */
export class DoubleSonar implements SonarSource {
  readonly name = "plug test double SonarQube";

  private readonly paths: RoundPaths;

  constructor(paths: RoundPaths) {
    this.paths = paths;
  }

  private load(): SonarStore {
    return readJson<SonarStore>(this.paths.sonar, { next: 1, tasks: {}, lastDone: null });
  }

  start(dir: string): string {
    const store = this.load();
    const id = `double-task-${String(store.next)}`;
    store.next += 1;
    store.tasks[id] = { batch: batchOfDir(dir), label: dir.endsWith("-base") ? "before" : "after", polls: 0 };
    writeJson(this.paths.sonar, store);
    logCall(this.paths, { kind: "scan", batch: batchOfDir(dir) });
    return id;
  }

  analysisTask(taskId: string): Promise<AnalysisTask> {
    const store = this.load();
    const task = store.tasks[taskId];
    if (task === undefined) return Promise.reject(new SonarApiError(this.name, "analysis task", "HTTP 404 no such task"));
    task.polls += 1;
    const done = task.polls >= PENDING_POLLS;
    if (done) store.lastDone = task.label;
    writeJson(this.paths.sonar, store);
    return Promise.resolve({ id: taskId, status: done ? "SUCCESS" : "PENDING", analysisId: done ? `double-analysis-${taskId}` : null, error: null });
  }

  searchIssues(project: string): Promise<SonarIssue[]> {
    if (project === LOCAL_PROJECT) return Promise.resolve(doubleIssues());
    return Promise.resolve(this.load().lastDone === "before" ? doubleIssues() : []);
  }

  getRule(): never {
    throw new Error("The plug test does not read rules");
  }

  qualityGate(): never {
    throw new Error("The plug test does not read quality gates");
  }

  measureHistory(): never {
    throw new Error("The plug test does not read measures");
  }
}

function doublePatch(files: readonly string[]): string {
  return files
    .map((f) => [`diff --git a/${f} b/${f}`, `--- a/${f}`, `+++ b/${f}`, "@@ -1 +1 @@", "-export const v = a ? b : c ? d : e;", "+export const v = pick(a, b, c, d, e);"].join("\n"))
    .join("\n");
}

/** A test double for Tirion. It takes a moment, like a real run, and marks itself running. */
export async function doubleTirion(paths: RoundPaths, options: SolveOptions): Promise<SolveOutcome> {
  const { job } = options;
  mkdirSync(options.outDir, { recursive: true });
  logCall(paths, { kind: "tirion", batch: job.batchId });
  writeFileSync(join(options.outDir, "double-tirion-running"), "");
  await sleep(TIRION_MS);
  const dir = join(paths.worktrees, `${job.batchId}-${randomUUID().slice(0, 8)}`);
  for (const file of job.files) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), "export const v = pick(a, b, c, d, e);\n");
  }
  writeFileSync(join(options.outDir, "diff.patch"), `${doublePatch(job.files)}\n`);
  return {
    verdict: "fixed",
    reason: null,
    rule: job.rule,
    batchId: job.batchId,
    idempotencyKey: job.idempotencyKey,
    runId: options.runId,
    tirionSessionId: `double-session-${job.batchId}`,
    exitCode: 0,
    attempts: 1,
    model: "plug test double",
    costUsd: 0.01,
    subscriptionCoveredUsd: 0.01,
    vortex: { phase: "unknown", analyses: 0, introduced: null, solvedByVortex: null, remaining: null, toolCalls: {} },
    diff: { files: [...job.files], added: job.files.length, removed: job.files.length, outsideBatch: [] },
    worktree: { dir, branch: `pawl/plug-test-double/${job.batchId}`, baseSha: "double-base-sha", kept: true },
    finalText: "Plug test double fix",
  };
}

/** The real verifier, with test doubles for the commands it runs and the real resumable scan. */
export function doubleVerify(paths: RoundPaths, sonar: DoubleSonar): NonNullable<NightIo["verify"]> {
  const ok = { ok: true, output: "" };
  const called = (kind: DoubleCall["kind"], dir: string): void => {
    logCall(paths, { kind, batch: batchOfDir(dir) });
  };
  return (job, solve, patch, config): Promise<Verification> => {
    const night = nightDirIn(paths.runs);
    if (night === null) return Promise.reject(new Error("The plug test round has no night folder"));
    const raw = batchDir(night, job.batchId);
    return verifyBatch({
      job,
      patch,
      changedFiles: solve.diff.files,
      addedLines: solve.diff.added,
      removedLines: solve.diff.removed,
      baseDir: `${solve.worktree.dir}-base`,
      fixDir: solve.worktree.dir,
      config,
      checkpointFile: join(raw, "checks.json"),
      ports: {
        typecheck: (dir) => { called("typecheck", dir); return Promise.resolve(ok); },
        lint: (dir) => { called("lint", dir); return Promise.resolve(ok); },
        specFiles: () => Promise.resolve(["e2e/plug-test-double.spec.ts"]),
        listTests: (dir) => { called("listTests", dir); return Promise.resolve(1); },
        runSpecs: (dir) => { called("runSpecs", dir); return Promise.resolve(new Map([["plug test double test", "passed" as const]])); },
        scan: resumableScan({ source: sonar, sonarProject: VERIFY_PROJECT, stateDir: raw, start: (dir) => Promise.resolve(sonar.start(dir)), poll: { intervalMs: POLL_MS } }),
      },
    });
  };
}

interface DoublePull {
  readonly number: number;
  readonly body: string;
  readonly head: string;
  readonly draft: boolean;
  readonly labels: string[];
}

export interface GitHubStore {
  pulls: DoublePull[];
  issues: { number: number; title: string; body: string }[];
  refs: Record<string, string>;
  labels: string[];
  sha: number;
}

const emptyGitHub = (): GitHubStore => ({ pulls: [], issues: [], refs: {}, labels: [], sha: 0 });

export function readGitHub(paths: RoundPaths): GitHubStore {
  return readJson(paths.github, emptyGitHub());
}

function reply(data: unknown, status = 200): Response {
  return new Response(data === null ? null : JSON.stringify(data), { status });
}

function bodyOf(init: RequestInit | undefined): Record<string, unknown> {
  return typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {};
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function pullJson(owner: string, pull: DoublePull): object {
  return { number: pull.number, html_url: `https://github.com/${owner}/pull/${String(pull.number)}`, node_id: `PR_${String(pull.number)}`, draft: pull.draft, body: pull.body };
}

function gitData(store: GitHubStore, method: string, path: string, body: Record<string, unknown>): Response {
  if (method === "GET") return reply({ tree: { sha: "double-tree" } });
  if (method === "PATCH") {
    store.refs[`refs/${path.slice("/git/refs/".length)}`] = text(body.sha);
    return reply({});
  }
  if (path === "/git/refs") {
    const ref = text(body.ref);
    if (ref in store.refs) return reply({ message: "Reference already exists" }, 422);
    store.refs[ref] = text(body.sha);
    return reply({}, 201);
  }
  store.sha += 1;
  return reply({ sha: `double-sha-${String(store.sha)}` }, 201);
}

function issues(store: GitHubStore, method: string, path: string, body: Record<string, unknown>): Response {
  if (method === "GET") return reply(store.issues);
  if (method === "POST") {
    const issue = { number: store.issues.length + 1, title: text(body.title), body: text(body.body) };
    store.issues.push(issue);
    return reply({ ...issue, html_url: `https://github.com/plug-test-double/issues/${String(issue.number)}` }, 201);
  }
  const found = store.issues.find((i) => i.number === Number(path.split("/")[2]));
  if (found === undefined) return reply({ message: "Not Found" }, 404);
  found.title = text(body.title);
  found.body = text(body.body);
  return reply({ ...found, html_url: `https://github.com/plug-test-double/issues/${String(found.number)}` });
}

function handle(store: GitHubStore, method: string, url: URL, body: Record<string, unknown>): Response {
  const [, , owner = "", repo = "", ...rest] = url.pathname.split("/");
  const path = `/${rest.join("/")}`;
  const slug = `${owner}/${repo}`;
  if (url.pathname === "/graphql") return reply({ data: { markPullRequestReadyForReview: { pullRequest: { isDraft: false } } } });
  if (path === "/pulls" && method === "GET") {
    const open = url.searchParams.get("state") === "closed" || url.searchParams.get("page") !== "1" ? [] : store.pulls;
    return reply(open.map((p) => pullJson(slug, p)));
  }
  if (path.startsWith("/pulls/") || path.startsWith("/contents/")) return reply({ message: "Not Found" }, 404);
  if (path.startsWith("/labels")) {
    if (method === "GET") return store.labels.includes(decodeURIComponent(path.slice(8))) ? reply({}) : reply({ message: "Not Found" }, 404);
    store.labels.push(text(body.name));
    return reply({}, 201);
  }
  if (path.startsWith("/git/")) return gitData(store, method, path, body);
  if (/^\/issues\/\d+\/labels$/.test(path)) {
    store.pulls.find((p) => p.number === Number(path.split("/")[2]))?.labels.push(...(body.labels as string[]));
    return reply([]);
  }
  if (path === "/issues" || /^\/issues\/\d+$/.test(path)) return issues(store, method, path, body);
  return reply({ message: `The GitHub double has no ${method} ${path}` }, 500);
}

/**
 * A test double for GitHub, kept in a file so it outlives a kill. A new PR is recorded before the
 * reply goes out, so a kill in between leaves a PR the crew never heard about, the hardest case.
 */
export function doubleGitHub(paths: RoundPaths): typeof fetch {
  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    const method = init?.method ?? "GET";
    const body = bodyOf(init);
    const store = readGitHub(paths);
    const [, , owner = "", repo = "", ...rest] = url.pathname.split("/");
    if (method === "POST" && rest.join("/") === "pulls") {
      const pull = { number: store.pulls.length + 1, body: text(body.body), head: text(body.head), draft: body.draft === true, labels: [] };
      store.pulls.push(pull);
      writeJson(paths.github, store);
      await sleep(PR_RESPONSE_MS);
      return reply(pullJson(`${owner}/${repo}`, pull), 201);
    }
    if (method === "POST" && rest[0] === "git") await sleep(GIT_WRITE_MS);
    const response = handle(store, method, url, body);
    writeJson(paths.github, store);
    return response;
  };
}

export const DOUBLE_ENV = {
  TARGET_APP_PATH: "/plug-test-double/target",
  TARGET_REPO: "plug-test-double/target",
  REPORT_REPO: "plug-test-double/report",
  GITHUB_TOKEN: "plug-test-double",
  SONAR_LOCAL_URL: "https://plug-test-double.invalid",
  SONAR_LOCAL_TOKEN: "plug-test-double",
  SONAR_LOCAL_PROJECT_KEY: LOCAL_PROJECT,
  SONAR_LOCAL_VERIFY_PROJECT_KEY: VERIFY_PROJECT,
} as const;

/** The crew with every outside system swapped for a double. */
export function quickIo(paths: RoundPaths, out: (line: string) => void): NightIo {
  const sonar = new DoubleSonar(paths);
  const fetchFn = doubleGitHub(paths);
  return {
    out,
    env: { PATH: process.env.PATH, ...DOUBLE_ENV },
    ladderPath: paths.ladder,
    plan: (nightDir) => {
      mkdirSync(stateDir(nightDir), { recursive: true });
      writeJson(join(stateDir(nightDir), "plan.json"), doublePlan());
      return Promise.resolve();
    },
    solve: (options) => doubleTirion(paths, options),
    verify: doubleVerify(paths, sonar),
    cleanup: (_repo, solve) => rm(solve.worktree.dir, { recursive: true, force: true }),
    local: sonar,
    github: new GitHubClient({ token: DOUBLE_ENV.GITHUB_TOKEN, repo: DOUBLE_ENV.TARGET_REPO, fetch: fetchFn }),
    reportGithub: new GitHubClient({ token: DOUBLE_ENV.GITHUB_TOKEN, repo: DOUBLE_ENV.REPORT_REPO, fetch: fetchFn }),
    prove: () => Promise.resolve([]),
    profiles: { ensureProfile: () => Promise.resolve("double-profile"), setRuleActive: () => Promise.resolve(), activeRules: () => Promise.resolve([]) },
  };
}

/** Runs the crew once, in this process, for one round folder. */
export function runCrew(root: string, out: (line: string) => void = (line) => { console.log(line); }): Promise<number> {
  const paths = roundPaths(root);
  return nightMain(["--trial", "30", "--runs", paths.runs], quickIo(paths, out));
}

// What a round looks like on disk

export interface BatchState {
  readonly solved: boolean;
  readonly verified: boolean;
  readonly passedChecks: readonly string[];
  readonly analyses: Readonly<Record<string, SavedAnalysis>>;
  readonly receipt: boolean;
  readonly prNumber: number | null;
  readonly tirionRunning: boolean;
}

export interface Snapshot {
  readonly batches: Readonly<Record<string, BatchState>>;
  readonly calls: number;
  readonly pulls: readonly { readonly number: number; readonly key: string | null }[];
}

async function batchState(nightDir: string | null, batch: string): Promise<BatchState> {
  const empty: BatchState = { solved: false, verified: false, passedChecks: [], analyses: {}, receipt: false, prNumber: null, tirionRunning: false };
  if (nightDir === null) return empty;
  const dir = batchDir(nightDir, batch);
  const checkpoint = readJson<{ solve?: unknown; verification?: unknown }>(join(dir, "checkpoint.json"), {});
  const checks = readJson<{ results?: Record<string, { status: string }> }>(join(dir, "checks.json"), {});
  const analyses: Record<string, SavedAnalysis> = {};
  for (const label of ["before", "after"]) {
    const saved = readJson<SavedAnalysis | null>(join(dir, `analysis-${label}.json`), null);
    if (saved !== null) analyses[label] = saved;
  }
  const receipt = (await readReceipts(nightDir)).find((r) => r.batch === batch);
  return {
    solved: checkpoint.solve !== undefined,
    verified: checkpoint.verification !== undefined,
    passedChecks: Object.entries(checks.results ?? {}).filter(([, r]) => r.status === "passed").map(([name]) => name),
    analyses,
    receipt: receipt !== undefined,
    prNumber: receipt?.prNumber ?? null,
    tirionRunning: existsSync(join(dir, "double-tirion-running")) && checkpoint.solve === undefined,
  };
}

export async function snapshot(paths: RoundPaths): Promise<Snapshot> {
  const night = nightDirIn(paths.runs);
  const batches: Record<string, BatchState> = {};
  for (const b of DOUBLE_BATCHES) batches[b] = await batchState(night, b);
  return { batches, calls: readCalls(paths).length, pulls: readGitHub(paths).pulls.map((p) => ({ number: p.number, key: keyOf(p.body) })) };
}

/** Whether the crew is at a named point right now, read from what it has written. */
export function atPoint(point: KillPoint, snap: Snapshot): boolean {
  const target = snap.batches[TARGET_BATCH];
  if (target === undefined) return false;
  switch (point) {
    case "mid Tirion run":
      return target.tirionRunning;
    case "between verify and PR":
      return target.verified && target.prNumber === null && !snap.pulls.some((p) => p.key === keyFor(TARGET_BATCH));
    case "analysis pending":
      return Object.keys(target.analyses).includes("after") && !target.passedChecks.includes("sonarqube");
    case "PR creation":
      return snap.pulls.some((p) => p.key === keyFor(TARGET_BATCH)) && target.prNumber === null;
    case "random":
      return false;
  }
}

function keyFor(batch: string): string {
  return idempotencyKey(DOUBLE_RULE, filesOf(batch));
}

// Checking a round

export type Verdict = "pass" | "fail" | "not needed";

export interface RoundResult {
  readonly point: KillPoint;
  readonly killed: boolean;
  readonly finished: Verdict;
  readonly noRerun: Verdict;
  readonly noDuplicatePr: Verdict;
  readonly leaseReturned: Verdict;
  readonly analysisPolled: Verdict;
  readonly problems: readonly string[];
}

const CHECK_CALLS: Readonly<Record<string, readonly DoubleCall["kind"][]>> = {
  "anti-gaming": ["listTests"],
  build: ["typecheck", "lint"],
  tests: ["runSpecs"],
  sonarqube: ["scan"],
};

/** Steps that had finished at the kill and ran again after it. */
export function rerunSteps(before: Snapshot, after: readonly DoubleCall[]): string[] {
  const problems: string[] = [];
  for (const [batch, state] of Object.entries(before.batches)) {
    const calls = after.filter((c) => c.batch === batch);
    if ((state.solved || state.receipt) && calls.some((c) => c.kind === "tirion")) problems.push(`${batch}: Tirion ran again after its change was saved`);
    const done = state.verified || state.receipt ? Object.keys(CHECK_CALLS) : state.passedChecks;
    for (const check of done) {
      if (calls.some((c) => CHECK_CALLS[check]?.includes(c.kind))) problems.push(`${batch}: the ${check} check ran again after it passed`);
    }
  }
  return problems;
}

/** Analyses pending at the kill, and whether each was polled again rather than started over. */
export function analysisVerdict(before: Snapshot, after: Snapshot, point: KillPoint): { verdict: Verdict; problems: string[] } {
  const problems: string[] = [];
  let pending = 0;
  for (const [batch, state] of Object.entries(before.batches)) {
    if (state.passedChecks.includes("sonarqube") || state.verified) continue;
    for (const [label, saved] of Object.entries(state.analyses)) {
      pending += 1;
      const now = after.batches[batch]?.analyses[label];
      if (now?.taskId !== saved.taskId || now.starts !== saved.starts) problems.push(`${batch}: the ${label} analysis was started again instead of polled`);
    }
  }
  if (pending === 0 && point === "analysis pending") problems.push("no analysis was pending at the kill");
  if (pending === 0 && problems.length === 0) return { verdict: "not needed", problems };
  return { verdict: problems.length === 0 ? "pass" : "fail", problems };
}

export function duplicatePrs(store: GitHubStore): string[] {
  const seen = new Map<string, number>();
  for (const p of store.pulls) {
    const key = keyOf(p.body) ?? `no key on PR ${String(p.number)}`;
    seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  const problems = [...seen].filter(([, n]) => n > 1).map(([key]) => `${key} has more than one PR`);
  if (store.issues.length > 1) problems.push(`${String(store.issues.length)} morning reports instead of one`);
  return problems;
}

function leaseProblems(paths: RoundPaths): string[] {
  const night = nightDirIn(paths.runs);
  if (night === null) return ["no night folder"];
  const queue = BatchQueue.open(stateDir(night));
  try {
    const counts = queue.counts();
    return counts.done === DOUBLE_BATCHES.length && counts.leased === 0 ? [] : [`queue ends with ${JSON.stringify(counts)}`];
  } finally {
    queue.close();
  }
}

/** The ledger's hash chain must hold across the kill. */
async function ledgerProblems(paths: RoundPaths): Promise<string[]> {
  const night = nightDirIn(paths.runs);
  if (night === null) return [];
  const summary = await verifyLedgerFile(join(night, LEDGER_FILE));
  return summary.chain.ok ? [] : ["the ledger chain is broken"];
}

function verdict(problems: readonly string[]): Verdict {
  return problems.length === 0 ? "pass" : "fail";
}

export async function checkRound(paths: RoundPaths, point: KillPoint, killed: Snapshot | null, exitCode: number): Promise<RoundResult> {
  const end = await snapshot(paths);
  const unfinished = Object.entries(end.batches).filter(([, s]) => s.prNumber === null).map(([b]) => `${b} has no PR`);
  const finished = [...(exitCode === 0 ? [] : [`the restarted crew exited with ${String(exitCode)}`]), ...unfinished, ...(await ledgerProblems(paths))];
  const before = killed ?? end;
  const rerun = rerunSteps(before, readCalls(paths).slice(before.calls));
  const dupes = duplicatePrs(readGitHub(paths));
  const leases = leaseProblems(paths);
  const analysis = analysisVerdict(before, end, point);
  const missed = killed === null && point !== "random" ? [`the crew never reached ${point}`] : [];
  return {
    point,
    killed: killed !== null,
    finished: verdict([...finished, ...missed]),
    noRerun: verdict(rerun),
    noDuplicatePr: verdict(dupes),
    leaseReturned: verdict(leases),
    analysisPolled: analysis.verdict,
    problems: [...missed, ...finished, ...rerun, ...dupes, ...leases, ...analysis.problems],
  };
}

export function roundPassed(r: RoundResult): boolean {
  return [r.finished, r.noRerun, r.noDuplicatePr, r.leaseReturned, r.analysisPolled].every((v) => v !== "fail");
}

export function passTable(results: readonly RoundResult[]): string {
  const rows = results.map((r) => `| ${r.point}${r.killed ? "" : " (finished first)"} | ${r.noRerun} | ${r.noDuplicatePr} | ${r.leaseReturned} | ${r.analysisPolled} | ${r.finished} |`);
  return [
    "| Kill point | No finished step ran again | No duplicate PR | Lease returned to the queue | Analysis polled, not restarted | Crew finished |",
    "| --- | --- | --- | --- | --- | --- |",
    ...rows,
  ].join("\n");
}

// Killing the crew

function spawnCrew(root: string): ChildProcess {
  const log = openSync(join(root, "crew.log"), "a");
  const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", fileURLToPath(import.meta.url), "--child", root], {
    cwd: process.cwd(),
    detached: true,
    // The crew's own output goes to a log in the round folder.
    stdio: ["ignore", log, log],
  });
  closeSync(log);
  return child;
}

function groupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Waits until the crew and anything it started are gone, so nothing writes to the round after it. */
async function exited(child: ChildProcess): Promise<number> {
  const code = await new Promise<number>((resolve) => {
    const timer = setTimeout(() => { killGroup(child); }, CHILD_TIMEOUT_MS);
    child.on("exit", (exitCode) => {
      clearTimeout(timer);
      resolve(exitCode ?? 1);
    });
  });
  const pid = child.pid;
  if (pid === undefined) return code;
  const giveUp = Date.now() + 5000;
  while (groupAlive(pid)) {
    if (Date.now() > giveUp) killGroup(child);
    await sleep(WATCH_MS);
  }
  return code;
}

/** SIGKILL to the whole process group, like pulling the plug. */
function killGroup(child: ChildProcess): void {
  if (child.pid === undefined) return;
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    // Already gone.
  }
}

async function killAt(point: KillPoint, paths: RoundPaths, child: ChildProcess, done: Promise<number>): Promise<Snapshot | null> {
  const crew = { exited: false };
  void done.then(() => { crew.exited = true; });
  const deadline = point === "random" ? Date.now() + randomInt(300, RANDOM_MAX_MS) : Number.POSITIVE_INFINITY;
  while (!crew.exited) {
    if (Date.now() >= deadline || atPoint(point, await snapshot(paths))) {
      killGroup(child);
      await done;
      return snapshot(paths);
    }
    await sleep(WATCH_MS);
  }
  return null;
}

export async function runRound(point: KillPoint): Promise<RoundResult> {
  const root = await mkdtemp(join(tmpdir(), "pawl-plug-"));
  const paths = roundPaths(root);
  try {
    const first = spawnCrew(root);
    const killed = await killAt(point, paths, first, exited(first));
    const code = killed === null ? 0 : await exited(spawnCrew(root));
    return await checkRound(paths, point, killed, code);
  } finally {
    // macOS can be slow to let go of a folder, so the delete retries before it gives up.
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch((error: unknown) => {
      console.error(`Could not remove the round folder ${root}: ${error instanceof Error ? error.message : String(error)}`);
    });
  }
}

export interface PlugIo {
  readonly out: (line: string) => void;
  readonly round?: (point: KillPoint) => Promise<RoundResult>;
  /** Saves the result for the dashboard. Left out in tests. */
  readonly save?: (result: PlugTestResult) => Promise<void>;
  readonly now?: () => Date;
}

const DOUBLES = ["Tirion", "SonarQube", "GitHub"];

/** Kills the crew once at every point and prints the pass table. */
async function oneRun(io: PlugIo, run: number, rounds: number): Promise<RoundResult[]> {
  const results: RoundResult[] = [];
  for (const point of KILL_POINTS) results.push(await (io.round ?? runRound)(point));
  io.out(`\nRun ${String(run)} of ${String(rounds)}\n${passTable(results)}`);
  for (const r of results) for (const p of r.problems) io.out(`* ${r.point}: ${p}`);
  return results;
}

export async function main(argv: readonly string[], io: PlugIo): Promise<number> {
  const child = argv.indexOf("--child");
  if (child !== -1) return runCrew(argv[child + 1] ?? "");
  if (argv.includes("--real")) {
    io.out("Real mode is not built yet. It needs a scratch branch on the target app and opens real draft PRs, so it waits for a go ahead.");
    return 1;
  }
  const times = Number(argv[argv.indexOf("--times") + 1] ?? 1);
  const rounds = argv.includes("--times") && Number.isInteger(times) && times > 0 ? times : 1;
  io.out("Quick mode: Tirion, SonarQube and GitHub are labelled test doubles. The crew, its queue, checkpoints and verifier are real.");
  const now = io.now ?? (() => new Date());
  const startedAt = now().toISOString();
  const runs: PlugTestResult["runs"] = [];
  let clean = 0;
  let failed = false;
  for (let run = 1; run <= rounds && !failed; run += 1) {
    const results = await oneRun(io, run, rounds);
    runs.push({ run, rounds: results.map((r) => ({ ...r, problems: [...r.problems] })) });
    failed = !results.every(roundPassed);
    if (failed) io.out(`Run ${String(run)} failed after ${plural(clean, "clean run")} in a row`);
    else clean += 1;
  }
  if (!failed) io.out(`${plural(clean, "clean run")} in a row`);
  await io.save?.({ mode: "quick", doubles: DOUBLES, startedAt, finishedAt: now().toISOString(), runsAsked: rounds, cleanRuns: clean, passed: !failed, runs });
  return failed ? 1 : 0;
}

function isEntryPoint(): boolean {
  const entry = process.argv[1];
  return entry !== undefined && realpathSync(entry) === fileURLToPath(import.meta.url);
}

if (isEntryPoint()) {
  process.exitCode = await main(process.argv.slice(2), {
    out: (line) => { console.log(line); },
    save: async (result) => {
      await writeFileAtomic(PLUG_TEST_FILE, `${JSON.stringify(result, null, 2)}\n`);
      console.log(`Saved the result to ${PLUG_TEST_FILE}`);
    },
  });
}
