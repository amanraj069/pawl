// Plain code planner, no LLM. Ranks rules by SonarQube impact and fills the night's queue.
import { mkdir, readFile } from "node:fs/promises";
import { join, matchesGlob } from "node:path";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import type { PawlConfig } from "./config.ts";
import { type Impact, type SonarIssue, type SonarRule, type SonarSource } from "./sonar/client.ts";
import { writeFileAtomic } from "./atomicFile.ts";

export const DEFAULT_CANDIDATES_PATH = "sonar/candidates.yaml";
export const PLAN_FILE = "plan.json";
export const DEFAULT_BATCH_SIZE = 3;
/** Used when SonarQube gives no effort for a rule. */
export const DEFAULT_EFFORT_MINUTES = 5;

/**
 * Weight per impact, from PLAN 4.1. Maintainability high (2) and reliability low (0.5) were
 * added on 2026-12-19 because real candidates carry them. Blocker counts as high.
 * Anything not listed weighs 0, so a rule with only low maintainability impact is dropped.
 */
export const IMPACT_WEIGHTS: Readonly<Record<string, number>> = {
  "SECURITY:BLOCKER": 5,
  "SECURITY:HIGH": 5,
  "RELIABILITY:BLOCKER": 4,
  "RELIABILITY:HIGH": 4,
  "SECURITY:MEDIUM": 3,
  "RELIABILITY:MEDIUM": 2,
  "MAINTAINABILITY:BLOCKER": 2,
  "MAINTAINABILITY:HIGH": 2,
  "MAINTAINABILITY:MEDIUM": 1,
  "RELIABILITY:LOW": 0.5,
};

// Candidates file

const candidatesSchema = z.strictObject({
  rules: z.array(z.strictObject({ key: z.string().regex(/^[a-z]+:S\d+$/), name: z.string().min(1) })).min(1),
});
export type CandidateRule = z.infer<typeof candidatesSchema>["rules"][number];

export function parseCandidates(text: string): CandidateRule[] {
  const result = candidatesSchema.safeParse(parseYaml(text));
  if (!result.success) {
    const problems = result.error.issues.map((i) => i.path.join(".") + ": " + i.message).join(", ");
    throw new Error(`Invalid candidates file: ${problems}`);
  }
  const keys = result.data.rules.map((r) => r.key);
  const dupes = keys.filter((k, i) => keys.indexOf(k) !== i);
  if (dupes.length > 0) throw new Error(`Invalid candidates file: duplicate rule ${dupes.join(", ")}`);
  return result.data.rules;
}

export async function loadCandidates(path = DEFAULT_CANDIDATES_PATH): Promise<CandidateRule[]> {
  return parseCandidates(await readFile(path, "utf8"));
}

// Scoring

export interface ImpactWeight {
  readonly weight: number;
  /** The impact that gave the weight, such as "MAINTAINABILITY:MEDIUM". */
  readonly impact: string | null;
}

/** The highest weight among a rule's impacts. */
export function impactWeight(impacts: readonly Impact[]): ImpactWeight {
  let best: ImpactWeight = { weight: 0, impact: null };
  for (const impact of impacts) {
    const name = `${impact.softwareQuality}:${impact.severity}`;
    const weight = IMPACT_WEIGHTS[name] ?? 0;
    if (weight > best.weight) best = { weight, impact: name };
  }
  return best;
}

/** Impact weight times violations, divided by the minutes to fix one. */
export function scoreRule(weight: number, violations: number, effortMinutes: number): number {
  return (weight * violations) / Math.max(effortMinutes, 1);
}

/** True when a file may be changed under the safety file's paths. */
export function isAllowedPath(file: string, config: Pick<PawlConfig, "allowedPaths" | "deniedPaths">): boolean {
  const allowed = config.allowedPaths.some((glob) => matchesGlob(file, glob));
  const denied = config.deniedPaths.some((glob) => matchesGlob(file, glob));
  return allowed && !denied;
}

// The plan

export type RuleSource = "candidate" | "backlog";

export interface Batch {
  readonly id: string;
  readonly files: readonly string[];
  readonly violations: number;
}

export interface PlannedRule {
  readonly key: string;
  readonly name: string;
  readonly source: RuleSource;
  readonly impact: string;
  readonly weight: number;
  readonly violations: number;
  readonly files: number;
  readonly effortMinutes: number;
  readonly score: number;
  readonly reason: string;
  readonly batches: readonly Batch[];
  /** How many of the batches made it into tonight's queue. */
  readonly queuedBatches: number;
}

export interface SkippedRule {
  readonly key: string;
  readonly source: RuleSource;
  readonly reason: string;
}

export interface NightPlan {
  readonly createdAt: string;
  readonly project: string;
  readonly backlogProject: string | null;
  readonly maxBatches: number;
  readonly rules: readonly PlannedRule[];
  readonly skipped: readonly SkippedRule[];
  /** Candidate rules with no open violations in the local project. */
  readonly cleanCandidates: readonly string[];
  readonly totals: { readonly violations: number; readonly batches: number; readonly queuedBatches: number };
}

export interface PlannerInput {
  readonly candidates: readonly CandidateRule[];
  readonly config: PawlConfig;
  /** The local candidates project. Also the source of rule details and effort. */
  readonly local: SonarSource;
  readonly project: string;
  /** The main project on SonarQube Cloud, for the backlog of rules already active. */
  readonly backlog?: { readonly source: SonarSource; readonly project: string };
  readonly batchSize?: number;
  readonly now?: () => Date;
}

/** "1 file", "3 files", "2 batches". */
export function plural(count: number, word: string, many = `${word}s`): string {
  return `${count} ${count === 1 ? word : many}`;
}

function ruleNumber(key: string): string {
  return key.slice(key.indexOf(":") + 1);
}

function makeBatches(key: string, issues: readonly SonarIssue[], size: number): Batch[] {
  const perFile = new Map<string, number>();
  for (const issue of issues) perFile.set(issue.file, (perFile.get(issue.file) ?? 0) + 1);
  const files = [...perFile.keys()].sort((a, b) => a.localeCompare(b));
  const batches: Batch[] = [];
  for (let i = 0; i < files.length; i += size) {
    const chunk = files.slice(i, i + size);
    batches.push({
      id: `${ruleNumber(key)}-${String(batches.length + 1).padStart(2, "0")}`,
      files: chunk,
      violations: chunk.reduce((sum, f) => sum + (perFile.get(f) ?? 0), 0),
    });
  }
  return batches;
}

function describeImpact(impact: string, weight: number): string {
  const [quality = "", severity = ""] = impact.toLowerCase().split(":");
  return `${quality} ${severity} impact (weight ${weight})`;
}

type Assessed = { planned: Omit<PlannedRule, "queuedBatches"> } | { skipped: SkippedRule };

async function assessRule(
  key: string,
  issues: readonly SonarIssue[],
  source: RuleSource,
  input: PlannerInput,
  fallbackName: string | undefined,
): Promise<Assessed> {
  if (input.config.ruleDenylist.includes(key)) return { skipped: { key, source, reason: "on the safety file denylist" } };

  const outside = [...new Set(issues.map((i) => i.file).filter((f) => !isAllowedPath(f, input.config)))];
  if (outside.length > 0) {
    return { skipped: { key, source, reason: `${plural(outside.length, "file")} outside the allowed paths, such as ${outside[0]}` } };
  }

  let rule: SonarRule;
  try {
    rule = await input.local.getRule(key);
  } catch (error) {
    return { skipped: { key, source, reason: `rule details unavailable: ${(error as Error).message}` } };
  }
  const { weight, impact } = impactWeight(rule.impacts);
  if (weight === 0 || impact === null) return { skipped: { key, source, reason: "only low maintainability impact, pure style" } };

  const effort = rule.effortMinutes ?? DEFAULT_EFFORT_MINUTES;
  const files = new Set(issues.map((i) => i.file)).size;
  const score = scoreRule(weight, issues.length, effort);
  const effortText = rule.effortMinutes === null ? `${effort}min each (default)` : `${effort}min each`;
  return {
    planned: {
      key,
      name: rule.name || fallbackName || key,
      source,
      impact,
      weight,
      violations: issues.length,
      files,
      effortMinutes: effort,
      score: Math.round(score * 100) / 100,
      reason: `${describeImpact(impact, weight)}, ${plural(issues.length, "violation")} in ${plural(files, "file")}, ${effortText}, score ${score.toFixed(1)}`,
      batches: makeBatches(key, issues, input.batchSize ?? DEFAULT_BATCH_SIZE),
    },
  };
}

function groupByRule(issues: readonly SonarIssue[]): Map<string, SonarIssue[]> {
  const groups = new Map<string, SonarIssue[]>();
  for (const issue of issues) {
    const list = groups.get(issue.rule) ?? [];
    list.push(issue);
    groups.set(issue.rule, list);
  }
  return groups;
}

function rank(rules: Omit<PlannedRule, "queuedBatches">[]): Omit<PlannedRule, "queuedBatches">[] {
  return rules.sort((a, b) => b.score - a.score || b.violations - a.violations || a.key.localeCompare(b.key));
}

/** Builds tonight's plan from real violations. Never pads the queue. */
export async function buildPlan(input: PlannerInput): Promise<NightPlan> {
  const maxBatches = input.config.maxPrsPerNight;
  const names = new Map(input.candidates.map((c) => [c.key, c.name]));
  const candidateKeys = input.candidates.map((c) => c.key);

  const candidateIssues = groupByRule(await input.local.searchIssues(input.project, { rules: candidateKeys }));
  const skipped: SkippedRule[] = [];
  const candidates: Omit<PlannedRule, "queuedBatches">[] = [];
  for (const [key, issues] of candidateIssues) {
    const result = await assessRule(key, issues, "candidate", input, names.get(key));
    if ("skipped" in result) skipped.push(result.skipped);
    else candidates.push(result.planned);
  }
  const cleanCandidates = candidateKeys.filter((k) => !candidateIssues.has(k));

  const ranked = rank(candidates);
  let available = ranked.reduce((sum, r) => sum + r.batches.length, 0);

  // Fall back to the backlog of rules already active only when candidates cannot fill the night.
  if (available < maxBatches && input.backlog !== undefined) {
    const backlogIssues = groupByRule(await input.backlog.source.searchIssues(input.backlog.project));
    const backlog: Omit<PlannedRule, "queuedBatches">[] = [];
    for (const [key, issues] of backlogIssues) {
      if (names.has(key)) continue;
      const result = await assessRule(key, issues, "backlog", input, undefined);
      if ("skipped" in result) skipped.push(result.skipped);
      else backlog.push(result.planned);
    }
    const rankedBacklog = rank(backlog);
    ranked.push(...rankedBacklog);
    available += rankedBacklog.reduce((sum, r) => sum + r.batches.length, 0);
  }

  let room = maxBatches;
  const rules: PlannedRule[] = ranked.map((rule) => {
    const queuedBatches = Math.min(room, rule.batches.length);
    room -= queuedBatches;
    return { ...rule, queuedBatches };
  });

  return {
    createdAt: (input.now ?? (() => new Date()))().toISOString(),
    project: input.project,
    backlogProject: input.backlog?.project ?? null,
    maxBatches,
    rules,
    skipped,
    cleanCandidates,
    totals: {
      violations: rules.reduce((sum, r) => sum + r.violations, 0),
      batches: available,
      queuedBatches: maxBatches - room,
    },
  };
}

/** Writes plan.json into the night's runs folder. Only the crew calls this during a run. */
export async function writePlan(plan: NightPlan, nightDir: string, scrub: (text: string) => string = (t) => t): Promise<string> {
  const path = join(nightDir, PLAN_FILE);
  await mkdir(nightDir, { recursive: true });
  await writeFileAtomic(path, `${scrub(JSON.stringify(plan, null, 2))}\n`);
  return path;
}

/** Plain text view of a plan for the terminal. */
export function formatPlan(plan: NightPlan): string {
  const lines = [
    `Plan for ${plan.project}, ${plan.createdAt}`,
    `${plan.totals.queuedBatches} of ${plural(plan.totals.batches, "batch", "batches")} queued (cap ${plan.maxBatches}), ` +
      `${plural(plan.totals.violations, "violation")} across ${plural(plan.rules.length, "rule")}`,
    "",
  ];
  if (plan.rules.length === 0) lines.push("No rule has violations to fix. Nothing to queue tonight.");
  plan.rules.forEach((rule, i) => {
    lines.push(`${String(i + 1).padStart(2)}. ${rule.key} ${rule.name}`);
    lines.push(`    ${rule.source}, ${rule.reason}, ${rule.queuedBatches} of ${rule.batches.length} queued`);
  });
  if (plan.skipped.length > 0) {
    lines.push("", "Skipped:");
    for (const s of plan.skipped) lines.push(`    ${s.key} (${s.source}): ${s.reason}`);
  }
  const clean = plan.cleanCandidates.length;
  lines.push("", `${plural(clean, "candidate rule")} ${clean === 1 ? "has" : "have"} no open violations.`);
  return lines.join("\n");
}
