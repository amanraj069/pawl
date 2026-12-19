import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  canFix,
  decideRulePromotion,
  demoteForFailedCheck,
  emptyLadder,
  enforce,
  ensureRule,
  LadderError,
  loadLadder,
  movesBetween,
  PROMOTE_AFTER,
  recordReview,
  resetRule,
  reviewBetweenNights,
  saveLadder,
  stateOf,
  trustFor,
  type Ladder,
  type Review,
} from "../src/ladder.ts";

const RULE = "typescript:S3358";
// 10:00 IST is daytime, 01:00 IST is inside the night window.
const DAY = new Date("2026-12-20T04:30:00.000Z");
const LATER = new Date("2026-12-20T05:30:00.000Z");
const NIGHT = new Date("2026-12-19T19:30:00.000Z");

function review(n: number, verdict: Review["verdict"] = "accepted", decidedAt = "2026-12-20T04:00:00.000Z"): Review {
  return {
    fix: `${RULE}:key${n}`,
    batch: `S3358-0${n}`,
    receipt: `runs/2026-12-20/receipts/S3358-0${n}.json`,
    prNumber: 50 + n,
    verdict,
    source: verdict === "accepted" ? "checkbox" : "close",
    decidedAt,
  };
}

function withReviews(reviews: readonly Review[], start: Ladder = ensureRule(emptyLadder(), RULE, new Date("2026-12-19T17:00:00.000Z"))): Ladder {
  return reviews.reduce((l, r) => recordReview(l, RULE, r, DAY), start);
}

describe("states", () => {
  it("starts every rule on probation, with a move that says so", () => {
    const ladder = ensureRule(emptyLadder(), RULE, DAY);
    expect(stateOf(ladder, RULE)).toBe("probation");
    expect(stateOf(emptyLadder(), "other")).toBe("probation");
    expect(ladder.moves).toEqual([
      {
        rule: RULE,
        from: null,
        to: "probation",
        at: DAY.toISOString(),
        reason: "a new rule starts on probation",
        evidence: { fixes: [], receipts: [], prNumbers: [], promotionDecisionId: null },
      },
    ]);
    expect(ensureRule(ladder, RULE, LATER)).toBe(ladder);
  });

  it("lets only probation and promoted rules get fixes, and routes PRs by trust", () => {
    expect([canFix("probation"), canFix("promoted"), canFix("demoted"), canFix("enforced")]).toEqual([true, true, false, false]);
    expect([trustFor("probation"), trustFor("promoted"), trustFor("demoted")]).toEqual(["probation", "promoted", "probation"]);
  });
});

describe("reviews and promotion", () => {
  it(`promotes after ${PROMOTE_AFTER} accepted fixes through Omega's promotion kernel`, () => {
    const result = reviewBetweenNights(withReviews([review(1), review(2), review(3)]), DAY);
    expect(stateOf(result.ladder, RULE)).toBe("promoted");
    expect(result.held).toEqual([]);
    expect(result.moves).toHaveLength(1);
    const [m] = result.moves;
    expect(m).toMatchObject({ rule: RULE, from: "probation", to: "promoted", reason: "you accepted 3 fixes" });
    expect(m?.evidence.fixes).toEqual([`${RULE}:key1`, `${RULE}:key2`, `${RULE}:key3`]);
    expect(m?.evidence.prNumbers).toEqual([51, 52, 53]);
    expect(m?.evidence.promotionDecisionId).toMatch(/.+/);
  });

  it("keeps a rule on probation with fewer accepted fixes", () => {
    const result = reviewBetweenNights(withReviews([review(1), review(2)]), DAY);
    expect(stateOf(result.ladder, RULE)).toBe("probation");
    expect(result.moves).toEqual([]);
  });

  it("demotes on a rejected or reverted fix, even with enough accepted ones", () => {
    const result = reviewBetweenNights(withReviews([review(1), review(2), review(3), review(4, "rejected")]), DAY);
    expect(stateOf(result.ladder, RULE)).toBe("demoted");
    expect(result.moves[0]).toMatchObject({ to: "demoted", reason: "you rejected S3358-04", evidence: { prNumbers: [54] } });
    const reverted = reviewBetweenNights(withReviews([review(5, "reverted")]), DAY);
    expect(reverted.moves[0]?.reason).toBe("you reverted S3358-05");
  });

  it("counts only reviews made since the rule's last move", () => {
    const promoted = reviewBetweenNights(withReviews([review(1), review(2), review(3)]), DAY).ladder;
    const again = reviewBetweenNights(promoted, LATER);
    expect(again.moves).toEqual([]);
    const rejectedLater = recordReview(promoted, RULE, review(6, "rejected", "2026-12-20T05:00:00.000Z"), LATER);
    expect(stateOf(reviewBetweenNights(rejectedLater, LATER).ladder, RULE)).toBe("demoted");
  });

  it("records the same decision once, and records a new rule on its first review", () => {
    const once = recordReview(emptyLadder(), RULE, review(1), DAY);
    expect(recordReview(once, RULE, review(1), DAY)).toBe(once);
    expect(once.rules[RULE]?.reviews).toHaveLength(1);
    expect(once.moves).toHaveLength(1);
    expect(() => recordReview(once, RULE, { ...review(2), decidedAt: "yesterday" }, DAY)).toThrow();
  });

  it("skips demoted and enforced rules when reviewing", () => {
    const demoted = demoteForFailedCheck({ ...emptyLadder(), rules: { [RULE]: { state: "promoted", reviews: [] } } }, RULE, "r.json", "x", DAY);
    const withLate = recordReview(demoted, RULE, review(1, "accepted", "2026-12-20T05:00:00.000Z"), LATER);
    expect(reviewBetweenNights(withLate, LATER).moves).toEqual([]);
  });

  it("never lets the crew grade its own work", () => {
    const own = decideRulePromotion(RULE, [review(1), review(2), review(3)], DAY, "pawl-crew");
    expect(own.decision).not.toBe("promote");
    expect(decideRulePromotion(RULE, [review(1), review(2), review(3)], DAY).decision).toBe("promote");
    expect(decideRulePromotion(RULE, [review(1)], DAY).decision).not.toBe("promote");
  });
});

describe("night window", () => {
  it("refuses reviews, promotion, enforcing and resets during the night", () => {
    const ladder = withReviews([review(1), review(2), review(3)]);
    expect(() => recordReview(ladder, RULE, review(4), NIGHT)).toThrow(LadderError);
    expect(() => reviewBetweenNights(ladder, NIGHT)).toThrow("waits until the night window closes at 07:00");
    expect(() => enforce(ladder, RULE, 70, NIGHT)).toThrow(LadderError);
    expect(() => resetRule(ladder, RULE, NIGHT)).toThrow(LadderError);
  });

  it("demotes a promoted rule at once when a check fails, even at night", () => {
    const promoted: Ladder = { ...emptyLadder(), rules: { [RULE]: { state: "promoted", reviews: [] } } };
    const demoted = demoteForFailedCheck(promoted, RULE, "runs/2026-12-20/receipts/S3358-02.json", "tests: 1 test fails", NIGHT);
    expect(stateOf(demoted, RULE)).toBe("demoted");
    expect(demoted.moves[0]).toMatchObject({ from: "promoted", to: "demoted", reason: "a check failed on a promoted rule: tests: 1 test fails" });
    expect(demoted.moves[0]?.evidence.receipts).toEqual(["runs/2026-12-20/receipts/S3358-02.json"]);
    const probation = ensureRule(emptyLadder(), RULE, DAY);
    expect(demoteForFailedCheck(probation, RULE, "r", "x", NIGHT)).toBe(probation);
  });
});

describe("enforce and reset", () => {
  it("enforces a rule once its activation PR is merged", () => {
    const enforced = enforce(ensureRule(emptyLadder(), RULE, DAY), RULE, 70, LATER);
    expect(stateOf(enforced, RULE)).toBe("enforced");
    expect(enforced.moves.at(-1)).toMatchObject({ to: "enforced", reason: "you merged activation PR #70", evidence: { prNumbers: [70] } });
    expect(enforce(enforced, RULE, 71, LATER)).toBe(enforced);
  });

  it("resets only a demoted rule back to probation", () => {
    const demoted = demoteForFailedCheck({ ...emptyLadder(), rules: { [RULE]: { state: "promoted", reviews: [] } } }, RULE, "r", "x", DAY);
    expect(stateOf(resetRule(demoted, RULE, LATER), RULE)).toBe("probation");
    expect(() => resetRule(ensureRule(emptyLadder(), RULE, DAY), RULE, LATER)).toThrow("is probation, only a demoted rule can be reset");
  });

  it("lists the moves made in a time range", () => {
    const ladder = enforce(ensureRule(emptyLadder(), RULE, DAY), RULE, 70, LATER);
    expect(movesBetween(ladder, LATER, LATER).map((m) => m.to)).toEqual(["enforced"]);
    expect(movesBetween(ladder, DAY, LATER)).toHaveLength(2);
  });
});

describe("ladder file", () => {
  it("saves and loads, and starts empty when there is no file", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pawl-ladder-"));
    const path = join(dir, "ladder.json");
    expect(await loadLadder(path)).toEqual(emptyLadder());
    const ladder = withReviews([review(1)]);
    await saveLadder(path, ladder);
    expect(await loadLadder(path)).toEqual(ladder);
    expect((await readFile(path, "utf8")).endsWith("\n")).toBe(true);
  });

  it("refuses a ladder that does not match the schema, and passes on read errors", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pawl-ladder-"));
    await writeFile(join(dir, "bad.json"), JSON.stringify({ version: 2, rules: {}, moves: [] }));
    await expect(loadLadder(join(dir, "bad.json"))).rejects.toThrow();
    await expect(loadLadder(dir)).rejects.toThrow();
    await expect(saveLadder(join(dir, "x.json"), { ...emptyLadder(), moves: [{ rule: "" } as never] })).rejects.toThrow();
  });

  it("reads the committed ladder.json", async () => {
    const ladder = await loadLadder("ladder.json");
    expect(ladder.version).toBe(1);
    for (const m of ladder.moves) expect(Object.keys(ladder.rules)).toContain(m.rule);
  });
});
