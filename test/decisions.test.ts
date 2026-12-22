import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main } from "../scripts/record-decisions.ts";
import { ESLINT_CONFIG, withEnforcedRules } from "../src/activation.ts";
import { applyDecisions, collectDecisions, decisionFor, fetchMainLadder, mergeLadders, parseFixLines, recordDecisions, type FixLine } from "../src/decisions.ts";
import { emptyLadder, ensureRule, type Ladder, parseLadder, saveLadder } from "../src/ladder.ts";
import { GitHubClient } from "../src/prs.ts";
import { buildReceipt, type Receipt } from "../src/receipts.ts";
import { buildReport } from "../src/reporter.ts";
import { nightWindowFor } from "../src/scheduler.ts";
import { FakeGitHub, REPO, solveOutcome, TOKEN, verification } from "./fixtures.ts";

const RULE = "typescript:S3358";
// 10:00 IST, outside the night window.
const DAY = new Date("2026-12-20T04:30:00.000Z");
// 02:00 IST, inside it.
const NIGHT = new Date("2026-12-19T20:30:00.000Z");

function receipt(batch: string, prNumber: number): Receipt {
  const r = buildReceipt({ solve: solveOutcome({ batchId: batch, idempotencyKey: `${RULE}:${batch}` }), verification: verification(), omegaRunId: "night-1" });
  return { ...r, prNumber };
}

/** A real morning report body, as the crew posts it. */
function reportBody(receipts: readonly Receipt[], night = new Date("2026-12-19T12:00:00.000Z")): string {
  return buildReport({
    window: nightWindowFor(night),
    summary: { openedAt: "2026-12-19T17:30:00.000Z", closedAt: "2026-12-20T01:30:00.000Z", steps: receipts.length, reason: "the window closed" },
    receipts,
    ladder: ensureRule(emptyLadder(), RULE, new Date("2026-12-19T17:30:00.000Z")),
    moves: [],
    ledger: [],
    reportRepo: "owner/pawl",
    prCap: 15,
  }).markdown;
}

function tick(body: string, batch: string): string {
  return body.replace(`* [ ] Accept ${batch} `, `* [x] Accept ${batch} `);
}

function clients(gh: FakeGitHub): { reports: GitHubClient; target: GitHubClient } {
  return { reports: new GitHubClient({ token: TOKEN, repo: REPO, fetch: gh.fetch }), target: new GitHubClient({ token: TOKEN, repo: REPO, fetch: gh.fetch }) };
}

const LINE: FixLine = { ticked: false, batch: "S3358-04", rule: RULE, prNumber: 51, receipt: "runs/2026-12-20/receipts/S3358-04.json", fix: `${RULE}:S3358-04` };

describe("parseFixLines", () => {
  it("reads every fix line of a real report, ticked or not", () => {
    const body = tick(reportBody([receipt("S3358-04", 51), receipt("S3358-05", 52)]), "S3358-05");
    expect(parseFixLines(body)).toEqual([LINE, { ticked: true, batch: "S3358-05", rule: RULE, prNumber: 52, receipt: "runs/2026-12-20/receipts/S3358-05.json", fix: `${RULE}:S3358-05` }]);
  });

  it("ignores other lines and keeps a receipt link that is not a blob link", () => {
    expect(parseFixLines("hello\n* [ ] something else")).toEqual([]);
    const line = `* [X] Accept S1-01 for \`r\`: target app PR #3, 1 line, [receipt](receipts/S1-01.json) <!-- pawl-fix: r:k -->`;
    expect(parseFixLines(line)).toEqual([{ ticked: true, batch: "S1-01", rule: "r", prNumber: 3, receipt: "receipts/S1-01.json", fix: "r:k" }]);
  });
});

describe("decisionFor", () => {
  const base = { fix: LINE.fix, batch: LINE.batch, receipt: LINE.receipt, prNumber: 51 };

  it("counts a merge as accepted, even with an empty box", () => {
    expect(decisionFor(LINE, { state: "closed", mergedAt: "2026-12-20T03:00:00Z", closedAt: "2026-12-20T03:00:00Z" }, DAY)).toEqual({ ...base, verdict: "accepted", source: "merge", decidedAt: "2026-12-20T03:00:00Z" });
  });

  it("counts closing without a merge as rejected, even with a ticked box", () => {
    expect(decisionFor({ ...LINE, ticked: true }, { state: "closed", mergedAt: null, closedAt: "2026-12-20T03:05:00Z" }, DAY)).toEqual({ ...base, verdict: "rejected", source: "close", decidedAt: "2026-12-20T03:05:00Z" });
    expect(decisionFor(LINE, { state: "closed", mergedAt: null, closedAt: null }, DAY)?.decidedAt).toBe(DAY.toISOString());
  });

  it("counts a ticked box on an open PR as accepted, and an empty box as nothing", () => {
    const open = { state: "open" as const, mergedAt: null, closedAt: null };
    expect(decisionFor({ ...LINE, ticked: true }, open, DAY)).toEqual({ ...base, verdict: "accepted", source: "checkbox", decidedAt: DAY.toISOString() });
    expect(decisionFor(LINE, open, DAY)).toBeNull();
    expect(decisionFor({ ...LINE, ticked: true }, null, DAY)?.source).toBe("checkbox");
  });
});

describe("collecting and recording", () => {
  function night1(gh: FakeGitHub): void {
    const body = tick(reportBody([receipt("S3358-04", 51), receipt("S3358-05", 52), receipt("S3358-06", 53)]), "S3358-04");
    gh.issues.push({ number: 2, html_url: "u", title: "Pawl morning report", body }, { number: 3, html_url: "u", title: "not a report", body: "* [x] Accept nothing" });
    gh.pullStates.set(51, { state: "open", merged_at: null, closed_at: null });
    gh.pullStates.set(52, { state: "closed", merged_at: "2026-12-20T03:00:00Z", closed_at: "2026-12-20T03:00:00Z" });
    gh.pullStates.set(53, { state: "closed", merged_at: null, closed_at: "2026-12-20T03:10:00Z" });
  }

  it("turns ticks, merges and closes into reviews, once each", async () => {
    const gh = new FakeGitHub();
    night1(gh);
    const decisions = await collectDecisions({ ...clients(gh), now: DAY });
    expect(decisions.map((d) => `${d.review.batch} ${d.review.verdict} ${d.review.source}`)).toEqual(["S3358-04 accepted checkbox", "S3358-05 accepted merge", "S3358-06 rejected close"]);
    const first = applyDecisions(emptyLadder(), decisions, DAY);
    expect(first.recorded).toEqual([`S3358-04 for ${RULE}: accepted by checkbox`, `S3358-05 for ${RULE}: accepted by merge`, `S3358-06 for ${RULE}: rejected by close`]);
    expect(first.ladder.rules[RULE]?.reviews).toHaveLength(3);
    expect(applyDecisions(first.ladder, decisions, DAY).recorded).toEqual([]);
  });

  it("reads a fix once when two reports carry it, skips a PR that is gone and pages through issues", async () => {
    const gh = new FakeGitHub();
    gh.issues.push(...Array.from({ length: 100 }, (_, i) => ({ number: i + 10, html_url: "u", title: "t", body: "other" })));
    const body = tick(reportBody([receipt("S3358-04", 51), receipt("S3358-07", 99)]), "S3358-04");
    gh.issues.push({ number: 200, html_url: "u", title: "r", body }, { number: 201, html_url: "u", title: "r", body });
    gh.pullStates.set(51, { state: "open", merged_at: null, closed_at: null });
    const decisions = await collectDecisions({ ...clients(gh), now: DAY });
    expect(decisions.map((d) => d.review.batch)).toEqual(["S3358-04"]);
    expect(gh.calls.filter((c) => c.path.endsWith("/pulls/51"))).toHaveLength(1);
    expect(gh.calls.some((c) => c.path.includes("page=2"))).toBe(true);
  });

  it("passes on a GitHub failure other than a missing PR", async () => {
    const gh = new FakeGitHub();
    night1(gh);
    gh.pullStates.clear();
    const target = new GitHubClient({ token: "wrong", repo: REPO, fetch: gh.fetch });
    await expect(collectDecisions({ reports: clients(gh).reports, target, now: DAY })).rejects.toThrow(/401/);
  });

  it("records nothing while the night window is open", async () => {
    const gh = new FakeGitHub();
    night1(gh);
    const r = await recordDecisions({ ladder: emptyLadder(), ...clients(gh), now: NIGHT });
    expect(r).toEqual({ status: "night", ladder: emptyLadder(), recorded: [] });
    expect(gh.calls).toHaveLength(0);
  });

  it("puts a rule it has not seen on probation before recording", async () => {
    const gh = new FakeGitHub();
    night1(gh);
    const r = await recordDecisions({ ladder: emptyLadder(), ...clients(gh), now: DAY });
    expect(r.status).toBe("recorded");
    expect(r.ladder.rules[RULE]?.state).toBe("probation");
    expect(r.ladder.moves.map((m) => m.reason)).toEqual(["a new rule starts on probation"]);
  });
});

describe("mergeLadders", () => {
  const review = (fix: string, verdict: "accepted" | "rejected", at: string) => ({ fix, batch: fix, receipt: "r", prNumber: 1, verdict, source: "checkbox" as const, decidedAt: at });

  it("joins reviews and moves without repeats, and follows the latest move", () => {
    const start = ensureRule(emptyLadder(), RULE, new Date("2026-12-19T03:00:00.000Z"));
    const local: Ladder = {
      ...start,
      rules: { [RULE]: { state: "demoted", reviews: [review("a", "accepted", "2026-12-20T02:00:00Z")] } },
      moves: [...start.moves, { rule: RULE, from: "probation", to: "demoted", at: "2026-12-20T05:00:00.000Z", reason: "a check failed", evidence: { fixes: [], receipts: [], prNumbers: [], promotionDecisionId: null } }],
    };
    const remote: Ladder = {
      ...start,
      rules: {
        [RULE]: { state: "probation", reviews: [review("b", "rejected", "2026-12-20T01:00:00Z"), review("a", "accepted", "2026-12-20T02:00:00Z")] },
        "typescript:S1854": { state: "probation", reviews: [] },
      },
    };
    const merged = mergeLadders(local, remote);
    expect(merged.rules[RULE]?.state).toBe("demoted");
    expect(merged.rules[RULE]?.reviews.map((r) => r.fix)).toEqual(["b", "a"]);
    expect(merged.moves).toHaveLength(2);
    expect(merged.rules["typescript:S1854"]?.state).toBe("probation");
    expect(mergeLadders(merged, merged)).toEqual(merged);
  });

  it("keeps main's order and puts the crew's new reviews after it", () => {
    const start = ensureRule(emptyLadder(), RULE, new Date("2026-12-19T03:00:00.000Z"));
    const remote: Ladder = { ...start, rules: { [RULE]: { state: "probation", reviews: [review("late", "accepted", "2026-12-21T02:00:00Z"), review("early", "accepted", "2026-12-20T02:00:00Z")] } } };
    const local: Ladder = { ...start, rules: { [RULE]: { state: "probation", reviews: [review("early", "accepted", "2026-12-20T02:00:00Z"), review("new", "accepted", "2026-12-20T01:00:00Z")] } } };
    expect(mergeLadders(local, remote).rules[RULE]?.reviews.map((r) => r.fix)).toEqual(["late", "early", "new"]);
    expect(mergeLadders(emptyLadder(), remote)).toEqual(parseLadder(remote));
  });
});

describe("fetchMainLadder", () => {
  it("reads ladder.json from main, or null when main has none", async () => {
    const gh = new FakeGitHub();
    const client = clients(gh).reports;
    expect(await fetchMainLadder(client)).toBeNull();
    gh.files.set("ladder.json", JSON.stringify(ensureRule(emptyLadder(), RULE, DAY)));
    expect((await fetchMainLadder(client))?.rules[RULE]?.state).toBe("probation");
    expect(gh.calls.at(-1)?.path).toBe(`/repos/${REPO}/contents/ladder.json?ref=main`);
    gh.failNext = { status: 500, message: "boom" };
    await expect(fetchMainLadder(client)).rejects.toThrow(/500/);
  });
});

describe("record decisions script", () => {
  async function setup(): Promise<{ gh: FakeGitHub; ladderPath: string; lines: string[]; run: (now: Date, env?: Record<string, string>) => Promise<number> }> {
    const gh = new FakeGitHub();
    const ladderPath = join(await mkdtemp(join(tmpdir(), "pawl-decisions-")), "ladder.json");
    await saveLadder(ladderPath, emptyLadder());
    const lines: string[] = [];
    const env = { GITHUB_TOKEN: TOKEN, REPORT_REPO: REPO, TARGET_REPO: REPO };
    return { gh, ladderPath, lines, run: (now, over = {}) => main({ out: (l) => lines.push(l), env: { ...env, ...over }, now: () => now, fetch: gh.fetch, ladderPath }) };
  }

  it("needs its settings", async () => {
    const s = await setup();
    await expect(s.run(DAY, { TARGET_REPO: "" })).resolves.toBe(1);
    expect(s.lines).toEqual(["Missing settings: TARGET_REPO"]);
  });

  it("waits for the night window to close", async () => {
    const s = await setup();
    await expect(s.run(NIGHT)).resolves.toBe(0);
    expect(s.lines).toEqual(["The night window is open, so decisions wait until 07:00 IST."]);
  });

  it("records new decisions, then finds none on a rerun", async () => {
    const s = await setup();
    s.gh.issues.push({ number: 2, html_url: "u", title: "r", body: tick(reportBody([receipt("S3358-04", 51)]), "S3358-04") });
    s.gh.pullStates.set(51, { state: "open", merged_at: null, closed_at: null });
    await expect(s.run(DAY)).resolves.toBe(0);
    expect(s.lines).toEqual([`Recorded S3358-04 for ${RULE}: accepted by checkbox`]);
    expect(parseLadder(JSON.parse(await readFile(s.ladderPath, "utf8"))).rules[RULE]?.reviews).toHaveLength(1);
    await s.run(DAY);
    expect(s.lines.at(-1)).toBe("No new decisions.");
  });

  /** The rule joined the ladder when the night planned it, before any decision. */
  const PLANNED = new Date("2026-12-19T18:00:00.000Z");

  it("promotes a rule in the daytime once three fixes are accepted, and only once", async () => {
    const s = await setup();
    await saveLadder(s.ladderPath, ensureRule(emptyLadder(), RULE, PLANNED));
    const batches = ["S3358-04", "S3358-05", "S3358-06"];
    let body = reportBody(batches.map((b, i) => receipt(b, 51 + i)));
    for (const b of batches) body = tick(body, b);
    s.gh.issues.push({ number: 2, html_url: "u", title: "r", body });
    batches.forEach((_, i) => s.gh.pullStates.set(51 + i, { state: "open", merged_at: null, closed_at: null }));
    await expect(s.run(DAY)).resolves.toBe(0);
    expect(s.lines.at(-1)).toBe(`${RULE} moved to promoted: you accepted 3 fixes`);
    expect(parseLadder(JSON.parse(await readFile(s.ladderPath, "utf8"))).rules[RULE]?.state).toBe("promoted");
    await s.run(DAY);
    expect(s.lines.at(-1)).toBe("No new decisions.");
  });

  it("demotes a rule in the daytime when you reject one of its fixes", async () => {
    const s = await setup();
    await saveLadder(s.ladderPath, ensureRule(emptyLadder(), RULE, PLANNED));
    s.gh.issues.push({ number: 2, html_url: "u", title: "r", body: reportBody([receipt("S3358-04", 51)]) });
    s.gh.pullStates.set(51, { state: "closed", merged_at: null, closed_at: "2026-12-20T04:00:00Z" });
    await expect(s.run(DAY)).resolves.toBe(0);
    expect(s.lines.at(-1)).toMatch(new RegExp(`^${RULE} moved to demoted: you rejected S3358-04`));
  });

  it("marks a rule enforced within the hour once you merge its activation PR", async () => {
    const s = await setup();
    await saveLadder(s.ladderPath, ensureRule(emptyLadder(), RULE, PLANNED));
    s.gh.files.set(ESLINT_CONFIG, withEnforcedRules("const eslintConfig = [\n];\n\nexport default eslintConfig;\n", ["sonarjs/no-nested-conditional"]));
    s.gh.closedPulls.push({ number: 62, html_url: "u", node_id: "n", body: `Switch on\n\nPawl-Key: ${RULE}:activate`, merged_at: "2026-12-20T03:00:00Z", merge_commit_sha: "m3" });
    await expect(s.run(DAY)).resolves.toBe(0);
    expect(s.lines).toEqual([`${RULE} is enforced: you merged activation PR #62`]);
    expect(parseLadder(JSON.parse(await readFile(s.ladderPath, "utf8"))).rules[RULE]?.state).toBe("enforced");
    await s.run(DAY);
    expect(s.lines.at(-1)).toBe("No new decisions.");
  });

  it("keeps the target's name and the token out of a failure", async () => {
    const s = await setup();
    s.gh.failNext = { status: 502, message: "bad gateway" };
    await expect(s.run(DAY)).resolves.toBe(1);
    expect(s.lines[0]).toMatch(/^Recording decisions failed: GitHub GET \/repos\/owner\/target-app\/issues/);
    expect(s.lines[0]).not.toContain("MoonBase");
    expect(s.lines[0]).not.toContain(TOKEN);
  });

  it("reports a broken ladder file", async () => {
    const s = await setup();
    await writeFile(s.ladderPath, "{ not json");
    await expect(s.run(DAY)).resolves.toBe(1);
    expect(s.lines[0]).toMatch(/^Recording decisions failed/);
  });
});
