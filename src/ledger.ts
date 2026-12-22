import { readdir } from "node:fs/promises";
import { join } from "node:path";
import {
  authorizeOmegaOperation,
  FileOmegaAuditLogStore,
  type JsonObject,
  type OmegaAccessPolicy,
  type OmegaAuditLogChainVerification,
  type OmegaAuditLogEntry,
  type OmegaOperationAuthorization,
} from "@future-agi/omega-core";

export const LEDGER_FILE = "ledger.json";
export const CREW_PRINCIPAL = "pawl-crew";
const LOG_RESOURCE = "pawl.log";

export const LEDGER_EVENTS = [
  "run.started",
  "run.resumed",
  "run.completed",
  "run.failed",
  "step.started",
  "step.completed",
  "budget.limit",
  "refusal",
  "human.input",
] as const;
export type LedgerEvent = (typeof LEDGER_EVENTS)[number];

// Log entries go through the same Omega authorization record as tool calls,
// so the crew and humans each have a role that may write to the log.
const LOG_POLICY: OmegaAccessPolicy = {
  roles: [
    { role: "crew", grants: [{ resource: LOG_RESOURCE, actions: LEDGER_EVENTS.filter((e) => e !== "human.input") }] },
    { role: "human", grants: [{ resource: LOG_RESOURCE, actions: ["human.input"] }] },
  ],
  defaultDecision: "deny",
};

export interface LedgerOptions {
  readonly now?: () => Date;
  /** Applied to every entry before it is hashed, to keep names out of a log that is committed. */
  readonly scrub?: (text: string) => string;
}

/** Hash chained run log on top of Omega's file audit ledger. */
export class Ledger {
  readonly filePath: string;
  private readonly store: FileOmegaAuditLogStore;
  private readonly now: () => Date;
  private readonly scrub: (text: string) => string;

  constructor(filePath: string, options: LedgerOptions = {}) {
    this.filePath = filePath;
    this.store = new FileOmegaAuditLogStore(filePath);
    this.now = options.now ?? (() => new Date());
    this.scrub = options.scrub ?? ((text) => text);
  }

  private clean<T>(value: T): T {
    return JSON.parse(this.scrub(JSON.stringify(value))) as T;
  }

  /** Writes one crew event for a run. */
  async log(event: Exclude<LedgerEvent, "human.input">, runId: string, details: JsonObject = {}): Promise<OmegaAuditLogEntry> {
    return this.write(CREW_PRINCIPAL, "crew", event, { ...details, runId });
  }

  /** Writes a human input event, such as a morning decision. */
  async logHumanInput(who: string, details: JsonObject = {}): Promise<OmegaAuditLogEntry> {
    return this.write(`human:${who}`, "human", "human.input", details);
  }

  /** Writes a firewall decision that was already made by Omega. */
  async recordDecision(authorization: OmegaOperationAuthorization): Promise<OmegaAuditLogEntry> {
    return this.store.record(this.clean(authorization), { recordedAt: this.now().toISOString() });
  }

  /** Entries in chain order, oldest first. */
  async entries(): Promise<OmegaAuditLogEntry[]> {
    // Omega lists newest first. Entry ids carry the zero padded append position.
    const entries = await this.store.list();
    return entries.sort((a, b) => a.entryId.localeCompare(b.entryId));
  }

  async verify(): Promise<OmegaAuditLogChainVerification> {
    return this.store.verifyChain();
  }

  private async write(principalId: string, role: string, event: LedgerEvent, metadata: JsonObject): Promise<OmegaAuditLogEntry> {
    const at = this.now().toISOString();
    const authorization = authorizeOmegaOperation(
      { id: principalId, roles: [role] },
      { action: event, resource: LOG_RESOURCE },
      LOG_POLICY,
      { at, metadata: this.clean(metadata) },
    );
    return this.store.record(authorization, { recordedAt: at });
  }
}

export interface RunStretch {
  readonly runId: string;
  readonly start: string;
  readonly end: string;
  readonly durationMs: number;
  readonly resumes: number;
  readonly finished: "completed" | "failed" | "open";
  readonly humanInputs: number;
  readonly longestUnattendedMs: number;
}

/**
 * The whole ledger, which is one night, across every run in it. A night on GitHub's machines is two runs
 * with a hand off between them, so the night's unattended stretch spans runs when nobody touched the crew.
 */
export interface WholeStretch {
  readonly start: string;
  readonly end: string;
  readonly runs: number;
  readonly longestUnattendedMs: number;
  /** The longest time between one run's last entry and the next run's first, when no machine ran the crew. */
  readonly longestPauseMs: number;
}

export interface LedgerSummary {
  readonly chain: OmegaAuditLogChainVerification;
  readonly entries: number;
  readonly humanInputs: number;
  readonly runs: readonly RunStretch[];
  readonly whole: WholeStretch | null;
}

function runIdOf(entry: OmegaAuditLogEntry): string | undefined {
  const value = entry.authorization.metadata?.["runId"];
  return typeof value === "string" ? value : undefined;
}

function longestGap(points: readonly number[]): number {
  let longest = 0;
  for (let i = 1; i < points.length; i += 1) {
    longest = Math.max(longest, (points[i] ?? 0) - (points[i - 1] ?? 0));
  }
  return longest;
}

/** Builds the unattended stretch for every run in a ledger. */
export function summarizeLedger(entries: readonly OmegaAuditLogEntry[], chain: OmegaAuditLogChainVerification): LedgerSummary {
  const humanTimes = entries
    .filter((e) => e.authorization.action === "human.input")
    .map((e) => Date.parse(e.recordedAt));

  const byRun = new Map<string, OmegaAuditLogEntry[]>();
  for (const entry of entries) {
    const runId = runIdOf(entry);
    if (runId === undefined) continue;
    const list = byRun.get(runId) ?? [];
    list.push(entry);
    byRun.set(runId, list);
  }

  const runs: RunStretch[] = [];
  for (const [runId, list] of byRun) {
    const first = list[0];
    const last = list.at(-1);
    if (first === undefined || last === undefined) continue;
    const start = Date.parse(first.recordedAt);
    const end = Date.parse(last.recordedAt);
    const inside = humanTimes.filter((t) => t >= start && t <= end).sort((a, b) => a - b);
    const actions = list.map((e) => e.authorization.action);
    let finished: RunStretch["finished"] = "open";
    if (actions.includes("run.completed")) finished = "completed";
    else if (actions.includes("run.failed")) finished = "failed";
    runs.push({
      runId,
      start: first.recordedAt,
      end: last.recordedAt,
      durationMs: end - start,
      resumes: actions.filter((a) => a === "run.resumed").length,
      finished,
      humanInputs: inside.length,
      longestUnattendedMs: longestGap([start, ...inside, end]),
    });
  }

  return { chain, entries: entries.length, humanInputs: humanTimes.length, runs, whole: wholeStretch(entries, humanTimes, runs) };
}

function wholeStretch(entries: readonly OmegaAuditLogEntry[], humanTimes: readonly number[], runs: readonly RunStretch[]): WholeStretch | null {
  const first = entries[0];
  const last = entries.at(-1);
  if (first === undefined || last === undefined) return null;
  const start = Date.parse(first.recordedAt);
  const end = Date.parse(last.recordedAt);
  const ordered = [...runs].sort((a, b) => a.start.localeCompare(b.start));
  let longestPauseMs = 0;
  for (let i = 1; i < ordered.length; i += 1) {
    const before = ordered[i - 1];
    const after = ordered[i];
    if (before !== undefined && after !== undefined) longestPauseMs = Math.max(longestPauseMs, Date.parse(after.start) - Date.parse(before.end));
  }
  return {
    start: first.recordedAt,
    end: last.recordedAt,
    runs: runs.length,
    longestUnattendedMs: longestGap([start, ...[...humanTimes].sort((a, b) => a - b), end]),
    longestPauseMs,
  };
}

export function formatDuration(ms: number): string {
  const totalMinutes = Math.floor(ms / 60_000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  const seconds = Math.floor((ms % 60_000) / 1000);
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m ${seconds}s`;
  return `${seconds}s`;
}

/** Plain text report used by scripts/verify-log.ts. */
export function formatSummary(source: string, summary: LedgerSummary): string {
  const lines = [`Ledger ${source}`];
  if (summary.chain.ok) {
    lines.push(`  Chain verified, ${summary.chain.length} entries`);
  } else {
    const brk = summary.chain.firstBreak;
    lines.push(`  Chain broken at entry ${brk.index} (${brk.entryId}): ${brk.reason}`);
  }
  lines.push(`  Human input events: ${summary.humanInputs}`);
  if (summary.runs.length === 0) lines.push("  No runs recorded yet");
  const whole = summary.whole;
  if (whole !== null && summary.runs.length > 1) {
    lines.push(
      `  Whole night: ${whole.start} to ${whole.end}, ${whole.runs} runs, ${summary.humanInputs} human input events, ` +
        `longest unattended stretch ${formatDuration(whole.longestUnattendedMs)}, ` +
        `no machine ran the crew for at most ${formatDuration(whole.longestPauseMs)} between runs`,
    );
  }
  for (const run of summary.runs) {
    lines.push(
      `  Run ${run.runId}: ${run.start} to ${run.end}, ${formatDuration(run.durationMs)}, ${run.finished}, ` +
        `${run.resumes} resumes, ${run.humanInputs} human input events, ` +
        `longest unattended stretch ${formatDuration(run.longestUnattendedMs)}`,
    );
  }
  return lines.join("\n");
}

/** Reads and summarizes one ledger file. */
export async function verifyLedgerFile(filePath: string): Promise<LedgerSummary> {
  const ledger = new Ledger(filePath);
  const [entries, chain] = await Promise.all([ledger.entries(), ledger.verify()]);
  return summarizeLedger(entries, chain);
}

/** Finds runs/<night>/ledger.json files, sorted by night. */
export async function findLedgers(runsDir: string): Promise<string[]> {
  let dirents;
  try {
    dirents = await readdir(runsDir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const found: string[] = [];
  for (const dirent of dirents.filter((d) => d.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))) {
    const files = await readdir(join(runsDir, dirent.name));
    if (files.includes(LEDGER_FILE)) found.push(join(runsDir, dirent.name, LEDGER_FILE));
  }
  return found;
}
