import { describe, expect, it } from "vitest";
import { inNightWindow, istDate, MAX_SLEEP_MS, nightWindowFor, runWindow, trialWindow, waitUntil, type StepResult } from "../src/scheduler.ts";

// IST is UTC+05:30, so 23:00 IST is 17:30 UTC and 07:00 IST is 01:30 UTC.
const at = (iso: string): Date => new Date(iso);

describe("night window", () => {
  it("is open from 23:00 to 07:00 IST", () => {
    expect(inNightWindow(at("2026-12-19T17:29:59.000Z"))).toBe(false);
    expect(inNightWindow(at("2026-12-19T17:30:00.000Z"))).toBe(true);
    expect(inNightWindow(at("2026-12-19T20:00:00.000Z"))).toBe(true);
    expect(inNightWindow(at("2026-12-20T01:29:00.000Z"))).toBe(true);
    expect(inNightWindow(at("2026-12-20T01:30:00.000Z"))).toBe(false);
    expect(inNightWindow(at("2026-12-20T06:00:00.000Z"))).toBe(false);
  });

  it("finds the coming window in the daytime and names it after the morning", () => {
    const w = nightWindowFor(at("2026-12-19T08:15:42.000Z"));
    expect(w.start.toISOString()).toBe("2026-12-19T17:30:00.000Z");
    expect(w.end.toISOString()).toBe("2026-12-20T01:30:00.000Z");
    expect(w.name).toBe("2026-12-20");
    expect(w.trial).toBe(false);
  });

  it("finds the open window before and after midnight", () => {
    for (const now of ["2026-12-19T18:00:00.000Z", "2026-12-19T23:45:10.000Z"]) {
      const w = nightWindowFor(at(now));
      expect([w.start.toISOString(), w.end.toISOString(), w.name]).toEqual(["2026-12-19T17:30:00.000Z", "2026-12-20T01:30:00.000Z", "2026-12-20"]);
    }
  });

  it("reads IST dates across UTC midnight", () => {
    expect(istDate(at("2026-12-19T18:30:00.000Z"))).toBe("2026-12-20");
    expect(istDate(at("2026-12-19T18:29:00.000Z"))).toBe("2026-12-19");
  });

  it("makes a trial window that starts now", () => {
    const now = at("2026-12-19T04:00:00.000Z");
    const w = trialWindow(now, 30);
    expect([w.start.toISOString(), w.end.toISOString(), w.name, w.trial]).toEqual(["2026-12-19T04:00:00.000Z", "2026-12-19T04:30:00.000Z", "2026-12-19-trial", true]);
    expect(() => trialWindow(now, 0)).toThrow("whole number of minutes");
    expect(trialWindow(now, 30, "b").name).toBe(`${w.name}-b`);
    expect(() => trialWindow(now, 30, "B 2")).toThrow("1 to 12 lowercase letters or digits");
    expect(() => trialWindow(now, Number.NaN)).toThrow("whole number of minutes");
  });
});

function fakeClock(startIso: string): { now: () => Date; sleep: (ms: number) => Promise<void>; advance: (ms: number) => void; slept: number[] } {
  let t = Date.parse(startIso);
  const slept: number[] = [];
  return {
    now: () => new Date(t),
    sleep: (ms) => {
      slept.push(ms);
      t += ms;
      return Promise.resolve();
    },
    advance: (ms) => {
      t += ms;
    },
    slept,
  };
}

describe("runWindow", () => {
  it("waits in short sleeps, runs steps until 07:00, then closes once", async () => {
    const clock = fakeClock("2026-12-19T17:00:00.000Z");
    const events: string[] = [];
    const window = nightWindowFor(clock.now());
    const summary = await runWindow({
      window,
      now: clock.now,
      sleep: clock.sleep,
      beforeWindow: () => {
        events.push(`before ${clock.now().toISOString()}`);
        return Promise.resolve();
      },
      open: () => {
        events.push(`open ${clock.now().toISOString()}`);
        return Promise.resolve();
      },
      step: (): Promise<StepResult> => {
        clock.advance(2 * 60 * 60 * 1000);
        return Promise.resolve({ more: true });
      },
      close: (s) => {
        events.push(`close ${s.steps} ${s.reason}`);
        return Promise.resolve();
      },
      log: (event) => {
        events.push(`log ${event}`);
        return Promise.resolve();
      },
    });
    expect(clock.slept).toHaveLength(30);
    expect(Math.max(...clock.slept)).toBe(MAX_SLEEP_MS);
    expect(events).toEqual([
      "before 2026-12-19T17:00:00.000Z",
      "log waiting",
      "log window.opened",
      "open 2026-12-19T17:30:00.000Z",
      "log window.closed",
      "close 4 the window closed",
    ]);
    expect(summary).toEqual({ openedAt: "2026-12-19T17:30:00.000Z", closedAt: "2026-12-20T01:30:00.000Z", steps: 4, reason: "the window closed" });
  });

  it("stops early when work runs out, and skips the wait inside the window", async () => {
    const clock = fakeClock("2026-12-19T20:00:00.000Z");
    let before = 0;
    const results: StepResult[] = [{ more: true }, { more: false, reason: "no batch was left in the queue" }];
    const summary = await runWindow({
      window: nightWindowFor(clock.now()),
      now: clock.now,
      sleep: clock.sleep,
      beforeWindow: () => {
        before += 1;
        return Promise.resolve();
      },
      step: () => Promise.resolve(results.shift() ?? { more: true }),
      close: () => Promise.resolve(),
    });
    expect(before).toBe(0);
    expect(clock.slept).toEqual([]);
    expect(summary).toMatchObject({ steps: 2, reason: "no batch was left in the queue" });
  });

  it("holds until 07:00 when work runs out early in a real night", async () => {
    const clock = fakeClock("2026-12-19T18:00:00.000Z");
    const events: string[] = [];
    const summary = await runWindow({
      window: nightWindowFor(clock.now()),
      now: clock.now,
      sleep: clock.sleep,
      holdUntilClose: true,
      step: () => Promise.resolve({ more: false, reason: "no batch was left in the queue" }),
      close: (s) => {
        events.push(`close at ${clock.now().toISOString()}`);
        expect(s.reason).toBe("no batch was left in the queue at 2026-12-19T18:00:00.000Z, then the window closed");
        return Promise.resolve();
      },
      log: (event) => {
        events.push(event);
        return Promise.resolve();
      },
    });
    expect(events).toEqual(["window.opened", "idle", "window.closed", "close at 2026-12-20T01:30:00.000Z"]);
    expect(summary.closedAt).toBe("2026-12-20T01:30:00.000Z");
  });

  it("refuses a window that has already closed", async () => {
    const clock = fakeClock("2026-12-20T02:00:00.000Z");
    const closed = { start: at("2026-12-19T17:30:00.000Z"), end: at("2026-12-20T01:30:00.000Z"), name: "2026-12-20", trial: false };
    await expect(runWindow({ window: closed, now: clock.now, step: () => Promise.resolve({ more: true }), close: () => Promise.resolve() })).rejects.toThrow(
      "The window for 2026-12-20 closed",
    );
  });

  it("uses the real clock and sleep when none are given", async () => {
    const window = trialWindow(new Date(), 1);
    const summary = await runWindow({ window, step: () => Promise.resolve({ more: false, reason: "done" }), close: () => Promise.resolve() });
    expect(summary.steps).toBe(1);
    const start = Date.now();
    await waitUntil(new Date(start + 20), () => new Date(), (ms) => new Promise((r) => setTimeout(r, ms)));
    expect(Date.now() - start).toBeGreaterThanOrEqual(19);
  });
});
