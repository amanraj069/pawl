// Reads the data file that npm run data builds from runs/. Runs only at build time.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { BatchView, NightView, Site } from "../../src/siteTypes.ts";

export type { ActivationView, BatchView, CheckCell, LogEntryView, NightView, PlugTestResult, RuleView, Site } from "../../src/siteTypes.ts";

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

export function nightLabel(night: NightView): string {
  return night.trial ? `Trial ${night.name.replace(/-trial$/, "")}` : `Night ${night.name}`;
}
