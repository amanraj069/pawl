// Plain words for a rule's place on the ladder, shared by the Rules screens.
import type { GlyphKind } from "@/components/Glyph";
import { date, num } from "./format";
import type { RuleView } from "./site";

const WORD: Record<RuleView["state"], string> = { enforced: "Enforced", promoted: "Promoted", probation: "Probation", demoted: "Demoted" };

/** Fixes you must accept before a rule can be promoted, as src/ladder.ts sets it. */
export const PROMOTE_AFTER = 3;

export function stateKind(state: RuleView["state"]): GlyphKind {
  return state;
}

export function stateWord(state: RuleView["state"]): string {
  return WORD[state];
}

/** How far the rule is from its next notch, in plain words. */
export function nextStep(rule: RuleView): string {
  if (rule.state === "enforced") return "On for good, a later PR that breaks it fails CI";
  if (rule.state === "demoted") return "Waits for a reset after a rejected or reverted fix";
  if (rule.state === "promoted") return "Waits for its activation PR once main is clear";
  const left = PROMOTE_AFTER - rule.accepted;
  return left > 0 ? `${String(left)} more accepted ${left === 1 ? "fix" : "fixes"} to promotion` : "Enough accepted fixes, Omega decides on promotion at the next night";
}

export function violationsLine(rule: RuleView): string {
  const checked = rule.activation?.violationsOnMain;
  if (rule.activation !== null && checked !== undefined && checked !== null) return `${num(checked)} when checked for switching on`;
  if (rule.planned === null) return "not counted yet";
  return `${num(rule.planned.violations)} in ${num(rule.planned.files)} ${rule.planned.files === 1 ? "file" : "files"} on ${date(rule.planned.at)}`;
}
