import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { plugTestResultSchema, type PlugTestResult } from "../src/site.ts";
import {
  analysisVerdict,
  atPoint,
  batchOfDir,
  checkRound,
  DOUBLE_BATCHES,
  DoubleSonar,
  duplicatePrs,
  KILL_POINTS,
  main,
  nightDirIn,
  passTable,
  readCalls,
  readGitHub,
  rerunSteps,
  roundPassed,
  roundPaths,
  runCrew,
  runRound,
  snapshot,
  TARGET_BATCH,
  type BatchState,
  type RoundResult,
  type Snapshot,
} from "../scripts/plug-test.ts";

const idle: BatchState = { solved: false, verified: false, passedChecks: [], analyses: {}, receipt: false, prNumber: null, tirionRunning: false };

function snap(target: Partial<BatchState>, pulls: Snapshot["pulls"] = [], calls = 0): Snapshot {
  return { batches: { [DOUBLE_BATCHES[0]]: { ...idle, receipt: true, prNumber: 1 }, [TARGET_BATCH]: { ...idle, ...target } }, calls, pulls };
}

const passed = (point: RoundResult["point"]): RoundResult => ({ point, killed: true, finished: "pass", noRerun: "pass", noDuplicatePr: "pass", leaseReturned: "pass", analysisPolled: "not needed", problems: [] });

describe("the crew against the plug test doubles", () => {
  it("runs a whole trial night, with every step once, one PR per batch and one report", async () => {
    const root = await mkdtemp(join(tmpdir(), "pawl-plug-test-"));
    const paths = roundPaths(root);
    const lines: string[] = [];
    expect(await runCrew(root, (l) => lines.push(l))).toBe(0);
    expect(lines.at(-1)).toBe("3 receipts, 3 accepted, 3 PRs open");
    const calls = readCalls(paths);
    expect(calls.filter((c) => c.kind === "tirion").map((c) => c.batch)).toEqual([...DOUBLE_BATCHES]);
    expect(calls.filter((c) => c.kind === "scan")).toHaveLength(6);
    const github = readGitHub(paths);
    expect(github.pulls).toHaveLength(3);
    expect(github.issues).toHaveLength(1);
    expect(duplicatePrs(github)).toEqual([]);

    const end = await snapshot(paths);
    expect(Object.values(end.batches).every((b) => b.receipt && b.prNumber !== null)).toBe(true);
    const clean = await checkRound(paths, "random", null, 0);
    expect(roundPassed(clean)).toBe(true);
    expect(clean.killed).toBe(false);
    const missed = await checkRound(paths, "PR creation", null, 1);
    expect(missed.finished).toBe("fail");
    expect(missed.problems).toEqual(["the crew never reached PR creation", "the restarted crew exited with 1"]);
    await rm(root, { recursive: true, force: true });
  });

  it("kills the crew while a PR is being created, restarts it and finds no duplicate", async () => {
    const result = await runRound("PR creation");
    expect(result.problems).toEqual([]);
    expect(roundPassed(result)).toBe(true);
    expect(result.killed).toBe(true);
  }, 60_000);

  it("labels its SonarQube double and refuses what it does not offer", async () => {
    const root = await mkdtemp(join(tmpdir(), "pawl-plug-test-"));
    const sonar = new DoubleSonar(roundPaths(root));
    expect(sonar.name).toBe("plug test double SonarQube");
    await expect(sonar.analysisTask("no-such-task")).rejects.toThrow("HTTP 404");
    expect(() => sonar.getRule()).toThrow("does not read rules");
    expect(() => sonar.qualityGate()).toThrow("does not read quality gates");
    expect(() => sonar.measureHistory()).toThrow("does not read measures");
    expect(nightDirIn(join(root, "missing"))).toBeNull();
    await rm(root, { recursive: true, force: true });
  });
});

describe("reading the kill points", () => {
  it("knows each named point from what the crew wrote", () => {
    expect(atPoint("mid Tirion run", snap({ tirionRunning: true }))).toBe(true);
    expect(atPoint("mid Tirion run", snap({ solved: true }))).toBe(false);
    expect(atPoint("between verify and PR", snap({ solved: true, verified: true }))).toBe(true);
    expect(atPoint("analysis pending", snap({ solved: true, analyses: { after: { taskId: "t", fingerprint: "f", starts: 1 } } }))).toBe(true);
    expect(atPoint("analysis pending", snap({ solved: true, passedChecks: ["sonarqube"], analyses: { after: { taskId: "t", fingerprint: "f", starts: 1 } } }))).toBe(false);
    expect(atPoint("random", snap({ tirionRunning: true }))).toBe(false);
    expect(atPoint("mid Tirion run", { batches: {}, calls: 0, pulls: [] })).toBe(false);
  });

  it("tells a PR the crew never heard about from one it recorded", async () => {
    const root = await mkdtemp(join(tmpdir(), "pawl-plug-test-"));
    await runCrew(root, () => undefined);
    const end = await snapshot(roundPaths(root));
    const key = end.pulls.find((p) => p.number === 2)?.key ?? null;
    expect(atPoint("PR creation", snap({ verified: true }, [{ number: 2, key }]))).toBe(true);
    expect(atPoint("PR creation", snap({ verified: true, prNumber: 2 }, [{ number: 2, key }]))).toBe(false);
    expect(atPoint("between verify and PR", snap({ verified: true }, [{ number: 2, key }]))).toBe(false);
    await rm(root, { recursive: true, force: true });
  });

  it("finds the batch of a worktree or its base checkout", () => {
    expect(batchOfDir(`/w/${TARGET_BATCH}-ab12cd34`)).toBe(TARGET_BATCH);
    expect(batchOfDir(`/w/${TARGET_BATCH}-ab12cd34-base`)).toBe(TARGET_BATCH);
    expect(batchOfDir("/w/other")).toBe("other");
  });
});

describe("checking a round", () => {
  it("flags a saved step that ran again", () => {
    const before = snap({ solved: true, passedChecks: ["build"] });
    expect(rerunSteps(before, [{ kind: "runSpecs", batch: TARGET_BATCH }])).toEqual([]);
    expect(rerunSteps(before, [{ kind: "tirion", batch: TARGET_BATCH }, { kind: "lint", batch: TARGET_BATCH }])).toEqual([
      `${TARGET_BATCH}: Tirion ran again after its change was saved`,
      `${TARGET_BATCH}: the build check ran again after it passed`,
    ]);
    expect(rerunSteps(before, [{ kind: "scan", batch: DOUBLE_BATCHES[0] }])).toEqual([`${DOUBLE_BATCHES[0]}: the sonarqube check ran again after it passed`]);
  });

  it("passes an analysis polled again and fails one started over", () => {
    const saved = { taskId: "t1", fingerprint: "f", starts: 1 };
    const before = snap({ solved: true, analyses: { after: saved } });
    expect(analysisVerdict(before, snap({ analyses: { after: saved } }), "analysis pending")).toEqual({ verdict: "pass", problems: [] });
    expect(analysisVerdict(before, snap({ analyses: { after: { ...saved, taskId: "t2", starts: 2 } } }), "random").verdict).toBe("fail");
    expect(analysisVerdict(snap({}), snap({}), "random")).toEqual({ verdict: "not needed", problems: [] });
    expect(analysisVerdict(snap({}), snap({}), "analysis pending")).toEqual({ verdict: "fail", problems: ["no analysis was pending at the kill"] });
  });

  it("flags two PRs for one key and a second morning report", () => {
    const body = "Pawl-Key: typescript:S3358:abc";
    const store = { pulls: [1, 2].map((number) => ({ number, body, head: "h", draft: true, labels: [] })), issues: [1, 2].map((number) => ({ number, title: "t", body: "b" })), refs: {}, labels: [], sha: 0 };
    expect(duplicatePrs(store)).toEqual(["typescript:S3358:abc has more than one PR", "2 morning reports instead of one"]);
  });

  it("prints the pass table from the plan", () => {
    const table = passTable([passed("mid Tirion run"), { ...passed("random"), killed: false }]);
    expect(table).toContain("| Kill point | No finished step ran again | No duplicate PR | Lease returned to the queue | Analysis polled, not restarted | Crew finished |");
    expect(table).toContain("| mid Tirion run | pass | pass | pass | not needed | pass |");
    expect(table).toContain("| random (finished first) |");
  });
});

describe("main", () => {
  it("runs every kill point and counts clean runs in a row", async () => {
    const lines: string[] = [];
    const seen: string[] = [];
    const round = (point: RoundResult["point"]): Promise<RoundResult> => { seen.push(point); return Promise.resolve(passed(point)); };
    expect(await main(["--times", "2"], { out: (l) => lines.push(l), round })).toBe(0);
    expect(seen).toEqual([...KILL_POINTS, ...KILL_POINTS]);
    expect(lines[0]).toContain("labelled test doubles");
    expect(lines.at(-1)).toBe("2 clean runs in a row");
  });

  it("saves a result the dashboard can read", async () => {
    const saved: PlugTestResult[] = [];
    const round = (point: RoundResult["point"]): Promise<RoundResult> =>
      Promise.resolve(point === "random" ? { ...passed(point), noRerun: "fail", problems: ["Tirion ran again"] } : passed(point));
    const now = () => new Date("2026-12-19T10:00:00.000Z");
    expect(await main(["--times", "3"], { out: () => undefined, round, now, save: (r) => { saved.push(r); return Promise.resolve(); } })).toBe(1);
    const result = plugTestResultSchema.parse(saved[0]);
    expect(result).toMatchObject({ mode: "quick", runsAsked: 3, cleanRuns: 0, passed: false, startedAt: "2026-12-19T10:00:00.000Z" });
    expect(result.runs).toHaveLength(1);
    expect(result.runs[0]?.rounds.map((r) => r.point)).toEqual([...KILL_POINTS]);
  });

  it("stops at the first failed run and says why", async () => {
    const lines: string[] = [];
    const round = (point: RoundResult["point"]): Promise<RoundResult> =>
      Promise.resolve(point === "analysis pending" ? { ...passed(point), analysisPolled: "fail", problems: ["started again"] } : passed(point));
    expect(await main(["--times", "x"], { out: (l) => lines.push(l), round })).toBe(1);
    expect(lines).toContain("* analysis pending: started again");
    expect(lines.at(-1)).toBe("Run 1 failed after 0 clean runs in a row");
  });

  it("does not pretend to have a real mode yet", async () => {
    const lines: string[] = [];
    expect(await main(["--real"], { out: (l) => lines.push(l) })).toBe(1);
    expect(lines[0]).toContain("Real mode is not built yet");
  });
});
