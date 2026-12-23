// Reads the data file that npm run data builds from runs/. Runs only at build time.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { BatchView, DecisionView, NightView, RuleView, Site } from "../../src/siteTypes.ts";

export type { ActivationView, BatchView, CheckCell, DecisionView, LogEntryView, MoveView, NightView, PlugTestResult, RuleView, Site } from "../../src/siteTypes.ts";

export type Loaded = { readonly site: Site; readonly error: null } | { readonly site: null; readonly error: string };

let cached: Loaded | undefined;

export function loadSite(): Loaded {
  if (cached !== undefined) return cached;
  const path = join(process.cwd(), "data", "site.json");
  try {
    cached = { site: JSON.parse(readFileSync(path, "utf8")) as Site, error: null };
  } catch (error) {
    cached = { site: null, error: `The data file could not be read. Run npm run data first. ${error instanceof Error ? error.message : String(error)}` };
  }
  return cached;
}

export function latestNight(site: Site): NightView | null {
  return site.nights[0] ?? null;
}

export function findNight(site: Site, name: string): NightView | null {
  return site.nights.find((n) => n.name === name) ?? null;
}

export function findBatch(site: Site, night: string, batch: string): { night: NightView; batch: BatchView } | null {
  const n = findNight(site, night);
  const b = n?.batches.find((x) => x.batch === batch);
  return n === null || b === undefined ? null : { night: n, batch: b };
}

/** "2026-12-21-trial-gh" reads as "Day run 2026-12-21 gh", a real night as "Night 2026-12-22". */
export function nightLabel(night: Pick<NightView, "name" | "trial">): string {
  if (!night.trial) return `Night ${night.name}`;
  const [day, label] = night.name.split(/-trial-?/);
  return label === undefined || label === "" ? `Day run ${day ?? night.name}` : `Day run ${day ?? ""} ${label}`;
}

/** Your decision on one fix, if the record decisions workflow has written it to ladder.json. */
export function decisionFor(site: Site, night: string, batch: string): DecisionView | null {
  return site.decisions.find((d) => d.batch === batch && (d.night === null || d.night === night)) ?? null;
}

export function findRule(site: Site, rule: string): RuleView | null {
  return site.rules.find((r) => r.rule === rule) ?? null;
}

/** Rule keys contain a colon, which a static path cannot hold, so the page path uses a dash. */
export function ruleSlug(rule: string): string {
  return rule.replace(":", "-");
}

export function rulePath(rule: string): string {
  return `/rules/${ruleSlug(rule)}/`;
}

export interface Totals {
  readonly runs: number;
  readonly batches: number;
  readonly accepted: number;
  readonly refused: number;
  readonly removed: number;
  readonly costUsd: number;
  readonly unattendedMs: number;
  readonly humanInputs: number;
  readonly chainEntries: number;
  readonly chainsVerified: number;
  readonly prsOpened: number;
  readonly merged: number;
  readonly rejected: number;
  readonly firstNight: NightView | null;
}

/** Sums over every night the dashboard can show, plus the decisions on the ladder. */
export function totals(site: Site): Totals {
  const n = site.nights;
  const sum = (f: (x: NightView) => number) => n.reduce((a, x) => a + f(x), 0);
  return {
    runs: n.length,
    batches: sum((x) => x.batches.length),
    accepted: sum((x) => x.numbers.accepted),
    refused: sum((x) => x.numbers.refused),
    removed: sum((x) => x.numbers.removed),
    costUsd: sum((x) => x.numbers.costUsd),
    unattendedMs: sum((x) => x.unattendedMs),
    humanInputs: sum((x) => x.humanInputs),
    chainEntries: sum((x) => x.chain.entries),
    chainsVerified: n.filter((x) => x.chain.ok).length,
    prsOpened: sum((x) => x.batches.filter((b) => b.prNumber !== null).length),
    merged: site.decisions.filter((d) => d.verdict === "accepted").length,
    rejected: site.decisions.filter((d) => d.verdict !== "accepted").length,
    firstNight: n.at(-1) ?? null,
  };
}

/** The batches of every night, newest night first, each with its night. */
export function allBatches(site: Site): { night: NightView; batch: BatchView }[] {
  return site.nights.flatMap((night) => night.batches.map((batch) => ({ night, batch })));
}
