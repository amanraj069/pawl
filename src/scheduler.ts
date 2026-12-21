// Quiet hours run from 23:00 to 07:00 IST. Inside them nothing asks a human for anything and SonarQube
// is never written. The crew works for its work hours, which lie inside the quiet hours, then reports at 07:00.
export const NIGHT_START_MINUTE = 23 * 60;
export const NIGHT_END_MINUTE = 7 * 60;
/** IST is UTC+05:30 all year. */
export const IST_OFFSET_MINUTES = 330;
const MINUTE_MS = 60_000;
const DAY_MINUTES = 24 * 60;
const QUIET_MINUTES = DAY_MINUTES - NIGHT_START_MINUTE + NIGHT_END_MINUTE;
/** The longest single sleep, so a laptop that slept and woke checks the clock again soon. */
export const MAX_SLEEP_MS = 60_000;

export interface NightWindow {
  readonly start: Date;
  readonly end: Date;
  /** The IST date of the morning the window ends, used as the night folder name. */
  readonly name: string;
  readonly trial: boolean;
}

function istMinuteOfDay(date: Date): number {
  const minutes = Math.floor(date.getTime() / MINUTE_MS) + IST_OFFSET_MINUTES;
  return ((minutes % DAY_MINUTES) + DAY_MINUTES) % DAY_MINUTES;
}

/** The IST calendar date of a moment, as YYYY-MM-DD. */
export function istDate(date: Date): string {
  return new Date(date.getTime() + IST_OFFSET_MINUTES * MINUTE_MS).toISOString().slice(0, 10);
}

export function inNightWindow(date: Date): boolean {
  const minute = istMinuteOfDay(date);
  return minute >= NIGHT_START_MINUTE || minute < NIGHT_END_MINUTE;
}

/** Minutes since the quiet hours began, from 0 at 23:00. */
function quietOffset(minuteOfDay: number): number {
  return (minuteOfDay - NIGHT_START_MINUTE + DAY_MINUTES) % DAY_MINUTES;
}

/** The hours the crew works, as minutes after 23:00 IST. */
export interface WorkHours {
  readonly from: number;
  readonly until: number;
}

/** All of the quiet hours, 23:00 to 07:00. */
export const ALL_NIGHT: WorkHours = { from: 0, until: QUIET_MINUTES };

function clockMinute(name: string, value: string): number {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
  if (match === null) throw new Error(`${name} must look like HH:MM in IST, got "${value}"`);
  return Number(match[1]) * 60 + Number(match[2]);
}

/**
 * Work hours from NIGHT_START and NIGHT_END, 23:00 to 07:00 when unset.
 * They must lie inside the quiet hours, so the crew never works while it may ask a human for input.
 */
export function workHoursFromEnv(env: Readonly<Record<string, string | undefined>>): WorkHours {
  const start = env["NIGHT_START"]?.trim() ?? "";
  const end = env["NIGHT_END"]?.trim() ?? "";
  const from = start === "" ? ALL_NIGHT.from : quietOffset(clockMinute("NIGHT_START", start));
  // 07:00 is the end of the quiet hours, not the start of the next ones.
  const until = end === "" ? ALL_NIGHT.until : quietOffset(clockMinute("NIGHT_END", end)) || DAY_MINUTES;
  if (from >= QUIET_MINUTES || until > QUIET_MINUTES || until <= from) {
    throw new Error(`NIGHT_START and NIGHT_END must fall between 23:00 and 07:00 IST, start first, got ${start || "23:00"} to ${end || "07:00"}`);
  }
  return { from, until };
}

/** The window the clock is in now, or the next one once tonight's work hours are over. */
export function nightWindowFor(now: Date, hours: WorkHours = ALL_NIGHT): NightWindow {
  const offset = quietOffset(istMinuteOfDay(now));
  const startOfMinute = Math.floor(now.getTime() / MINUTE_MS) * MINUTE_MS;
  // Before tonight's work ends, the quiet hours began at the last 23:00. Otherwise they begin at the next one.
  const quietStart = offset < hours.until ? startOfMinute - offset * MINUTE_MS : startOfMinute + (DAY_MINUTES - offset) * MINUTE_MS;
  const start = new Date(quietStart + hours.from * MINUTE_MS);
  const end = new Date(quietStart + hours.until * MINUTE_MS);
  return { start, end, name: istDate(end), trial: false };
}

/** The 07:00 IST that ends the quiet hours a moment falls in, or the moment itself in the daytime. */
export function quietHoursEnd(date: Date): Date {
  const offset = quietOffset(istMinuteOfDay(date));
  if (offset >= QUIET_MINUTES) return date;
  const startOfMinute = Math.floor(date.getTime() / MINUTE_MS) * MINUTE_MS;
  return new Date(startOfMinute + (QUIET_MINUTES - offset) * MINUTE_MS);
}

/**
 * A supervised trial window that starts now and lasts the given minutes.
 * A label gives a second trial on the same day its own folder. The same label resumes the same trial.
 */
export function trialWindow(now: Date, minutes: number, label?: string): NightWindow {
  if (!Number.isInteger(minutes) || minutes <= 0) throw new Error(`A trial needs a whole number of minutes, got ${minutes}`);
  if (label !== undefined && !/^[a-z0-9]{1,12}$/.test(label)) throw new Error(`A trial label is 1 to 12 lowercase letters or digits, got "${label}"`);
  const name = label === undefined ? `${istDate(now)}-trial` : `${istDate(now)}-trial-${label}`;
  return { start: now, end: new Date(now.getTime() + minutes * MINUTE_MS), name, trial: true };
}

export type StepResult = { readonly more: true } | { readonly more: false; readonly reason: string };

export interface WindowHooks {
  readonly window: NightWindow;
  readonly now?: () => Date;
  readonly sleep?: (ms: number) => Promise<void>;
  /** Runs once before the window opens, while changes between nights are still allowed. */
  readonly beforeWindow?: () => Promise<void>;
  /** Runs once when the window opens, for example to plan the night. */
  readonly open?: () => Promise<void>;
  /** One unit of work, one batch. Not called once the window has closed. */
  readonly step: () => Promise<StepResult>;
  /** Runs after the last step, for example to write the morning report. */
  readonly close: (summary: WindowSummary) => Promise<void>;
  readonly log?: (event: string, details: Record<string, string | number | boolean>) => Promise<void>;
  /** When work runs out early, wait for the window to close before closing. A real night does this. */
  readonly holdUntilClose?: boolean;
  /** Stop starting batches at this time and hand the night over instead of closing it. */
  readonly handOffAt?: Date;
  /** Runs instead of close when the night is handed over, so the next start goes on from the saved state. */
  readonly handOff?: (summary: WindowSummary) => Promise<void>;
  /** When the next batch may start, for a paced night. Undefined means now. */
  readonly nextStartAt?: () => Date | undefined;
}

/**
 * The start time of a batch when the night's batches are spread evenly over the window.
 * It depends only on the window and on how many batches are finished, so a restart keeps the pace.
 */
export function paceSlot(window: Pick<NightWindow, "start" | "end">, finished: number, total: number): Date {
  if (total <= 0 || finished <= 0) return window.start;
  const span = window.end.getTime() - window.start.getTime();
  return new Date(window.start.getTime() + Math.floor((span * Math.min(finished, total - 1)) / total));
}

export interface WindowSummary {
  readonly openedAt: string;
  readonly closedAt: string;
  readonly steps: number;
  readonly reason: string;
}

export const realSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

export async function waitUntil(at: Date, now: () => Date, sleep: (ms: number) => Promise<void>): Promise<void> {
  for (let left = at.getTime() - now().getTime(); left > 0; left = at.getTime() - now().getTime()) {
    await sleep(Math.min(left, MAX_SLEEP_MS));
  }
}

/** Waits for a paced batch's slot. False when the slot lies after the stop, once the stop is reached. */
async function waitForSlot(
  slot: Date | undefined,
  stopAt: Date,
  now: () => Date,
  sleep: (ms: number) => Promise<void>,
  log: NonNullable<WindowHooks["log"]>,
): Promise<boolean> {
  if (slot === undefined || slot <= now()) return true;
  // A slot after the stop belongs to the next machine, or to nobody when the window closes first.
  if (slot >= stopAt) {
    await waitUntil(stopAt, now, sleep);
    return false;
  }
  await log("paced", { until: slot.toISOString() });
  await waitUntil(slot, now, sleep);
  return true;
}

/** Waits for the window, runs steps until it closes or work runs out, then closes. */
export async function runWindow(hooks: WindowHooks): Promise<WindowSummary> {
  const now = hooks.now ?? (() => new Date());
  const sleep = hooks.sleep ?? realSleep;
  const log = hooks.log ?? (() => Promise.resolve());
  const { window } = hooks;
  if (now() >= window.end) throw new Error(`The window for ${window.name} closed at ${window.end.toISOString()}`);

  if (now() < window.start) {
    await hooks.beforeWindow?.();
    await log("waiting", { until: window.start.toISOString() });
    await waitUntil(window.start, now, sleep);
  }
  const openedAt = now().toISOString();
  await log("window.opened", { name: window.name, closesAt: window.end.toISOString(), trial: window.trial });
  await hooks.open?.();

  // Work stops at the hand off when it comes first. The window itself stays open for the next machine.
  const stopAt = hooks.handOffAt !== undefined && hooks.handOffAt < window.end ? hooks.handOffAt : window.end;
  let steps = 0;
  let reason = "the window closed";
  while (now() < stopAt) {
    if (!(await waitForSlot(hooks.nextStartAt?.(), stopAt, now, sleep, log))) break;
    const result = await hooks.step();
    steps += 1;
    if (!result.more) {
      reason = result.reason;
      if (hooks.holdUntilClose === true) {
        // The crew stays up, untouched, and says nothing to anyone until the window closes.
        const at = now().toISOString();
        await log("idle", { reason, at });
        await waitUntil(stopAt, now, sleep);
        reason = `${result.reason} at ${at}, then the window closed`;
      }
      break;
    }
  }
  if (stopAt < window.end && now() >= stopAt && now() < window.end) {
    const summary: WindowSummary = { openedAt, closedAt: now().toISOString(), steps, reason: "the night was handed over" };
    await log("handoff", { steps, at: summary.closedAt });
    await (hooks.handOff ?? hooks.close)(summary);
    return summary;
  }
  const summary: WindowSummary = { openedAt, closedAt: now().toISOString(), steps, reason };
  await log("window.closed", { steps, reason });
  await hooks.close(summary);
  return summary;
}
