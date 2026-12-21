import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sonarjs from "eslint-plugin-sonarjs";
import { describe, expect, it, vi } from "vitest";
import { main } from "../scripts/plan.ts";
import { parseConfig, type PawlConfig } from "../src/config.ts";
import { idempotencyKey } from "../src/queue.ts";
import { buildReceipt, writeReceipt } from "../src/receipts.ts";
import { solveOutcome, verification } from "./fixtures.ts";
import {
  averageBatchUsd,
  batchesPerRule,
  buildPlan,
  DEFAULT_EFFORT_MINUTES,
  formatPlan,
  impactWeight,
  isAllowedPath,
  loadCandidates,
  parseCandidates,
  plural,
  scoreRule,
  writePlan,
  type CandidateRule,
  type NightPlan,
} from "../src/planner.ts";
import type { Impact, SonarIssue, SonarRule, SonarSource } from "../src/sonar/client.ts";

const CONFIG: PawlConfig = parseConfig(`
allowedPaths: ["src/**", "app/**"]
deniedPaths: ["**/*.test.ts"]
maxPrsPerNight: 4
maxLinesPerPr: 200
budget: { maxRunUsdPerNight: 8, maxRunUsdPerRule: 2 }
toolFirewall: { default: deny, allow: [sonar.read] }
pauseLabel: pawl-pause
`);

const NOW = (): Date => new Date("2026-12-21T17:30:00.000Z");
const M = (severity: Impact["severity"]): Impact => ({ softwareQuality: "MAINTAINABILITY", severity });
const R = (severity: Impact["severity"]): Impact => ({ softwareQuality: "RELIABILITY", severity });
const SEC = (severity: Impact["severity"]): Impact => ({ softwareQuality: "SECURITY", severity });

function issues(rule: string, files: Record<string, number>): SonarIssue[] {
  return Object.entries(files).flatMap(([file, count]) =>
    Array.from({ length: count }, (_, i) => ({ key: `${rule}-${file}-${i}`, rule, file, line: i + 1, message: "m", status: "OPEN" })),
  );
}

/** A source with its issue search spy kept as a plain property, so tests can assert on it. */
function fakeSource(name: string, all: SonarIssue[], rules: Record<string, Partial<SonarRule>> = {}): SonarSource & { searchSpy: ReturnType<typeof vi.fn> } {
  const searchIssues = vi.fn((_project: string, query?: { rules?: readonly string[] }) =>
    Promise.resolve(query?.rules === undefined ? all : all.filter((i) => query.rules?.includes(i.rule))),
  );
  return {
    name,
    searchIssues,
    searchSpy: searchIssues,
    getRule: (key) => {
      const rule = rules[key];
      if (rule === undefined) return Promise.reject(new Error(`no rule ${key}`));
      return Promise.resolve({ key, name: `Rule ${key}`, impacts: [], effortMinutes: 5, ...rule });
    },
    qualityGate: () => Promise.resolve({ status: "OK", failedConditions: [] }),
    measureHistory: () => Promise.resolve([]),
    analysisTask: () => Promise.reject(new Error("unused")),
  };
}

const CANDIDATES: CandidateRule[] = [
  { key: "typescript:S3358", name: "Ternary operators should not be nested" },
  { key: "typescript:S3776", name: "Cognitive Complexity of functions should not be too high" },
  { key: "typescript:S1854", name: "Unused assignments should be removed" },
  { key: "typescript:S9999", name: "A clean rule" },
];

describe("impactWeight", () => {
  it("uses the weights from PLAN 4.1", () => {
    expect(impactWeight([SEC("HIGH")])).toEqual({ weight: 5, impact: "SECURITY:HIGH" });
    expect(impactWeight([R("HIGH")]).weight).toBe(4);
    expect(impactWeight([SEC("MEDIUM")]).weight).toBe(3);
    expect(impactWeight([R("MEDIUM")]).weight).toBe(2);
    expect(impactWeight([M("MEDIUM")]).weight).toBe(1);
  });

  it("weighs maintainability high at 2 and reliability low at 0.5", () => {
    expect(impactWeight([M("HIGH")])).toEqual({ weight: 2, impact: "MAINTAINABILITY:HIGH" });
    expect(impactWeight([R("LOW")])).toEqual({ weight: 0.5, impact: "RELIABILITY:LOW" });
  });

  it("counts blocker as high", () => {
    expect(impactWeight([SEC("BLOCKER")]).weight).toBe(5);
    expect(impactWeight([M("BLOCKER")]).weight).toBe(2);
  });

  it("takes the highest of several impacts", () => {
    expect(impactWeight([M("MEDIUM"), R("HIGH"), M("HIGH")])).toEqual({ weight: 4, impact: "RELIABILITY:HIGH" });
  });

  it("gives pure style no weight", () => {
    expect(impactWeight([M("LOW"), M("INFO"), SEC("LOW")])).toEqual({ weight: 0, impact: null });
    expect(impactWeight([])).toEqual({ weight: 0, impact: null });
  });
});

describe("scoreRule", () => {
  it("is weight times violations over effort", () => {
    expect(scoreRule(1, 175, 5)).toBe(35);
    expect(scoreRule(2, 45, 5)).toBe(18);
  });

  it("never divides by less than one minute", () => {
    expect(scoreRule(2, 3, 0)).toBe(6);
  });
});

describe("isAllowedPath", () => {
  it("needs an allowed glob and no denied glob", () => {
    expect(isAllowedPath("src/app/page.tsx", CONFIG)).toBe(true);
    expect(isAllowedPath("app/layout.tsx", CONFIG)).toBe(true);
    expect(isAllowedPath("src/lib/util.test.ts", CONFIG)).toBe(false);
    expect(isAllowedPath("e2e/login.spec.ts", CONFIG)).toBe(false);
  });
});

describe("plural", () => {
  it("picks the right word", () => {
    expect(plural(1, "file")).toBe("1 file");
    expect(plural(0, "file")).toBe("0 files");
    expect(plural(2, "batch", "batches")).toBe("2 batches");
  });
});

describe("candidates file", () => {
  it("only lists rules that eslint-plugin-sonarjs can enforce", async () => {
    const candidates = await loadCandidates();
    const enforceable = new Set(
      Object.values(sonarjs.rules).map((rule) => /S\d+/.exec(rule.meta?.docs?.url ?? "")?.[0]),
    );
    expect(candidates.length).toBeGreaterThan(0);
    const missing = candidates.filter((c) => !enforceable.has(c.key.split(":")[1]));
    expect(missing).toEqual([]);
  });

  it("rejects bad keys, empty lists and duplicates", () => {
    expect(() => parseCandidates("rules: []")).toThrow("Invalid candidates file");
    expect(() => parseCandidates("rules:\n  - key: S3358\n    name: x")).toThrow("rules.0.key");
    expect(() => parseCandidates("rules:\n  - {key: 'typescript:S1', name: a}\n  - {key: 'typescript:S1', name: b}")).toThrow("duplicate rule typescript:S1");
  });
});

describe("buildPlan", () => {
  const localIssues = [
    ...issues("typescript:S3358", { "src/a.tsx": 3, "src/b.tsx": 1, "src/c.tsx": 1, "src/d.tsx": 2 }),
    ...issues("typescript:S3776", { "src/a.tsx": 2 }),
    ...issues("typescript:S1854", { "src/e.ts": 1 }),
  ];
  const localRules: Record<string, Partial<SonarRule>> = {
    "typescript:S3358": { name: "Ternary operators should not be nested", impacts: [M("MEDIUM")], effortMinutes: 5 },
    "typescript:S3776": { name: "Cognitive Complexity", impacts: [M("HIGH")], effortMinutes: 5 },
    "typescript:S1854": { name: "Unused assignments", impacts: [M("MEDIUM")], effortMinutes: 1 },
  };

  it("ranks candidates by score and explains each one", async () => {
    const local = fakeSource("local", localIssues, localRules);
    const plan = await buildPlan({ candidates: CANDIDATES, config: { ...CONFIG, maxPrsPerNight: 15 }, local, project: "cand", now: NOW });

    expect(plan.rules.map((r) => [r.key, r.score])).toEqual([
      ["typescript:S3358", 1.4],
      ["typescript:S1854", 1],
      ["typescript:S3776", 0.8],
    ]);
    const top = plan.rules[0];
    expect(top?.reason).toBe("maintainability medium impact (weight 1), 7 violations in 4 files, 5min each, score 1.4");
    expect(plan.rules.find((r) => r.key === "typescript:S1854")?.reason).toBe(
      "maintainability medium impact (weight 1), 1 violation in 1 file, 1min each, score 1.0",
    );
    expect(plan.cleanCandidates).toEqual(["typescript:S9999"]);
    expect(plan.createdAt).toBe("2026-12-21T17:30:00.000Z");
    expect(local.searchSpy).toHaveBeenCalledWith("cand", { rules: CANDIDATES.map((c) => c.key) });
  });

  it("splits a rule into batches of a few files", async () => {
    const plan = await buildPlan({
      candidates: CANDIDATES, config: { ...CONFIG, maxPrsPerNight: 15 }, local: fakeSource("local", localIssues, localRules), project: "cand", batchSize: 3,
    });
    expect(plan.rules.find((r) => r.key === "typescript:S3358")?.batches).toEqual([
      { id: "S3358-01", files: ["src/a.tsx", "src/b.tsx", "src/c.tsx"], violations: 5 },
      { id: "S3358-02", files: ["src/d.tsx"], violations: 2 },
    ]);
  });

  it("queues batches in rank order up to the PR cap and never pads", async () => {
    const plan = await buildPlan({ candidates: CANDIDATES, config: CONFIG, local: fakeSource("local", localIssues, localRules), project: "cand", batchSize: 1 });
    expect(plan.maxBatches).toBe(4);
    expect(plan.rules.map((r) => [r.key, r.batches.length, r.queuedBatches])).toEqual([
      ["typescript:S3358", 4, 4],
      ["typescript:S1854", 1, 0],
      ["typescript:S3776", 1, 0],
    ]);
    expect(plan.totals).toEqual({ violations: 10, batches: 6, queuedBatches: 4 });
  });

  it("leaves batches already in review out of the queue", async () => {
    const inReview = new Set([idempotencyKey("typescript:S3358", ["src/a.tsx"]), idempotencyKey("typescript:S3358", ["src/b.tsx"])]);
    const plan = await buildPlan({ candidates: CANDIDATES, config: CONFIG, local: fakeSource("local", localIssues, localRules), project: "cand", batchSize: 1, inReview });
    const top = plan.rules[0];
    expect(top?.inReview).toBe(2);
    expect(top?.queued).toEqual(["S3358-03", "S3358-04"]);
    expect(plan.totals).toEqual({ violations: 10, batches: 4, queuedBatches: 4 });
  });

  it("gives no rule more batches than its budget fits, and puts rules tonight can clear first", async () => {
    const many = [
      ...issues("typescript:S3358", Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`src/t${i}.tsx`, 3]))),
      ...issues("typescript:S3776", { "src/a.tsx": 2, "src/b.tsx": 1 }),
      ...issues("typescript:S1854", { "src/e.ts": 1 }),
    ];
    // $2 a rule at $0.6 a batch fits 3 batches.
    const plan = await buildPlan({
      candidates: CANDIDATES, config: { ...CONFIG, maxPrsPerNight: 6 }, local: fakeSource("local", many, localRules), project: "cand", batchSize: 1, batchUsd: 0.6,
    });
    expect(plan.maxBatchesPerRule).toBe(3);
    expect(plan.rules.map((r) => [r.key, r.queued])).toEqual([
      ["typescript:S3358", ["S3358-01", "S3358-02", "S3358-03"]],
      ["typescript:S3776", ["S3776-01", "S3776-02"]],
      ["typescript:S1854", ["S1854-01"]],
    ]);
    expect(formatPlan(plan)).toContain("6 of 12 batches queued (cap 6, 3 per rule to fit its budget)");

    // With fewer slots, the two rules tonight can clear come before the top ranked rule.
    const tight = await buildPlan({
      candidates: CANDIDATES, config: { ...CONFIG, maxPrsPerNight: 4 }, local: fakeSource("local", many, localRules), project: "cand", batchSize: 1, batchUsd: 0.6,
    });
    expect(tight.rules.map((r) => [r.key, r.queuedBatches])).toEqual([
      ["typescript:S3358", 1],
      ["typescript:S3776", 2],
      ["typescript:S1854", 1],
    ]);
  });

  it("skips denylisted rules, pure style, unknown rules and rules outside the allowed paths", async () => {
    const all = [
      ...issues("typescript:S3358", { "src/a.tsx": 1 }),
      ...issues("typescript:S3776", { "src/a.test.ts": 1, "src/b.tsx": 1 }),
      ...issues("typescript:S1854", { "src/e.ts": 1 }),
      ...issues("typescript:S9999", { "src/f.ts": 1 }),
    ];
    const plan = await buildPlan({
      candidates: CANDIDATES,
      config: { ...CONFIG, ruleDenylist: ["typescript:S3358"] },
      local: fakeSource("local", all, { "typescript:S1854": { impacts: [M("LOW")] }, "typescript:S3776": { impacts: [M("HIGH")] } }),
      project: "cand",
    });
    expect(plan.rules).toEqual([]);
    expect(plan.skipped).toEqual([
      { key: "typescript:S3358", source: "candidate", reason: "on the safety file denylist" },
      { key: "typescript:S3776", source: "candidate", reason: "1 file outside the allowed paths, such as src/a.test.ts" },
      { key: "typescript:S1854", source: "candidate", reason: "only low maintainability impact, pure style" },
      { key: "typescript:S9999", source: "candidate", reason: "rule details unavailable: no rule typescript:S9999" },
    ]);
  });

  it("uses a default effort when SonarQube gives none and the candidate name when the rule has none", async () => {
    const plan = await buildPlan({
      candidates: CANDIDATES,
      config: CONFIG,
      local: fakeSource("local", issues("typescript:S3358", { "src/a.tsx": 2 }), { "typescript:S3358": { name: "", impacts: [M("MEDIUM")], effortMinutes: null } }),
      project: "cand",
    });
    expect(plan.rules[0]).toMatchObject({ name: "Ternary operators should not be nested", effortMinutes: DEFAULT_EFFORT_MINUTES });
    expect(plan.rules[0]?.reason).toContain(`${DEFAULT_EFFORT_MINUTES}min each (default)`);
  });

  it("falls back to the backlog of active rules only when candidates run out", async () => {
    const local = fakeSource("local", issues("typescript:S1854", { "src/e.ts": 1 }), {
      ...localRules,
      "typescript:S6848": { name: "Avoid non-native interactive elements", impacts: [R("MEDIUM")], effortMinutes: 5 },
      "typescript:S1082": { name: "Mouse events need key events", impacts: [M("LOW")] },
    });
    const cloudIssues = [
      ...issues("typescript:S6848", { "src/app/profile/page.tsx": 3 }),
      ...issues("typescript:S1082", { "src/app/x.tsx": 1 }),
      ...issues("typescript:S1854", { "src/e.ts": 1 }),
    ];
    const cloud = fakeSource("cloud", cloudIssues);
    const plan = await buildPlan({ candidates: CANDIDATES, config: CONFIG, local, project: "cand", backlog: { source: cloud, project: "main-project" } });

    expect(plan.rules.map((r) => [r.key, r.source, r.queuedBatches])).toEqual([
      ["typescript:S1854", "candidate", 1],
      ["typescript:S6848", "backlog", 1],
    ]);
    expect(plan.skipped).toEqual([{ key: "typescript:S1082", source: "backlog", reason: "only low maintainability impact, pure style" }]);
    expect(plan.backlogProject).toBe("main-project");
    expect(cloud.searchSpy).toHaveBeenCalledWith("main-project");
  });

  it("leaves the backlog alone when candidates fill the night", async () => {
    const cloud = fakeSource("cloud", issues("typescript:S6848", { "src/x.tsx": 1 }));
    await buildPlan({
      candidates: CANDIDATES, config: CONFIG, local: fakeSource("local", localIssues, localRules), project: "cand", batchSize: 1,
      backlog: { source: cloud, project: "main-project" },
    });
    expect(cloud.searchSpy).not.toHaveBeenCalled();
  });
});

describe("budget per rule", () => {
  it("fits whole batches in a rule's budget, at least one, and none without an estimate", () => {
    expect(batchesPerRule(CONFIG, 0.33)).toBe(6);
    expect(batchesPerRule(CONFIG, 5)).toBe(1);
    expect(batchesPerRule(CONFIG, null)).toBeNull();
    expect(batchesPerRule(CONFIG, 0)).toBeNull();
  });

  it("averages the known costs of earlier batches", () => {
    expect(averageBatchUsd([0.2, null, 0.4, 0])).toBeCloseTo(0.3, 4);
    expect(averageBatchUsd([null])).toBeNull();
  });
});

describe("writePlan and formatPlan", () => {
  async function samplePlan(): Promise<NightPlan> {
    return buildPlan({
      candidates: CANDIDATES,
      config: { ...CONFIG, ruleDenylist: ["typescript:S3776"] },
      local: fakeSource("local", [...issues("typescript:S3358", { "src/a.tsx": 2 }), ...issues("typescript:S3776", { "src/a.tsx": 1 })], {
        "typescript:S3358": { name: "Ternary operators should not be nested", impacts: [M("MEDIUM")] },
      }),
      project: "cand",
      now: NOW,
    });
  }

  it("writes plan.json into the night folder", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pawl-plan-"));
    const plan = await samplePlan();
    const path = await writePlan(plan, dir);
    expect(path).toBe(join(dir, "plan.json"));
    expect(JSON.parse(await readFile(path, "utf8"))).toEqual(plan);
  });

  it("makes the night folder when it is not there yet", async () => {
    const dir = join(await mkdtemp(join(tmpdir(), "pawl-plan-")), "2026-12-21");
    const path = await writePlan(await samplePlan(), dir);
    expect(JSON.parse(await readFile(path, "utf8"))).toMatchObject({ project: "cand" });
  });

  it("prints a readable plan", async () => {
    const text = formatPlan(await samplePlan());
    expect(text).toContain("Plan for cand, 2026-12-21T17:30:00.000Z");
    expect(text).toContain("1 of 1 batch queued (cap 4), 2 violations across 1 rule");
    expect(text).toContain(" 1. typescript:S3358 Ternary operators should not be nested");
    expect(text).toContain("typescript:S3776 (candidate): on the safety file denylist");
    expect(text).toContain("2 candidate rules have no open violations.");
  });

  it("says when there is nothing to queue", () => {
    const text = formatPlan({
      createdAt: "t", project: "cand", backlogProject: null, maxBatches: 15, maxBatchesPerRule: null, rules: [], skipped: [], cleanCandidates: ["typescript:S1"],
      totals: { violations: 0, batches: 0, queuedBatches: 0 },
    });
    expect(text).toContain("No rule has violations to fix. Nothing to queue tonight.");
    expect(text).toContain("1 candidate rule has no open violations.");
  });
});

describe("plan script", () => {
  const ENV = {
    SONAR_LOCAL_URL: "http://localhost:9000",
    SONAR_LOCAL_TOKEN: "local-token",
    SONAR_LOCAL_PROJECT_KEY: "cand",
    SONAR_CLOUD_URL: "https://sonarcloud.io",
    SONAR_CLOUD_TOKEN: "cloud-token",
    SONAR_CLOUD_ORG: "org",
    SONAR_CLOUD_PROJECT_KEY: "main-project",
  };

  function run(argv: string[], env: NodeJS.ProcessEnv = ENV) {
    const lines: string[] = [];
    const closeLocal = vi.fn(() => Promise.resolve());
    const local = { ...fakeSource("local", issues("typescript:S3358", { "src/a.tsx": 2 }), { "typescript:S3358": { impacts: [M("MEDIUM")] } }), close: closeLocal };
    const cloud = fakeSource("cloud", []);
    const sources = vi.fn(() => ({ local, cloud }));
    const io = { out: (l: string) => lines.push(l), env, sources, inReview: () => Promise.resolve([]), pastCosts: () => Promise.resolve([0.5]) };
    return { done: main(argv, io), lines, sources, closeLocal };
  }

  it("names every missing setting", async () => {
    const r = run([], { SONAR_LOCAL_URL: "http://localhost:9000", SONAR_LOCAL_TOKEN: " " });
    await expect(r.done).resolves.toBe(1);
    expect(r.lines[0]).toBe(
      "Missing settings in .env: SONAR_LOCAL_TOKEN, SONAR_LOCAL_PROJECT_KEY, SONAR_CLOUD_URL, SONAR_CLOUD_TOKEN, SONAR_CLOUD_ORG, SONAR_CLOUD_PROJECT_KEY",
    );
    expect(r.sources).not.toHaveBeenCalled();
  });

  it("prints the plan from the real candidates and safety files and closes the sources", async () => {
    const r = run([]);
    await expect(r.done).resolves.toBe(0);
    expect(r.lines.join("\n")).toContain("typescript:S3358");
    expect(r.closeLocal).toHaveBeenCalledOnce();
    expect(r.sources).toHaveBeenCalledWith(ENV, expect.any(Function));
  });

  it("writes plan.json only when asked", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pawl-plan-"));
    const r = run(["--write", dir]);
    await expect(r.done).resolves.toBe(0);
    expect(r.lines.at(-1)).toBe(`Plan written to ${join(dir, "plan.json")}`);
    const raw = await readFile(join(dir, ".state", "plan.json"), "utf8");
    expect(JSON.parse(raw)).toEqual(JSON.parse(await readFile(join(dir, "plan.json"), "utf8")));
  });

  it("scrubs the target's name from the plan it writes", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pawl-plan-"));
    const plan = { night: "n", backlogProject: "owner_MoonBase" } as unknown as Parameters<typeof writePlan>[0];
    await writePlan(plan, dir, (text) => text.replaceAll("MoonBase", "target-app"));
    expect(await readFile(join(dir, "plan.json"), "utf8")).toContain('"backlogProject": "owner_target-app"');
  });

  it("reads earlier costs from runs/, and goes on without open PRs when GitHub cannot be read", async () => {
    const runs = await mkdtemp(join(tmpdir(), "pawl-runs-"));
    const cost = (usd: number | null) => buildReceipt({ solve: solveOutcome({ costUsd: usd }), verification: verification(), omegaRunId: "night-1" });
    await writeReceipt(join(runs, "2026-12-21-trial"), { ...cost(0.25), batch: "S3358-01" });
    await writeReceipt(join(runs, "2026-12-21-trial"), { ...cost(null), batch: "S3358-02" });
    await writeFile(join(runs, "notes.txt"), "not a night folder");
    const lines: string[] = [];
    const local = fakeSource("local", issues("typescript:S3358", { "src/a.tsx": 2 }), { "typescript:S3358": { impacts: [M("MEDIUM")] } });
    const code = await main(["--write", join(runs, "2026-12-22")], {
      out: (l) => lines.push(l),
      env: ENV,
      sources: () => ({ local, cloud: fakeSource("cloud", []) }),
      inReview: () => Promise.reject(new Error("HTTP 503")),
    });
    expect(code).toBe(0);
    expect(lines).toContain("Could not read open PRs, so batches in review are not left out of the plan: HTTP 503");
    expect(lines.join("\n")).toContain("8 per rule to fit its budget");
  });

  it("plans with no open PRs and no cost estimate when GitHub is not set up and runs/ is missing", async () => {
    const lines: string[] = [];
    const local = fakeSource("local", issues("typescript:S3358", { "src/a.tsx": 2 }), { "typescript:S3358": { impacts: [M("MEDIUM")] } });
    const empty = await mkdtemp(join(tmpdir(), "pawl-runs-"));
    const code = await main(["--write", join(empty, "missing", "2026-12-22")], { out: (l) => lines.push(l), env: ENV, sources: () => ({ local, cloud: fakeSource("cloud", []) }) });
    expect(code).toBe(0);
    expect(lines.join("\n")).toContain("1 of 1 batch queued (cap 15), 2 violations");
  });

  it("needs a folder after --write", async () => {
    const r = run(["--write"]);
    await expect(r.done).resolves.toBe(1);
    expect(r.lines[0]).toContain("--write needs the night folder");
  });

  it("builds the real sources by default and reports a server that is down", async () => {
    // Port 9 refuses connections, so nothing leaves this machine.
    const env = { ...ENV, SONAR_LOCAL_URL: "http://127.0.0.1:9" };
    await expect(main([], { out: () => undefined, env })).rejects.toThrow("local SonarQube: issue search failed");
  });
});
