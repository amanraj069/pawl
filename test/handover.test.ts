import type { OmegaAuditLogEntry } from "@future-agi/omega-core";
import { describe, expect, it } from "vitest";
import {
  doneLine,
  factsFromNight,
  firstLine,
  audioTitle,
  firstThing,
  handoverView,
  labelOf,
  limitText,
  phoneText,
  problemsOf,
  runName,
  shortDuration,
  shortRule,
  spokenReason,
  stepProblemsIn,
  voiceScript,
  type HandoverFacts,
} from "../src/handover.ts";
import type { NightView } from "../src/siteTypes.ts";

function entry(action: string, metadata: Record<string, string> = {}): OmegaAuditLogEntry {
  return { authorization: { action, decision: "allow", metadata } } as unknown as OmegaAuditLogEntry;
}

const QUIET: HandoverFacts = {
  name: "2026-12-23",
  label: "Night 2026-12-23",
  trial: false,
  fixes: 0,
  removed: 0,
  rules: 0,
  refusals: [],
  costUsd: 0,
  unattendedMs: 0,
  crashes: 0,
  decided: 0,
  reviewMinutes: 0,
  ready: [],
  held: [],
  promoted: [],
  demoted: [],
  limits: [],
  stepProblems: [],
};

const tsc = "Tirion gave up because its check `npx tsc --noEmit` still failed: TS2307 Cannot find module 'yjs'";
const NIGHT: HandoverFacts = {
  ...QUIET,
  fixes: 5,
  removed: 33,
  rules: 2,
  refusals: ["S6848-01", "S6848-02", "S6848-03", "S7773-01", "S7773-02"].map((batch) => ({ batch, rule: "typescript:S6848", reason: tsc })).concat([{ batch: "S9383-06", rule: "typescript:S9383", reason: "Tirion stopped at the 900 s time limit\nmore output" }]),
  costUsd: 3.22,
  unattendedMs: 375 * 60_000,
  reviewMinutes: 9,
  promoted: ["typescript:S9383"],
  limits: ["Budget: rule budget spent", "Budget: rule budget spent", "Budget: Budget limit hit for rule typescript:S6848: Projected run cost $2.0905 would exceed budget $2.0000 (spent $1.6061)."],
  stepProblems: ["The activation step failed and the night went on without it: Playwright ran out of time"],
};

describe("handover helpers", () => {
  it("labels nights and trials, shortens rule keys, durations and long reasons", () => {
    expect(labelOf("2026-12-23", false)).toBe("Night 2026-12-23");
    expect(labelOf("2026-12-22-trial-day", true)).toBe("Day run 2026-12-22 day");
    expect(labelOf("2026-12-19-trial", true)).toBe("Day run 2026-12-19");
    expect(labelOf("odd", true)).toBe("Day run odd");
    expect(shortRule("typescript:S3358")).toBe("S3358");
    expect(shortDuration(375 * 60_000)).toBe("6h 15m");
    expect(shortDuration(45 * 60_000)).toBe("45m");
    expect(firstLine("first\nsecond")).toBe("first");
    const long = `${"word ".repeat(60)}end`;
    expect(firstLine(long).endsWith(" ...")).toBe(true);
    expect(firstLine(long).length).toBeLessThanOrEqual(204);
    expect(firstLine("x".repeat(250))).toBe(`${"x".repeat(200)} ...`);
  });

  it("reads failed steps, crashes, SonarQube waits and unplanned restarts from the log", () => {
    expect(
      stepProblemsIn([
        entry("run.failed", { reason: "fetch failed\nstack" }),
        entry("run.resumed"),
        entry("run.resumed"),
        entry("step.completed", { step: "handoff" }),
        entry("step.completed", { step: "activation", outcome: "failed", reason: "Playwright ran out of time\n××F" }),
        entry("step.completed", { step: "sonar check", outcome: "waiting", reason: "down" }),
        entry("step.completed", { step: "sonar check", outcome: "up" }),
      ]),
    ).toEqual([
      "The crew stopped with an error: fetch failed",
      "The activation step failed and the night went on without it: Playwright ran out of time",
      "The local SonarQube was down, so the crew waited for it: down",
      "The crew was started again 1 time and went on from its last saved step",
    ]);
    expect(stepProblemsIn([entry("run.resumed"), entry("step.completed", { step: "handoff" })])).toEqual([]);
  });
});

describe("what went wrong and what needs you", () => {
  it("groups refusals by reason, biggest first, and counts repeats", () => {
    const held = { ...NIGHT, held: [{ rule: "typescript:S4624", reason: "full suite: 3 tests fail\nraw" }, { rule: "typescript:S1854", reason: null }] };
    expect(problemsOf(held).map((p) => p.text)).toEqual([
      `5 batches refused: ${tsc} (S6848-01, S6848-02, S6848-03 and 2 more)`,
      "S9383-06 refused: Tirion stopped at the 900 s time limit",
      "The activation step failed and the night went on without it: Playwright ran out of time",
      "Limit hit. rule budget spent, 2 times",
      "Limit hit. S6848 stopped at its $2.00 budget, the next batch would have brought it to $2.09",
      "S4624 is clear on main but not ready to switch on: full suite: 3 tests fail",
      "S1854 is clear on main but not ready to switch on: no reason recorded",
    ]);
    const two = { ...QUIET, refusals: [{ batch: "a", rule: "r", reason: null }, { batch: "b", rule: "r", reason: null }] };
    expect(problemsOf(two)[0]?.text).toBe("2 batches refused: no reason recorded (a, b)");
  });

  it("says what got done and the one thing to do first", () => {
    expect(doneLine(QUIET)).toBe("No fix proved.");
    expect(doneLine(NIGHT)).toBe("5 fixes proved, clearing 33 violations of 2 rules, pending your merge.");
    expect(firstThing(QUIET)).toBe("Nothing needs you this morning.");
    expect(firstThing({ ...QUIET, limits: ["x"] })).toBe("Nothing to review. Read what went wrong.");
    expect(firstThing(NIGHT)).toBe("Review 5 fixes, about 9 minutes. Merge the ones you accept and close the rest.");
    const ready = { rule: "typescript:S4624", prNumber: 90 };
    expect(firstThing({ ...NIGHT, ready: [ready] })).toBe("Merge target app PR #90 to switch S4624 on for good. Then review 5 fixes, about 9 minutes.");
    expect(firstThing({ ...QUIET, ready: [ready] })).toBe("Merge target app PR #90 to switch S4624 on for good.");
    // Once you have decided on every fix, nothing from the run waits for you.
    const decided = { ...NIGHT, decided: 5 };
    expect(firstThing(decided)).toBe("Nothing from this run. You have decided on all 5 fixes.");
    expect(doneLine(decided)).toBe("5 fixes proved, clearing 33 violations of 2 rules. You have decided on every one.");
    expect(firstThing({ ...decided, ready: [ready] })).toBe("Merge target app PR #90 to switch S4624 on for good.");
    expect(firstThing({ ...NIGHT, decided: 3, reviewMinutes: 4 })).toBe("Review 2 fixes, about 4 minutes. Merge the ones you accept and close the rest.");
    expect(limitText("Firewall denied github.pr.create\nmore")).toBe("Limit hit. Firewall denied github.pr.create");
  });

  it("lays the phone message out in sections with a blank line between them", () => {
    expect(phoneText(NIGHT, "https://example.test/issues/1")).toBe(
      [
        "Pawl handover, Night 2026-12-23",
        "",
        "Done",
        "5 fixes proved, clearing 33 violations of 2 rules, pending your merge.",
        "",
        "Needs you",
        "Review 5 fixes, about 9 minutes. Merge the ones you accept and close the rest.",
        "",
        "Went wrong",
        `• 5 batches refused: ${tsc} (S6848-01, S6848-02, S6848-03 and 2 more)`,
        "• S9383-06 refused: Tirion stopped at the 900 s time limit",
        "• The activation step failed and the night went on without it: Playwright ran out of time",
        "• And 2 more in the report",
        "",
        "Ladder",
        "S9383 promoted",
        "",
        "Report",
        "https://example.test/issues/1",
      ].join("\n"),
    );
    expect(phoneText(QUIET)).toContain("Went wrong\nNothing\n");
    expect(phoneText(QUIET)).not.toContain("Ladder");
    expect(phoneText({ ...QUIET, demoted: ["typescript:S3358"] })).toContain("Ladder\nS3358 demoted");
    expect(phoneText(QUIET).endsWith("Report\n<issue link>")).toBe(true);
  });

  it("leaves the Report section out when buttons carry the link, and keeps internal ids off the phone", () => {
    const text = phoneText({ ...QUIET, stepProblems: ["The crew stopped with an error: Cannot fail: lease lease-c1ea4010-b4c2-4eca-875f-27e8c4f9c026 is stale (superseded or already settled)."] }, null);
    expect(text).not.toContain("Report");
    expect(text).toContain("• The crew stopped with an error: Cannot fail: lease is stale (superseded or already settled).");
    expect(phoneText({ ...QUIET, stepProblems: ["x".repeat(300)] }, null)).toContain(`• ${"x".repeat(177)}...`);
  });

  it("writes bold headings for Telegram and escapes the text, and names a daytime run without calling it a trial", () => {
    const html = phoneText({ ...QUIET, refusals: [{ batch: "a", rule: "r", reason: "x < y & z" }] }, "https://example.test/1", true);
    expect(html.startsWith("<b>Pawl handover, Night 2026-12-23</b>\n\n<b>Done</b>\n")).toBe(true);
    expect(html).toContain("• a refused: x &lt; y &amp; z");
    const day = { ...QUIET, trial: true, label: "Day run 2026-12-23 video" };
    expect(runName(day)).toBe("Day run 2026-12-23");
    expect(runName({ ...day, label: "Day run" })).toBe("Day run");
    expect(phoneText(day)).not.toMatch(/\b(trial|test|demo)\b/i);
  });

  it("titles the audio note with the night in one line", () => {
    expect(audioTitle(NIGHT)).toBe("Handover, Night 2026-12-23: 5 fixes proved, 6 refused");
    expect(audioTitle({ ...QUIET, fixes: 1, ready: [{ rule: "typescript:S1854", prNumber: 100 }] })).toBe("Handover, Night 2026-12-23: 1 fix proved, 0 refused, S1854 ready to switch on");
  });
});

describe("the voice note", () => {
  it("says only what you need to act on, in plain spoken words with no rule keys, links or code", () => {
    const script = voiceScript(NIGHT);
    expect(script).toBe(
      "Good morning, this is Pawl with the handover from last night. " +
        "I proved 5 fixes that clear 33 violations across 2 rules. Each one passed the build, the tests and a fresh SonarQube scan before I opened its pull request. " +
        "I turned down 6 batches I could not prove, mostly because the type check kept failing. " +
        "Rule S 9 3 8 3 earned its promotion. Your review takes about 9 minutes. " +
        "3 other things went wrong, and the report lists each one. That is 64 cents a fix. Every receipt is in the report.",
    );
    expect(script).not.toMatch(/https?:|`|typescript:|unattended|hours/);
  });

  it("covers a daytime run, crashes, no fixes, a rule to switch on, demotions and one more problem", () => {
    const script = voiceScript({ ...QUIET, trial: true, crashes: 2, ready: [{ rule: "typescript:S4624", prNumber: 9 }], demoted: ["typescript:S1", "typescript:S2"], limits: ["x"], refusals: [{ batch: "a", rule: "r", reason: "scope: 1 file outside the batch" }] });
    expect(script).toContain("handover from today's run");
    expect(script).not.toMatch(/\b(trial|test|demo)\b/i);
    expect(script).not.toContain("crashed");
    expect(script).toContain("I could not prove a single fix, so I opened no pull requests.");
    expect(script).toContain("I turned down 1 batch I could not prove, because the fix reached outside its own files.");
    expect(script).toContain("Rule S 1 and S 2 drops back to demoted, because one of its fixes failed a check.");
    expect(script).toContain("The big one: rule S 4 6 2 4 has no violations left on main. Merge pull request 9 and it is enforced for good.");
    expect(script).toContain("One other thing went wrong");
    expect(script).not.toContain("a fix.");
    expect(voiceScript({ ...NIGHT, decided: 5 })).not.toContain("Your review takes");
    expect(voiceScript({ ...NIGHT, costUsd: 10 })).toContain("That is 2 dollars a fix.");
    expect(voiceScript({ ...NIGHT, costUsd: 11 })).toContain("That is 2 dollars and 20 cents a fix.");
  });

  it("puts each kind of refusal in words a person would say", () => {
    expect(spokenReason("trajectory: score 0.75 is below 0.8")).toBe("the work scored below the quality bar set before the night");
    expect(spokenReason("Tirion stopped at the 900 s time limit")).toBe("time ran out");
    expect(spokenReason("Tirion finished without changing any file")).toBe("Tirion found nothing it could safely change");
    expect(spokenReason("Playwright wrote no report within 18 minutes")).toBe("time ran out");
    expect(spokenReason("Tirion asked for a permission and fail on ask refused it")).toBe("Tirion asked for a permission nobody can give at night");
    expect(spokenReason("build: typecheck failed")).toBe("the type check kept failing");
    expect(spokenReason("Limit hit. Budget: rule budget spent")).toBe("the budget ran out");
    expect(spokenReason("tests: 1 test passed before the fix and fail after it")).toBe("tests failed");
    expect(spokenReason("sonarqube: 2 violations left")).toBe("SonarQube did not confirm the fix");
    expect(spokenReason("The model provider was unreachable")).toBe("the model could not be reached");
    expect(spokenReason("Tirion failed: incomplete")).toBe("Tirion stopped before it could finish the job");
    expect(spokenReason("anti-gaming: a suppression comment")).toBe("a check did not pass");
  });
});

describe("factsFromNight", () => {
  it("reads the handover back from a night on the dashboard", () => {
    const night = {
      name: "2026-12-22-trial-day",
      trial: true,
      numbers: { accepted: 2, refused: 1, removed: 4, rules: 1, costUsd: 1.5, unknownCost: 0, perFixUsd: 1.5, promoted: 1, demoted: 0, reviewMinutes: 2 },
      batches: [
        { batch: "S1-01", rule: "typescript:S1", verdict: "accepted", reason: null, reviewMinutes: 2 },
        { batch: "S1-03", rule: "typescript:S1", verdict: "accepted", reason: null, reviewMinutes: null },
        { batch: "S1-02", rule: "typescript:S1", verdict: "refused", reason: "scope", reviewMinutes: null },
      ],
      unattendedMs: 3_600_000,
      crashes: [{ stoppedAt: "a", resumedAt: "b" }],
      activations: [
        { rule: "typescript:S2", ready: true, prNumber: 7 },
        { rule: "typescript:S3", ready: true, prNumber: null },
        { rule: "typescript:S4", ready: false, prNumber: null, reason: "ratchet" },
      ],
      moves: [{ rule: "typescript:S1", to: "promoted" }, { rule: "typescript:S5", to: "demoted" }, { rule: "typescript:S6", to: "probation" }],
      limits: ["Budget: x"],
      stepProblems: ["The refresh step failed"],
    } as unknown as NightView;
    expect(factsFromNight(night, new Set(["S1-03"]))).toEqual({
      name: "2026-12-22-trial-day",
      label: "Day run 2026-12-22 day",
      trial: true,
      fixes: 2,
      removed: 4,
      rules: 1,
      refusals: [{ batch: "S1-02", rule: "typescript:S1", reason: "scope" }],
      costUsd: 1.5,
      unattendedMs: 3_600_000,
      crashes: 1,
      decided: 1,
      reviewMinutes: 2,
      ready: [{ rule: "typescript:S2", prNumber: 7 }],
      held: [{ rule: "typescript:S4", reason: "ratchet" }],
      promoted: ["typescript:S1"],
      demoted: ["typescript:S5"],
      limits: ["Budget: x"],
      stepProblems: ["The refresh step failed"],
    });
    expect(factsFromNight(night).decided).toBe(0);
  });
});

describe("handoverView", () => {
  it("gives the dashboard the same lines as the phone, plus the shift and the ladder moves", () => {
    const view = handoverView({ ...NIGHT, demoted: ["typescript:S3358"] }, "https://example.test/r", 0);
    expect(view.greeting).toBe("Good morning. Here is what the crew did while you slept.");
    expect(view.done).toBe(doneLine(NIGHT));
    expect(view.needsYou).toBe(firstThing(NIGHT));
    expect(view.problems).toEqual(problemsOf(NIGHT));
    expect(view.ladder).toEqual([{ rule: "typescript:S9383", to: "promoted" }, { rule: "typescript:S3358", to: "demoted" }]);
    expect(view.shift).toBe("6h 15m unattended, 0 human inputs, 0 crashes, $3.22 in model cost");
    expect(view.phone.endsWith("Report\nhttps://example.test/r")).toBe(true);
    expect(view.voice).toContain("Good morning, this is Pawl");
    expect(handoverView({ ...QUIET, trial: true }, "u", 1).greeting).toBe("Here is what the crew did in this day run.");
  });
});
