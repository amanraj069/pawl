import { describe, expect, it } from "vitest";
import { ALL_NIGHT, inNightWindow, istDate, MAX_SLEEP_MS, nightWindowFor, paceSlot, quietHoursEnd, runWindow, trialWindow, waitUntil, workHoursFromEnv, type StepResult } from "../src/scheduler.ts";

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

describe("work hours", () => {
  const SIX_HOURS = { NIGHT_START: "00:00", NIGHT_END: "06:00" };

  it("reads NIGHT_START and NIGHT_END as minutes after 23:00, all night when unset", () => {
    expect(workHoursFromEnv({})).toEqual(ALL_NIGHT);
    expect(workHoursFromEnv({ NIGHT_START: " ", NIGHT_END: "" })).toEqual({ from: 0, until: 480 });
    expect(workHoursFromEnv(SIX_HOURS)).toEqual({ from: 60, until: 420 });
    expect(workHoursFromEnv({ NIGHT_START: "23:30", NIGHT_END: "07:00" })).toEqual({ from: 30, until: 480 });
  });

  it("refuses hours outside the quiet hours, in the wrong order or badly written", () => {
    expect(() => workHoursFromEnv({ NIGHT_START: "22:00" })).toThrow("must fall between 23:00 and 07:00 IST, start first, got 22:00 to 07:00");
    expect(() => workHoursFromEnv({ NIGHT_END: "08:00" })).toThrow("got 23:00 to 08:00");
    expect(() => workHoursFromEnv({ NIGHT_START: "06:00", NIGHT_END: "01:00" })).toThrow("start first");
    expect(() => workHoursFromEnv({ NIGHT_START: "01:00", NIGHT_END: "01:00" })).toThrow("start first");
    expect(() => workHoursFromEnv({ NIGHT_END: "23:00" })).toThrow("must fall between");
    expect(() => workHoursFromEnv({ NIGHT_START: "6am" })).toThrow('NIGHT_START must look like HH:MM in IST, got "6am"');
  });

  it("puts the window inside tonight's quiet hours, named after the morning", () => {
    const hours = workHoursFromEnv(SIX_HOURS);
    // 22:30 IST on the 21st: work starts at 00:00 IST, 18:30 UTC.
    expect(nightWindowFor(at("2026-12-21T17:00:00.000Z"), hours)).toEqual({
      start: at("2026-12-21T18:30:00.000Z"),
      end: at("2026-12-22T00:30:00.000Z"),
      name: "2026-12-22",
      trial: false,
    });
    // 03:00 IST is the same window. 06:30 IST is past tonight's work, so it is the next night.
    expect(nightWindowFor(at("2026-12-21T21:30:00.000Z"), hours).name).toBe("2026-12-22");
    expect(nightWindowFor(at("2026-12-22T01:00:00.000Z"), hours)).toMatchObject({ start: at("2026-12-22T18:30:00.000Z"), name: "2026-12-23" });
  });

  it("ends the quiet hours at 07:00 IST, and not at all in the daytime", () => {
    expect(quietHoursEnd(at("2026-12-22T00:30:00.000Z"))).toEqual(at("2026-12-22T01:30:00.000Z"));
    expect(quietHoursEnd(at("2026-12-21T17:40:20.000Z"))).toEqual(at("2026-12-22T01:30:00.000Z"));
    expect(quietHoursEnd(at("2026-12-22T06:30:00.000Z"))).toEqual(at("2026-12-22T06:30:00.000Z"));
    expect(quietHoursEnd(at("2026-12-22T01:30:00.000Z"))).toEqual(at("2026-12-22T01:30:00.000Z"));
  });
});

describe("hand off", () => {
  const events: string[] = [];
  const record = (line: string): Promise<void> => {
    events.push(line);
    return Promise.resolve();
  };

  it("stops at the hand off and hands over instead of closing", async () => {
    events.length = 0;
    const clock = fakeClock("2026-12-19T17:30:00.000Z");
    const window = nightWindowFor(clock.now());
    const summary = await runWindow({
      window,
      now: clock.now,
      sleep: clock.sleep,
      handOffAt: at("2026-12-19T22:00:00.000Z"),
      step: (): Promise<StepResult> => {
        clock.advance(2 * 60 * 60 * 1000);
        return Promise.resolve({ more: true });
      },
      close: () => record("close"),
      handOff: (s) => record(`hand off ${s.steps} ${s.closedAt}`),
      log: (event) => record(`log ${event}`),
    });
    // Steps at 23:00, 01:00 and 03:00 IST. The one ending 05:00 IST is past the 03:30 IST hand off.
    expect(events).toEqual(["log window.opened", "log handoff", "hand off 3 2026-12-19T23:30:00.000Z"]);
    expect(summary.reason).toBe("the night was handed over");
  });

  it("holds an idle night only until the hand off, then hands over", async () => {
    events.length = 0;
    const clock = fakeClock("2026-12-19T17:30:00.000Z");
    await runWindow({
      window: nightWindowFor(clock.now()),
      now: clock.now,
      sleep: clock.sleep,
      holdUntilClose: true,
      handOffAt: at("2026-12-19T22:00:00.000Z"),
      step: () => Promise.resolve({ more: false, reason: "no work left" }),
      close: () => record("close"),
      handOff: () => record(`hand off at ${clock.now().toISOString()}`),
    });
    expect(events).toEqual(["hand off at 2026-12-19T22:00:00.000Z"]);
  });

  it("closes as usual when the hand off is after the window or work ends before it", async () => {
    events.length = 0;
    const late = fakeClock("2026-12-19T17:30:00.000Z");
    await runWindow({
      window: nightWindowFor(late.now()),
      now: late.now,
      sleep: late.sleep,
      handOffAt: at("2026-12-20T03:00:00.000Z"),
      step: (): Promise<StepResult> => {
        late.advance(4 * 60 * 60 * 1000);
        return Promise.resolve({ more: true });
      },
      close: (s) => record(`close ${s.steps}`),
      handOff: () => record("hand off"),
    });
    const trial = fakeClock("2026-12-19T06:00:00.000Z");
    await runWindow({
      window: trialWindow(trial.now(), 60),
      now: trial.now,
      sleep: trial.sleep,
      handOffAt: at("2026-12-19T06:30:00.000Z"),
      step: () => Promise.resolve({ more: false, reason: "no work left" }),
      close: (s) => record(`close ${s.reason}`),
      handOff: () => record("hand off"),
    });
    expect(events).toEqual(["close 2", "close no work left"]);
  });

  it("closes through close when no hand off hook is given", async () => {
    events.length = 0;
    const clock = fakeClock("2026-12-19T17:30:00.000Z");
    await runWindow({
      window: nightWindowFor(clock.now()),
      now: clock.now,
      sleep: clock.sleep,
      handOffAt: at("2026-12-19T18:00:00.000Z"),
      step: (): Promise<StepResult> => {
        clock.advance(60 * 60 * 1000);
        return Promise.resolve({ more: true });
      },
      close: (s) => record(`close ${s.reason}`),
    });
    expect(events).toEqual(["close the night was handed over"]);
  });
});

describe("a paced night", () => {
  const clockAt = (iso: string): { now: () => Date; sleep: (ms: number) => Promise<void>; advance: (ms: number) => void } => {
    let t = at(iso).getTime();
    return {
      now: () => new Date(t),
      sleep: (ms) => {
        t += ms;
        return Promise.resolve();
      },
      advance: (ms) => {
        t += ms;
      },
    };
  };
  const window = { start: at("2026-12-19T18:30:00.000Z"), end: at("2026-12-20T00:30:00.000Z") };

  it("spreads the batch starts evenly and leaves room for the last one", () => {
    const starts = [0, 1, 2, 3].map((done) => paceSlot(window, done, 4).toISOString());
    expect(starts).toEqual(["2026-12-19T18:30:00.000Z", "2026-12-19T20:00:00.000Z", "2026-12-19T21:30:00.000Z", "2026-12-19T23:00:00.000Z"]);
    // Never a slot at or after the close, whatever the counts say.
    expect(paceSlot(window, 9, 4).toISOString()).toBe("2026-12-19T23:00:00.000Z");
    expect(paceSlot(window, 0, 0)).toEqual(window.start);
    expect(paceSlot(window, 0, 1)).toEqual(window.start);
  });

  it("waits for each slot, logs the wait and ends when no batch is left", async () => {
    const clock = clockAt("2026-12-19T17:30:00.000Z");
    const night = nightWindowFor(clock.now());
    const started: string[] = [];
    const logged: string[] = [];
    let done = 0;
    const summary = await runWindow({
      window: night,
      now: clock.now,
      sleep: clock.sleep,
      nextStartAt: () => (done < 4 ? paceSlot(night, done, 4) : undefined),
      step: (): Promise<StepResult> => {
        if (done === 4) return Promise.resolve({ more: false, reason: "no batch was left in the queue" });
        started.push(clock.now().toISOString());
        clock.advance(3 * 60 * 1000);
        done += 1;
        return Promise.resolve({ more: true });
      },
      close: () => Promise.resolve(),
      log: (event, details) => {
        if (event === "paced") logged.push(String(details.until));
        return Promise.resolve();
      },
    });
    // An eight hour window and four batches: one every two hours.
    expect(started).toEqual(["2026-12-19T17:30:00.000Z", "2026-12-19T19:30:00.000Z", "2026-12-19T21:30:00.000Z", "2026-12-19T23:30:00.000Z"]);
    expect(logged).toEqual(started.slice(1));
    expect(summary.reason).toBe("no batch was left in the queue");
  });

  it("hands over while waiting for a slot and keeps the pace after the restart", async () => {
    const night = nightWindowFor(at("2026-12-19T17:30:00.000Z"));
    const started: string[] = [];
    let done = 0;
    const events: string[] = [];
    const run = (from: string, handOffAt?: Date): Promise<unknown> => {
      const clock = clockAt(from);
      return runWindow({
        window: night,
        now: clock.now,
        sleep: clock.sleep,
        ...(handOffAt === undefined ? {} : { handOffAt }),
        nextStartAt: () => (done < 4 ? paceSlot(night, done, 4) : undefined),
        step: (): Promise<StepResult> => {
          if (done === 4) return Promise.resolve({ more: false, reason: "no batch was left in the queue" });
          started.push(clock.now().toISOString());
          clock.advance(3 * 60 * 1000);
          done += 1;
          return Promise.resolve({ more: true });
        },
        close: () => {
          events.push(`close ${clock.now().toISOString()}`);
          return Promise.resolve();
        },
        handOff: (s) => {
          events.push(`hand off ${String(s.steps)} ${s.closedAt}`);
          return Promise.resolve();
        },
      });
    };
    // The third slot, 21:30 UTC, is past the 21:00 UTC hand off, so the first machine stops there.
    await run("2026-12-19T17:30:00.000Z", at("2026-12-19T21:00:00.000Z"));
    expect(started).toEqual(["2026-12-19T17:30:00.000Z", "2026-12-19T19:30:00.000Z"]);
    expect(events).toEqual(["hand off 2 2026-12-19T21:00:00.000Z"]);
    // The second machine starts a few minutes later and still waits for the third slot.
    await run("2026-12-19T21:04:00.000Z");
    expect(started.slice(2)).toEqual(["2026-12-19T21:30:00.000Z", "2026-12-19T23:30:00.000Z"]);
    expect(events[1]).toBe("close 2026-12-19T23:33:00.000Z");
  });
});
