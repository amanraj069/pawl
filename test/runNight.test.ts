import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Ledger } from "../src/ledger.ts";
import { GitHubClient } from "../src/prs.ts";
import { readReceipts } from "../src/receipts.ts";
import type { SonarIssue, SonarSource } from "../src/sonar/client.ts";
import type { SolveOptions, SolveOutcome } from "../src/solver.ts";
import { SolverError } from "../src/solver.ts";
import type { Verification } from "../src/verifier.ts";
import { main, type NightIo } from "../scripts/run-night.ts";
import { FakeGitHub, REPO, solveOutcome, TOKEN, verification } from "./fixtures.ts";

const RULE = "typescript:S3358";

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

function localSonar(): SonarSource & { closed: boolean } {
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
    close: () => {
      source.closed = true;
      return Promise.resolve();
    },
  };
  return source;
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
    await writeFile(join(wt, file), "export const fixed = true;\n");
    await writeFile(join(options.outDir, "diff.patch"), `diff --git a/${file} b/${file}\n`);
    return solveOutcome({
      batchId: options.job.batchId,
      idempotencyKey: options.job.idempotencyKey,
      diff: { files: [file], added: 1, removed: 1, outsideBatch: [] },
      worktree: { dir: wt, branch: `pawl/x/${options.job.batchId}`, baseSha: "9da015b", kept: true },
      costUsd: 0.25,
    });
  };
  const io = (over: Partial<NightIo> = {}): NightIo => ({
    out: (line) => lines.push(line),
    env: ENV,
    now: () => new Date("2026-12-19T03:00:00.000Z"),
    solve,
    verify: () => Promise.resolve(verification()),
    github: new GitHubClient({ token: TOKEN, repo: REPO, fetch: gh.fetch }),
    local: localSonar(),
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
    expect(receipts.map((r) => [r.batch, r.verdict, r.prUrl])).toEqual([
      ["S3358-01", "accepted", `https://github.com/${REPO}/pull/1`],
      ["S3358-02", "accepted", `https://github.com/${REPO}/pull/2`],
      ["S3358-03", "accepted", `https://github.com/${REPO}/pull/3`],
    ]);
    expect(s.gh.pulls.map((p) => [p.draft, p.labels])).toEqual([
      [true, ["probation"]],
      [true, ["probation"]],
      [true, ["probation"]],
    ]);
    expect(s.cleaned).toEqual(["S3358-01", "S3358-02", "S3358-03"]);
    expect(s.lines.at(-1)).toBe("3 receipts, 3 accepted, 3 PRs opened");
    const changes = JSON.parse(await readFile(join(s.night, "batches", "S3358-01", "changes.json"), "utf8")) as { files: unknown[]; baseSha: string };
    expect(changes).toMatchObject({ baseSha: "9da015b", files: [{ path: "src/a.tsx", content: "export const fixed = true;\n" }] });
    const ledger = await new Ledger(join(s.night, "ledger.json")).entries();
    const actions = ledger.map((e) => e.authorization.action);
    expect(actions.filter((a) => a === "github.draftPr.create")).toHaveLength(3);
    expect(actions.at(-1)).toBe("run.completed");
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
    expect(s.lines.filter((l) => l.includes("already open, none made"))).toHaveLength(6);
    expect(s.lines.at(-1)).toBe("3 receipts, 3 accepted, 0 PRs opened");
  });

  it("writes a refusal receipt with its reason, logs it, and opens no PR for it", async () => {
    const s = await setup();
    const refused: Verification = verification({ accepted: false, reason: "anti-gaming: src/b.tsx line 3 adds NOSONAR" });
    const verify: NightIo["verify"] = (job) => Promise.resolve(job.batchId === "S3358-02" ? refused : verification());
    await main(["--night", s.night, "--plan", join(s.dir, "plan.json")], s.io({ verify }));
    const receipts = await readReceipts(s.night);
    expect(receipts[1]).toMatchObject({ verdict: "refused", reason: "anti-gaming: src/b.tsx line 3 adds NOSONAR", prUrl: null });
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

  it("stops at the budget and records the limit", async () => {
    const s = await setup();
    const base = s.io();
    const solve: NightIo["solve"] = async (o) => ({ ...(await (base.solve ?? (() => Promise.reject(new Error("no solve"))))(o)), costUsd: 1.5 });
    await main(["--night", s.night, "--plan", join(s.dir, "plan.json")], s.io({ solve }));
    expect(s.lines.some((l) => l.startsWith("S3358-02: stopped"))).toBe(true);
    expect((await readReceipts(s.night)).map((r) => r.batch)).toEqual(["S3358-01"]);
    const ledger = await new Ledger(join(s.night, "ledger.json")).entries();
    expect(ledger.some((e) => e.authorization.action === "budget.limit")).toBe(true);
    expect(s.cleaned).toEqual(["S3358-01", "S3358-02"]);
  });

  it("marks a failing batch for a retry and moves on", async () => {
    const s = await setup();
    const base = s.io();
    const solve: NightIo["solve"] = (o) =>
      o.job.batchId === "S3358-01" ? Promise.reject(new SolverError("Tirion exited with 75")) : (base.solve ?? (() => Promise.reject(new Error("no solve"))))(o);
    await main(["--night", s.night, "--plan", join(s.dir, "plan.json"), "--batches", "2"], s.io({ solve }));
    expect(s.lines).toContain("S3358-01: error, Tirion exited with 75");
    const queue = (await readFile(join(s.night, "queue.jsonl"), "utf8")).trim().split("\n");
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
});
