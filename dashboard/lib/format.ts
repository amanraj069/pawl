// Formatting rules from the design file: 24 hour times in IST, USD with two decimals, plain counts.
export const ZONE = "Asia/Kolkata";
export const ZONE_LABEL = "IST";

const time = new Intl.DateTimeFormat("en-GB", { timeZone: ZONE, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const day = new Intl.DateTimeFormat("en-GB", { timeZone: ZONE, day: "numeric", month: "short", year: "numeric" });
const count = new Intl.NumberFormat("en-US");

export function clock(iso: string): string {
  return time.format(new Date(iso));
}

export function date(iso: string): string {
  return day.format(new Date(iso));
}

export function dateTime(iso: string): string {
  return `${date(iso)} ${clock(iso)}`;
}

export function usd(value: number | null): string {
  return value === null ? "unknown" : `$${value.toFixed(2)}`;
}

export function num(value: number): string {
  return count.format(value);
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${num(n)} ${n === 1 ? one : many}`;
}

export function hoursMinutes(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/** Cuts a long id in the middle, keeping both ends readable. */
export function midCut(value: string, keep = 10): string {
  return value.length <= keep * 2 + 1 ? value : `${value.slice(0, keep)}…${value.slice(-keep)}`;
}

export function base(path: string): string {
  return `${process.env.PAGES_BASE_PATH ?? ""}${path}`;
}

/** A morning verdict without the run name in front, since the page label already names the run. */
export function verdictBody(verdict: string): string {
  const body = /^[^:]{1,60}:\s+(.+)$/s.exec(verdict)?.[1] ?? verdict;
  return body.charAt(0).toUpperCase() + body.slice(1);
}

/** A limit as one plain sentence, for the budget stop the log records in a raw form. */
export function limitLine(text: string): string {
  const m = /Budget limit hit for rule (\S+?):\s*Projected run cost \$([\d.]+) would exceed budget \$([\d.]+)/i.exec(text);
  if (m === null) return text.replace(/^Budget:\s*/, "");
  return `${m[1] ?? "A rule"} stopped at its $${Number(m[3]).toFixed(2)} budget. The next batch would have brought it to $${Number(m[2]).toFixed(2)}.`;
}
