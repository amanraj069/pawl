import { GitHubError, type GitHubClient } from "./prs.ts";
import { ensureRule, parseLadder, recordReview, type Ladder, type Move, type Review } from "./ladder.ts";
import { FIX_MARKER, REPORT_MARKER } from "./reporter.ts";
import { inNightWindow } from "./scheduler.ts";

/** One fix line from a morning report: a checkbox, its PR, its receipt and its idempotency key. */
export interface FixLine {
  readonly ticked: boolean;
  readonly batch: string;
  readonly rule: string;
  readonly prNumber: number;
  /** The receipt's path in the Pawl repo, such as runs/2026-12-20/receipts/S3358-04.json. */
  readonly receipt: string;
  readonly fix: string;
}

const FIX_LINE = new RegExp(String.raw`^\s*[*-] \[([ xX])\] Accept (\S+) for \x60([^\x60]+)\x60: target app PR #(\d+)\b.*\[receipt\]\(([^)]+)\).*<!-- ${FIX_MARKER} (\S+) -->`);

function receiptPath(link: string): string {
  const at = link.indexOf("/blob/");
  if (at === -1) return link;
  // Drop the ref after /blob/ and keep the path inside the repo.
  return link.slice(at + "/blob/".length).split("/").slice(1).join("/");
}

export function parseFixLines(body: string): FixLine[] {
  const lines: FixLine[] = [];
  for (const line of body.split("\n")) {
    const m = FIX_LINE.exec(line);
    if (m === null) continue;
    const [, box, batch, rule, pr, link, fix] = m as unknown as [string, string, string, string, string, string, string];
    lines.push({ ticked: box !== " ", batch, rule, prNumber: Number(pr), receipt: receiptPath(link), fix });
  }
  return lines;
}

/** The state of a target app PR, as GitHub gives it. */
export interface PrState {
  readonly state: "open" | "closed";
  readonly mergedAt: string | null;
  readonly closedAt: string | null;
}

/**
 * Your decision on one fix. A merge accepts it and closing without a merge rejects it.
 * A ticked box accepts a fix whose PR is still open. An empty box decides nothing.
 */
export function decisionFor(line: FixLine, pr: PrState | null, now: Date): Review | null {
  const base = { fix: line.fix, batch: line.batch, receipt: line.receipt, prNumber: line.prNumber };
  if (pr?.mergedAt != null) return { ...base, verdict: "accepted", source: "merge", decidedAt: pr.mergedAt };
  if (pr?.state === "closed") return { ...base, verdict: "rejected", source: "close", decidedAt: pr.closedAt ?? now.toISOString() };
  if (line.ticked) return { ...base, verdict: "accepted", source: "checkbox", decidedAt: now.toISOString() };
  return null;
}

export interface Decision {
  readonly rule: string;
  readonly review: Review;
}

interface IssueJson {
  readonly body?: string | null;
  readonly pull_request?: unknown;
}

interface PullJson {
  readonly state: "open" | "closed";
  readonly merged_at?: string | null;
  readonly closed_at?: string | null;
}

/** Every morning report issue on the Pawl repo, newest first. */
async function reportBodies(reports: GitHubClient): Promise<string[]> {
  const bodies: string[] = [];
  for (let page = 1; ; page += 1) {
    const issues = await reports.request<IssueJson[]>("GET", `/repos/${reports.repo}/issues?state=all&per_page=100&page=${page}`);
    for (const i of issues) if (i.pull_request === undefined && (i.body ?? "").includes(`<!-- ${REPORT_MARKER} `)) bodies.push(i.body ?? "");
    if (issues.length < 100) return bodies;
  }
}

async function prState(target: GitHubClient, n: number): Promise<PrState | null> {
  try {
    const p = await target.request<PullJson>("GET", `/repos/${target.repo}/pulls/${n}`);
    return { state: p.state, mergedAt: p.merged_at ?? null, closedAt: p.closed_at ?? null };
  } catch (error) {
    if (error instanceof GitHubError && error.status === 404) return null;
    throw error;
  }
}

/** Reads every report's fix lines and the state of each PR, and returns the decisions they hold. */
export async function collectDecisions(input: { reports: GitHubClient; target: GitHubClient; now: Date }): Promise<Decision[]> {
  const seen = new Set<string>();
  const decisions: Decision[] = [];
  for (const body of await reportBodies(input.reports)) {
    for (const line of parseFixLines(body)) {
      if (seen.has(line.fix)) continue;
      seen.add(line.fix);
      const review = decisionFor(line, await prState(input.target, line.prNumber), input.now);
      if (review !== null) decisions.push({ rule: line.rule, review });
    }
  }
  return decisions;
}

export interface Applied {
  readonly ladder: Ladder;
  /** One line per decision that was new to the ladder. */
  readonly recorded: readonly string[];
}

/** Records decisions in the ladder. Ones already there are skipped, so a rerun changes nothing. */
export function applyDecisions(ladder: Ladder, decisions: readonly Decision[], now: Date): Applied {
  let next = ladder;
  const recorded: string[] = [];
  for (const d of decisions) {
    const before = next.rules[d.rule]?.reviews.length ?? 0;
    next = recordReview(next, d.rule, d.review, now);
    if ((next.rules[d.rule]?.reviews.length ?? 0) > before) recorded.push(`${d.review.batch} for ${d.rule}: ${d.review.verdict} by ${d.review.source}`);
  }
  return { ladder: next, recorded };
}

function reviewKey(r: Review): string {
  return `${r.fix}|${r.verdict}`;
}

function moveKey(m: Move): string {
  return `${m.rule}|${m.at}|${m.from ?? ""}|${m.to}`;
}

/**
 * Joins the crew's local ladder with the one on main, which holds your recorded decisions.
 * Main's rules, reviews and moves keep their order and the crew's new ones follow, without repeats,
 * so a logs PR shows only what the crew added. Each rule's state follows its latest move.
 */
export function mergeLadders(local: Ladder, remote: Ladder): Ladder {
  const moves = [...new Map([...remote.moves, ...local.moves].map((m) => [moveKey(m), m])).values()].sort((a, b) => a.at.localeCompare(b.at));
  const rules: Ladder["rules"] = {};
  for (const rule of new Set([...Object.keys(remote.rules), ...Object.keys(local.rules)])) {
    const reviews = [...(remote.rules[rule]?.reviews ?? []), ...(local.rules[rule]?.reviews ?? [])];
    const unique = [...new Map(reviews.map((r) => [reviewKey(r), r])).values()];
    const last = moves.filter((m) => m.rule === rule).at(-1);
    const state = last?.to ?? local.rules[rule]?.state ?? remote.rules[rule]?.state ?? "probation";
    rules[rule] = { state, reviews: unique };
  }
  return parseLadder({ version: 1, rules, moves });
}

/** Reads ladder.json from the Pawl repo's main branch, or null when main has none yet. */
export async function fetchMainLadder(client: GitHubClient, ref = "main"): Promise<Ladder | null> {
  try {
    const file = await client.request<{ content: string }>("GET", `/repos/${client.repo}/contents/ladder.json?ref=${ref}`);
    return parseLadder(JSON.parse(Buffer.from(file.content, "base64").toString("utf8")));
  } catch (error) {
    if (error instanceof GitHubError && error.status === 404) return null;
    throw error;
  }
}

export interface RecordResult {
  readonly status: "night" | "recorded";
  readonly ladder: Ladder;
  readonly recorded: readonly string[];
}

/** Turns ticked boxes and merged or closed PRs into reviews. Waits while the night window is open. */
export async function recordDecisions(input: { ladder: Ladder; reports: GitHubClient; target: GitHubClient; now: Date }): Promise<RecordResult> {
  if (inNightWindow(input.now)) return { status: "night", ladder: input.ladder, recorded: [] };
  const decisions = await collectDecisions(input);
  const rules = [...new Set(decisions.map((d) => d.rule))];
  const withRules = rules.reduce((l, rule) => ensureRule(l, rule, input.now), input.ladder);
  const applied = applyDecisions(withRules, decisions, input.now);
  return { status: "recorded", ...applied };
}
