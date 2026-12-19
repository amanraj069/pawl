// Trust ladder: probation, promoted, demoted, enforced. Every move is recorded with its evidence.
import { randomUUID } from "node:crypto";
import { readFile, rename, writeFile } from "node:fs/promises";
import { createGroundTruthReceipt, decidePromotion, type PromotionRule } from "@future-agi/omega-core";
import { z } from "zod";
import type { Trust } from "./prs.ts";
import { inNightWindow } from "./scheduler.ts";

export const LADDER_FILE = "ladder.json";
/** Fixes you must accept before a rule is promoted. */
export const PROMOTE_AFTER = 3;
const CREW = "pawl-crew";
const REVIEWER = "owner-review";

export const RULE_STATES = ["probation", "promoted", "demoted", "enforced"] as const;
export type RuleState = (typeof RULE_STATES)[number];

const reviewSchema = z.strictObject({
  /** The fix's idempotency key. */
  fix: z.string().min(1),
  batch: z.string().min(1),
  receipt: z.string().min(1),
  prNumber: z.number().int().positive().nullable(),
  verdict: z.enum(["accepted", "rejected", "reverted"]),
  source: z.enum(["checkbox", "merge", "close", "revert"]),
  decidedAt: z.iso.datetime(),
});
export type Review = z.infer<typeof reviewSchema>;

const moveSchema = z.strictObject({
  rule: z.string().min(1),
  from: z.enum(RULE_STATES).nullable(),
  to: z.enum(RULE_STATES),
  at: z.iso.datetime(),
  reason: z.string().min(1),
  evidence: z.strictObject({
    fixes: z.array(z.string()),
    receipts: z.array(z.string()),
    prNumbers: z.array(z.number().int()),
    promotionDecisionId: z.string().nullable(),
  }),
});
export type Move = z.infer<typeof moveSchema>;
export type MoveEvidence = Move["evidence"];

const ladderSchema = z.strictObject({
  version: z.literal(1),
  rules: z.record(z.string(), z.strictObject({ state: z.enum(RULE_STATES), reviews: z.array(reviewSchema) })),
  moves: z.array(moveSchema),
});
export type Ladder = z.infer<typeof ladderSchema>;

export class LadderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LadderError";
  }
}

const NO_EVIDENCE: MoveEvidence = { fixes: [], receipts: [], prNumbers: [], promotionDecisionId: null };

export function emptyLadder(): Ladder {
  return { version: 1, rules: {}, moves: [] };
}

export function parseLadder(value: unknown): Ladder {
  return ladderSchema.parse(value);
}

export async function loadLadder(path: string): Promise<Ladder> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyLadder();
    throw error;
  }
  return parseLadder(JSON.parse(text));
}

/** Writes through a temp file, so a crash never leaves half a ladder. */
export async function saveLadder(path: string, ladder: Ladder): Promise<void> {
  const valid = parseLadder(ladder);
  const tmp = `${path}.${randomUUID()}.tmp`;
  await writeFile(tmp, `${JSON.stringify(valid, null, 2)}\n`);
  await rename(tmp, path);
}

export function stateOf(ladder: Ladder, rule: string): RuleState {
  return ladder.rules[rule]?.state ?? "probation";
}

/** Only probation and promoted rules get fixes. Demoted waits for a reset, enforced is done. */
export function canFix(state: RuleState): boolean {
  return state === "probation" || state === "promoted";
}

export function trustFor(state: RuleState): Trust {
  return state === "promoted" ? "promoted" : "probation";
}

function move(ladder: Ladder, rule: string, to: RuleState, at: Date, reason: string, evidence: MoveEvidence = NO_EVIDENCE): Ladder {
  const current = ladder.rules[rule];
  const entry: Move = { rule, from: current?.state ?? null, to, at: at.toISOString(), reason, evidence };
  return {
    ...ladder,
    rules: { ...ladder.rules, [rule]: { state: to, reviews: current?.reviews ?? [] } },
    moves: [...ladder.moves, entry],
  };
}

function outsideNight(now: Date, what: string): void {
  if (inNightWindow(now)) throw new LadderError(`${what} waits until the night window closes at 07:00`);
}

/** Puts a rule the crew has not seen before on probation, with a move that says so. */
export function ensureRule(ladder: Ladder, rule: string, now: Date): Ladder {
  if (ladder.rules[rule] !== undefined) return ladder;
  return move(ladder, rule, "probation", now, "a new rule starts on probation");
}

/** Records one morning decision on a fix. The same decision twice changes nothing. */
export function recordReview(ladder: Ladder, rule: string, review: Review, now: Date): Ladder {
  outsideNight(now, "Recording a review");
  const valid = reviewSchema.parse(review);
  const base = ensureRule(ladder, rule, now);
  const entry = base.rules[rule] ?? { state: "probation" as const, reviews: [] };
  if (entry.reviews.some((r) => r.fix === valid.fix && r.verdict === valid.verdict)) return base;
  return { ...base, rules: { ...base.rules, [rule]: { ...entry, reviews: [...entry.reviews, valid] } } };
}

function lastMoveAt(ladder: Ladder, rule: string): string {
  return ladder.moves.filter((m) => m.rule === rule).at(-1)?.at ?? "";
}

function evidenceOf(reviews: readonly Review[], promotionDecisionId: string | null = null): MoveEvidence {
  return {
    fixes: reviews.map((r) => r.fix),
    receipts: reviews.map((r) => r.receipt),
    prNumbers: reviews.flatMap((r) => (r.prNumber === null ? [] : [r.prNumber])),
    promotionDecisionId,
  };
}

const ENOUGH_ACCEPTED: PromotionRule = {
  id: "pawl.enough-accepted-fixes",
  code: "pawl_enough_accepted_fixes",
  description: `At least ${PROMOTE_AFTER} fixes accepted by the owner in a morning review`,
  evaluate: (context) => {
    const accepted = context.passingReceipts.filter((r) => r.verifier.kind === "human_review" && r.verifier.independent).length;
    return accepted >= PROMOTE_AFTER
      ? { status: "pass", message: `${accepted} fixes accepted by the owner` }
      : { status: "fail", severity: "reject", message: `only ${accepted} of ${PROMOTE_AFTER} fixes accepted by the owner` };
  },
};

export interface PromotionOutcome {
  readonly decision: string;
  readonly decisionId: string;
  readonly reason: string;
}

/** Asks Omega's promotion kernel. The owner is the verifier, so the crew never grades its own work. */
export function decideRulePromotion(rule: string, accepted: readonly Review[], now: Date, reviewer = REVIEWER): PromotionOutcome {
  const subject = { kind: "pawl.rule", id: rule };
  const receipts = accepted.map((r) =>
    createGroundTruthReceipt({
      subject,
      verifier: { id: reviewer, kind: "human_review", trustTier: "strong", independent: reviewer !== CREW },
      checks: [
        {
          id: `review:${r.fix}`,
          status: "passed",
          assertions: [`the owner accepted fix ${r.batch}`],
          oracleKind: "human_review",
          trustTier: "strong",
          evidenceRefs: [r.receipt],
        },
      ],
      generatedAt: r.decidedAt,
    }),
  );
  const decision = decidePromotion({
    subject,
    producer: { id: CREW, kind: "agent" },
    receipts,
    customRules: [ENOUGH_ACCEPTED],
    proofReceiptRefs: accepted.map((r) => r.receipt),
    decidedBy: "pawl-ladder",
    now: () => now.toISOString(),
  });
  return { decision: decision.decision, decisionId: decision.id, reason: decision.reason };
}

export interface BetweenNights {
  readonly ladder: Ladder;
  readonly moves: readonly Move[];
  /** Rules that had enough accepted fixes but the kernel did not promote, with its reason. */
  readonly held: readonly { readonly rule: string; readonly reason: string }[];
}

/** Applies the morning reviews. Runs only between nights, never during one. */
export function reviewBetweenNights(ladder: Ladder, now: Date): BetweenNights {
  outsideNight(now, "Promotion and demotion from reviews");
  let next = ladder;
  const held: { rule: string; reason: string }[] = [];
  for (const [rule, entry] of Object.entries(ladder.rules)) {
    if (!canFix(entry.state)) continue;
    const since = lastMoveAt(next, rule);
    const fresh = entry.reviews.filter((r) => r.decidedAt > since);
    const bad = fresh.filter((r) => r.verdict !== "accepted");
    if (bad.length > 0) {
      const what = bad.map((r) => `${r.verdict} ${r.batch}`).join(", ");
      next = move(next, rule, "demoted", now, `you ${what}`, evidenceOf(bad));
      continue;
    }
    const accepted = fresh.filter((r) => r.verdict === "accepted");
    if (entry.state !== "probation" || accepted.length < PROMOTE_AFTER) continue;
    const outcome = decideRulePromotion(rule, accepted, now);
    if (outcome.decision === "promote") {
      next = move(next, rule, "promoted", now, `you accepted ${accepted.length} fixes`, evidenceOf(accepted, outcome.decisionId));
    } else {
      held.push({ rule, reason: outcome.reason });
    }
  }
  return { ladder: next, moves: next.moves.slice(ladder.moves.length), held };
}

/** A failed check on a promoted rule demotes it at once, even during the night. */
export function demoteForFailedCheck(ladder: Ladder, rule: string, receipt: string, reason: string, now: Date): Ladder {
  if (stateOf(ladder, rule) !== "promoted") return ladder;
  return move(ladder, rule, "demoted", now, `a check failed on a promoted rule: ${reason}`, { ...NO_EVIDENCE, receipts: [receipt] });
}

/** You merged the rule's activation PR. */
export function enforce(ladder: Ladder, rule: string, activationPr: number, now: Date): Ladder {
  outsideNight(now, "Enforcing a rule");
  if (stateOf(ladder, rule) === "enforced") return ladder;
  return move(ladder, rule, "enforced", now, `you merged activation PR #${activationPr}`, { ...NO_EVIDENCE, prNumbers: [activationPr] });
}

/** The rule is no longer on in the ESLint config on main, for example after you reverted its activation PR. */
export function unenforce(ladder: Ladder, rule: string, now: Date): Ladder {
  outsideNight(now, "Switching a rule off");
  if (stateOf(ladder, rule) !== "enforced") return ladder;
  return move(ladder, rule, "demoted", now, "the rule is no longer on in the ESLint config on main, so it was switched off");
}

/** You reset a demoted rule, so it starts again on probation. */
export function resetRule(ladder: Ladder, rule: string, now: Date): Ladder {
  outsideNight(now, "Resetting a rule");
  if (stateOf(ladder, rule) !== "demoted") throw new LadderError(`${rule} is ${stateOf(ladder, rule)}, only a demoted rule can be reset`);
  return move(ladder, rule, "probation", now, "you reset the rule");
}

/** Moves made in a time range, oldest first. */
export function movesBetween(ladder: Ladder, from: Date, to: Date): Move[] {
  return ladder.moves.filter((m) => m.at >= from.toISOString() && m.at <= to.toISOString());
}
