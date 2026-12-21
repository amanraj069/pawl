import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildReceipt, readReceipts, receiptPath, writeReceipt } from "../src/receipts.ts";
import { solveOutcome, verification } from "./fixtures.ts";

const NOW = (): Date => new Date("2026-12-19T03:00:00.000Z");

describe("buildReceipt", () => {
  it("links every proof of an accepted batch and marks what is still pending", () => {
    const receipt = buildReceipt({ solve: solveOutcome(), verification: verification(), omegaRunId: "night-1", now: NOW });
    expect(receipt).toEqual({
      rule: "typescript:S3358",
      batch: "S3358-01",
      files: ["src/a.tsx", "src/b.tsx"],
      idempotencyKey: "typescript:S3358:abcdef012345",
      verdict: "accepted",
      reason: null,
      checks: verification().checks,
      sonarAnalysisId: "an-a",
      sonarTaskIds: { before: "task-b", after: "task-a" },
      violations: { before: 5, after: 0 },
      prGate: "pending",
      prNumber: null,
      omegaRunId: "night-1",
      verifiedTreeRunId: "night-1:S3358-01",
      observeTraceId: null,
      tirionSessionId: "sess_5f53285578a1d2a6",
      model: "claude-opus-5-5",
      vortex: { phase: "unavailable", introduced: null, solvedByVortex: null, leftAfterFreshAnalysis: 0 },
      tests: { specsRun: 3, testsRun: 19, passed: 19 },
      trajectoryScore: null,
      costUsd: 0.27,
      diff: { added: 28, removed: 15 },
      pending: ["prGate", "vortex", "trajectoryScore", "observeTraceId"],
      createdAt: "2026-12-19T03:00:00.000Z",
    });
  });

  it("records a verifier refusal with its reason", () => {
    const refused = verification({ accepted: false, reason: "tests: 1 test fails after the fix" });
    const receipt = buildReceipt({ solve: solveOutcome(), verification: refused, omegaRunId: "night-1", observeTraceId: "trace_1", now: NOW });
    expect(receipt.verdict).toBe("refused");
    expect(receipt.reason).toBe("tests: 1 test fails after the fix");
    expect(receipt.prGate).toBe("none");
    expect(receipt.pending).toEqual(["vortex", "trajectoryScore"]);
    expect(receipt.observeTraceId).toBe("trace_1");
  });

  it("does not wait for Vortex when it is off", () => {
    const off = { phase: "off", analyses: 0, introduced: null, solvedByVortex: null, remaining: null, toolCalls: {} };
    const receipt = buildReceipt({ solve: solveOutcome({ vortex: off }), verification: verification({ accepted: false, reason: "x" }), omegaRunId: "night-1", observeTraceId: "trace_1", now: NOW });
    expect(receipt.pending).toEqual(["trajectoryScore"]);
    expect(receipt.vortex.phase).toBe("off");
  });

  it("records a solver refusal, when the verifier never ran", () => {
    const solve = solveOutcome({ verdict: "refused", reason: "Tirion stopped at the 900 s time limit", vortex: { phase: "ready", analyses: 1, introduced: 2, solvedByVortex: 2, remaining: 0, toolCalls: {} } });
    const receipt = buildReceipt({ solve, verification: null, omegaRunId: "night-1", now: NOW });
    expect(receipt).toMatchObject({
      verdict: "refused",
      reason: "Tirion stopped at the 900 s time limit",
      checks: [],
      sonarAnalysisId: null,
      tests: null,
      violations: { before: null, after: null },
      vortex: { phase: "ready", introduced: 2, solvedByVortex: 2, leftAfterFreshAnalysis: null },
      pending: ["trajectoryScore", "observeTraceId"],
    });
  });

  it("never calls a no change run accepted, even if the checks passed", () => {
    const receipt = buildReceipt({ solve: solveOutcome({ verdict: "no-change", reason: null }), verification: verification(), omegaRunId: "n" });
    expect(receipt.verdict).toBe("refused");
    expect(receipt.reason).toBe("not verified");
  });
});

describe("writeReceipt and readReceipts", () => {
  it("writes one file per batch and reads them back in order", async () => {
    const night = await mkdtemp(join(tmpdir(), "pawl-receipts-"));
    expect(await readReceipts(night)).toEqual([]);
    const second = buildReceipt({ solve: solveOutcome({ batchId: "S3358-02" }), verification: verification(), omegaRunId: "n", now: NOW });
    const first = buildReceipt({ solve: solveOutcome(), verification: verification(), omegaRunId: "n", now: NOW });
    expect(await writeReceipt(night, second)).toBe(receiptPath(night, "S3358-02"));
    await writeReceipt(night, first);
    await writeFile(join(night, "receipts", "notes.txt"), "not a receipt");
    expect((await readReceipts(night)).map((r) => r.batch)).toEqual(["S3358-01", "S3358-02"]);
    expect(JSON.parse(await readFile(receiptPath(night, "S3358-01"), "utf8"))).toEqual(first);
  });

  it("refuses a receipt that does not match the schema", async () => {
    const night = await mkdtemp(join(tmpdir(), "pawl-receipts-"));
    const receipt = buildReceipt({ solve: solveOutcome(), verification: verification(), omegaRunId: "n" });
    await expect(writeReceipt(night, { ...receipt, verdict: "maybe" as "accepted" })).rejects.toThrow();
    await mkdir(join(night, "receipts"), { recursive: true });
    await writeFile(join(night, "receipts", "bad.json"), JSON.stringify({ rule: "x" }));
    await expect(readReceipts(night)).rejects.toThrow();
  });
});
