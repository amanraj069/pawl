import { lstat, mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { hostname, tmpdir } from "node:os";
import { join, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { emptyLadder, ensureRule, demoteForFailedCheck, loadLadder, saveLadder, stateOf, type Review } from "../src/ladder.ts";
import type { ActivationProof, ProfileWriter } from "../src/activation.ts";
import { loadConfig } from "../src/config.ts";
import { Ledger } from "../src/ledger.ts";
import { GitHubClient } from "../src/prs.ts";
import { readReceipts } from "../src/receipts.ts";
import type { SonarIssue, SonarSource } from "../src/sonar/client.ts";
import type { SolveOptions, SolveOutcome } from "../src/solver.ts";
import { SolverError } from "../src/solver.ts";
import { VerifierError } from "../src/verifier.ts";
import type { Verification } from "../src/verifier.ts";
import { main, setAsideLedgerLock, type NightIo } from "../scripts/run-night.ts";
import { FakeGitHub, REPO, solveOutcome, TOKEN, verification } from "./fixtures.ts";

const RULE = "typescript:S3358";

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await promisify(execFile)("git", ["-c", "core.hooksPath=/dev/null", ...args], { cwd });
  return stdout;
}

const PLAN = {
  rules: [
    {
      key: RULE,
      name: "Ternary operators should not be nested",
      queuedBatches: 3,
      batches: [
        { id: "S3358-01", files: ["src/a.tsx"], violations: 2 },
        { id: "S3358-02", files: ["src/b.tsx"], violations: 1 },
        { id: "S3358-03", files: ["src/c.tsx"], violations: 1 },
      ],
    },
  ],
};

const ENV = {
  TARGET_APP_PATH: "/target",
  TARGET_REPO: REPO,
  GITHUB_TOKEN: TOKEN,
  SONAR_LOCAL_URL: "http://localhost:9000",
  SONAR_LOCAL_TOKEN: "sonar-local",
  SONAR_LOCAL_PROJECT_KEY: "candidates",
  SONAR_LOCAL_VERIFY_PROJECT_KEY: "verify",
};

function localSonar(status?: () => Promise<string>): SonarSource & { closed: boolean } {
  const fail = (): Promise<never> => Promise.reject(new Error("not used"));
  const issues: SonarIssue[] = ["a", "b", "c"].map((f) => ({ key: f, rule: RULE, file: `src/${f}.tsx`, line: 1, message: "m", status: "OPEN" }));
  const source = {
    name: "fake local",
    closed: false,
    searchIssues: () => Promise.resolve(issues),
    getRule: fail,
    qualityGate: fail,
    measureHistory: fail,
    analysisTask: fail,
    ...(status === undefined ? {} : { status }),
    close: () => {
      source.closed = true;
      return Promise.resolve();
    },
  };
  return source;
}

/** A clock that moves only when the crew sleeps. */
function fakeClock(startIso: string): { now: () => Date; sleep: (ms: number) => Promise<void>; slept: number[]; at: () => number } {
  let clock = Date.parse(startIso);
  const slept: number[] = [];
  return {
    now: () => new Date(clock),
    sleep: (ms) => {
      slept.push(ms);
      clock += ms;
      return Promise.resolve();
    },
    slept,
    at: () => clock,
  };
}

interface Setup {
  dir: string;
  night: string;
  lines: string[];
  gh: FakeGitHub;
  cleaned: string[];
  io: (over?: Partial<NightIo>) => NightIo;
}

async function setup(): Promise<Setup> {
  const dir = await mkdtemp(join(tmpdir(), "pawl-night-"));
  const night = join(dir, "night");
  await writeFile(join(dir, "plan.json"), JSON.stringify(PLAN));
  const lines: string[] = [];
  const gh = new FakeGitHub();
  const cleaned: string[] = [];
  const solve = async (options: SolveOptions): Promise<SolveOutcome> => {
    const wt = join(dir, `wt-${options.job.batchId}`);
    await mkdir(join(wt, "src"), { recursive: true });
    const file = options.job.files[0] ?? "";
    await writeFile(join(wt, file), "import MoonBaseLoading from './x';\nexport const fixed = true;\n");
    await writeFile(join(options.outDir, "diff.patch"), `diff --git a/${file} b/${file}\n+import MoonBaseLoading from './x';\n`);
    await writeFile(join(options.outDir, "stream.jsonl"), `{"type":"text_delta","data":{"text":"in moon-base app"}}\n`);
    return solveOutcome({
      batchId: options.job.batchId,
      idempotencyKey: options.job.idempotencyKey,
      diff: { files: [file], added: 1, removed: 1, outsideBatch: [] },
      worktree: { dir: wt, branch: `pawl/x/${options.job.batchId}`, baseSha: "9da015b", kept: true },
      costUsd: 0.25,
      reason: null,
    });
  };
  const io = (over: Partial<NightIo> = {}): NightIo => ({
    out: (line) => lines.push(line),
    env: { ...ENV, REPORT_REPO: REPO },
    ladderPath: join(dir, "ladder.json"),
    now: () => new Date("2026-12-19T03:00:00.000Z"),
    solve,
    verify: () => Promise.resolve(verification()),
    github: new GitHubClient({ token: TOKEN, repo: REPO, fetch: gh.fetch }),
    local: localSonar(),
    refresh: () => Promise.resolve({ taskId: "task-refresh", baseSha: "9da015b0000" }),
    cleanup: (_repo, s) => {
      cleaned.push(s.batchId);
      return Promise.resolve();
    },
    ...over,
  });
  return { dir, night, lines, gh, cleaned, io };
}

describe("run-night", () => {
  it("runs three batches end to end and opens one draft PR each", async () => {
    const s = await setup();
    const code = await main(["--night", s.night, "--plan", join(s.dir, "plan.json")], s.io());
    expect(code).toBe(0);
    const receipts = await readReceipts(s.night);
    expect(receipts.map((r) => [r.batch, r.verdict, r.prNumber])).toEqual([
      ["S3358-01", "accepted", 1],
      ["S3358-02", "accepted", 2],
      ["S3358-03", "accepted", 3],
    ]);
    expect(s.gh.pulls.map((p) => [p.draft, p.labels])).toEqual([
      [true, ["probation"]],
      [true, ["probation"]],
      [true, ["probation"]],
    ]);
    expect(s.cleaned).toEqual(["S3358-01", "S3358-02", "S3358-03"]);
    expect(s.lines.at(-1)).toBe("3 receipts, 3 accepted, 3 PRs open");
    const changes = JSON.parse(await readFile(join(s.night, ".state", "batches", "S3358-01", "changes.json"), "utf8")) as { files: unknown[]; baseSha: string };
    expect(changes).toMatchObject({ baseSha: "9da015b", files: [{ path: "src/a.tsx", content: "import MoonBaseLoading from './x';\nexport const fixed = true;\n" }] });
    const ledger = await new Ledger(join(s.night, "ledger.json")).entries();
    const actions = ledger.map((e) => e.authorization.action);
    expect(actions.filter((a) => a === "github.draftPr.create")).toHaveLength(3);
    expect(actions.at(-1)).toBe("run.completed");
  });

  it("picks a batch up from its saved change when the crew stopped before verifying it", async () => {
    const s = await setup();
    const base = s.io();
    let solves = 0;
    let verifies = 0;
    const io = s.io({
      solve: (o) => { solves += 1; return (base.solve ?? (() => Promise.reject(new Error("no solve"))))(o); },
      // The first check stops the crew before it saves a verdict, like a crash mid verify.
      verify: () => { verifies += 1; return verifies === 1 ? Promise.reject(new VerifierError("stopped mid verify")) : Promise.resolve(verification()); },
    });
    expect(await main(["--night", s.night, "--plan", join(s.dir, "plan.json"), "--batches", "2"], io)).toBe(0);
    expect(solves).toBe(1);
    expect(s.lines).toContain("S3358-01: resumed after a crash, Tirion's change is kept");
    expect((await readReceipts(s.night)).map((r) => [r.batch, r.verdict])).toEqual([["S3358-01", "accepted"]]);

    // A batch whose receipt is written is never run again, even if the queue hands it out once more.
    expect(await main(["--night", s.night, "--plan", join(s.dir, "plan.json"), "--batches", "1"], io)).toBe(0);
    expect(solves).toBe(2);
  });

  it("refuses to run beside a live crew, and takes over the lock of a stopped one", async () => {
    const s = await setup();
    await mkdir(join(s.night, ".state"), { recursive: true });
    const lock = join(s.night, ".state", "crew.lock");
    await writeFile(lock, JSON.stringify({ pid: process.ppid }));
    await expect(main(["--night", s.night, "--plan", join(s.dir, "plan.json"), "--batches", "1"], s.io())).rejects.toThrow(`Another crew (process ${String(process.ppid)}) is running this night`);
    await writeFile(lock, JSON.stringify({ pid: process.ppid, host: hostname() }));
    await expect(main(["--night", s.night, "--plan", join(s.dir, "plan.json"), "--batches", "1"], s.io())).rejects.toThrow("Another crew");
    // A night carried over from another machine: its process number may be anything here.
    await writeFile(lock, JSON.stringify({ pid: process.ppid, host: "a-runner-that-is-gone" }));
    expect(await main(["--night", s.night, "--plan", join(s.dir, "plan.json"), "--batches", "1"], s.io())).toBe(0);
    await writeFile(lock, JSON.stringify({ pid: 2_147_483_000 }));
    expect(await main(["--night", s.night, "--plan", join(s.dir, "plan.json"), "--batches", "1"], s.io())).toBe(0);
    await writeFile(lock, "not json");
    expect(await main(["--night", s.night, "--plan", join(s.dir, "plan.json"), "--batches", "1"], s.io())).toBe(0);
    await expect(readFile(lock)).rejects.toThrow();
  });

  it("sets aside the ledger lock a killed crew left, and never one a live process holds", async () => {
    const s = await setup();
    await main(["--night", s.night, "--plan", join(s.dir, "plan.json"), "--batches", "1"], s.io());
    const lock = join(s.night, "ledger.json.lock");
    await writeFile(lock, JSON.stringify({ pid: 2_147_483_000, createdAt: "2026-12-19T03:00:00.000Z" }));
    expect(await main(["--night", s.night, "--plan", join(s.dir, "plan.json"), "--batches", "1"], s.io())).toBe(0);
    expect(s.lines).toContain("Set aside the ledger lock a stopped crew left");
    expect((await readdir(join(s.night, ".state"))).filter((f) => f.startsWith("ledger-lock-set-aside-"))).toHaveLength(1);
    await expect(readFile(lock)).rejects.toThrow();
    expect(await setAsideLedgerLock(s.night, () => undefined)).toBe(false);

    await writeFile(lock, "");
    expect(await setAsideLedgerLock(s.night, () => undefined)).toBe(true);
    await writeFile(lock, JSON.stringify({ pid: process.ppid }));
    await expect(setAsideLedgerLock(s.night, () => undefined)).rejects.toThrow(`The ledger is locked by process ${String(process.ppid)}, which is still running`);
  });

  it("keeps what the night already spent when the crew restarts", async () => {
    const s = await setup();
    const base = s.io();
    const io = s.io({ solve: async (o) => ({ ...(await (base.solve ?? (() => Promise.reject(new Error("no solve"))))(o)), costUsd: 1.5 }) });
    await main(["--night", s.night, "--plan", join(s.dir, "plan.json"), "--batches", "1"], io);
    await main(["--night", s.night, "--plan", join(s.dir, "plan.json"), "--batches", "1"], io);
    const ledger = await readFile(join(s.night, "ledger.json"), "utf8");
    expect(ledger).toContain("budget.limit");
  });

  it("never makes a duplicate PR when the PR step runs again", async () => {
    const s = await setup();
    await main(["--night", s.night, "--plan", join(s.dir, "plan.json")], s.io());
    const writes = s.gh.calls.filter((c) => c.method !== "GET").length;
    s.lines.length = 0;
    expect(await main(["--night", s.night, "--prs-only"], s.io())).toBe(0);
    expect(await main(["--night", s.night, "--prs-only"], s.io())).toBe(0);
    expect(s.gh.pulls).toHaveLength(3);
    expect(s.gh.calls.filter((c) => c.method !== "GET")).toHaveLength(writes);
    // Every receipt already has its PR number, so the step asks GitHub nothing and prints nothing per batch.
    expect(s.lines.filter((l) => l.includes("target app PR"))).toHaveLength(0);
    expect(s.lines.at(-1)).toBe("3 receipts, 3 accepted, 3 PRs open");
  });

  it("never reopens a fix someone closed", async () => {
    const s = await setup();
    await main(["--night", s.night, "--plan", join(s.dir, "plan.json")], s.io());
    // A reviewer closes the first crew PR, so it no longer shows among the open ones.
    const closed = s.gh.pulls.shift();
    expect(closed).toBeDefined();
    s.gh.pullStates.set(closed?.number ?? 0, { state: "closed", merged_at: null, closed_at: "2026-12-20T03:00:00.000Z" });
    expect(await main(["--night", s.night, "--prs-only"], s.io())).toBe(0);
    expect(s.gh.pulls).toHaveLength(2);
    expect(s.gh.pulls.some((p) => p.head === closed?.head)).toBe(false);
  });

  it("writes a refusal receipt with its reason, logs it, and opens no PR for it", async () => {
    const s = await setup();
    const refused: Verification = verification({ accepted: false, reason: "anti-gaming: src/b.tsx line 3 adds NOSONAR" });
    const verify: NightIo["verify"] = (job) => Promise.resolve(job.batchId === "S3358-02" ? refused : verification());
    await main(["--night", s.night, "--plan", join(s.dir, "plan.json")], s.io({ verify }));
    const receipts = await readReceipts(s.night);
    expect(receipts[1]).toMatchObject({ verdict: "refused", reason: "anti-gaming: src/b.tsx line 3 adds NOSONAR", prNumber: null });
    expect(s.gh.pulls).toHaveLength(2);
    const ledger = await new Ledger(join(s.night, "ledger.json")).entries();
    expect(ledger.find((e) => e.authorization.action === "refusal")?.authorization.metadata).toMatchObject({ batch: "S3358-02" });
    expect(s.lines).toContain("S3358-02: refused, anti-gaming: src/b.tsx line 3 adds NOSONAR");
  });

  it("skips the verifier for a batch the solver refused", async () => {
    const s = await setup();
    let verified = 0;
    const base = s.io();
    const solve: NightIo["solve"] = async (o) => {
      const out = await (base.solve ?? (() => Promise.reject(new Error("no solve"))))(o);
      return o.job.batchId === "S3358-01" ? { ...out, verdict: "refused", reason: "Tirion asked a question" } : out;
    };
    await main(["--night", s.night, "--plan", join(s.dir, "plan.json"), "--batches", "1"], s.io({ solve, verify: () => { verified += 1; return Promise.resolve(verification()); } }));
    expect(verified).toBe(0);
    expect((await readReceipts(s.night)).map((r) => [r.verdict, r.reason])).toEqual([["refused", "Tirion asked a question"]]);
    expect(s.cleaned).toEqual(["S3358-01"]);
  });

  it("checks the budget before Tirion runs and skips a rule whose budget is spent", async () => {
    const s = await setup();
    const base = s.io();
    let runs = 0;
    const solve: NightIo["solve"] = async (o) => {
      runs += 1;
      return { ...(await (base.solve ?? (() => Promise.reject(new Error("no solve"))))(o)), costUsd: 1.5 };
    };
    await main(["--night", s.night, "--plan", join(s.dir, "plan.json")], s.io({ solve }));
    // The first batch costs $1.50, so a second one would break the $2 rule budget and never starts.
    expect(runs).toBe(1);
    expect(s.lines.find((l) => l.startsWith("S3358-02: budget limit, Budget limit hit for rule typescript:S3358"))).toBeDefined();
    expect(s.lines).toContain("S3358-03: skipped, the budget for typescript:S3358 is spent");
    expect((await readReceipts(s.night)).map((r) => r.batch)).toEqual(["S3358-01"]);
    const ledger = await new Ledger(join(s.night, "ledger.json")).entries();
    expect(ledger.filter((e) => e.authorization.action === "budget.limit").map((e) => e.authorization.metadata?.scope)).toEqual(["rule"]);
    expect(s.cleaned).toEqual(["S3358-01"]);
  });

  it("keeps a batch whose real cost went over the budget, and starts no more for that rule", async () => {
    const s = await setup();
    const base = s.io();
    const solve: NightIo["solve"] = async (o) => ({ ...(await (base.solve ?? (() => Promise.reject(new Error("no solve"))))(o)), costUsd: 2.5 });
    await main(["--night", s.night, "--plan", join(s.dir, "plan.json")], s.io({ solve }));
    expect((await readReceipts(s.night)).map((r) => [r.batch, r.verdict])).toEqual([["S3358-01", "accepted"]]);
    expect(s.gh.pulls).toHaveLength(1);
    expect(s.lines).toContain("S3358-02: skipped, the budget for typescript:S3358 is spent");
  });

  it("stops new work when the night budget is spent, and leaves the batch queued", async () => {
    const s = await setup();
    const base = s.io();
    const config = { ...(await loadConfig()), budget: { maxRunUsdPerNight: 1, maxRunUsdPerRule: 5 } };
    const solve: NightIo["solve"] = async (o) => ({ ...(await (base.solve ?? (() => Promise.reject(new Error("no solve"))))(o)), costUsd: 0.6 });
    await main(["--night", s.night, "--plan", join(s.dir, "plan.json"), "--batches", "5"], s.io({ solve, config }));
    expect((await readReceipts(s.night)).map((r) => r.batch)).toEqual(["S3358-01"]);
    const ledger = await new Ledger(join(s.night, "ledger.json")).entries();
    expect(ledger.filter((e) => e.authorization.action === "budget.limit").map((e) => e.authorization.metadata?.scope)).toEqual(["night"]);
    expect(s.lines.filter((l) => l.includes("solving"))).toHaveLength(1);
  });

  it("never solves a batch again while its PR from an earlier night is still open", async () => {
    const s = await setup();
    await main(["--night", s.night, "--plan", join(s.dir, "plan.json"), "--batches", "1"], s.io());
    let runs = 0;
    const base = s.io();
    const solve: NightIo["solve"] = async (o) => {
      runs += 1;
      return (base.solve ?? (() => Promise.reject(new Error("no solve"))))(o);
    };
    const next = join(s.dir, "next-night");
    await main(["--night", next, "--plan", join(s.dir, "plan.json"), "--batches", "2"], s.io({ solve }));
    expect(s.lines).toContain("S3358-01: skipped, target app PR #1 is already open for it");
    expect(runs).toBe(1);
    expect(s.gh.pulls).toHaveLength(2);
  });

  it("starts no new batch once the PR cap is reached", async () => {
    const s = await setup();
    const config = { ...(await loadConfig()), maxPrsPerNight: 2 };
    await main(["--night", s.night, "--plan", join(s.dir, "plan.json"), "--batches", "5"], s.io({ config }));
    expect((await readReceipts(s.night)).map((r) => r.batch)).toEqual(["S3358-01", "S3358-02"]);
    expect(s.gh.pulls).toHaveLength(2);
  });

  it("marks a failing batch for a retry and moves on", async () => {
    const s = await setup();
    const base = s.io();
    const solve: NightIo["solve"] = (o) =>
      o.job.batchId === "S3358-01" ? Promise.reject(new SolverError("Tirion exited with 75")) : (base.solve ?? (() => Promise.reject(new Error("no solve"))))(o);
    await main(["--night", s.night, "--plan", join(s.dir, "plan.json"), "--batches", "2"], s.io({ solve }));
    expect(s.lines).toContain("S3358-01: error, Tirion exited with 75");
    const queue = (await readFile(join(s.night, ".state", "queue.jsonl"), "utf8")).trim().split("\n");
    expect(queue.length).toBeGreaterThan(3);
  });

  it("asks for its settings and arguments", async () => {
    const s = await setup();
    expect(await main(["--night", s.night], s.io({ env: {} }))).toBe(1);
    expect(s.lines[0]).toMatch(/^Missing settings in \.env: TARGET_APP_PATH, /);
    expect(await main(["--night", s.night], s.io())).toBe(1);
    expect(await main([], s.io())).toBe(1);
    expect(s.lines.at(-1)).toMatch(/^Usage: npm run night/);
  });

  it("logs a failed run and closes the local SonarQube", async () => {
    const s = await setup();
    const local = localSonar();
    await expect(main(["--night", s.night, "--plan", join(s.dir, "missing.json")], s.io({ local }))).rejects.toThrow();
    expect(local.closed).toBe(true);
    const ledger = await new Ledger(join(s.night, "ledger.json")).entries();
    expect(ledger.at(-1)?.authorization.action).toBe("run.failed");
  });

  it("keeps the target's name out of everything in the night folder, but not out of the raw state", async () => {
    const s = await setup();
    await main(["--night", s.night, "--plan", join(s.dir, "plan.json"), "--batches", "1"], s.io());
    const leaks = (await listFiles(s.night)).filter((f) => !f.includes(`${sep}.state${sep}`));
    expect(leaks.length).toBeGreaterThan(3);
    for (const file of leaks) expect(await readFile(file, "utf8"), file).not.toMatch(/moon[\s_-]?base/i);
    expect(await readFile(join(s.night, "batches", "S3358-01", "diff.patch"), "utf8")).toContain("target-appLoading");
    const raw = await readFile(join(s.night, ".state", "batches", "S3358-01", "changes.json"), "utf8");
    expect(raw).toContain("MoonBaseLoading");
    expect(s.gh.pulls[0]?.body).toContain("Pawl fixed every violation of `typescript:S3358`");
  });

  it("skips batches of a demoted rule without running Tirion", async () => {
    const s = await setup();
    const ladder = demoteForFailedCheck(
      { version: 1, rules: { [RULE]: { state: "promoted", reviews: [] } }, moves: [] },
      RULE,
      "runs/x/receipts/a.json",
      "tests failed",
      new Date("2026-12-19T03:00:00.000Z"),
    );
    await saveLadder(join(s.dir, "ladder.json"), ladder);
    let solved = 0;
    await main(["--night", s.night, "--plan", join(s.dir, "plan.json"), "--batches", "2"], s.io({ solve: () => { solved += 1; return Promise.reject(new Error("must not run")); } }));
    expect(solved).toBe(0);
    expect(s.lines.filter((l) => l.endsWith(`skipped, ${RULE} is demoted`))).toHaveLength(2);
  });

  it("demotes a promoted rule at once when a check fails, and opens its PRs as promoted drafts", async () => {
    const s = await setup();
    await saveLadder(join(s.dir, "ladder.json"), { version: 1, rules: { [RULE]: { state: "promoted", reviews: [] } }, moves: [] });
    const verify: NightIo["verify"] = (job) => Promise.resolve(job.batchId === "S3358-02" ? verification({ accepted: false, reason: "build: lint fails" }) : verification());
    await main(["--night", s.night, "--plan", join(s.dir, "plan.json"), "--batches", "3"], s.io({ verify }));
    const ladder = await loadLadder(join(s.dir, "ladder.json"));
    expect(stateOf(ladder, RULE)).toBe("demoted");
    expect(ladder.moves.at(-1)?.reason).toBe("a check failed on a promoted rule: build: lint fails");
    expect(s.gh.pulls[0]?.labels).toEqual([]);
    expect(s.lines).toContain(`S3358-03: skipped, ${RULE} is demoted`);
  });

  it("runs a trial window: plans, runs every batch, opens PRs and posts one report", async () => {
    const s = await setup();
    const runs = join(s.dir, "runs");
    const plan: NightIo["plan"] = async (nightDir) => {
      await mkdir(join(nightDir, ".state"), { recursive: true });
      await writeFile(join(nightDir, ".state", "plan.json"), JSON.stringify(PLAN));
      await writeFile(join(nightDir, "plan.json"), JSON.stringify(PLAN));
    };
    const io = s.io({ plan, reportGithub: new GitHubClient({ token: TOKEN, repo: REPO, fetch: s.gh.fetch }) });
    expect(await main(["--trial", "30", "--runs", runs], io)).toBe(0);
    const night = join(runs, "2026-12-19-trial");
    expect((await readReceipts(night)).map((r) => r.verdict)).toEqual(["accepted", "accepted", "accepted"]);
    expect(s.gh.pulls).toHaveLength(3);
    expect(s.gh.issues).toHaveLength(1);
    expect(s.gh.issues[0]?.title).toBe("Pawl morning report 2026-12-19-trial: 3 fixes verified, 0 refused");
    const report = await readFile(join(night, "morning-report.md"), "utf8");
    expect(report).toContain("Day run 2026-12-19: 15 violations of 1 rule fixed, pending your merge");
    expect(s.lines).toContain(`Morning report created: https://github.com/${REPO}/issues/901`);
    expect(s.lines.find((l) => l.startsWith("Pawl handover, Day run 2026-12-19"))?.split("\n\n")).toEqual([
      "Pawl handover, Day run 2026-12-19",
      "Done\n3 fixes proved, clearing 15 violations of 1 rule, pending your merge.",
      "Needs you\nReview 3 fixes, about 3 minutes. Merge the ones you accept and close the rest.",
      "Went wrong\nNothing",
      "Shift\n0m unattended, 0 crashes, $0.75",
      `Report\nhttps://github.com/${REPO}/issues/901`,
    ]);
    const ledger = await new Ledger(join(night, "ledger.json")).entries();
    expect(ledger.some((e) => e.authorization.action === "github.report.write" && e.authorization.decision === "allow")).toBe(true);

    // A rerun of the same trial window updates the one report and opens no new PR.
    expect(await main(["--trial", "30", "--runs", runs], io)).toBe(0);
    expect(s.gh.issues).toHaveLength(1);
    expect(s.gh.pulls).toHaveLength(3);
    expect(s.lines).toContain(`Morning report updated: https://github.com/${REPO}/issues/901`);
  });

  it("waits for 23:00 IST, reviews the ladder between nights, and stops new work at 07:00", async () => {
    const s = await setup();
    let clock = Date.parse("2026-12-19T17:00:00.000Z"); // 22:30 IST
    const slept: number[] = [];
    const now = (): Date => new Date(clock);
    const sleep = (ms: number): Promise<void> => {
      slept.push(ms);
      clock += ms;
      return Promise.resolve();
    };
    // Each batch takes three hours on this clock, so only some fit before 07:00.
    const base = s.io();
    const solve: NightIo["solve"] = async (o) => {
      clock += 3 * 60 * 60 * 1000;
      return (base.solve ?? (() => Promise.reject(new Error("no solve"))))(o);
    };
    const accepted = (fix: string, batch: string): Review => ({
      fix,
      batch,
      receipt: `runs/2026-12-19/receipts/${batch}.json`,
      prNumber: null,
      verdict: "accepted",
      source: "checkbox",
      decidedAt: "2026-12-19T03:30:00.000Z",
    });
    // One decision is already local. The other two were recorded on main by the workflow.
    await saveLadder(join(s.dir, "ladder.json"), {
      version: 1,
      rules: { "typescript:S1854": { state: "probation", reviews: [accepted("a", "S1854-01")] } },
      moves: [],
    });
    s.gh.files.set(
      "ladder.json",
      JSON.stringify({ version: 1, rules: { "typescript:S1854": { state: "probation", reviews: [accepted("a", "S1854-01"), accepted("b", "S1854-02"), accepted("c", "S1854-03")] } }, moves: [] }),
    );
    const plan: NightIo["plan"] = async (nightDir) => {
      await mkdir(join(nightDir, ".state"), { recursive: true });
      await writeFile(join(nightDir, ".state", "plan.json"), JSON.stringify(PLAN));
    };
    const io = s.io({ now, sleep, solve, plan, reportGithub: new GitHubClient({ token: TOKEN, repo: REPO, fetch: s.gh.fetch }) });
    expect(await main(["--scheduled", "--runs", join(s.dir, "runs")], io)).toBe(0);
    expect(slept.reduce((a, b) => a + b, 0)).toBe(30 * 60 * 1000);
    expect(Math.max(...slept)).toBeLessThanOrEqual(60_000);
    expect(s.lines).toContain("typescript:S1854 moved to promoted: you accepted 3 fixes");
    const night = join(s.dir, "runs", "2026-12-20");
    // 23:00, 02:00 and 05:00 start a batch. 08:00 is past the window, so the third ends the night.
    expect((await readReceipts(night)).map((r) => r.batch)).toEqual(["S3358-01", "S3358-02", "S3358-03"]);
    const report = await readFile(join(night, "morning-report.md"), "utf8");
    expect(report).toContain("because the window closed");
    expect(s.gh.issues).toHaveLength(1);
  });

  it("still runs the night when main's decisions cannot be read", async () => {
    const s = await setup();
    let clock = Date.parse("2026-12-19T17:29:00.000Z"); // 22:59 IST
    const now = (): Date => new Date(clock);
    const sleep = (ms: number): Promise<void> => {
      clock += ms;
      return Promise.resolve();
    };
    const plan: NightIo["plan"] = async (nightDir) => {
      await mkdir(join(nightDir, ".state"), { recursive: true });
      await writeFile(join(nightDir, ".state", "plan.json"), JSON.stringify(PLAN));
    };
    s.gh.failNext = { status: 503, message: "unavailable" };
    const io = s.io({ now, sleep, plan, reportGithub: new GitHubClient({ token: TOKEN, repo: REPO, fetch: s.gh.fetch }) });
    expect(await main(["--scheduled", "--runs", join(s.dir, "runs")], io)).toBe(0);
    const failed = s.lines.find((l) => l.startsWith("Could not read decisions from main"));
    expect(failed).toContain("503");
    expect(failed).not.toContain("MoonBase");
    const night = join(s.dir, "runs", "2026-12-20");
    expect(await readReceipts(night)).toHaveLength(3);
    const ledger = await new Ledger(join(night, "ledger.json")).entries();
    expect(ledger.some((e) => e.authorization.metadata?.step === "pull decisions")).toBe(true);
    // Work ran out at once, yet the report waited for 07:00.
    expect(clock).toBeGreaterThanOrEqual(Date.parse("2026-12-20T01:30:00.000Z"));
  });

  it("refuses a batch with a bad trajectory once thresholds are written down", async () => {
    const s = await setup();
    const base = s.io();
    const evals = { setOn: "2026-12-20", thresholds: { minScore: 0.5, maxFilesOutsideScope: 0, maxDiffLinesPerViolation: 50, maxRetries: 1, maxDeniedCalls: 0 } };
    const config = { ...(await loadConfig()), evals };
    const solve: NightIo["solve"] = async (o) => ({ ...(await (base.solve ?? (() => Promise.reject(new Error("no solve"))))(o)), attempts: 3 });
    await main(["--night", s.night, "--plan", join(s.dir, "plan.json"), "--batches", "1"], s.io({ solve, config }));
    const [r] = await readReceipts(s.night);
    expect(r?.verdict).toBe("refused");
    expect(r?.reason).toBe("trajectory: 2 retries, the limit is 1");
    expect(r?.trajectoryScore).toBeCloseTo(0.83, 2);
    expect(s.gh.pulls).toHaveLength(0);
    const ledger = await new Ledger(join(s.night, "ledger.json")).entries();
    expect(ledger.find((e) => e.authorization.action === "refusal")?.authorization.metadata?.reason).toBe("trajectory: 2 retries, the limit is 1");
  });

  it("scores every batch but gates nothing before thresholds exist", async () => {
    const s = await setup();
    const config = { ...(await loadConfig()), evals: undefined };
    await main(["--night", s.night, "--plan", join(s.dir, "plan.json"), "--batches", "1"], s.io({ config }));
    const [r] = await readReceipts(s.night);
    expect(r?.verdict).toBe("accepted");
    expect(r?.trajectoryScore).toBe(1);
    expect(r?.checks.at(-1)).toMatchObject({ name: "trajectory", status: "skipped" });
  });

  it("passes a clean batch under the thresholds in the repo", async () => {
    const s = await setup();
    await main(["--night", s.night, "--plan", join(s.dir, "plan.json"), "--batches", "1"], s.io());
    const [r] = await readReceipts(s.night);
    expect(r?.verdict).toBe("accepted");
    expect(r?.checks.at(-1)).toMatchObject({ name: "trajectory", status: "passed" });
    expect(r?.pending).not.toContain("trajectory");
  });

  it("stops before the window, while someone is still there, when the local SonarQube is down", async () => {
    const s = await setup();
    let planned = false;
    const plan: NightIo["plan"] = () => {
      planned = true;
      return Promise.resolve();
    };
    const local = localSonar(() => Promise.reject(new Error("local SonarQube: status failed: fetch failed")));
    const io = s.io({ now: () => new Date("2026-12-19T17:00:00.000Z"), plan, local });
    expect(await main(["--scheduled", "--runs", join(s.dir, "runs")], io)).toBe(1);
    expect(s.lines).toContain("The local SonarQube is not up (local SonarQube: status failed: fetch failed). Start it, then start the night again");
    expect(planned).toBe(false);
    expect(local.closed).toBe(true);
    const ledger = await new Ledger(join(s.dir, "runs", "2026-12-20", "ledger.json")).entries();
    expect(ledger.at(-1)?.authorization.action).toBe("run.failed");
  });

  it("waits inside the window for the local SonarQube, then runs the night", async () => {
    const s = await setup();
    const { now, sleep } = fakeClock("2026-12-19T17:30:00.000Z"); // 23:00 IST
    // Down for the first check, starting for the next one, then up.
    const answers: (() => Promise<string>)[] = [() => Promise.reject(new Error("fetch failed")), () => Promise.resolve("STARTING")];
    const status = (): Promise<string> => (answers.shift() ?? (() => Promise.resolve("UP")))();
    const plan: NightIo["plan"] = async (nightDir) => {
      await mkdir(join(nightDir, ".state"), { recursive: true });
      await writeFile(join(nightDir, ".state", "plan.json"), JSON.stringify(PLAN));
    };
    const io = s.io({ now, sleep, plan, local: localSonar(status), reportGithub: new GitHubClient({ token: TOKEN, repo: REPO, fetch: s.gh.fetch }) });
    expect(await main(["--scheduled", "--runs", join(s.dir, "runs")], io)).toBe(0);
    expect(s.lines).toContain("The local SonarQube is not up (fetch failed), so the crew waits for it");
    expect(s.lines).toContain("The local SonarQube is up again, so the night goes on");
    const night = join(s.dir, "runs", "2026-12-20");
    expect(await readReceipts(night)).toHaveLength(3);
    const checks = (await new Ledger(join(night, "ledger.json")).entries()).filter((e) => e.authorization.metadata?.step === "sonar check");
    expect(checks.map((e) => e.authorization.metadata?.outcome)).toEqual(["waiting", "up"]);
  });

  it("still writes the morning report, with the reason, when the local SonarQube stays down all night", async () => {
    const s = await setup();
    const { now, sleep, slept, at } = fakeClock("2026-12-19T17:30:00.000Z"); // 23:00 IST
    let planned = false;
    const plan: NightIo["plan"] = () => {
      planned = true;
      return Promise.resolve();
    };
    const local = localSonar(() => Promise.resolve("STARTING"));
    const io = s.io({ now, sleep, plan, local, reportGithub: new GitHubClient({ token: TOKEN, repo: REPO, fetch: s.gh.fetch }) });
    expect(await main(["--scheduled", "--runs", join(s.dir, "runs")], io)).toBe(0);
    expect(planned).toBe(false);
    expect(Math.max(...slept)).toBeLessThanOrEqual(60_000);
    expect(at()).toBe(Date.parse("2026-12-20T01:30:00.000Z"));
    const night = join(s.dir, "runs", "2026-12-20");
    expect(await readReceipts(night)).toHaveLength(0);
    const report = await readFile(join(night, "morning-report.md"), "utf8");
    expect(report).toContain("the local SonarQube was down from 2026-12-19T17:30:00.000Z until the window closed (it says STARTING)");
    expect(s.gh.issues).toHaveLength(1);
  });

  it("analyses main again before it plans, and plans on the last analysis when that fails", async () => {
    const s = await setup();
    const order: string[] = [];
    const plan: NightIo["plan"] = async (nightDir) => {
      order.push("plan");
      await mkdir(join(nightDir, ".state"), { recursive: true });
      await writeFile(join(nightDir, ".state", "plan.json"), JSON.stringify(PLAN));
    };
    const refresh = (): Promise<{ taskId: string; baseSha: string }> => {
      order.push("refresh");
      return Promise.resolve({ taskId: "task-7", baseSha: "abcdef1234567" });
    };
    const reportGithub = new GitHubClient({ token: TOKEN, repo: REPO, fetch: s.gh.fetch });
    const runs = join(s.dir, "runs");
    expect(await main(["--trial", "30", "--runs", runs], s.io({ plan, refresh, reportGithub }))).toBe(0);
    expect(order).toEqual(["refresh", "plan"]);
    expect(s.lines).toContain("Analysed main at abcdef1 again before planning, task task-7");
    const ledger = await new Ledger(join(runs, "2026-12-19-trial", "ledger.json")).entries();
    const refreshed = ledger.filter((e) => e.authorization.metadata?.step === "refresh").map((e) => e.authorization.action);
    expect(refreshed).toEqual(["scan.local", "step.completed"]);
    expect(ledger.find((e) => e.authorization.metadata?.sonarTaskId === "task-7")?.authorization.metadata).toMatchObject({ baseSha: "abcdef1234567" });

    const other = await setup();
    const failing = (): Promise<never> => Promise.reject(new Error("scanner exited with code 1 in MoonBase"));
    const io = other.io({ plan, refresh: failing, reportGithub: new GitHubClient({ token: TOKEN, repo: REPO, fetch: other.gh.fetch }) });
    expect(await main(["--trial", "30", "--runs", join(other.dir, "runs")], io)).toBe(0);
    expect(other.lines).toContain("Could not analyse main again, so the plan uses the last analysis: scanner exited with code 1 in target-app");
    expect(await readReceipts(join(other.dir, "runs", "2026-12-19-trial"))).toHaveLength(3);
  });

  it("analyses a fresh checkout of origin/main with the clone's node_modules linked, then removes it", async () => {
    const s = await setup();
    const root = await mkdtemp(join(tmpdir(), "pawl-refresh-"));
    const origin = join(root, "origin.git");
    const seed = join(root, "seed");
    const repo = join(root, "repo");
    await mkdir(origin);
    await git(origin, "init", "--quiet", "--bare", "-b", "main");
    await mkdir(join(seed, "src"), { recursive: true });
    await git(seed, "init", "--quiet", "-b", "main");
    await writeFile(join(seed, ".gitignore"), "/node_modules\n");
    await writeFile(join(seed, "src", "a.ts"), "export const a = 1;\n");
    await git(seed, "add", "-A");
    await git(seed, "-c", "user.name=t", "-c", "user.email=t@localhost", "commit", "--quiet", "-m", "seed");
    await git(seed, "remote", "add", "origin", origin);
    await git(seed, "push", "--quiet", "origin", "main");
    await git(root, "clone", "--quiet", origin, repo);
    await mkdir(join(repo, "node_modules"));
    const scanned: { linked: boolean; project: string | undefined }[] = [];
    const scanRunner: NonNullable<NightIo["scanRunner"]> = async (_command, args) => {
      const arg = (name: string): string | undefined => args.find((a) => a.startsWith(`-D${name}=`))?.slice(name.length + 3);
      const dir = arg("sonar.projectBaseDir") ?? "";
      scanned.push({ linked: (await lstat(join(dir, "node_modules"))).isSymbolicLink(), project: arg("sonar.projectKey") });
      const work = arg("sonar.working.directory") ?? "";
      await mkdir(work, { recursive: true });
      await writeFile(join(work, "report-task.txt"), "ceTaskId=task-real\n");
      return 0;
    };
    const local = { ...localSonar(), analysisTask: (id: string) => Promise.resolve({ id, status: "SUCCESS" as const, analysisId: "a1", error: null }) };
    const plan: NightIo["plan"] = async (nightDir) => {
      await mkdir(join(nightDir, ".state"), { recursive: true });
      await writeFile(join(nightDir, ".state", "plan.json"), JSON.stringify(PLAN));
    };
    // No refresh fake here, so the real refresh runs with only the scanner faked.
    const io: NightIo = { ...s.io({ plan, scanRunner, local, reportGithub: new GitHubClient({ token: TOKEN, repo: REPO, fetch: s.gh.fetch }) }) };
    delete (io as { refresh?: unknown }).refresh;
    await main(["--trial", "30", "--runs", join(s.dir, "runs")], { ...io, env: { ...io.env, TARGET_APP_PATH: repo } });
    expect(scanned).toEqual([{ linked: true, project: "candidates" }]);
    const sha = (await git(repo, "rev-parse", "origin/main")).trim();
    expect(s.lines).toContain(`Analysed main at ${sha.slice(0, 7)} again before planning, task task-real`);
    expect((await git(repo, "worktree", "list")).trim().split("\n")).toHaveLength(1);
  });

  it("never analyses main when the firewall denies a local scan, and not again on a resume", async () => {
    const s = await setup();
    let refreshes = 0;
    const refresh = (): Promise<{ taskId: string; baseSha: string }> => {
      refreshes += 1;
      return Promise.resolve({ taskId: "t", baseSha: "abcdef1" });
    };
    const plan: NightIo["plan"] = async (nightDir) => {
      await mkdir(join(nightDir, ".state"), { recursive: true });
      await writeFile(join(nightDir, ".state", "plan.json"), JSON.stringify(PLAN));
    };
    const base = await loadConfig();
    const config = { ...base, toolFirewall: { ...base.toolFirewall, allow: base.toolFirewall.allow.filter((t) => t !== "scan.local") } };
    const reportGithub = new GitHubClient({ token: TOKEN, repo: REPO, fetch: s.gh.fetch });
    const runs = join(s.dir, "runs");
    await main(["--trial", "30", "--runs", runs], s.io({ plan, refresh, reportGithub, config }));
    expect(refreshes).toBe(0);
    const ledger = await new Ledger(join(runs, "2026-12-19-trial", "ledger.json")).entries();
    expect(ledger.some((e) => e.authorization.action === "scan.local" && e.authorization.decision === "deny")).toBe(true);

    const again = await setup();
    const io = again.io({ plan, refresh, reportGithub: new GitHubClient({ token: TOKEN, repo: REPO, fetch: again.gh.fetch }) });
    await main(["--trial", "30", "--runs", join(again.dir, "runs")], io);
    await main(["--trial", "30", "--runs", join(again.dir, "runs")], io);
    expect(refreshes).toBe(1);
  });

  it("gives a labelled trial its own folder, so a second trial on the same day does new work", async () => {
    const s = await setup();
    const runs = join(s.dir, "runs");
    const plan: NightIo["plan"] = async (nightDir) => {
      await mkdir(join(nightDir, ".state"), { recursive: true });
      await writeFile(join(nightDir, ".state", "plan.json"), JSON.stringify(PLAN));
    };
    const io = s.io({ plan, reportGithub: new GitHubClient({ token: TOKEN, repo: REPO, fetch: s.gh.fetch }) });
    expect(await main(["--trial", "30", "--label", "b", "--runs", runs], io)).toBe(0);
    expect(await readReceipts(join(runs, "2026-12-19-trial-b"))).toHaveLength(3);
    expect(s.gh.issues[0]?.title).toBe("Pawl morning report 2026-12-19-trial-b: 3 fixes verified, 0 refused");
  });

  it("resumes inside the window with the plan it already made", async () => {
    const s = await setup();
    const runs = join(s.dir, "runs");
    let plans = 0;
    const plan: NightIo["plan"] = async (nightDir) => {
      plans += 1;
      await mkdir(join(nightDir, ".state"), { recursive: true });
      await writeFile(join(nightDir, ".state", "plan.json"), JSON.stringify(PLAN));
    };
    const io = s.io({ plan, reportGithub: new GitHubClient({ token: TOKEN, repo: REPO, fetch: s.gh.fetch }) });
    await main(["--trial", "30", "--runs", runs], io);
    await main(["--trial", "30", "--runs", runs], io);
    expect(plans).toBe(1);
    const ledger = await new Ledger(join(runs, "2026-12-19-trial", "ledger.json")).entries();
    expect(ledger.filter((e) => e.authorization.action === "run.resumed")).toHaveLength(1);
  });
});

async function listFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await listFiles(path)));
    else out.push(path);
  }
  return out;
}

describe("rule activation", () => {
  const CLEARED = "typescript:S4634";
  const CONFIG = "const eslintConfig = [\n  ...compat.extends(\"next/core-web-vitals\"),\n];\n\nexport default eslintConfig;\n";
  const proof = (over: Partial<ActivationProof> = {}): ActivationProof => ({
    rule: CLEARED,
    eslintRule: "sonarjs/prefer-promise-shorthand",
    idempotencyKey: `${CLEARED}:activate`,
    baseSha: "9da015b0000",
    ready: true,
    reason: null,
    violationsOnMain: 0,
    sonarTaskId: "task-1",
    tests: { run: 223, passed: 223 },
    checks: [{ name: "sonarqube", status: "passed", evidence: "fresh analysis of /code/MoonBase finds no open violation" }],
    files: [{ path: "eslint.config.mjs", content: "// MoonBase config" }],
    createdAt: "2026-12-19T03:00:00.000Z",
    ...over,
  });

  async function trial(over: Partial<NightIo> = {}, prove: NightIo["prove"] = () => Promise.resolve([proof()]), before?: (s: Setup) => void) {
    const s = await setup();
    const runs = join(s.dir, "runs");
    const plan: NightIo["plan"] = async (nightDir) => {
      await mkdir(join(nightDir, ".state"), { recursive: true });
      await writeFile(join(nightDir, ".state", "plan.json"), JSON.stringify(PLAN));
    };
    await saveLadder(join(s.dir, "ladder.json"), ensureRule(emptyLadder(), CLEARED, new Date("2026-12-18T03:00:00.000Z")));
    s.gh.closedPulls.push({ number: 40, html_url: "u", node_id: "n", body: `Pawl-Key: ${CLEARED}:aaa`, merged_at: "2026-12-18T05:00:00Z", merge_commit_sha: "m40" });
    s.gh.files.set("eslint.config.mjs", CONFIG);
    before?.(s);
    const seen: Parameters<NonNullable<NightIo["prove"]>>[0][] = [];
    const io = s.io({
      plan,
      prove: (input) => {
        seen.push(input);
        return prove(input);
      },
      reportGithub: new GitHubClient({ token: TOKEN, repo: REPO, fetch: s.gh.fetch }),
      ...over,
    });
    expect(await main(["--trial", "30", "--runs", runs], io)).toBe(0);
    return { s, seen, io, runs, night: join(runs, "2026-12-19-trial") };
  }

  it("traces each batch to Future AGI Observe and keeps the trace id in its receipt", async () => {
    const spans: { name: string; attributes: Record<string, unknown> }[] = [];
    let shutDown = 0;
    const tracing: NonNullable<NightIo["tracing"]> = {
      enabled: true,
      reason: "tracing on",
      span: (name, attributes, fn) => {
        const record = { name, attributes: { ...attributes } as Record<string, unknown> };
        spans.push(record);
        return fn({ traceId: `trace-${String(spans.length)}`, setAttribute: (k, v) => { record.attributes[k] = v; } });
      },
      shutdown: () => {
        shutDown += 1;
        return Promise.resolve();
      },
    };
    const { night } = await trial({ tracing });
    const receipts = await readReceipts(night);
    expect(spans).toHaveLength(receipts.length);
    expect(new Set(receipts.map((r) => r.observeTraceId))).toEqual(new Set(spans.map((_, i) => `trace-${String(i + 1)}`)));
    expect(receipts.every((r) => !r.pending.includes("observeTraceId"))).toBe(true);
    const [first] = spans;
    expect(first?.name).toBe("pawl.batch");
    expect(first?.attributes).toMatchObject({ verdict: "accepted", rule: receipts[0]?.rule, omegaRunId: receipts[0]?.omegaRunId });
    expect(JSON.stringify(spans)).not.toMatch(/src\/|MoonBase/);
    expect(shutDown).toBe(1);
    // Without the keys tracing is off, says so once and the receipts mark the trace as pending.
    const off = await trial();
    expect(off.s.lines).toContain("tracing off, FI_API_KEY and FI_SECRET_KEY not set");
    expect((await readReceipts(off.night)).every((r) => r.observeTraceId === null)).toBe(true);
  });

  it("goes on when a pull request cannot be opened, and opens it on the next pass", async () => {
    let cleaned = 0;
    const fake: { gh?: Setup["gh"] } = {};
    const { s, night } = await trial(
      {
        // The batch is settled by the time its worktree is cleaned up. The next GitHub call is the PR step.
        cleanup: () => {
          cleaned += 1;
          if (cleaned === 1 && fake.gh !== undefined) fake.gh.failNext = { status: 422, message: "Validation Failed" };
          return Promise.resolve();
        },
      },
      undefined,
      (setupOfRun) => {
        fake.gh = setupOfRun.gh;
      },
    );
    expect(s.lines.some((l) => l.startsWith("A pull request was not opened and will be tried again"))).toBe(true);
    expect(s.lines.some((l) => l.includes("is stale"))).toBe(false);
    const receipts = await readReceipts(night);
    expect(receipts.filter((r) => r.verdict === "accepted").every((r) => r.prNumber !== null)).toBe(true);
  });

  it("does not prove a rule again when the same night is started again", async () => {
    const { seen, io, runs } = await trial();
    expect(seen).toHaveLength(1);
    expect(await main(["--trial", "30", "--runs", runs], io)).toBe(0);
    expect(seen).toHaveLength(1);
  });

  it("proves a cleared rule inside the window and opens its activation PR after it", async () => {
    const { s, seen, night } = await trial();
    expect(seen).toEqual([{ rules: [CLEARED], enforced: [], mergedFixes: new Map([[CLEARED, ["m40"]]]) }]);
    expect(s.lines).toContain(`${CLEARED}: ready to switch on`);
    const activation = s.gh.pulls.find((p) => p.body.includes(`Pawl-Key: ${CLEARED}:activate`));
    expect(activation).toMatchObject({ draft: false, labels: ["pawl-activation"] });
    expect(s.lines).toContain(`${CLEARED}: target app activation PR #${activation?.number ?? 0} opened`);
    const shown = await readFile(join(night, "activation", "typescript-S4634.json"), "utf8");
    expect(shown).not.toContain("MoonBase");
    expect(JSON.parse(shown)).toMatchObject({ files: ["eslint.config.mjs"], prNumber: activation?.number });
    expect(await readFile(join(night, ".state", "activation", "typescript-S4634.json"), "utf8")).toContain("// MoonBase config");
    const report = await readFile(join(night, "morning-report.md"), "utf8");
    expect(report).toContain(`* Switch on \`${CLEARED}\`: merge target app PR #${activation?.number ?? 0}`);
    expect(report.split("\n")[2]).toContain("1 rule ready to switch on");
  });

  it("says why a cleared rule is not ready, and opens no PR for it", async () => {
    const { s, night } = await trial({}, () => Promise.resolve([proof({ ready: false, reason: "ratchet: no merged fix reverts cleanly on main" })]));
    expect(s.lines).toContain(`${CLEARED}: not ready to switch on, ratchet: no merged fix reverts cleanly on main`);
    expect(s.gh.pulls.some((p) => p.body.includes(":activate"))).toBe(false);
    expect(await readFile(join(night, "morning-report.md"), "utf8")).toContain("not ready to switch on: ratchet");
  });

  it("checks nothing while an activation PR is still open, and nothing without a merged fix", async () => {
    let proved = 0;
    const prove: NightIo["prove"] = () => {
      proved += 1;
      return Promise.resolve([]);
    };
    const open = await trial({}, prove, (s) => {
      s.gh.pulls.push({ number: 77, html_url: "u", node_id: "n", draft: false, body: `Pawl-Key: ${CLEARED}:activate`, head: "h", labels: [] });
    });
    expect(open.s.lines).toContain("An activation PR is still open, so no rule is checked for switching on tonight");
    await trial({}, prove, (s) => {
      s.gh.closedPulls.length = 0;
    });
    expect(proved).toBe(0);
  });

  it("goes on with the night when the proof fails, and when the firewall denies the PR", async () => {
    const failed = await trial({}, () => Promise.reject(new Error("npm ci failed in /code/MoonBase")));
    expect(failed.s.lines).toContain("Could not check rules for switching on: npm ci failed in /code/target-app");
    expect(await readReceipts(failed.night)).toHaveLength(3);
    const config = { ...(await loadConfig()) };
    const denied = await trial({ config: { ...config, toolFirewall: { ...config.toolFirewall, morningOnly: [] } } });
    expect(denied.s.lines).toContain(`${CLEARED}: no activation PR: the firewall denied github.activationPr.create`);
  });

  it("sends the phone summary when Telegram is set up, and logs a failure", async () => {
    const env = (await setup()).io().env;
    const ok: typeof fetch = () => Promise.resolve(Response.json({ ok: true, result: { message_id: 1 } }));
    const sent = await trial({ env: { ...env, TELEGRAM_BOT_TOKEN: "1:x", TELEGRAM_CHAT_ID: "42" }, phoneFetch: ok });
    expect(sent.s.lines).toContain("Phone summary sent");
    const refused: typeof fetch = () => Promise.resolve(Response.json({ ok: false, description: "chat not found" }, { status: 400 }));
    const failed = await trial({ env: { ...env, TELEGRAM_BOT_TOKEN: "1:x", TELEGRAM_CHAT_ID: "42" }, phoneFetch: refused });
    expect(failed.s.lines.some((l) => l.startsWith("Phone summary not sent"))).toBe(true);
    // With the voice note on, the night leaves the one morning message to it.
    const quiet = await trial({ env: { ...env, TELEGRAM_BOT_TOKEN: "1:x", TELEGRAM_CHAT_ID: "42", PAWL_PHONE_VIA: "voice" }, phoneFetch: () => Promise.reject(new Error("must not be called")) });
    expect(quiet.s.lines).toContain("The phone handover goes out with the voice note");
    expect(quiet.s.lines).not.toContain("Phone summary sent");
  });

  it("before a night, enforces a rule whose activation PR you merged and keeps the profile in step", async () => {
    const s = await setup();
    let clock = Date.parse("2026-12-19T17:29:00.000Z"); // 22:59 IST
    const now = (): Date => new Date(clock);
    const sleep = (ms: number): Promise<void> => {
      clock += ms;
      return Promise.resolve();
    };
    const plan: NightIo["plan"] = async (nightDir) => {
      await mkdir(join(nightDir, ".state"), { recursive: true });
      await writeFile(join(nightDir, ".state", "plan.json"), JSON.stringify(PLAN));
    };
    await saveLadder(join(s.dir, "ladder.json"), ensureRule(emptyLadder(), CLEARED, new Date("2026-12-18T03:00:00.000Z")));
    s.gh.files.set("eslint.config.mjs", CONFIG.replace("];", '  // pawl: enforced rules start\n  { plugins: { sonarjs }, rules: { "sonarjs/prefer-promise-shorthand": "error" } },\n  // pawl: enforced rules end\n];'));
    s.gh.closedPulls.push({ number: 41, html_url: "u", node_id: "n", body: `Pawl-Key: ${CLEARED}:activate`, merged_at: "2026-12-19T05:00:00Z", merge_commit_sha: "m41" });
    const profile: string[] = [];
    const profiles: ProfileWriter = {
      ensureProfile: () => Promise.resolve("p1"),
      activeRules: () => Promise.resolve([]),
      setRuleActive: (_k, rule, active) => {
        profile.push(`${active ? "on" : "off"} ${rule}`);
        return Promise.resolve();
      },
    };
    const io = s.io({ now, sleep, plan, profiles, prove: () => Promise.resolve([]), reportGithub: new GitHubClient({ token: TOKEN, repo: REPO, fetch: s.gh.fetch }) });
    expect(await main(["--scheduled", "--runs", join(s.dir, "runs")], io)).toBe(0);
    expect(stateOf(await loadLadder(join(s.dir, "ladder.json")), CLEARED)).toBe("enforced");
    expect(s.lines).toContain(`${CLEARED} is enforced: you merged activation PR #41`);
    expect(s.lines).toContain(`${CLEARED} added to the Pawl enforced profile`);
    expect(profile).toEqual([`on ${CLEARED}`]);
    const ledger = await new Ledger(join(s.dir, "runs", "2026-12-20", "ledger.json")).entries();
    expect(ledger.some((e) => e.authorization.action === "sonar.profile.write" && e.authorization.decision === "allow")).toBe(true);
  });

  it("goes on with the night when main's ESLint config cannot be read", async () => {
    const s = await setup();
    let clock = Date.parse("2026-12-19T17:29:30.000Z");
    const plan: NightIo["plan"] = async (nightDir) => {
      await mkdir(join(nightDir, ".state"), { recursive: true });
      await writeFile(join(nightDir, ".state", "plan.json"), JSON.stringify(PLAN));
    };
    // The first call on the target's GitHub before the night is the read of its ESLint config.
    s.gh.failNext = { status: 502, message: "bad gateway" };
    const reports = new FakeGitHub();
    const io = s.io({
      now: () => new Date(clock),
      sleep: (ms) => {
        clock += ms;
        return Promise.resolve();
      },
      plan,
      prove: () => Promise.resolve([]),
      reportGithub: new GitHubClient({ token: TOKEN, repo: REPO, fetch: reports.fetch }),
    });
    expect(await main(["--scheduled", "--runs", join(s.dir, "runs")], io)).toBe(0);
    const line = s.lines.find((l) => l.startsWith("Could not follow the ESLint config on main: GitHub GET"));
    expect(line).toContain("502");
    expect(line).not.toContain("MoonBase");
    expect(reports.issues).toHaveLength(1);
  });
});

describe("work hours and hand off", () => {
  const SIX_HOURS = { NIGHT_START: "00:00", NIGHT_END: "06:00" };

  async function night(startIso: string, hourPerBatch = true): Promise<{ s: Setup; io: NightIo; clock: () => number; runs: string }> {
    const s = await setup();
    let clock = Date.parse(startIso);
    const base = s.io();
    const solve: NightIo["solve"] = async (o) => {
      if (hourPerBatch) clock += 60 * 60 * 1000;
      return (base.solve ?? (() => Promise.reject(new Error("no solve"))))(o);
    };
    const plan: NightIo["plan"] = async (nightDir) => {
      await mkdir(join(nightDir, ".state"), { recursive: true });
      await writeFile(join(nightDir, ".state", "plan.json"), JSON.stringify(PLAN));
    };
    const io = s.io({
      env: { ...base.env, ...SIX_HOURS },
      now: () => new Date(clock),
      sleep: (ms) => {
        clock += ms;
        return Promise.resolve();
      },
      solve,
      plan,
      reportGithub: new GitHubClient({ token: TOKEN, repo: REPO, fetch: s.gh.fetch }),
    });
    return { s, io, clock: () => clock, runs: join(s.dir, "runs") };
  }

  it("hands the night over, goes on in a second start, and reports the whole night at 07:00", async () => {
    const { s, io, clock, runs } = await night("2026-12-21T17:00:00.000Z"); // 22:30 IST
    // Three batches paced over six hours start at 00:00, 02:00 and 04:00 IST. The hand off is at 01:30 IST,
    // before the second slot, so the first machine does one batch and waits for the hand off.
    expect(await main(["--scheduled", "--runs", runs, "--hand-off-at", "2026-12-21T20:00:00.000Z"], io)).toBe(0);
    expect(s.lines).toContain("Handed the night over at 2026-12-21T20:00:00.000Z after 1 batch. Start it again with this night folder to go on");
    expect(s.gh.pulls).toHaveLength(1);
    expect(s.gh.issues).toHaveLength(0);

    // The second start, on a fresh machine in the real workflow, picks up the saved state.
    expect(await main(["--scheduled", "--runs", runs], io)).toBe(0);
    const dir = join(runs, "2026-12-22");
    expect((await readReceipts(dir)).map((r) => r.batch)).toEqual(["S3358-01", "S3358-02", "S3358-03"]);
    expect(s.gh.pulls).toHaveLength(3);
    expect(s.gh.issues).toHaveLength(1);
    // Work ended at 06:00 IST, and the report waited for 07:00 IST.
    expect(clock()).toBeGreaterThanOrEqual(Date.parse("2026-12-22T01:30:00.000Z"));
    const report = await readFile(join(dir, "morning-report.md"), "utf8");
    expect(report).toContain("* Started 2026-12-21T18:30:00.000Z");
    expect(report).toContain("* Ended 2026-12-22T00:30:00.000Z");
    expect(report).toContain("* Handed over to a fresh start at 2026-12-21T20:00:00.000Z, as planned, and went on from the saved state");
    expect(report).toContain("* Batches started at even gaps across the work hours, as the safety file sets");
    expect(report).not.toContain("started again");
    const ledger = await new Ledger(join(dir, "ledger.json")).entries();
    expect(ledger.filter((e) => e.authorization.decision === "deny")).toHaveLength(0);
    // The second machine kept the pace: it waited for the 02:00 and 04:00 IST slots.
    const paced = ledger.filter((e) => e.authorization.metadata?.["step"] === "paced").map((e) => e.authorization.metadata?.["until"]);
    expect(paced).toEqual(["2026-12-21T20:30:00.000Z", "2026-12-21T22:30:00.000Z"]);
  });

  it("paces a trial when asked and keeps that pace after a hand over", async () => {
    const { s, io, clock, runs } = await night("2026-12-21T04:00:00.000Z"); // 09:30 IST, daytime
    // Three batches over a six hour trial start at 0, 2 and 4 hours. The hand over comes after 2.5 hours.
    expect(await main(["--trial", "360", "--label", "day", "--paced", "--runs", runs, "--hand-off-at", "2026-12-21T06:30:00.000Z"], io)).toBe(0);
    expect(s.gh.pulls).toHaveLength(2);
    expect(s.gh.issues).toHaveLength(0);
    // The second start is a new, shorter trial window. The saved hours keep the third batch at 4 hours.
    const left = Math.ceil((Date.parse("2026-12-21T10:00:00.000Z") - clock()) / 60_000);
    expect(await main(["--trial", String(left), "--label", "day", "--paced", "--runs", runs], io)).toBe(0);
    const dir = join(runs, "2026-12-21-trial-day");
    expect((await readReceipts(dir)).map((r) => r.batch)).toEqual(["S3358-01", "S3358-02", "S3358-03"]);
    expect(s.gh.issues).toHaveLength(1);
    const ledger = await new Ledger(join(dir, "ledger.json")).entries();
    const paced = ledger.filter((e) => e.authorization.metadata?.["step"] === "paced").map((e) => e.authorization.metadata?.["until"]);
    expect(paced).toEqual(["2026-12-21T06:00:00.000Z", "2026-12-21T08:00:00.000Z"]);
    expect(ledger.filter((e) => e.authorization.decision === "deny")).toHaveLength(0);
  });

  it("starts inside the quiet hours without touching the ladder", async () => {
    const { s, io, runs } = await night("2026-12-21T17:45:00.000Z", false); // 23:15 IST
    await saveLadder(join(s.dir, "ladder.json"), ensureRule(emptyLadder(), "typescript:S3358", new Date("2026-12-20T10:00:00.000Z")));
    expect(await main(["--scheduled", "--runs", runs], io)).toBe(0);
    expect(s.lines).toContain("Started inside the quiet hours, so decisions and promotions wait until after 07:00");
    expect(await readReceipts(join(runs, "2026-12-22"))).toHaveLength(3);
    const ledger = await new Ledger(join(runs, "2026-12-22", "ledger.json")).entries();
    expect(ledger.filter((e) => e.authorization.decision === "deny")).toHaveLength(0);
  });

  it("explains bad work hours and hand off times instead of running", async () => {
    const { s, io, runs } = await night("2026-12-21T17:00:00.000Z");
    const bad = s.io({ ...io, env: { ...io.env, NIGHT_END: "09:00" } });
    expect(await main(["--scheduled", "--runs", runs], bad)).toBe(1);
    expect(s.lines.at(-1)).toContain("NIGHT_START and NIGHT_END must fall between 23:00 and 07:00 IST");
    expect(await main(["--scheduled", "--runs", runs, "--hand-off-at", "soon"], io)).toBe(1);
    expect(s.lines.at(-1)).toBe('--hand-off-at needs an ISO time such as 2026-12-22T22:25:00Z, got "soon"');
    expect(await main(["--night", join(s.dir, "x"), "--prs-only", "--hand-off-at", "2026-12-22T00:00:00Z"], io)).toBe(1);
    expect(s.lines.at(-1)).toBe("--hand-off-at works only with --scheduled or --trial");
  });
});
