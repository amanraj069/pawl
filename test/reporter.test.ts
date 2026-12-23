import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { OmegaAuditLogEntry } from "@future-agi/omega-core";
import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config.ts";
import { emptyLadder, ensureRule, type Move } from "../src/ladder.ts";
import { GitHubClient } from "../src/prs.ts";
import { buildReceipt, type Receipt } from "../src/receipts.ts";
import { buildReport, duration, FIX_MARKER, limitsHit, publishReport, refusalsOf, REPORT_FILE, reviewMinutes, storyOf, verdictLine, wholeNight, writeReportFile, type ReportInput } from "../src/reporter.ts";
import { nightWindowFor, trialWindow } from "../src/scheduler.ts";
import { ToolDeniedError, ToolFirewall } from "../src/workflow.ts";
import { FakeGitHub, REPO, solveOutcome, TOKEN, verification } from "./fixtures.ts";

const WINDOW = nightWindowFor(new Date("2026-12-19T12:00:00.000Z"));
const SUMMARY = { openedAt: "2026-12-19T17:30:00.000Z", closedAt: "2026-12-20T01:22:00.000Z", steps: 4, reason: "no batch was left in the queue" };

function receipt(batch: string, over: Partial<Receipt> = {}): Receipt {
  const base = buildReceipt({ solve: solveOutcome({ batchId: batch, idempotencyKey: `typescript:S3358:${batch}` }), verification: verification(), omegaRunId: "night-1" });
  return { ...base, prNumber: 60, ...over };
}

function entry(action: string, decision: "allow" | "deny" = "allow", metadata: Record<string, string> = {}): OmegaAuditLogEntry {
  return { authorization: { action, decision, metadata } } as unknown as OmegaAuditLogEntry;
}

function input(over: Partial<ReportInput> = {}): ReportInput {
  return {
    window: WINDOW,
    summary: SUMMARY,
    receipts: [
      receipt("S3358-04", { prNumber: 51 }),
      receipt("S3358-05", { prNumber: 52, costUsd: 0.31 }),
      receipt("S3358-03", { verdict: "refused", reason: "tests: 1 test passed before the fix and fail after it", prNumber: null, costUsd: 0.2 }),
    ],
    ladder: ensureRule(emptyLadder(), "typescript:S3358", new Date(SUMMARY.openedAt)),
    moves: [],
    ledger: [entry("run.started"), entry("github.draftPr.create")],
    reportRepo: "owner/pawl",
    prCap: 15,
    ...over,
  };
}

/** Pawl's own copy, with code spans, links and quoted reasons taken out. */
function ownCopy(markdown: string): string {
  return markdown
    .replace(/`[^`]*`/g, "")
    .replace(/\]\([^)]*\)/g, "]")
    .replace(/<!--[^>]*-->/g, "")
    .replace(/: tests: .*$/gm, "");
}

function at(recordedAt: string, action: string, metadata: Record<string, string | number> = {}): OmegaAuditLogEntry {
  return { recordedAt, authorization: { action, decision: "allow", metadata } } as unknown as OmegaAuditLogEntry;
}

describe("a night in more than one start", () => {
  const ledger = [
    at("2026-12-21T18:30:00.000Z", "step.completed", { step: "window.opened" }),
    at("2026-12-21T22:25:00.000Z", "step.completed", { step: "handoff", steps: 5 }),
    at("2026-12-21T22:40:00.000Z", "step.completed", { step: "window.opened" }),
    at("2026-12-21T22:40:01.000Z", "run.resumed"),
  ];
  const last = { openedAt: "2026-12-21T22:40:00.000Z", closedAt: "2026-12-22T00:30:00.000Z", steps: 2, reason: "the window closed" };

  it("opens when the first start opened and counts every start's batches", () => {
    expect(wholeNight(last, ledger)).toEqual({ ...last, openedAt: "2026-12-21T18:30:00.000Z", steps: 7 });
    expect(wholeNight(last, [])).toEqual(last);
  });

  it("shows a planned hand off in the timeline, not as something that went wrong", () => {
    const md = buildReport(input({ ledger, summary: wholeNight(last, ledger) })).markdown;
    expect(md).toContain("* Handed over to a fresh start at 2026-12-21T22:25:00.000Z, as planned, and went on from the saved state");
    expect(md).toContain("* Started 2026-12-21T18:30:00.000Z");
    expect(md).not.toContain("started again");
  });

  it("still lists a crash resume on top of a planned hand off", () => {
    const crashed = [...ledger, at("2026-12-21T23:10:00.000Z", "run.resumed", { recoveredLeases: 1 })];
    expect(buildReport(input({ ledger: crashed })).markdown).toContain("* The crew was started again 1 time and went on from its last saved step");
  });
});

describe("what went wrong", () => {
  it("lists crashes, restarts, failed steps, SonarQube outages, limits and refusals", () => {
    const ledger = [
      entry("run.failed", "allow", { reason: "fetch failed" }),
      entry("run.resumed"),
      entry("run.resumed"),
      entry("step.completed", "allow", { step: "refresh", outcome: "failed", reason: "scanner exited with code 1" }),
      entry("step.completed", "allow", { step: "sonar check", outcome: "waiting", reason: "fetch failed" }),
      entry("step.completed", "allow", { step: "sonar check", outcome: "up" }),
      entry("budget.limit", "allow", { reason: "rule budget spent" }),
      entry("github.pr.create", "deny"),
    ];
    const md = buildReport(input({ ledger })).markdown;
    for (const line of [
      "* The crew stopped with an error: fetch failed",
      "* The refresh step failed and the night went on without it: scanner exited with code 1",
      "* The local SonarQube was down, so the crew waited for it: fetch failed",
      "* The crew was started again 2 times and went on from its last saved step",
      "* Limit hit. rule budget spent",
      "* Limit hit. Firewall denied github.pr.create",
    ]) expect(md).toContain(line);
  });

  it("says so in a sentence when nothing went wrong", () => {
    const measured = { phase: "ready", introduced: 0, solvedByVortex: 0, leftAfterFreshAnalysis: 0 };
    const md = buildReport(input({ receipts: [receipt("S3358-04", { vortex: measured })] })).markdown;
    expect(md).toContain("## What went wrong\n\nNothing went wrong tonight. No refusal, no limit hit, no crash and no failed step.");
  });

  it("treats Vortex left off as a choice, not a problem", () => {
    const off = { phase: "off", introduced: null, solvedByVortex: null, leftAfterFreshAnalysis: null };
    const md = buildReport(input({ receipts: [receipt("S3358-04", { vortex: off })] })).markdown;
    expect(md).toContain("Nothing went wrong tonight.");
    expect(md).toContain("Vortex: off. Every fix is checked by a fresh SonarQube analysis, the tests and the quality gate.");
  });

  it("names a labelled trial by its day and label", () => {
    const md = buildReport(input({ window: trialWindow(new Date("2026-12-21T05:00:00.000Z"), 30, "b") })).markdown;
    expect(md.split("\n")[0]).toMatch(/^\*\*Day run 2026-12-21 b: /);
  });
});

describe("buildReport", () => {
  it("lists a refusal the log holds for a batch that never got a receipt", () => {
    const ledger = [
      entry("refusal", "allow", { batch: "S3358-07", rule: "typescript:S3358", reason: "Tirion asked for a permission and fail on ask refused it" }),
      entry("refusal", "allow", { batch: "S3358-03", rule: "typescript:S3358", reason: "already in a receipt" }),
      entry("refusal"),
    ];
    const report = buildReport(input({ ledger }));
    expect(report.title).toBe("Pawl morning report 2026-12-20: 2 fixes verified, 2 refused");
    expect(report.markdown).toContain("* S3358-07 refused: Tirion asked for a permission and fail on ask refused it");
    expect(report.markdown).not.toContain("already in a receipt");
    expect(refusalsOf([], [entry("refusal", "allow", { batch: "S3358-08" })])).toEqual([{ batch: "S3358-08", rule: "no rule recorded", reason: null }]);
  });

  it("puts the verdict and the decisions first", () => {
    const report = buildReport(input());
    const lines = report.markdown.split("\n");
    expect(lines[0]).toBe("**Night 2026-12-20: 10 violations of 1 rule fixed, pending your merge, no rule ready to switch on yet, 0 demoted, 2 fixes wait for you.**");
    // One short paragraph tells the night, then the decisions follow at once.
    expect(lines[2]).toBe(storyOf(input()));
    // Then the one thing that needs you, and the decisions.
    expect(lines[4]).toBe("**Needs you:** Review 2 fixes, about 2 minutes. Merge the ones you accept and close the rest.");
    expect(lines[6]).toBe("## Decide");
    expect(report.title).toBe("Pawl morning report 2026-12-20: 2 fixes verified, 1 refused");
    const boxes = lines.filter((l) => l.startsWith("* [ ] Accept"));
    expect(boxes).toEqual([
      `* [ ] Accept S3358-04 for \`typescript:S3358\`: target app PR #51, 28 lines added and 15 removed, about 1 minute, [receipt](https://github.com/owner/pawl/blob/main/runs/2026-12-20/receipts/S3358-04.json) <!-- ${FIX_MARKER} typescript:S3358:S3358-04 -->`,
      `* [ ] Accept S3358-05 for \`typescript:S3358\`: target app PR #52, 28 lines added and 15 removed, about 1 minute, [receipt](https://github.com/owner/pawl/blob/main/runs/2026-12-20/receipts/S3358-05.json) <!-- ${FIX_MARKER} typescript:S3358:S3358-05 -->`,
    ]);
  });

  it("gives the three numbers, labelled pending until merged", () => {
    const md = buildReport(input()).markdown;
    expect(md).toContain("1. Violations removed tonight: **10**, pending until the PRs are merged.");
    expect(md).toContain("2. Rules promoted or demoted: **0** promoted, **0** demoted.");
    expect(md).toContain("3. Cost: **$0.39 per verified fix**, $0.78 in total.");
  });

  it("says what went wrong in the open, and keeps quality and the timeline in collapsed sections", () => {
    const md = buildReport(input()).markdown;
    const lines = md.split("\n");
    expect(lines.indexOf("## What went wrong")).toBeGreaterThan(lines.indexOf("## Three numbers"));
    expect(lines.indexOf("## What went wrong")).toBeLessThan(lines.indexOf("<summary>Trust</summary>"));
    expect(md).toContain("* S3358-03 refused: tests: 1 test passed before the fix and fail after it");
    expect(md).toContain("* Vortex counts were not measured for 3 batches, because Vortex is unavailable for this SonarQube organization");
    expect(md).toContain("Vortex: not measured, Vortex is unavailable for this SonarQube organization.");
    expect(md).toContain("Trajectory scores: none recorded tonight.");
    expect(md).toContain("* Started 2026-12-19T17:30:00.000Z");
    expect(md).toContain("* 0 crashes, 0 resumes");
    expect(md).toContain("* Ended 2026-12-20T01:22:00.000Z, because no batch was left in the queue");
    expect(md).toContain("* 7h 52m unattended, 4 batches");
    expect(md).toContain("[Hash chained log](https://github.com/owner/pawl/blob/main/runs/2026-12-20/ledger.json)");
    expect(md).toContain("* `typescript:S3358` is probation");
    expect(md).toContain("Acceptance rates start after your first morning review.");
  });

  it("averages trajectory scores per rule and says whether they gate", () => {
    const check = (status: "passed" | "skipped") => [{ name: "trajectory", status, evidence: "score" }];
    const scored = [receipt("S3358-04", { trajectoryScore: 1, checks: check("skipped") }), receipt("S3358-05", { trajectoryScore: 0.93, checks: check("skipped") }), receipt("S1854-01", { rule: "typescript:S1854", trajectoryScore: 0.5, checks: check("skipped") })];
    const md = buildReport(input({ receipts: scored })).markdown;
    expect(md).toContain("Trajectory scores, recorded only until the thresholds are written down:");
    expect(md).toContain("* `typescript:S3358`: average trajectory score 0.97 over 2 runs");
    expect(md).toContain("* `typescript:S1854`: average trajectory score 0.5 over 1 run");
    const gated = buildReport(input({ receipts: [receipt("S3358-04", { trajectoryScore: 1, checks: check("passed") })] })).markdown;
    expect(gated).toContain("Trajectory scores, used as a gate:");
  });

  it("asks the activation question for a rule proved ready, and says why a cleared rule is held", () => {
    const activations = [
      { rule: "typescript:S4634", eslintRule: "sonarjs/prefer-promise-shorthand", ready: true, reason: null, prNumber: 70, tests: { run: 223, passed: 223 } },
      { rule: "typescript:S5843", eslintRule: "sonarjs/regex-complexity", ready: false, reason: "ratchet: no merged fix to revert yet", prNumber: null, tests: null },
    ];
    const r = buildReport(input({ activations }));
    expect(r.markdown.split("\n")[0]).toContain("1 rule ready to switch on");
    expect(r.markdown).toContain(
      "* Switch on `typescript:S4634`: merge target app PR #70 to turn `sonarjs/prefer-promise-shorthand` on as an error. Main has no open violation, ESLint passes with it on, reverting a merged fix makes ESLint fail, and 223 of 223 tests passed on main.",
    );
    expect(r.markdown).toContain("* `typescript:S5843` has no violations left on main but is not ready to switch on: ratchet: no merged fix to revert yet");
    expect(r.markdown).not.toContain("No rule is ready to switch on yet.");
    expect(r.phone).toContain("Needs you\nMerge target app PR #70 to switch S4634 on for good. Then review 2 fixes, about 2 minutes.");
    expect(r.markdown).toContain("**Needs you:** Merge target app PR #70 to switch S4634 on for good.");
    const [ready, held] = activations as [(typeof activations)[0], (typeof activations)[1]];
    const unopened = buildReport(input({ activations: [{ ...ready, prNumber: null }] }));
    expect(unopened.markdown.split("\n")[0]).toContain("no rule ready to switch on yet");
    const bare = buildReport(input({ activations: [{ rule: "r", eslintRule: null, ready: true, reason: null, prNumber: 3, tests: null }, { ...held, reason: null }] }));
    expect(bare.markdown).toContain("* Switch on `r`: merge target app PR #3 to turn `r` on as an error. Main has no open violation, ESLint passes with it on, reverting a merged fix makes ESLint fail.");
    expect(bare.markdown).toContain("not ready to switch on: no reason recorded");
    expect(bare.phone).toContain("Needs you\nMerge target app PR #3 to switch r on for good.");
  });

  it("writes Pawl's own copy with no semicolons and no dashes", () => {
    const copy = ownCopy(buildReport(input()).markdown);
    expect(copy).not.toMatch(/;/);
    expect(copy).not.toMatch(/[–—]| - /);
  });

  it("sends a short handover to the phone: done, what needs you and what went wrong", () => {
    expect(buildReport(input()).phone.split("\n\n")).toEqual([
      "Pawl handover, Night 2026-12-20",
      "Done\n2 fixes proved, clearing 10 violations of 1 rule, pending your merge.",
      "Needs you\nReview 2 fixes, about 2 minutes. Merge the ones you accept and close the rest.",
      "Went wrong\n• S3358-03 refused: tests: 1 test passed before the fix and fail after it",
      "Shift\n7h 52m unattended, 0 crashes, $0.78",
      "Report\n<issue link>",
    ]);
  });

  it("covers an empty night, a trial, moves, reviews, measured Vortex and unknown cost", () => {
    const ladder = {
      version: 1 as const,
      rules: {
        "typescript:S3358": {
          state: "demoted" as const,
          reviews: [
            { fix: "k", batch: "S3358-01", receipt: "r", prNumber: 5, verdict: "accepted" as const, source: "merge" as const, decidedAt: "2026-12-19T04:00:00.000Z" },
            { fix: "j", batch: "S3358-02", receipt: "r", prNumber: 6, verdict: "reverted" as const, source: "revert" as const, decidedAt: "2026-12-19T04:00:00.000Z" },
          ],
        },
      },
      moves: [],
    };
    const move: Move = { rule: "typescript:S3358", from: "promoted", to: "demoted", at: SUMMARY.openedAt, reason: "a check failed", evidence: { fixes: [], receipts: [], prNumbers: [], promotionDecisionId: null } };
    const r = buildReport(
      input({
        window: trialWindow(new Date("2026-12-19T04:00:00.000Z"), 30),
        receipts: [receipt("S3358-09", { verdict: "refused", reason: null, costUsd: null, vortex: { phase: "ready", introduced: 2, solvedByVortex: 1, leftAfterFreshAnalysis: 0 } })],
        ladder,
        moves: [move],
        ledger: [entry("run.failed"), entry("run.resumed"), entry("human.input")],
      }),
    );
    expect(r.markdown.split("\n")[0]).toBe("**Day run 2026-12-19: no fix verified, no rule ready to switch on yet, 1 demoted, nothing needs you.**");
    expect(r.markdown).toContain("Nothing to review tonight.");
    expect(r.markdown).toContain("3. Cost: **no verified fix**, $0.00 in total, cost unknown for 1 batch.");
    expect(r.markdown).toContain("* `typescript:S3358`: 1 of 2 accepted, 1 revert");
    expect(r.markdown).toContain("* `typescript:S3358` moved from promoted to demoted because a check failed");
    expect(r.markdown).toContain("Vortex: introduced 2, solved by Vortex 1.");
    expect(r.markdown).toContain("* S3358-09 refused: no reason recorded");
    expect(r.markdown).toContain("* 1 crash, 1 resume");
    expect(r.markdown).toContain("with 1 human input");
    expect(r.phone.split("\n\n").slice(0, 4)).toEqual([
      "Pawl handover, Day run 2026-12-19",
      "Done\nNo fix proved.",
      "Needs you\nNothing to review. Read what went wrong.",
      "Went wrong\n• S3358-09 refused: no reason recorded\n• The crew stopped with an error: no reason recorded\n• The crew was started again 1 time and went on from its last saved step",
    ]);
    expect(r.phone).toContain("Ladder\nS3358 demoted");
    expect(verdictLine(input({ receipts: [] }))).toContain("no fix verified");
  });
});

describe("limits and helpers", () => {
  it("lists budget limits, firewall denials and the PR cap", () => {
    const ledger = [entry("budget.limit", "allow", { reason: "the night budget of $8 is spent" }), entry("budget.limit"), entry("github.pr.create", "deny")];
    expect(limitsHit(input({ ledger, prCap: 2 }), 2)).toEqual([
      "Budget: the night budget of $8 is spent",
      "Budget: a budget limit was hit",
      "Firewall denied github.pr.create",
      "PR cap of 2 reached",
    ]);
    expect(buildReport(input({ ledger })).markdown).toContain("* Limit hit. Firewall denied github.pr.create");
  });

  it("estimates review minutes and formats durations", () => {
    expect(reviewMinutes(receipt("a", { diff: { added: 100, removed: 50 } }))).toBe(5);
    expect(reviewMinutes(receipt("a", { diff: { added: 1, removed: 0 } }))).toBe(1);
    expect(duration(7 * 3_600_000 + 52 * 60_000)).toBe("7h 52m");
    expect(duration(-5)).toBe("0h 0m");
  });
});

describe("publishing", () => {
  it("writes the markdown copy into the night folder", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pawl-report-"));
    const report = buildReport(input());
    const path = await writeReportFile(join(dir, "night"), report);
    expect(path).toBe(join(dir, "night", REPORT_FILE));
    expect((await readFile(path, "utf8")).startsWith(`# ${report.title}\n\n**Night 2026-12-20`)).toBe(true);
  });

  it("opens one issue per night and updates it on a rerun", async () => {
    const gh = new FakeGitHub();
    const client = new GitHubClient({ token: TOKEN, repo: REPO, fetch: gh.fetch });
    const report = buildReport(input());
    const first = await publishReport({ client, night: "2026-12-20", report });
    expect(first).toEqual({ status: "created", number: 901, url: `https://github.com/${REPO}/issues/901` });
    const changed = { ...report, title: "Pawl morning report 2026-12-20: changed" };
    const second = await publishReport({ client, night: "2026-12-20", report: changed });
    expect(second.status).toBe("updated");
    expect(gh.issues).toHaveLength(1);
    expect(gh.issues[0]?.title).toBe("Pawl morning report 2026-12-20: changed");
    const other = await publishReport({ client, night: "2026-12-21", report: buildReport(input({ window: nightWindowFor(new Date("2026-12-20T12:00:00.000Z")) })) });
    expect(other.status).toBe("created");
    expect(gh.issues).toHaveLength(2);
  });

  it("looks past the first page and ignores pull requests", async () => {
    const gh = new FakeGitHub();
    gh.issues.push(...Array.from({ length: 100 }, (_, i) => ({ number: i + 1, html_url: `u${i}`, title: "t", body: "other" })));
    const client = new GitHubClient({ token: TOKEN, repo: REPO, fetch: gh.fetch });
    await publishReport({ client, night: "2026-12-20", report: buildReport(input()) });
    expect((await publishReport({ client, night: "2026-12-20", report: buildReport(input()) })).status).toBe("updated");
    expect(gh.calls.some((c) => c.path.includes("page=2"))).toBe(true);
  });

  it("asks the firewall first and stops when it denies the report", async () => {
    const gh = new FakeGitHub();
    const client = new GitHubClient({ token: TOKEN, repo: REPO, fetch: gh.fetch });
    const config = parseConfig(`
allowedPaths: ["src/**"]
maxPrsPerNight: 1
maxLinesPerPr: 200
budget: { maxRunUsdPerNight: 8, maxRunUsdPerRule: 2 }
toolFirewall: { default: deny, allow: [sonar.read] }
pauseLabel: pawl-pause
`);
    const seen: string[] = [];
    const error = await publishReport({
      client,
      night: "2026-12-20",
      report: buildReport(input()),
      firewall: new ToolFirewall(config.toolFirewall),
      recordDecision: (d) => {
        seen.push(`${d.action} ${d.decision}`);
        return Promise.resolve();
      },
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ToolDeniedError);
    expect(seen).toEqual(["github.report.write deny"]);
    expect(gh.issues).toHaveLength(0);
  });
});

describe("the story of the night", () => {
  const sized = (batch: string, added: number, removed: number, over: Partial<Receipt> = {}): Receipt => {
    const r = receipt(batch, over);
    return { ...r, diff: { ...r.diff, added, removed } };
  };

  it("tells a night with fixes and a refusal from the receipts alone", () => {
    const story = storyOf(input({ receipts: [sized("S3358-04", 40, 10, { costUsd: 0.5 }), sized("S3358-05", 2, 1, { costUsd: 0.3 }), receipt("S3358-03", { verdict: "refused", reason: "scope", prNumber: null, costUsd: 0.2 })] }));
    expect(story).toContain("and turned down 1 batch it could not stand behind.");
    expect(story).toContain("The heaviest lift was S3358-04 at 50 changed lines. The lightest was S3358-05 at 3.");
    expect(story).toContain("The bill is $1.00, which is $0.50 a fix.");
    expect(story.endsWith("Nothing is merged yet. That part is yours.")).toBe(true);
    expect(buildReport(input()).markdown).toContain(`\n\n${storyOf(input())}\n\n**Needs you:**`);
  });

  it("says so when the night was clean, quiet or humbling", () => {
    expect(storyOf(input({ receipts: [sized("S3358-04", 5, 5, { costUsd: 0 })] }))).toMatch(/^A clean shift\. The crew cleared \d+ violations? while you slept and had to turn nothing down\. Nothing is merged yet/);
    expect(storyOf(input({ receipts: [] }))).toBe("A quiet shift. The crew clocked in, found nothing to do and touched nothing.");
    const refused = receipt("S3358-03", { verdict: "refused", reason: "scope", prNumber: null });
    expect(storyOf(input({ receipts: [refused, { ...refused, batch: "S3358-06" }] }))).toBe("A humbling shift. The crew tried 2 batches, could not prove a single one and so shipped nothing. The reasons are below.");
  });

  it("mentions a hand over, a restart and a rule that is ready", () => {
    const ledger = [at("2026-12-21T22:25:00.000Z", "step.completed", { step: "handoff", steps: 5 }), at("2026-12-21T22:40:01.000Z", "run.resumed"), at("2026-12-21T23:40:01.000Z", "run.resumed")];
    const ready = { rule: "typescript:S1854", eslintRule: "sonarjs/no-dead-store", ready: true, reason: null, prNumber: 90, tests: null };
    const story = storyOf(input({ ledger, activations: [ready] }));
    expect(story).toContain("Halfway through it moved to a fresh machine and carried on from its own notes.");
    expect(story).toContain("It was started again 1 time and went on from its last saved step.");
    expect(story.endsWith("1 rule has nothing left to fix. Say the word and it stays that way.")).toBe(true);
    expect(storyOf(input({ activations: [ready, { ...ready, rule: "typescript:S4043" }] }))).toContain("2 rules have nothing left to fix.");
  });

  it("uses no semicolons and no dashes", () => {
    expect(storyOf(input())).not.toMatch(/[;\u2013\u2014]| - /);
  });
});
