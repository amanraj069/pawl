// The handover: what the night did, what went wrong and the one thing that needs you, in a few plain lines.
// The morning report, the phone message, the voice note and the dashboard all tell the night through it,
// so they never disagree. Every number comes from the receipts and the run log. Nothing is written by a model.
import type { OmegaAuditLogEntry } from "@future-agi/omega-core";
import { plural } from "./planner.ts";
import type { HandoverView, NightView, Problem } from "./siteTypes.ts";

export type { HandoverView, Problem } from "./siteTypes.ts";

export interface Refused {
  readonly batch: string;
  readonly rule: string;
  readonly reason: string | null;
}

export interface HandoverFacts {
  /** The night folder, such as 2026-12-23 or 2026-12-22-trial-day. */
  readonly name: string;
  /** Night 2026-12-23, or Day run 2026-12-22 day. */
  readonly label: string;
  readonly trial: boolean;
  readonly fixes: number;
  readonly removed: number;
  readonly rules: number;
  readonly refusals: readonly Refused[];
  readonly costUsd: number;
  readonly unattendedMs: number;
  readonly crashes: number;
  /** Proved fixes you have already merged or closed. Zero on the morning the report is written. */
  readonly decided: number;
  /** About how long the fixes still waiting take to review. */
  readonly reviewMinutes: number;
  /** Rules proved ready, with the activation PR that switches each on. */
  readonly ready: readonly { readonly rule: string; readonly prNumber: number }[];
  /** Rules clear on main that could not be proved ready, with why. */
  readonly held: readonly { readonly rule: string; readonly reason: string | null }[];
  readonly promoted: readonly string[];
  readonly demoted: readonly string[];
  readonly limits: readonly string[];
  /** Failed steps, crashes and waits from the run log, in the order they happened. */
  readonly stepProblems: readonly string[];
}

/** Night 2026-12-23, or Day run 2026-12-22 day for the night folder 2026-12-22-trial-day. */
export function labelOf(name: string, trial: boolean): string {
  if (!trial) return `Night ${name}`;
  const [, day = name, label] = /^(.*?)-trial(?:-([a-z0-9]+))?$/.exec(name) ?? [];
  return label === undefined ? `Day run ${day}` : `Day run ${day} ${label}`;
}

/** S3358 for typescript:S3358. */
export function shortRule(rule: string): string {
  return rule.slice(rule.lastIndexOf(":") + 1);
}

/** The first line of a reason, without the tool output that may follow it, and never longer than a phone line. */
export function firstLine(reason: string): string {
  const line = (reason.split("\n")[0] ?? "").trim();
  if (line.length <= 200) return line;
  const cut = line.slice(0, 200);
  return `${cut.slice(0, cut.lastIndexOf(" ") > 120 ? cut.lastIndexOf(" ") : 200)} ...`;
}

/** 6h 15m, or 45m. */
export function shortDuration(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  const h = Math.floor(minutes / 60);
  return h === 0 ? `${minutes % 60}m` : `${h}h ${minutes % 60}m`;
}

const money = (usd: number): string => `$${usd.toFixed(2)}`;

function text(value: unknown, fallback: string): string {
  return typeof value === "string" && value !== "" ? value : fallback;
}

/** Failed steps, crashes, unplanned restarts and SonarQube waits, read from the run log. */
export function stepProblemsIn(entries: readonly OmegaAuditLogEntry[]): string[] {
  const out: string[] = [];
  let resumes = 0;
  let handOffs = 0;
  for (const entry of entries) {
    const { action, metadata } = entry.authorization;
    const step = text(metadata?.step, "a step");
    const reason = firstLine(text(metadata?.reason, "no reason recorded"));
    if (action === "run.failed") out.push(`The crew stopped with an error: ${reason}`);
    else if (action === "run.resumed") resumes += 1;
    else if (action === "step.completed" && step === "handoff") handOffs += 1;
    else if (action === "step.completed" && metadata?.outcome === "failed") out.push(`The ${step} step failed and the night went on without it: ${reason}`);
    else if (action === "step.completed" && step === "sonar check" && metadata?.outcome === "waiting") out.push(`The local SonarQube was down, so the crew waited for it: ${reason}`);
  }
  // A start after a planned hand off goes on by design. Only the others went wrong.
  const unplanned = resumes - handOffs;
  if (unplanned > 0) out.push(`The crew was started again ${plural(unplanned, "time")} and went on from its last saved step`);
  return out;
}

function counted(lines: readonly string[]): Problem[] {
  const counts = new Map<string, number>();
  for (const line of lines) counts.set(line, (counts.get(line) ?? 0) + 1);
  return [...counts].map(([line, count]) => ({ text: count === 1 ? line : `${line}, ${count} times`, count }));
}

function refusalLines(refusals: readonly Refused[]): Problem[] {
  const byReason = new Map<string, Refused[]>();
  for (const r of refusals) {
    const reason = firstLine(r.reason ?? "no reason recorded");
    byReason.set(reason, [...(byReason.get(reason) ?? []), r]);
  }
  return [...byReason]
    .sort((a, b) => b[1].length - a[1].length)
    .map(([reason, group]) => {
      const [only] = group;
      if (group.length === 1 && only !== undefined) return { text: `${only.batch} refused: ${reason}`, count: 1 };
      const names = group.slice(0, 3).map((g) => g.batch).join(", ");
      const more = group.length > 3 ? ` and ${group.length - 3} more` : "";
      return { text: `${group.length} batches refused: ${reason} (${names}${more})`, count: group.length };
    });
}

/** A limit in plain words, such as "Limit hit. S6848 stopped at its $2.00 budget, the next batch would have brought it to $2.09". */
export function limitText(limit: string): string {
  const budget = /Budget limit hit for rule (\S+?):\s*Projected run cost \$([\d.]+) would exceed budget \$([\d.]+)/i.exec(limit);
  if (budget !== null) {
    const [, rule = "a rule", projected = "0", cap = "0"] = budget;
    return `Limit hit. ${shortRule(rule)} stopped at its ${money(Number(cap))} budget, the next batch would have brought it to ${money(Number(projected))}`;
  }
  return `Limit hit. ${firstLine(limit.replace(/^Budget:\s*/, ""))}`;
}

/** Everything that went wrong, biggest first: refusals grouped by reason, then failed steps, limits and held rules. */
export function problemsOf(facts: HandoverFacts): Problem[] {
  return [
    ...refusalLines(facts.refusals),
    ...counted(facts.stepProblems),
    ...counted(facts.limits.map(limitText)),
    ...facts.held.map((h) => ({ text: `${shortRule(h.rule)} is clear on main but not ready to switch on: ${firstLine(h.reason ?? "no reason recorded")}`, count: 1 })),
  ];
}

/** What the night got done, in one line. */
export function doneLine(facts: HandoverFacts): string {
  if (facts.fixes === 0) return "No fix proved.";
  const cleared = `${plural(facts.fixes, "fix", "fixes")} proved, clearing ${plural(facts.removed, "violation")} of ${plural(facts.rules, "rule")}`;
  return facts.decided < facts.fixes ? `${cleared}, pending your merge.` : `${cleared}. You have decided on every one.`;
}

/** The one thing to do first this morning. */
export function firstThing(facts: HandoverFacts): string {
  const [ready] = facts.ready;
  const waiting = facts.fixes - facts.decided;
  const review = `review ${plural(waiting, "fix", "fixes")}, about ${plural(facts.reviewMinutes, "minute")}`;
  if (ready !== undefined) {
    const then = waiting > 0 ? ` Then ${review}.` : "";
    return `Merge target app PR #${ready.prNumber} to switch ${shortRule(ready.rule)} on for good.${then}`;
  }
  if (waiting > 0) return `${review.charAt(0).toUpperCase()}${review.slice(1)}. Merge the ones you accept and close the rest.`;
  if (facts.fixes > 0) return `Nothing from this run. You have decided on all ${plural(facts.fixes, "fix", "fixes")}.`;
  if (problemsOf(facts).length > 0) return "Nothing to review. Read what went wrong.";
  return "Nothing needs you this morning.";
}

/** The name of a run in a message: Night 2026-12-23, or Day run 2026-12-23 for a run in the daytime. */
export function runName(facts: Pick<HandoverFacts, "label" | "trial">): string {
  if (!facts.trial) return facts.label;
  const day = /\d{4}-\d{2}-\d{2}/.exec(facts.label)?.[0];
  return day === undefined ? "Day run" : `Day run ${day}`;
}

function escapeHtml(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

/**
 * The phone message: one short section per thing you need to know, with a blank line between sections.
 * With html, headings are bold for Telegram's HTML captions, and the text is escaped.
 * With a null link the Report section is left out, for a message whose buttons carry the link.
 */
export function phoneText(facts: HandoverFacts, link: string | null = "<issue link>", html = false): string {
  const text = html ? escapeHtml : (t: string) => t;
  const heading = (t: string): string => (html ? `<b>${t}</b>` : t);
  const problems = problemsOf(facts);
  const shown = problems.slice(0, 3).map((p) => `• ${text(shortProblem(p.text))}`);
  if (problems.length > 3) shown.push(`• And ${String(problems.length - 3)} more in the report`);
  const moves = [...facts.promoted.map((r) => `${shortRule(r)} promoted`), ...facts.demoted.map((r) => `${shortRule(r)} demoted`)];
  const sections: (readonly string[])[] = [
    [heading(text(`Pawl handover, ${runName(facts)}`))],
    [heading("Done"), text(doneLine(facts))],
    [heading("Needs you"), text(firstThing(facts))],
    [heading("Went wrong"), ...(shown.length === 0 ? ["Nothing"] : shown)],
    ...(moves.length === 0 ? [] : [[heading("Ladder"), moves.join(", ")]]),
    ...(link === null ? [] : [[heading("Report"), text(link)]]),
  ];
  return sections.map((lines) => lines.join("\n")).join("\n\n");
}

/** A problem cut to fit a phone: long ids such as lease ids are dropped, and the line is capped. */
function shortProblem(problem: string): string {
  const plain = problem.split(/\s+/).filter((word) => !/^[a-z]+-[0-9a-f]{8}-[0-9a-f-]{20,}$/.test(word)).join(" ");
  return plain.length <= 180 ? plain : `${plain.slice(0, 177).trimEnd()}...`;
}

/** The title of the audio note. Telegram sizes the message to it, so it says the night in one line. */
export function audioTitle(facts: HandoverFacts): string {
  const [ready] = facts.ready;
  const parts = [`${plural(facts.fixes, "fix", "fixes")} proved`, `${facts.refusals.length} refused`];
  if (ready !== undefined) parts.push(`${shortRule(ready.rule)} ready to switch on`);
  return `Handover, ${runName(facts)}: ${parts.join(", ")}`;
}

// The voice note

/** S 3 3 5 8, so a speech engine reads a rule key digit by digit. */
function spokenRule(rule: string): string {
  return shortRule(rule).split("").join(" ");
}

function spokenList(items: readonly string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items.at(-1) ?? ""}`;
}

function spokenMoney(usd: number): string {
  const cents = Math.round(usd * 100);
  const dollars = Math.floor(cents / 100);
  if (dollars === 0) return plural(cents, "cent");
  return cents % 100 === 0 ? plural(dollars, "dollar") : `${plural(dollars, "dollar")} and ${plural(cents % 100, "cent")}`;
}

/** A refusal reason as a person would say it, without the command lines and error codes. */
export function spokenReason(reason: string): string {
  const r = reason.toLowerCase();
  if (r.includes("trajectory")) return "the work scored below the quality bar set before the night";
  if (r.includes("without changing any file") || r.includes("no change")) return "Tirion found nothing it could safely change";
  if (r.includes("time limit") || /within \d+ minutes/.test(r)) return "time ran out";
  if (r.includes("permission")) return "Tirion asked for a permission nobody can give at night";
  if (r.includes("incomplete")) return "Tirion stopped before it could finish the job";
  if (r.includes("tsc") || r.includes("type check") || r.includes("typecheck")) return "the type check kept failing";
  if (r.includes("outside") || r.includes("scope")) return "the fix reached outside its own files";
  if (r.includes("budget")) return "the budget ran out";
  if (r.includes("test")) return "tests failed";
  if (r.includes("sonar") || r.includes("violation")) return "SonarQube did not confirm the fix";
  if (r.includes("provider") || r.includes("unreachable")) return "the model could not be reached";
  return "a check did not pass";
}

/**
 * What the crew says in its voice note, about half a minute read aloud. Only what you need to act on:
 * what was proved, the rule ready to switch on, what was turned down and why, and the cost.
 * Plain words only, no links and no code, since nobody can click a voice note.
 */
export function voiceScript(facts: HandoverFacts): string {
  const when = facts.trial ? "today's run" : "last night";
  const lines = [`Good morning, this is Pawl with the handover from ${when}.`];
  lines.push(
    facts.fixes === 0
      ? "I could not prove a single fix, so I opened no pull requests."
      : `I proved ${plural(facts.fixes, "fix", "fixes")} that clear ${plural(facts.removed, "violation")} across ${plural(facts.rules, "rule")}. Each one passed the build, the tests and a fresh SonarQube scan before I opened its pull request.`,
  );
  const [ready] = facts.ready;
  if (ready !== undefined) {
    lines.push(`The big one: rule ${spokenRule(ready.rule)} has no violations left on main. Merge pull request ${ready.prNumber} and it is enforced for good.`);
  }
  const [top] = refusalLines(facts.refusals);
  if (facts.refusals.length > 0 && top !== undefined) {
    const reason = spokenReason(top.text);
    const mostly = top.count === facts.refusals.length ? "because" : "mostly because";
    lines.push(`I turned down ${plural(facts.refusals.length, "batch", "batches")} I could not prove, ${mostly} ${reason}.`);
  }
  if (facts.promoted.length > 0) lines.push(`Rule ${spokenList(facts.promoted.map(spokenRule))} earned its promotion.`);
  if (facts.demoted.length > 0) lines.push(`Rule ${spokenList(facts.demoted.map(spokenRule))} drops back to demoted, because one of its fixes failed a check.`);
  const waiting = facts.fixes - facts.decided;
  if (waiting > 0) lines.push(`Your review takes about ${plural(facts.reviewMinutes, "minute")}.`);
  const steps = problemsOf(facts).length - refusalLines(facts.refusals).length;
  const others = steps === 1 ? "One other thing" : `${String(steps)} other things`;
  if (steps > 0) lines.push(`${others} went wrong, and the report lists each one.`);
  if (facts.fixes > 0) lines.push(`That is ${spokenMoney(facts.costUsd / facts.fixes)} a fix.`);
  lines.push("Every receipt is in the report.");
  return lines.join(" ");
}

/** The handover facts of a night on the dashboard, read back from its receipts, log and ladder. */
export function factsFromNight(
  night: Omit<NightView, "handover">,
  decided: ReadonlySet<string> = new Set(),
  /** Rules an earlier night proved ready whose activation PR still waits for a merge. */
  stillWaiting: readonly { readonly rule: string; readonly prNumber: number }[] = [],
): HandoverFacts {
  const ready = night.activations.flatMap((a) => (a.ready && a.prNumber !== null ? [{ rule: a.rule, prNumber: a.prNumber }] : []));
  const waiting = night.batches.filter((b) => b.verdict === "accepted" && !decided.has(b.batch));
  return {
    name: night.name,
    label: labelOf(night.name, night.trial),
    trial: night.trial,
    fixes: night.numbers.accepted,
    removed: night.numbers.removed,
    rules: night.numbers.rules,
    refusals: night.batches.filter((b) => b.verdict === "refused").map((b) => ({ batch: b.batch, rule: b.rule, reason: b.reason })),
    costUsd: night.numbers.costUsd,
    unattendedMs: night.unattendedMs,
    crashes: night.crashes.length,
    decided: night.numbers.accepted - waiting.length,
    reviewMinutes: waiting.reduce((sum, b) => sum + (b.reviewMinutes ?? 0), 0),
    ready: [...ready, ...stillWaiting.filter((w) => !ready.some((r) => r.rule === w.rule))],
    held: night.activations.filter((a) => !a.ready).map((a) => ({ rule: a.rule, reason: a.reason })),
    promoted: night.moves.filter((m) => m.to === "promoted").map((m) => m.rule),
    demoted: night.moves.filter((m) => m.to === "demoted").map((m) => m.rule),
    limits: night.limits,
    stepProblems: night.stepProblems,
  };
}

/** The handover as the dashboard shows it, with the phone message and the voice script beside it. */
export function handoverView(facts: HandoverFacts, reportUrl: string, humanInputs: number): HandoverView {
  const moves = [...facts.promoted.map((rule) => ({ rule, to: "promoted" as const })), ...facts.demoted.map((rule) => ({ rule, to: "demoted" as const }))];
  return {
    greeting: facts.trial ? "Here is what the crew did in this day run." : "Good morning. Here is what the crew did while you slept.",
    done: doneLine(facts),
    needsYou: firstThing(facts),
    problems: problemsOf(facts),
    ladder: moves,
    shift: `${shortDuration(facts.unattendedMs)} unattended, ${plural(humanInputs, "human input")}, ${plural(facts.crashes, "crash", "crashes")}, ${money(facts.costUsd)} in model cost`,
    phone: phoneText(facts, reportUrl),
    voice: voiceScript(facts),
  };
}
