// The night window: start at 23:00, start no new work after 07:00, then write the report. Times are IST.
export const NIGHT_START_MINUTE = 23 * 60;
export const NIGHT_END_MINUTE = 7 * 60;
/** IST is UTC+05:30 all year. */
export const IST_OFFSET_MINUTES = 330;
const MINUTE_MS = 60_000;
const DAY_MINUTES = 24 * 60;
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

/** The window the clock is in now, or the next one if it is daytime. */
export function nightWindowFor(now: Date): NightWindow {
  const minute = istMinuteOfDay(now);
  const startOfMinute = Math.floor(now.getTime() / MINUTE_MS) * MINUTE_MS;
  // After midnight the window started yesterday. Otherwise it starts, or started, at 23:00 today.
  const minutesBack = minute < NIGHT_END_MINUTE ? minute + DAY_MINUTES - NIGHT_START_MINUTE : minute - NIGHT_START_MINUTE;
  const start = new Date(startOfMinute - minutesBack * MINUTE_MS);
  const end = new Date(start.getTime() + (DAY_MINUTES - NIGHT_START_MINUTE + NIGHT_END_MINUTE) * MINUTE_MS);
  return { start, end, name: istDate(end), trial: false };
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

  let steps = 0;
  let reason = "the window closed";
  while (now() < window.end) {
    const result = await hooks.step();
    steps += 1;
    if (!result.more) {
      reason = result.reason;
      if (hooks.holdUntilClose === true) {
        // The crew stays up, untouched, and says nothing to anyone until the window closes.
        const at = now().toISOString();
        await log("idle", { reason, at });
        await waitUntil(window.end, now, sleep);
        reason = `${result.reason} at ${at}, then the window closed`;
      }
      break;
    }
  }
  const summary: WindowSummary = { openedAt, closedAt: now().toISOString(), steps, reason };
  await log("window.closed", { steps, reason });
  await hooks.close(summary);
  return summary;
}
