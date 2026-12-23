// The dashboard's data, built from what the crew wrote: runs/, ladder.json, pawl.config.yaml and the last plug test.
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { parseConfig } from "./config.ts";
import { factsFromNight, handoverView, stepProblemsIn } from "./handover.ts";
import { loadLadder, movesBetween, type Ladder, type Move } from "./ladder.ts";
import { LEDGER_FILE, Ledger, summarizeLedger, type RunStretch } from "./ledger.ts";
import { RECEIPTS_DIR, readReceipts, type Receipt } from "./receipts.ts";
import { REPORT_FILE, reviewMinutes } from "./reporter.ts";
import {
  PLUG_TEST_FILE,
  plugTestResultSchema,
  type ActivationView,
  type BatchView,
  type CheckCell,
  type CrashView,
  type DecisionView,
  type LogEntryView,
  type NightNumbers,
  type NightView,
  type PlugTestResult,
  type RuleView,
  type Site,
} from "./siteTypes.ts";

export * from "./siteTypes.ts";

export const SITE_FILE = "site.json";
export const TIME_ZONE = "Asia/Kolkata";

export interface SiteInput {
  readonly runsDir: string;
  readonly ladderPath: string;
  readonly configPath: string;
  readonly plugTestPath: string;
  /** The Pawl repo as owner/name, for links to the files behind every number. */
  readonly repo: string;
  readonly now: Date;
}

// Links

export function blobUrl(repo: string, path: string): string {
  return `https://github.com/${repo}/blob/main/${path}`;
}

export function treeUrl(repo: string, path: string): string {
  return `https://github.com/${repo}/tree/main/${path}`;
}

/** The report issue, found by its title, since the issue number is not kept in runs/. */
export function reportUrl(repo: string, title: string): string {
  const query = encodeURIComponent(`is:issue in:title "${title}"`);
  return `https://github.com/${repo}/issues?q=${query}`;
}

// Small readers

async function readText(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function listDir(path: string): Promise<string[]> {
  try {
    return (await readdir(path)).sort((a, b) => a.localeCompare(b));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

/** The title and the bold verdict line of a morning report. */
export function parseReport(markdown: string): { title: string; verdict: string } {
  const lines = markdown.split("\n");
  const title = lines.find((l) => l.startsWith("# "))?.slice(2).trim() ?? "";
  const verdict = lines.find((l) => /^\*\*.+\*\*$/.test(l.trim()))?.trim().slice(2, -2) ?? "";
  return { title, verdict };
}

// Ledger entries

type Entry = Awaited<ReturnType<Ledger["entries"]>>[number];

function meta(entry: Entry): Record<string, unknown> {
  return entry.authorization.metadata ?? {};
}

function metaText(entry: Entry, key: string): string | null {
  const value = meta(entry)[key];
  return typeof value === "string" ? value : null;
}

function stepEntry(entries: readonly Entry[], step: string): Entry | undefined {
  return entries.find((e) => e.authorization.action === "step.completed" && metaText(e, "step") === step);
}

function details(entry: Entry): string {
  return Object.entries(meta(entry))
    .filter(([key]) => key !== "runId")
    .map(([key, value]) => `${key} ${typeof value === "string" ? value : JSON.stringify(value)}`)
    .join(", ");
}

export function logEntries(entries: readonly Entry[]): LogEntryView[] {
  return entries.map((e, index) => ({ index, at: e.recordedAt, action: e.authorization.action, decision: e.authorization.decision, details: details(e), hash: e.hash ?? "", previousHash: e.previousHash ?? null }));
}

/** A run that stopped without finishing and the run that picked it up. */
export function crashesIn(stretches: readonly RunStretch[]): CrashView[] {
  const sorted = [...stretches].sort((a, b) => a.start.localeCompare(b.start));
  const out: CrashView[] = [];
  for (let i = 0; i + 1 < sorted.length; i += 1) {
    const stopped = sorted[i];
    const next = sorted[i + 1];
    if (stopped !== undefined && next !== undefined && stopped.finished !== "completed") out.push({ stoppedAt: stopped.end, resumedAt: next.start });
  }
  return out;
}

export function limitsIn(entries: readonly Entry[], accepted: number, prCap: number): string[] {
  const out: string[] = [];
  for (const entry of entries) {
    const { action, decision } = entry.authorization;
    if (action === "budget.limit") out.push(`Budget: ${metaText(entry, "reason") ?? "a budget limit was hit"}`);
    else if (decision === "deny") out.push(`Firewall denied ${action}`);
  }
  if (accepted >= prCap) out.push(`PR cap of ${prCap} reached`);
  return out;
}

// Batches

const CHECK_LETTERS: readonly (readonly [string, string])[] = [
  ["A", "anti-gaming"],
  ["S", "scope"],
  ["B", "build"],
  ["T", "tests"],
  ["Q", "sonarqube"],
  ["E", "trajectory"],
];

export function checkRow(receipt: Receipt | null): CheckCell[] {
  return CHECK_LETTERS.map(([letter, name]) => {
    const check = receipt?.checks.find((c) => c.name === name);
    return { letter, name, status: check?.status ?? "not run", evidence: check?.evidence ?? null };
  });
}

function fromReceipt(repo: string, night: string, receipt: Receipt, patch: string | null): BatchView {
  return {
    batch: receipt.batch,
    rule: receipt.rule,
    files: receipt.files,
    verdict: receipt.verdict,
    reason: receipt.reason,
    at: receipt.createdAt,
    checks: checkRow(receipt),
    costUsd: receipt.costUsd,
    prNumber: receipt.prNumber,
    diff: receipt.diff,
    reviewMinutes: reviewMinutes(receipt),
    receiptUrl: blobUrl(repo, `runs/${night}/${RECEIPTS_DIR}/${receipt.batch}.json`),
    receipt,
    patch,
  };
}

/** A refusal the ledger holds for a batch that never got a receipt, like Tirion asking for a permission. */
function fromRefusal(entry: Entry): BatchView | null {
  const batch = metaText(entry, "batch");
  if (batch === null) return null;
  return {
    batch,
    rule: metaText(entry, "rule") ?? "",
    files: [],
    verdict: "refused",
    reason: metaText(entry, "reason"),
    at: entry.recordedAt,
    checks: checkRow(null),
    costUsd: null,
    prNumber: null,
    diff: null,
    reviewMinutes: null,
    receiptUrl: null,
    receipt: null,
    patch: null,
  };
}

async function batchesOf(repo: string, nightDir: string, night: string, receipts: readonly Receipt[], entries: readonly Entry[]): Promise<BatchView[]> {
  const views = await Promise.all(receipts.map(async (r) => fromReceipt(repo, night, r, await readText(join(nightDir, "batches", r.batch, "diff.patch")))));
  const seen = new Set(views.map((v) => v.batch));
  for (const entry of entries.filter((e) => e.authorization.action === "refusal")) {
    const view = fromRefusal(entry);
    if (view !== null && !seen.has(view.batch)) {
      views.push(view);
      seen.add(view.batch);
    }
  }
  return views.sort((a, b) => a.at.localeCompare(b.at));
}

// Numbers, the same way the morning report counts them

export function nightNumbers(receipts: readonly Receipt[], refusedWithoutReceipt: number, moves: readonly Move[]): NightNumbers {
  const accepted = receipts.filter((r) => r.verdict === "accepted");
  const cost = receipts.reduce((sum, r) => sum + (r.costUsd ?? 0), 0);
  return {
    accepted: accepted.length,
    refused: receipts.filter((r) => r.verdict === "refused").length + refusedWithoutReceipt,
    removed: accepted.reduce((sum, r) => sum + Math.max(0, (r.violations.before ?? 0) - (r.violations.after ?? 0)), 0),
    rules: new Set(accepted.map((r) => r.rule)).size,
    costUsd: cost,
    unknownCost: receipts.filter((r) => r.costUsd === null).length,
    perFixUsd: accepted.length === 0 ? null : cost / accepted.length,
    promoted: moves.filter((m) => m.to === "promoted").length,
    demoted: moves.filter((m) => m.to === "demoted").length,
    reviewMinutes: accepted.reduce((sum, r) => sum + reviewMinutes(r), 0),
  };
}

export function vortexLine(receipts: readonly Receipt[]): string {
  const measured = receipts.filter((r) => r.vortex.introduced !== null);
  if (measured.length === 0) {
    const phases = [...new Set(receipts.map((r) => r.vortex.phase))];
    if (phases.every((p) => p === "off")) return "Off. A fresh SonarQube analysis checks every fix.";
    return `Not measured, Vortex is ${phases.join(" or ") || "off"} for this SonarQube organization.`;
  }
  const introduced = measured.reduce((s, r) => s + (r.vortex.introduced ?? 0), 0);
  const solved = measured.reduce((s, r) => s + (r.vortex.solvedByVortex ?? 0), 0);
  return `Introduced ${introduced}, solved by Vortex ${solved}.`;
}

export function trajectoryByRule(receipts: readonly Receipt[]): { rule: string; mean: number; runs: number }[] {
  const byRule = new Map<string, number[]>();
  for (const r of receipts) if (r.trajectoryScore !== null) byRule.set(r.rule, [...(byRule.get(r.rule) ?? []), r.trajectoryScore]);
  return [...byRule].map(([rule, scores]) => ({ rule, mean: Math.round((scores.reduce((a, b) => a + b, 0) / scores.length) * 100) / 100, runs: scores.length }));
}

// Activation proofs, the public copy the crew writes into the night folder

const activationSchema = z.object({
  rule: z.string(),
  eslintRule: z.string().nullable(),
  ready: z.boolean(),
  reason: z.string().nullable(),
  prNumber: z.number().int().nullable().optional(),
  violationsOnMain: z.number().nullable().optional(),
  createdAt: z.string().optional(),
});

async function activationsOf(nightDir: string): Promise<ActivationView[]> {
  const dir = join(nightDir, "activation");
  const names = (await listDir(dir)).filter((n) => n.endsWith(".json"));
  return Promise.all(
    names.map(async (n) => {
      const p = activationSchema.parse(JSON.parse(await readFile(join(dir, n), "utf8")));
      return { rule: p.rule, eslintRule: p.eslintRule, ready: p.ready, reason: p.reason, prNumber: p.prNumber ?? null, violationsOnMain: p.violationsOnMain ?? null, createdAt: p.createdAt ?? null };
    }),
  );
}

// One night

interface NightContext {
  readonly repo: string;
  readonly ladder: Ladder;
  readonly prCap: number;
  readonly now: Date;
}

/** Builds one night, or returns null when it has no morning report yet, so a night still running or a dev folder never shows. */
export async function buildNight(ctx: NightContext, runsDir: string, name: string): Promise<NightView | null> {
  const nightDir = join(runsDir, name);
  const report = await readText(join(nightDir, REPORT_FILE));
  if (report === null) return null;
  const ledger = new Ledger(join(nightDir, LEDGER_FILE));
  const [entries, chain, receipts] = await Promise.all([ledger.entries(), ledger.verify(), readReceipts(nightDir)]);
  const summary = summarizeLedger(entries, chain);
  const opened = stepEntry(entries, "window.opened");
  const closed = stepEntry(entries, "window.closed");
  const openedAt = opened?.recordedAt ?? entries[0]?.recordedAt ?? ctx.now.toISOString();
  const closedAt = closed?.recordedAt ?? entries.at(-1)?.recordedAt ?? openedAt;
  const moves = movesBetween(ctx.ladder, new Date(openedAt), new Date(closedAt));
  const batches = await batchesOf(ctx.repo, nightDir, name, receipts, entries);
  const numbers = nightNumbers(receipts, batches.filter((b) => b.receipt === null).length, moves);
  const { title, verdict } = parseReport(report);
  const night: Omit<NightView, "handover"> = {
    name,
    trial: opened === undefined ? name.endsWith("-trial") : meta(opened)["trial"] === true,
    title,
    verdict,
    reportUrl: reportUrl(ctx.repo, title),
    ledgerUrl: blobUrl(ctx.repo, `runs/${name}/${LEDGER_FILE}`),
    receiptsUrl: treeUrl(ctx.repo, `runs/${name}/${RECEIPTS_DIR}`),
    openedAt,
    closesAt: (opened === undefined ? null : metaText(opened, "closesAt")) ?? closedAt,
    closedAt,
    closeReason: closed === undefined ? null : metaText(closed, "reason"),
    numbers,
    batches,
    limits: limitsIn(entries, numbers.accepted, ctx.prCap),
    stepProblems: stepProblemsIn(entries),
    activations: await activationsOf(nightDir),
    moves,
    vortex: vortexLine(receipts),
    trajectory: trajectoryByRule(receipts),
    crashes: crashesIn(summary.runs),
    chain: { ok: chain.ok, entries: entries.length, brokenAt: chain.ok ? null : `entry ${chain.firstBreak.index}: ${chain.firstBreak.reason}` },
    unattendedMs: Math.max(0, Date.parse(closedAt) - Date.parse(openedAt)),
    humanInputs: summary.humanInputs,
    stretches: summary.runs,
    log: logEntries(entries),
  };
  return { ...night, handover: handoverOf(night, ctx.ladder) };
}

function handoverOf(night: Omit<NightView, "handover">, ladder: Ladder, stillWaiting: readonly { rule: string; prNumber: number }[] = []): NightView["handover"] {
  const decided = new Set(buildDecisions(ladder).filter((d) => d.night === null || d.night === night.name).map((d) => d.batch));
  return handoverView(factsFromNight(night, decided, stillWaiting), night.reportUrl, night.humanInputs);
}

/**
 * Activation PRs of earlier nights that still wait for a merge. The newest handover keeps asking for
 * them, so a rule that is ready is never forgotten because a later run came after it.
 */
export function waitingActivations(older: readonly NightView[], ladder: Ladder): { rule: string; prNumber: number }[] {
  const out: { rule: string; prNumber: number }[] = [];
  for (const night of older) {
    for (const a of night.activations) {
      if (!a.ready || a.prNumber === null || ladder.rules[a.rule]?.state === "enforced") continue;
      if (!out.some((o) => o.rule === a.rule)) out.push({ rule: a.rule, prNumber: a.prNumber });
    }
  }
  return out;
}

// Rules

const planSchema = z.object({
  createdAt: z.string(),
  rules: z.array(z.object({ key: z.string(), name: z.string(), impact: z.string(), violations: z.number(), files: z.number() })),
});
type Plan = z.infer<typeof planSchema>;

async function plansOf(runsDir: string, nights: readonly string[]): Promise<{ night: string; plan: Plan }[]> {
  const out: { night: string; plan: Plan }[] = [];
  for (const night of nights) {
    const text = await readText(join(runsDir, night, "plan.json"));
    if (text !== null) out.push({ night, plan: planSchema.parse(JSON.parse(text)) });
  }
  return out.sort((a, b) => b.plan.createdAt.localeCompare(a.plan.createdAt));
}

export function buildRules(ladder: Ladder, plans: readonly { night: string; plan: Plan }[], nights: readonly NightView[]): RuleView[] {
  return Object.entries(ladder.rules)
    .map(([rule, entry]) => {
      const planned = plans.map((p) => ({ night: p.night, at: p.plan.createdAt, found: p.plan.rules.find((r) => r.key === rule) })).find((p) => p.found !== undefined);
      const activation = nights.flatMap((n) => n.activations.filter((a) => a.rule === rule).map((a) => ({ ...a, night: n.name })))[0] ?? null;
      return {
        rule,
        name: planned?.found?.name ?? null,
        impact: planned?.found?.impact ?? null,
        state: entry.state,
        accepted: entry.reviews.filter((r) => r.verdict === "accepted").length,
        reviewed: entry.reviews.length,
        reverted: entry.reviews.filter((r) => r.verdict === "reverted").length,
        planned: planned?.found === undefined ? null : { violations: planned.found.violations, files: planned.found.files, night: planned.night, at: planned.at },
        activation,
        moves: ladder.moves.filter((m) => m.rule === rule).sort((a, b) => b.at.localeCompare(a.at)),
      };
    })
    .sort((a, b) => a.rule.localeCompare(b.rule));
}

/** The night a review's receipt belongs to, read from its path under runs/. */
function nightOfReceipt(receipt: string): string | null {
  return /(?:^|\/)runs\/([^/]+)\/receipts\//.exec(receipt)?.[1] ?? null;
}

export function buildDecisions(ladder: Ladder): DecisionView[] {
  return Object.entries(ladder.rules)
    .flatMap(([rule, entry]) =>
      entry.reviews.map((r) => ({ rule, night: nightOfReceipt(r.receipt), batch: r.batch, prNumber: r.prNumber, verdict: r.verdict, source: r.source, decidedAt: r.decidedAt })),
    )
    .sort((a, b) => b.decidedAt.localeCompare(a.decidedAt) || a.batch.localeCompare(b.batch));
}

// The whole site

async function readPlugTest(path: string): Promise<PlugTestResult | null> {
  const text = await readText(path);
  return text === null ? null : plugTestResultSchema.parse(JSON.parse(text));
}

function why(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function buildSite(input: SiteInput): Promise<Site> {
  const problems: string[] = [];
  const configText = (await readText(input.configPath)) ?? "";
  const config = parseConfig(configText, input.configPath);
  const ladder = await loadLadder(input.ladderPath);
  const ctx: NightContext = { repo: input.repo, ladder, prCap: config.maxPrsPerNight, now: input.now };
  const names = (await listDir(input.runsDir)).filter((n) => !n.startsWith("."));
  const nights: NightView[] = [];
  for (const name of names) {
    try {
      const night = await buildNight(ctx, input.runsDir, name);
      if (night !== null) nights.push(night);
    } catch (error) {
      problems.push(`runs/${name} could not be read: ${why(error)}`);
    }
  }
  nights.sort((a, b) => b.openedAt.localeCompare(a.openedAt));
  const [newest, ...older] = nights;
  if (newest !== undefined) nights[0] = { ...newest, handover: handoverOf(newest, ladder, waitingActivations(older, ladder)) };
  let plugTest: PlugTestResult | null = null;
  try {
    plugTest = await readPlugTest(input.plugTestPath);
  } catch (error) {
    problems.push(`${PLUG_TEST_FILE} could not be read: ${why(error)}`);
  }
  return {
    builtAt: input.now.toISOString(),
    repo: input.repo,
    timeZone: TIME_ZONE,
    nights,
    rules: buildRules(ladder, await plansOf(input.runsDir, nights.map((n) => n.name)), nights),
    decisions: buildDecisions(ladder),
    ladderUrl: blobUrl(input.repo, "ladder.json"),
    plugTest,
    plugTestUrl: blobUrl(input.repo, PLUG_TEST_FILE),
    settings: { safetyFile: configText, configUrl: blobUrl(input.repo, "pawl.config.yaml"), evals: config.evals ?? null,
      maxPrsPerNight: config.maxPrsPerNight,
      firewall: { allow: config.toolFirewall.allow, morningOnly: config.toolFirewall.morningOnly },
      budget: { maxRunUsdPerNight: config.budget.maxRunUsdPerNight, maxRunUsdPerRule: config.budget.maxRunUsdPerRule },
    },
    problems,
  };
}
