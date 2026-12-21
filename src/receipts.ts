// One JSON receipt per batch in runs/<night>/receipts/, linking every proof of the fix.
import { mkdir, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { SolveOutcome } from "./solver.ts";
import type { Verification } from "./verifier.ts";
import { writeFileAtomic } from "./atomicFile.ts";

export const RECEIPTS_DIR = "receipts";

const checkSchema = z.strictObject({
  name: z.string(),
  status: z.enum(["passed", "failed", "skipped"]),
  evidence: z.string(),
});

export const receiptSchema = z.strictObject({
  rule: z.string(),
  batch: z.string(),
  files: z.array(z.string()),
  idempotencyKey: z.string(),
  verdict: z.enum(["accepted", "refused"]),
  reason: z.string().nullable(),
  checks: z.array(checkSchema),
  sonarAnalysisId: z.string().nullable(),
  sonarTaskIds: z.strictObject({ before: z.string().nullable(), after: z.string().nullable() }),
  violations: z.strictObject({ before: z.number().nullable(), after: z.number().nullable() }),
  /** OK, ERROR or NONE from SonarQube Cloud's PR analysis, or pending until it reports. */
  prGate: z.string(),
  /** The target app PR's number. Its URL would carry the target's name, so it is not kept. */
  prNumber: z.number().int().positive().nullable(),
  omegaRunId: z.string(),
  verifiedTreeRunId: z.string().nullable(),
  observeTraceId: z.string().nullable(),
  tirionSessionId: z.string().nullable(),
  model: z.string().nullable(),
  vortex: z.strictObject({
    phase: z.string(),
    introduced: z.number().nullable(),
    solvedByVortex: z.number().nullable(),
    leftAfterFreshAnalysis: z.number().nullable(),
  }),
  tests: z.strictObject({ specsRun: z.number(), testsRun: z.number(), passed: z.number() }).nullable(),
  trajectoryScore: z.number().nullable(),
  costUsd: z.number().nullable(),
  diff: z.strictObject({ added: z.number(), removed: z.number() }),
  /** Proofs that do not exist yet, by name, so no number is shown as done before it is. */
  pending: z.array(z.string()),
  createdAt: z.string(),
});
export type Receipt = z.infer<typeof receiptSchema>;

export interface ReceiptInput {
  readonly solve: SolveOutcome;
  /** Null when the solver refused, so the verifier never ran. */
  readonly verification: Verification | null;
  readonly omegaRunId: string;
  readonly observeTraceId?: string | null;
  readonly now?: () => Date;
}

export function buildReceipt(input: ReceiptInput): Receipt {
  const { solve, verification: v } = input;
  const accepted = solve.verdict === "fixed" && v?.accepted === true;
  const reason = accepted ? null : (solve.reason ?? v?.reason ?? "not verified");
  const sonar = v?.sonar ?? null;
  const observeTraceId = input.observeTraceId ?? null;
  const pending = [
    ...(accepted ? ["prGate"] : []),
    // Vortex is optional. Off means nobody asked for it, so nothing is pending.
    ...(solve.vortex.introduced === null && solve.vortex.phase !== "off" ? ["vortex"] : []),
    "trajectoryScore",
    ...(observeTraceId === null ? ["observeTraceId"] : []),
  ];
  return {
    rule: solve.rule,
    batch: solve.batchId,
    files: [...solve.diff.files],
    idempotencyKey: solve.idempotencyKey,
    verdict: accepted ? "accepted" : "refused",
    reason,
    checks: (v?.checks ?? []).map((c) => ({ ...c })),
    sonarAnalysisId: sonar?.after.analysisId ?? null,
    sonarTaskIds: { before: sonar?.before.taskId ?? null, after: sonar?.after.taskId ?? null },
    violations: { before: sonar?.delta.ruleBefore ?? null, after: sonar?.delta.ruleAfter ?? null },
    prGate: accepted ? "pending" : "none",
    prNumber: null,
    omegaRunId: input.omegaRunId,
    verifiedTreeRunId: v?.treeRunId ?? null,
    observeTraceId,
    tirionSessionId: solve.tirionSessionId,
    model: solve.model,
    vortex: {
      phase: solve.vortex.phase,
      introduced: solve.vortex.introduced,
      solvedByVortex: solve.vortex.solvedByVortex,
      leftAfterFreshAnalysis: sonar?.delta.ruleAfter ?? null,
    },
    tests: v?.tests === null || v?.tests === undefined ? null : { ...v.tests },
    trajectoryScore: null,
    costUsd: solve.costUsd,
    diff: { added: solve.diff.added, removed: solve.diff.removed },
    pending,
    createdAt: (input.now?.() ?? new Date()).toISOString(),
  };
}

export function receiptPath(nightDir: string, batch: string): string {
  return join(nightDir, RECEIPTS_DIR, `${batch}.json`);
}

/** Writes a receipt into the night folder. Pass a scrub to keep the target's name out of it. */
export async function writeReceipt(nightDir: string, receipt: Receipt, scrub: (text: string) => string = (t) => t): Promise<string> {
  const valid = receiptSchema.parse(JSON.parse(scrub(JSON.stringify(receipt))));
  await mkdir(join(nightDir, RECEIPTS_DIR), { recursive: true });
  const path = receiptPath(nightDir, valid.batch);
  await writeFileAtomic(path, `${JSON.stringify(valid, null, 2)}\n`);
  return path;
}

export async function readReceipts(nightDir: string): Promise<Receipt[]> {
  let names: string[];
  try {
    names = await readdir(join(nightDir, RECEIPTS_DIR));
  } catch {
    return [];
  }
  const receipts: Receipt[] = [];
  for (const name of names.filter((n) => n.endsWith(".json")).sort((a, b) => a.localeCompare(b))) {
    receipts.push(receiptSchema.parse(JSON.parse(await readFile(join(nightDir, RECEIPTS_DIR, name), "utf8"))));
  }
  return receipts;
}
