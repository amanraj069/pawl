import { loadSite, ruleSlug } from "./site";

// A static export needs at least one path per dynamic route. With no nights yet, one path renders the not found state.
const NONE = "none";

export function staticNights(): { name: string }[] {
  const nights = loadSite().site?.nights ?? [];
  return nights.length === 0 ? [{ name: NONE }] : nights.map((n) => ({ name: n.name }));
}

export function staticReceipts(): { night: string; batch: string }[] {
  const nights = loadSite().site?.nights ?? [];
  const all = nights.flatMap((n) => n.batches.map((b) => ({ night: n.name, batch: b.batch })));
  return all.length === 0 ? [{ night: NONE, batch: NONE }] : all;
}

export function staticRules(): { rule: string }[] {
  const rules = loadSite().site?.rules ?? [];
  return rules.length === 0 ? [{ rule: NONE }] : rules.map((r) => ({ rule: ruleSlug(r.rule) }));
}
