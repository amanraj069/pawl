// The morning report: a GitHub issue on the Pawl repo, a markdown copy in the night folder and a phone summary.
// User facing copy: plain sentences, no semicolons and no dashes.
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { OmegaAuditLogEntry } from "@future-agi/omega-core";
import type { Ladder, Move } from "./ladder.ts";
import { plural } from "./planner.ts";
import type { GitHubClient } from "./prs.ts";
import type { Receipt } from "./receipts.ts";
import type { NightWindow, WindowSummary } from "./scheduler.ts";
import { ToolDeniedError, type ToolFirewall } from "./workflow.ts";

export const REPORT_FILE = "morning-report.md";
export const REPORT_TOOL = "github.report.write";
/** Marks a fix line, so the morning Action can read your ticks back. */
export const FIX_MARKER = "pawl-fix:";
export const REPORT_MARKER = "pawl-report:";
/** Lines of diff a person reviews in about a minute. */
const LINES_PER_MINUTE = 30;

export interface ReportInput {
  readonly window: NightWindow;
  readonly summary: WindowSummary;
  readonly receipts: readonly Receipt[];
  readonly ladder: Ladder;
  readonly moves: readonly Move[];
  readonly ledger: readonly OmegaAuditLogEntry[];
  /** owner/name of the Pawl repo, for links to receipts and the log. */
  readonly reportRepo: string;
  readonly prCap: number;
  /** Rules with no open violation left on main tonight, ready to switch on or not. */
  readonly activations?: readonly ActivationSummary[];
}

/** What the report says about one cleared rule. */
export interface ActivationSummary {
  readonly rule: string;
  readonly eslintRule: string | null;
  readonly ready: boolean;
  readonly reason: string | null;
  readonly prNumber: number | null;
  readonly tests: { readonly run: number; readonly passed: number } | null;
}

function readyRules(input: ReportInput): ActivationSummary[] {
  return (input.activations ?? []).filter((a) => a.ready && a.prNumber !== null);
}

export interface Report {
  readonly title: string;
  readonly markdown: string;
  readonly phone: string;
}

const money = (usd: number): string => `$${usd.toFixed(2)}`;

export function reviewMinutes(receipt: Receipt): number {
  return Math.max(1, Math.round((receipt.diff.added + receipt.diff.removed) / LINES_PER_MINUTE));
}

export function duration(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

interface Numbers {
  readonly accepted: readonly Receipt[];
  readonly refused: readonly Refusal[];
  readonly removed: number;
  readonly rules: number;
  readonly cost: number;
  readonly unknownCost: number;
  readonly promoted: number;
  readonly demoted: number;
}

interface Refusal {
  readonly batch: string;
  readonly rule: string;
  readonly reason: string | null;
}

function metaText(entry: OmegaAuditLogEntry, key: string): string | null {
  const value = entry.authorization.metadata?.[key];
  return typeof value === "string" ? value : null;
}

/** Refused receipts, plus refusals the log holds for a batch that stopped before it had a receipt. */
export function refusalsOf(receipts: readonly Receipt[], ledger: readonly OmegaAuditLogEntry[]): Refusal[] {
  const out: Refusal[] = receipts.filter((r) => r.verdict === "refused").map((r) => ({ batch: r.batch, rule: r.rule, reason: r.reason }));
  const seen = new Set(receipts.map((r) => r.batch));
  for (const entry of ledger.filter((e) => e.authorization.action === "refusal")) {
    const batch = metaText(entry, "batch");
    if (batch === null || seen.has(batch)) continue;
    seen.add(batch);
    out.push({ batch, rule: metaText(entry, "rule") ?? "no rule recorded", reason: metaText(entry, "reason") });
  }
  return out;
}

function numbers(input: ReportInput): Numbers {
  const accepted = input.receipts.filter((r) => r.verdict === "accepted");
  return {
    accepted,
    refused: refusalsOf(input.receipts, input.ledger),
    removed: accepted.reduce((sum, r) => sum + Math.max(0, (r.violations.before ?? 0) - (r.violations.after ?? 0)), 0),
    rules: new Set(accepted.map((r) => r.rule)).size,
    cost: input.receipts.reduce((sum, r) => sum + (r.costUsd ?? 0), 0),
    unknownCost: input.receipts.filter((r) => r.costUsd === null).length,
    promoted: input.moves.filter((m) => m.to === "promoted").length,
    demoted: input.moves.filter((m) => m.to === "demoted").length,
  };
}

function nightLabel(window: NightWindow): string {
  if (!window.trial) return `Night ${window.name}`;
  const [, day = window.name, label] = /^(.*?)-trial(?:-([a-z0-9]+))?$/.exec(window.name) ?? [];
  return label === undefined ? `Trial ${day}` : `Trial ${day} ${label}`;
}

export function verdictLine(input: ReportInput): string {
  const n = numbers(input);
  const fixed =
    n.accepted.length === 0
      ? "no fix verified"
      : `${plural(n.removed, "violation")} of ${plural(n.rules, "rule")} fixed, pending your merge`;
  const waiting = n.accepted.length === 0 ? "nothing needs you" : `${plural(n.accepted.length, "fix", "fixes")} wait for you`;
  const ready = readyRules(input).length;
  const switchOn = ready === 0 ? "no rule ready to switch on yet" : `${plural(ready, "rule")} ready to switch on`;
  return `${nightLabel(input.window)}: ${fixed}, ${switchOn}, ${n.demoted} demoted, ${waiting}.`;
}

function storyOpening(n: Numbers): string {
  const fixes = n.accepted.length;
  const refused = n.refused.length;
  if (fixes === 0 && refused === 0) return "A quiet shift. The crew clocked in, found nothing to do and touched nothing.";
  if (fixes === 0) return `A humbling shift. The crew tried ${plural(refused, "batch", "batches")}, could not prove a single one and so shipped nothing.`;
  if (refused === 0) return `A clean shift. The crew cleared ${plural(n.removed, "violation")} while you slept and had to turn nothing down.`;
  return `The crew cleared ${plural(n.removed, "violation")} while you slept and turned down ${plural(refused, "batch", "batches")} it could not stand behind.`;
}

/** The largest and the smallest fix of the night, when they differ. */
function storyLifts(accepted: readonly Receipt[]): string[] {
  const size = (r: Receipt): number => r.diff.added + r.diff.removed;
  const bySize = [...accepted].sort((a, b) => size(b) - size(a));
  const [big, small] = [bySize[0], bySize.at(-1)];
  if (big === undefined || small === undefined || size(big) === size(small)) return [];
  return [`The heaviest lift was ${big.batch} at ${plural(size(big), "changed line")}. The lightest was ${small.batch} at ${size(small)}.`];
}

function storyStarts(ledger: readonly OmegaAuditLogEntry[]): string[] {
  const handOffs = stepsOf(ledger, "handoff").length;
  const restarts = ledger.filter((e) => e.authorization.action === "run.resumed").length - handOffs;
  return [
    ...(handOffs > 0 ? ["Halfway through it moved to a fresh machine and carried on from its own notes."] : []),
    ...(restarts > 0 ? [`It was started again ${plural(restarts, "time")} and went on from its last saved step.`] : []),
  ];
}

function storyEnding(input: ReportInput, n: Numbers): string[] {
  const ready = readyRules(input).length;
  if (ready > 0) return [`${plural(ready, "rule")} ${ready === 1 ? "has" : "have"} nothing left to fix. Say the word and it stays that way.`];
  if (n.accepted.length > 0) return ["Nothing is merged yet. That part is yours."];
  return n.refused.length > 0 ? ["The reasons are below."] : [];
}

/**
 * The night in a few plain sentences, for the top of the report.
 * Every number in it comes from the receipts and the run log. Nothing is written by a model.
 */
export function storyOf(input: ReportInput): string {
  const n = numbers(input);
  const fixes = n.accepted.length;
  return [
    storyOpening(n),
    ...storyLifts(n.accepted),
    ...storyStarts(input.ledger),
    ...(fixes > 0 && n.cost > 0 ? [`The bill is ${money(n.cost)}, which is ${money(n.cost / fixes)} a fix.`] : []),
    ...storyEnding(input, n),
  ].join(" ");
}

function fileLink(repo: string, path: string): string {
  return `https://github.com/${repo}/blob/main/${path}`;
}

function receiptPath(input: ReportInput, batch: string): string {
  return `runs/${input.window.name}/receipts/${batch}.json`;
}

function decideSection(input: ReportInput, n: Numbers): string[] {
  const lines = n.accepted.map((r) => {
    const pr = r.prNumber === null ? "PR not opened yet" : `target app PR #${r.prNumber}`;
    const size = `${r.diff.added} lines added and ${r.diff.removed} removed`;
    return `* [ ] Accept ${r.batch} for \`${r.rule}\`: ${pr}, ${size}, about ${plural(reviewMinutes(r), "minute")}, [receipt](${fileLink(input.reportRepo, receiptPath(input, r.batch))}) <!-- ${FIX_MARKER} ${r.idempotencyKey} -->`;
  });
  return [
    "## Decide",
    "",
    ...(lines.length === 0 ? ["Nothing to review tonight."] : ["Tick the fixes you accept. Merging or closing a draft PR counts the same way.", "", ...lines]),
    "",
    ...activationLines(input),
  ];
}

function activationLines(input: ReportInput): string[] {
  const all = input.activations ?? [];
  const ready = readyRules(input).map((a) => {
    const tests = a.tests === null ? "" : `, and ${a.tests.passed} of ${a.tests.run} tests passed on main`;
    return `* Switch on \`${a.rule}\`: merge target app PR #${a.prNumber ?? 0} to turn \`${a.eslintRule ?? a.rule}\` on as an error. Main has no open violation, ESLint passes with it on, reverting a merged fix makes ESLint fail${tests}.`;
  });
  const held = all.filter((a) => !a.ready).map((a) => `* \`${a.rule}\` has no violations left on main but is not ready to switch on: ${a.reason ?? "no reason recorded"}`);
  if (ready.length === 0 && held.length === 0) return ["No rule is ready to switch on yet. A rule is asked about only once it has no open violations left on main."];
  return [...ready, ...held];
}

function numbersSection(n: Numbers): string[] {
  const perFix = n.accepted.length === 0 ? "no verified fix" : `${money(n.cost / n.accepted.length)} per verified fix`;
  const unknown = n.unknownCost === 0 ? "" : `, cost unknown for ${plural(n.unknownCost, "batch", "batches")}`;
  return [
    "## Three numbers",
    "",
    `1. Violations removed tonight: **${n.removed}**, pending until the PRs are merged. Each receipt holds the fresh SonarQube analysis that counted them.`,
    `2. Rules promoted or demoted: **${n.promoted}** promoted, **${n.demoted}** demoted.`,
    `3. Cost: **${perFix}**, ${money(n.cost)} in total${unknown}.`,
  ];
}

function trustSection(input: ReportInput): string[] {
  const reviewed = Object.entries(input.ladder.rules).filter(([, e]) => e.reviews.length > 0);
  const states = Object.entries(input.ladder.rules).map(([rule, e]) => `* \`${rule}\` is ${e.state}`);
  const rates = reviewed.map(([rule, e]) => {
    const ok = e.reviews.filter((r) => r.verdict === "accepted").length;
    const reverts = e.reviews.filter((r) => r.verdict === "reverted").length;
    return `* \`${rule}\`: ${ok} of ${e.reviews.length} accepted, ${plural(reverts, "revert")}`;
  });
  const moves = input.moves.map((m) => `* \`${m.rule}\` moved from ${m.from ?? "nothing"} to ${m.to} because ${m.reason}`);
  return [
    "## Trust",
    "",
    ...(rates.length === 0 ? ["Acceptance rates start after your first morning review."] : rates),
    ...(moves.length === 0 ? [] : ["", ...moves]),
    ...(states.length === 0 ? [] : ["", ...states]),
  ];
}

function qualitySection(input: ReportInput): string[] {
  const phases = [...new Set(input.receipts.map((r) => r.vortex.phase))];
  const measured = input.receipts.filter((r) => r.vortex.introduced !== null);
  const unmeasured = phases.every((p) => p === "off")
    ? "Vortex: off. Every fix is checked by a fresh SonarQube analysis, the tests and the quality gate."
    : `Vortex: not measured, Vortex is ${phases.join(" or ")} for this SonarQube organization.`;
  const vortex =
    measured.length === 0
      ? unmeasured
      : `Vortex: introduced ${measured.reduce((s, r) => s + (r.vortex.introduced ?? 0), 0)}, solved by Vortex ${measured.reduce((s, r) => s + (r.vortex.solvedByVortex ?? 0), 0)}.`;
  return ["## Agent quality", "", vortex, "", ...trajectoryLines(input.receipts)];
}

/** Average trajectory score per rule, from the receipts that carry one. */
function trajectoryLines(receipts: readonly Receipt[]): string[] {
  const byRule = new Map<string, number[]>();
  for (const r of receipts) if (r.trajectoryScore !== null) byRule.set(r.rule, [...(byRule.get(r.rule) ?? []), r.trajectoryScore]);
  if (byRule.size === 0) return ["Trajectory scores: none recorded tonight."];
  const lines = [...byRule].map(([rule, scores]) => {
    const mean = Math.round((scores.reduce((a, b) => a + b, 0) / scores.length) * 100) / 100;
    return `* \`${rule}\`: average trajectory score ${mean} over ${plural(scores.length, "run")}`;
  });
  const gated = receipts.some((r) => r.checks.some((c) => c.name === "trajectory" && c.status !== "skipped"));
  return [gated ? "Trajectory scores, used as a gate:" : "Trajectory scores, recorded only until the thresholds are written down:", ...lines];
}

function stepsOf(ledger: readonly OmegaAuditLogEntry[], step: string): OmegaAuditLogEntry[] {
  return ledger.filter((e) => e.authorization.action === "step.completed" && e.authorization.metadata?.step === step);
}

/**
 * The summary of the whole night when it ran in more than one start, after a crash or a hand off:
 * it opened when the first start opened the window, and its batches are those of every start.
 */
export function wholeNight(summary: WindowSummary, ledger: readonly OmegaAuditLogEntry[]): WindowSummary {
  const first = stepsOf(ledger, "window.opened")[0]?.recordedAt;
  const earlier = stepsOf(ledger, "handoff").reduce((sum, e) => sum + (typeof e.authorization.metadata?.steps === "number" ? e.authorization.metadata.steps : 0), 0);
  const openedAt = first !== undefined && first < summary.openedAt ? first : summary.openedAt;
  return { ...summary, openedAt, steps: summary.steps + earlier };
}

function text(value: unknown, fallback: string): string {
  return typeof value === "string" && value !== "" ? value : fallback;
}

/** Every problem of the night in plain words: refusals, limits, crashes, failed steps and what was not measured. */
function wentWrong(input: ReportInput, n: Numbers, limits: readonly string[]): string[] {
  const out = n.refused.map((r) => `Refused ${r.batch} for \`${r.rule}\`: ${r.reason ?? "no reason recorded"}`);
  out.push(...limits.map((l) => `Limit hit. ${l}`));
  let resumes = 0;
  for (const entry of input.ledger) {
    const { action, metadata } = entry.authorization;
    const step = text(metadata?.step, "a step");
    const reason = text(metadata?.reason, "no reason recorded");
    if (action === "run.failed") out.push(`The crew stopped with an error: ${reason}`);
    else if (action === "run.resumed") resumes += 1;
    else if (action === "step.completed" && metadata?.outcome === "failed") out.push(`The ${step} step failed and the night went on without it: ${reason}`);
    else if (action === "step.completed" && step === "sonar check" && metadata?.outcome === "waiting") out.push(`The local SonarQube was down, so the crew waited for it: ${reason}`);
  }
  // A start after a planned hand off goes on by design. Only the others went wrong.
  const unplanned = resumes - stepsOf(input.ledger, "handoff").length;
  if (unplanned > 0) out.push(`The crew was started again ${plural(unplanned, "time")} and went on from its last saved step`);
  // Vortex left off on purpose is not a problem. Vortex asked for and not available is.
  const unmeasured = input.receipts.filter((r) => r.vortex.introduced === null && r.vortex.phase !== "off");
  const phases = [...new Set(unmeasured.map((r) => r.vortex.phase))];
  if (phases.length > 0) out.push(`Vortex counts were not measured for ${plural(unmeasured.length, "batch", "batches")}, because Vortex is ${phases.join(" or ")} for this SonarQube organization`);
  return out;
}

function wentWrongSection(lines: readonly string[]): string[] {
  return [
    "## What went wrong",
    "",
    ...(lines.length === 0 ? ["Nothing went wrong tonight. No refusal, no limit hit, no crash and no failed step."] : lines.map((l) => `* ${l}`)),
  ];
}

export function limitsHit(input: ReportInput, accepted: number): string[] {
  const out: string[] = [];
  for (const entry of input.ledger) {
    const { action, decision, metadata } = entry.authorization;
    if (action === "budget.limit") out.push(`Budget: ${typeof metadata?.reason === "string" ? metadata.reason : "a budget limit was hit"}`);
    else if (decision === "deny") out.push(`Firewall denied ${action}`);
  }
  if (accepted >= input.prCap) out.push(`PR cap of ${input.prCap} reached`);
  return out;
}

function timelineSection(input: ReportInput): string[] {
  const actions = input.ledger.map((e) => e.authorization.action);
  const resumes = actions.filter((a) => a === "run.resumed").length;
  const crashes = actions.filter((a) => a === "run.failed").length;
  const humans = actions.filter((a) => a === "human.input").length;
  const handOffs = stepsOf(input.ledger, "handoff").map((e) => e.recordedAt);
  const ms = Date.parse(input.summary.closedAt) - Date.parse(input.summary.openedAt);
  const attended = humans === 0 ? "unattended" : `with ${plural(humans, "human input")}`;
  const log = fileLink(input.reportRepo, `runs/${input.window.name}/ledger.json`);
  return [
    "## Timeline",
    "",
    `* Started ${input.summary.openedAt}`,
    `* ${plural(crashes, "crash", "crashes")}, ${plural(resumes, "resume")}`,
    ...(handOffs.length === 0 ? [] : [`* Handed over to a fresh start at ${handOffs.join(", ")}, as planned, and went on from the saved state`]),
    ...(stepsOf(input.ledger, "paced").length === 0 ? [] : ["* Batches started at even gaps across the work hours, as the safety file sets"]),
    `* Ended ${input.summary.closedAt}, because ${input.summary.reason}`,
    `* ${duration(ms)} ${attended}, ${plural(input.summary.steps, "batch", "batches")}`,
    `* [Hash chained log](${log}), check it with \`npm run verify-log\``,
  ];
}

function details(summary: string, lines: readonly string[]): string[] {
  return ["<details>", `<summary>${summary}</summary>`, "", ...lines, "", "</details>", ""];
}

export function buildReport(input: ReportInput): Report {
  const n = numbers(input);
  const verdict = verdictLine(input);
  const limits = limitsHit(input, n.accepted.length);
  const markdown = [
    `**${verdict}**`,
    "",
    storyOf(input),
    "",
    ...decideSection(input, n),
    "",
    ...numbersSection(n),
    "",
    ...wentWrongSection(wentWrong(input, n, limits)),
    "",
    ...details("Trust", trustSection(input)),
    ...details("Agent quality", qualitySection(input)),
    ...details("Timeline", timelineSection(input)),
    `<!-- ${REPORT_MARKER} ${input.window.name} -->`,
    "",
  ].join("\n");
  const ms = Date.parse(input.summary.closedAt) - Date.parse(input.summary.openedAt);
  const minutes = n.accepted.reduce((s, r) => s + reviewMinutes(r), 0);
  const crashes = input.ledger.filter((e) => e.authorization.action === "run.failed").length;
  const phone = [
    `Pawl, ${nightLabel(input.window).toLowerCase()}: ${plural(n.accepted.length, "fix", "fixes")} verified, ${n.refused.length} refused`,
    `Ready to switch on: ${readyRules(input).map((a) => a.rule + " (" + (a.eslintRule ?? "no ESLint rule") + ")").join(", ") || "none yet"}`,
    `${plural(n.accepted.length, "probation fix", "probation fixes")} wait for you (about ${plural(minutes, "minute")})`,
    `Cost ${money(n.cost)}, ${duration(ms)} unattended, ${plural(crashes, "crash", "crashes")}`,
    "Report: <issue link>",
  ].join("\n");
  return { title: `Pawl morning report ${input.window.name}: ${plural(n.accepted.length, "fix", "fixes")} verified, ${n.refused.length} refused`, markdown, phone };
}

export async function writeReportFile(nightDir: string, report: Report): Promise<string> {
  await mkdir(nightDir, { recursive: true });
  const path = join(nightDir, REPORT_FILE);
  await writeFile(path, `# ${report.title}\n\n${report.markdown}`);
  return path;
}

interface IssueJson {
  number: number;
  html_url: string;
  body?: string | null;
  pull_request?: unknown;
}

export interface PublishResult {
  readonly status: "created" | "updated";
  readonly number: number;
  readonly url: string;
}

async function findReportIssue(client: GitHubClient, marker: string): Promise<IssueJson | undefined> {
  for (let page = 1; ; page += 1) {
    const issues = await client.request<IssueJson[]>("GET", `/repos/${client.repo}/issues?state=all&per_page=100&page=${page}`);
    const hit = issues.find((i) => i.pull_request === undefined && (i.body ?? "").includes(marker));
    if (hit !== undefined || issues.length < 100) return hit;
  }
}

/** Posts the report as one issue per night. A rerun updates that issue and never opens a second one. */
export async function publishReport(input: {
  client: GitHubClient;
  night: string;
  report: Report;
  firewall?: ToolFirewall;
  recordDecision?: (decision: ReturnType<ToolFirewall["check"]>) => Promise<unknown>;
}): Promise<PublishResult> {
  const { client, report } = input;
  if (input.firewall !== undefined) {
    const decision = input.firewall.check(REPORT_TOOL, { night: input.night });
    await input.recordDecision?.(decision);
    if (decision.decision !== "allow") throw new ToolDeniedError(decision);
  }
  const marker = `<!-- ${REPORT_MARKER} ${input.night} -->`;
  const existing = await findReportIssue(client, marker);
  const body = report.markdown;
  if (existing !== undefined) {
    await client.request("PATCH", `/repos/${client.repo}/issues/${existing.number}`, { title: report.title, body });
    return { status: "updated", number: existing.number, url: existing.html_url };
  }
  const created = await client.request<IssueJson>("POST", `/repos/${client.repo}/issues`, { title: report.title, body });
  return { status: "created", number: created.number, url: created.html_url };
}
