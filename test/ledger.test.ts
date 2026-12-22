import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { authorizeOmegaOperation } from "@future-agi/omega-core";
import { describe, expect, it } from "vitest";
import { main } from "../scripts/verify-log.ts";
import { findLedgers, formatDuration, formatSummary, Ledger, LEDGER_FILE, summarizeLedger, verifyLedgerFile } from "../src/ledger.ts";

async function tempDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), "pawl-ledger-"));
}

/** A clock that moves forward by the given minutes on each call. */
function steppingClock(startIso: string, stepsInMinutes: readonly number[]): () => Date {
  let t = Date.parse(startIso);
  let i = 0;
  return () => {
    const now = new Date(t);
    t += (stepsInMinutes[i] ?? 1) * 60_000;
    i += 1;
    return now;
  };
}

describe("Ledger", () => {
  it("chains every entry to the one before it", async () => {
    const ledger = new Ledger(join(await tempDir(), LEDGER_FILE));
    await ledger.log("run.started", "run_1");
    await ledger.log("step.started", "run_1", { step: "plan" });
    await ledger.log("step.completed", "run_1", { step: "plan" });

    const entries = await ledger.entries();
    expect(entries).toHaveLength(3);
    expect(entries[0]?.previousHash ?? null).toBeNull();
    expect(entries[1]?.previousHash).toBe(entries[0]?.hash);
    expect(entries[2]?.previousHash).toBe(entries[1]?.hash);
    expect(entries.map((e) => e.authorization.action)).toEqual(["run.started", "step.started", "step.completed"]);
    expect(entries[1]?.authorization.metadata).toEqual({ step: "plan", runId: "run_1" });
    await expect(ledger.verify()).resolves.toEqual({ ok: true, length: 3 });
  });

  it("scrubs every entry before it is hashed, so the chain still verifies", async () => {
    const file = join(await tempDir(), LEDGER_FILE);
    const ledger = new Ledger(file, { scrub: (text) => text.replaceAll("MoonBase", "target-app") });
    await ledger.log("refusal", "run_1", { reason: "git failed in /code/MoonBase" });
    const decision = authorizeOmegaOperation({ id: "pawl-crew", roles: ["crew"] }, { action: "scan.local", resource: "MoonBase" }, { roles: [], defaultDecision: "deny" }, { at: "2026-12-19T03:00:00.000Z", metadata: { file: "src/MoonBase.tsx" } });
    await ledger.recordDecision(decision);
    const raw = await readFile(file, "utf8");
    expect(raw).not.toContain("MoonBase");
    expect((await ledger.entries())[0]?.authorization.metadata).toEqual({ reason: "git failed in /code/target-app", runId: "run_1" });
    await expect(ledger.verify()).resolves.toEqual({ ok: true, length: 2 });
  });

  it("survives a reload from disk", async () => {
    const file = join(await tempDir(), LEDGER_FILE);
    await new Ledger(file).log("run.started", "run_1");
    const reopened = new Ledger(file);
    await reopened.log("run.resumed", "run_1");
    await expect(reopened.verify()).resolves.toEqual({ ok: true, length: 2 });
  });

  it("detects an entry edited by hand", async () => {
    const file = join(await tempDir(), LEDGER_FILE);
    const ledger = new Ledger(file);
    await ledger.log("run.started", "run_1");
    await ledger.log("step.completed", "run_1", { step: "plan" });

    const doc = JSON.parse(await readFile(file, "utf8")) as { entries: { authorization: { metadata: Record<string, string> } }[] };
    const second = doc.entries[1];
    if (second === undefined) throw new Error("missing entry");
    second.authorization.metadata["step"] = "something else";
    await writeFile(file, JSON.stringify(doc));

    const summary = await verifyLedgerFile(file);
    expect(summary.chain.ok).toBe(false);
    expect(formatSummary(file, summary)).toContain("Chain broken at entry 1");
  });

  it("records human input under a human principal", async () => {
    const ledger = new Ledger(join(await tempDir(), LEDGER_FILE));
    const entry = await ledger.logHumanInput("owner", { decision: "accept" });
    expect(entry.authorization.principalId).toBe("human:owner");
    expect(entry.authorization.decision).toBe("allow");
  });

  it("records a firewall decision as it was made", async () => {
    const ledger = new Ledger(join(await tempDir(), LEDGER_FILE));
    const denied = authorizeOmegaOperation(
      { id: "pawl-crew", roles: ["crew-night"] },
      { action: "sonar.profile.write", resource: "tool" },
      { roles: [], defaultDecision: "deny" },
      { metadata: { runId: "run_1" } },
    );
    const entry = await ledger.recordDecision(denied);
    expect(entry.authorization.decision).toBe("deny");
    expect(entry.authorization.reasons.join(" ")).toContain("default deny");
  });
});

describe("summarizeLedger", () => {
  it("measures the unattended stretch of a run with no human input", async () => {
    // Entries at 23:00, 23:30, 03:30 and 07:00 IST.
    const clock = steppingClock("2026-12-21T17:30:00.000Z", [30, 240, 210]);
    const ledger = new Ledger(join(await tempDir(), LEDGER_FILE), { now: clock });
    await ledger.log("run.started", "night_1");
    await ledger.log("step.completed", "night_1", { step: "plan" });
    await ledger.log("run.resumed", "night_1");
    await ledger.log("run.completed", "night_1");

    const summary = summarizeLedger(await ledger.entries(), await ledger.verify());
    expect(summary.humanInputs).toBe(0);
    expect(summary.runs).toEqual([
      {
        runId: "night_1",
        start: "2026-12-21T17:30:00.000Z",
        end: "2026-12-22T01:30:00.000Z",
        durationMs: 8 * 3_600_000,
        resumes: 1,
        finished: "completed",
        humanInputs: 0,
        longestUnattendedMs: 8 * 3_600_000,
      },
    ]);
    expect(formatSummary("ledger.json", summary)).toContain("longest unattended stretch 8h 0m");
  });

  it("splits the stretch at human input inside a run", async () => {
    const clock = steppingClock("2026-12-21T17:30:00.000Z", [120, 60]);
    const ledger = new Ledger(join(await tempDir(), LEDGER_FILE), { now: clock });
    await ledger.log("run.started", "night_1");
    await ledger.logHumanInput("owner", { note: "touched the crew" });
    await ledger.log("run.failed", "night_1");

    const run = summarizeLedger(await ledger.entries(), await ledger.verify()).runs[0];
    expect(run?.humanInputs).toBe(1);
    expect(run?.finished).toBe("failed");
    expect(run?.longestUnattendedMs).toBe(2 * 3_600_000);
  });

  it("measures a night handed between two runs as one unattended stretch", async () => {
    // A first run from 20:43 to 02:00 IST, a two minute hand off, then a second run to 07:00 IST.
    const clock = steppingClock("2026-12-22T15:13:00.000Z", [317, 2, 300]);
    const ledger = new Ledger(join(await tempDir(), LEDGER_FILE), { now: clock });
    await ledger.log("run.started", "run_a");
    await ledger.log("run.completed", "run_a");
    await ledger.log("run.resumed", "run_b");
    await ledger.log("run.completed", "run_b");

    const summary = summarizeLedger(await ledger.entries(), await ledger.verify());
    expect(summary.runs.map((r) => r.longestUnattendedMs)).toEqual([317 * 60_000, 300 * 60_000]);
    expect(summary.whole).toEqual({ start: "2026-12-22T15:13:00.000Z", end: "2026-12-23T01:32:00.000Z", runs: 2, longestUnattendedMs: 619 * 60_000, longestPauseMs: 2 * 60_000 });
    expect(formatSummary("ledger.json", summary)).toContain(
      "Whole night: 2026-12-22T15:13:00.000Z to 2026-12-23T01:32:00.000Z, 2 runs, 0 human input events, longest unattended stretch 10h 19m, no machine ran the crew for at most 2m 0s between runs",
    );
  });

  it("breaks the night's stretch at human input between runs", async () => {
    const clock = steppingClock("2026-12-22T15:13:00.000Z", [180, 1, 1, 240]);
    const ledger = new Ledger(join(await tempDir(), LEDGER_FILE), { now: clock });
    await ledger.log("run.started", "run_a");
    await ledger.log("run.completed", "run_a");
    await ledger.logHumanInput("owner", { note: "restarted by hand" });
    await ledger.log("run.started", "run_b");
    await ledger.log("run.completed", "run_b");

    const whole = summarizeLedger(await ledger.entries(), await ledger.verify()).whole;
    expect(whole?.longestUnattendedMs).toBe(241 * 60_000);
  });

  it("marks a run with no end entry as open", async () => {
    const ledger = new Ledger(join(await tempDir(), LEDGER_FILE));
    await ledger.log("run.started", "night_1");
    const summary = summarizeLedger(await ledger.entries(), await ledger.verify());
    expect(summary.runs[0]?.finished).toBe("open");
  });

  it("says so when no runs are recorded", () => {
    const text = formatSummary("ledger.json", summarizeLedger([], { ok: true, length: 0 }));
    expect(text).toContain("No runs recorded yet");
  });
});

describe("formatDuration", () => {
  it("prints hours, minutes or seconds", () => {
    expect(formatDuration(7 * 3_600_000 + 52 * 60_000)).toBe("7h 52m");
    expect(formatDuration(3 * 60_000 + 5_000)).toBe("3m 5s");
    expect(formatDuration(4_000)).toBe("4s");
  });
});

describe("findLedgers", () => {
  it("returns nothing when the runs folder does not exist", async () => {
    await expect(findLedgers(join(await tempDir(), "missing"))).resolves.toEqual([]);
  });

  it("finds one ledger per night folder, in order", async () => {
    const runs = await tempDir();
    for (const night of ["2026-12-22", "2026-12-21", "empty-night"]) await mkdir(join(runs, night));
    await writeFile(join(runs, "notes.txt"), "not a night");
    await new Ledger(join(runs, "2026-12-22", LEDGER_FILE)).log("run.started", "b");
    await new Ledger(join(runs, "2026-12-21", LEDGER_FILE)).log("run.started", "a");
    await expect(findLedgers(runs)).resolves.toEqual([
      join(runs, "2026-12-21", LEDGER_FILE),
      join(runs, "2026-12-22", LEDGER_FILE),
    ]);
  });

  it("passes other read errors through", async () => {
    const file = join(await tempDir(), "a-file");
    await writeFile(file, "x");
    await expect(findLedgers(file)).rejects.toThrow();
  });
});

describe("verify-log script", () => {
  function capture(): { lines: string[]; out: (line: string) => void } {
    const lines: string[] = [];
    return { lines, out: (line) => lines.push(line) };
  }

  it("passes with a message when there are no ledgers yet", async () => {
    const io = capture();
    const dir = await tempDir();
    await expect(main(["--runs-dir", dir], { out: io.out, env: {} })).resolves.toBe(0);
    expect(io.lines).toEqual([`No ledgers found in ${dir}. Nothing to verify yet.`]);
  });

  it("reads the runs folder from PAWL_RUNS_DIR", async () => {
    const io = capture();
    const dir = await tempDir();
    await main([], { out: io.out, env: { PAWL_RUNS_DIR: dir } });
    expect(io.lines[0]).toContain(dir);
  });

  it("defaults to the runs folder in the repo", async () => {
    const io = capture();
    await expect(main([], { out: io.out, env: {} })).resolves.toBe(0);
    expect(io.lines.join("\n")).toMatch(/runs/);
  });

  it("passes on good ledgers and fails on a broken one", async () => {
    const runs = await tempDir();
    await mkdir(join(runs, "night-1"));
    await mkdir(join(runs, "night-2"));
    const good = new Ledger(join(runs, "night-1", LEDGER_FILE));
    await good.log("run.started", "a");
    await good.log("run.completed", "a");

    const io = capture();
    await expect(main(["--runs-dir", runs], { out: io.out, env: {} })).resolves.toBe(0);
    expect(io.lines.at(-1)).toBe("All 1 ledgers verified.");

    const badFile = join(runs, "night-2", LEDGER_FILE);
    const bad = new Ledger(badFile);
    await bad.log("run.started", "b");
    await bad.log("run.completed", "b");
    const doc = JSON.parse(await readFile(badFile, "utf8")) as { entries: { recordedAt: string }[] };
    if (doc.entries[0] === undefined) throw new Error("missing entry");
    doc.entries[0].recordedAt = "2020-01-01T00:00:00.000Z";
    await writeFile(badFile, JSON.stringify(doc));

    const io2 = capture();
    await expect(main(["--runs-dir", runs], { out: io2.out, env: {} })).resolves.toBe(1);
    expect(io2.lines.at(-1)).toBe("1 of 2 ledgers have a broken chain.");
  });
});
