// The shapes the dashboard reads. No crew code is imported here, so the dashboard can type check against it alone.
import { z } from "zod";

export const PLUG_TEST_FILE = "plug-test.json";

/** A receipt as src/receipts.ts writes it. */
export interface ReceiptView {
  readonly rule: string;
  readonly batch: string;
  readonly files: readonly string[];
  readonly idempotencyKey: string;
  readonly verdict: "accepted" | "refused";
  readonly reason: string | null;
  readonly checks: readonly { readonly name: string; readonly status: "passed" | "failed" | "skipped"; readonly evidence: string }[];
  readonly sonarAnalysisId: string | null;
  readonly sonarTaskIds: { readonly before: string | null; readonly after: string | null };
  readonly violations: { readonly before: number | null; readonly after: number | null };
  readonly prGate: string;
  readonly prNumber: number | null;
  readonly omegaRunId: string;
  readonly verifiedTreeRunId: string | null;
  readonly observeTraceId: string | null;
  readonly tirionSessionId: string | null;
  readonly model: string | null;
  readonly vortex: { readonly phase: string; readonly introduced: number | null; readonly solvedByVortex: number | null; readonly leftAfterFreshAnalysis: number | null };
  readonly tests: { readonly specsRun: number; readonly testsRun: number; readonly passed: number } | null;
  readonly trajectoryScore: number | null;
  readonly costUsd: number | null;
  readonly diff: { readonly added: number; readonly removed: number };
  readonly pending: readonly string[];
  readonly createdAt: string;
}

export type RuleStateView = "probation" | "promoted" | "demoted" | "enforced";

/** A move on the trust ladder as src/ladder.ts records it. */
export interface MoveView {
  readonly rule: string;
  readonly from: RuleStateView | null;
  readonly to: RuleStateView;
  readonly at: string;
  readonly reason: string;
  readonly evidence: { readonly fixes: readonly string[]; readonly receipts: readonly string[]; readonly prNumbers: readonly number[]; readonly promotionDecisionId: string | null };
}

/** One run's unattended stretch as src/ledger.ts sums it up. */
export interface RunStretchView {
  readonly runId: string;
  readonly start: string;
  readonly end: string;
  readonly durationMs: number;
  readonly resumes: number;
  readonly finished: "completed" | "failed" | "open";
  readonly humanInputs: number;
  readonly longestUnattendedMs: number;
}

// The plug test's saved result

const verdictSchema = z.enum(["pass", "fail", "not needed"]);

const roundSchema = z.strictObject({
  point: z.string(),
  killed: z.boolean(),
  finished: verdictSchema,
  noRerun: verdictSchema,
  noDuplicatePr: verdictSchema,
  leaseReturned: verdictSchema,
  analysisPolled: verdictSchema,
  problems: z.array(z.string()),
});

export const plugTestResultSchema = z.strictObject({
  mode: z.literal("quick"),
  doubles: z.array(z.string()),
  startedAt: z.iso.datetime(),
  finishedAt: z.iso.datetime(),
  runsAsked: z.int().positive(),
  cleanRuns: z.int().nonnegative(),
  passed: z.boolean(),
  runs: z.array(z.strictObject({ run: z.int().positive(), rounds: z.array(roundSchema) })),
});
export type PlugTestResult = z.infer<typeof plugTestResultSchema>;

// What the screens show

export type CheckStatus = "passed" | "failed" | "skipped" | "not run";

export interface CheckCell {
  readonly letter: string;
  readonly name: string;
  readonly status: CheckStatus;
  readonly evidence: string | null;
}

export interface BatchView {
  readonly batch: string;
  readonly rule: string;
  readonly files: readonly string[];
  readonly verdict: "accepted" | "refused";
  readonly reason: string | null;
  readonly at: string;
  readonly checks: readonly CheckCell[];
  readonly costUsd: number | null;
  readonly prNumber: number | null;
  readonly diff: { readonly added: number; readonly removed: number } | null;
  readonly reviewMinutes: number | null;
  readonly receiptUrl: string | null;
  readonly receipt: ReceiptView | null;
  readonly patch: string | null;
}

export interface CrashView {
  readonly stoppedAt: string;
  readonly resumedAt: string;
}

export interface ActivationView {
  readonly rule: string;
  readonly eslintRule: string | null;
  readonly ready: boolean;
  readonly reason: string | null;
  readonly prNumber: number | null;
  readonly violationsOnMain: number | null;
  readonly createdAt: string | null;
}

export interface LogEntryView {
  readonly index: number;
  readonly at: string;
  readonly action: string;
  readonly decision: string;
  readonly details: string;
  /** This entry's hash and the hash it links back to, so the chain can be shown. */
  readonly hash: string;
  readonly previousHash: string | null;
}

export interface NightNumbers {
  readonly accepted: number;
  readonly refused: number;
  readonly removed: number;
  readonly rules: number;
  readonly costUsd: number;
  readonly unknownCost: number;
  readonly perFixUsd: number | null;
  readonly promoted: number;
  readonly demoted: number;
  readonly reviewMinutes: number;
}

/** One line of what went wrong. The same problem many times is one line with its count. */
export interface Problem {
  readonly text: string;
  readonly count: number;
}

/** The morning handover of a night, written once by src/handover.ts so every place tells it the same way. */
export interface HandoverView {
  readonly greeting: string;
  readonly done: string;
  readonly needsYou: string;
  readonly problems: readonly Problem[];
  readonly ladder: readonly { readonly rule: string; readonly to: "promoted" | "demoted" }[];
  readonly shift: string;
  /** The Telegram message, ready to paste into Slack or Discord too. */
  readonly phone: string;
  /** What the voice note says. */
  readonly voice: string;
}

export interface NightView {
  readonly name: string;
  readonly trial: boolean;
  readonly title: string;
  readonly verdict: string;
  readonly reportUrl: string;
  readonly ledgerUrl: string;
  readonly receiptsUrl: string;
  readonly openedAt: string;
  readonly closesAt: string;
  readonly closedAt: string;
  readonly closeReason: string | null;
  readonly numbers: NightNumbers;
  readonly batches: readonly BatchView[];
  readonly limits: readonly string[];
  /** Failed steps, crashes and waits from the run log, in plain words. */
  readonly stepProblems: readonly string[];
  readonly activations: readonly ActivationView[];
  readonly moves: readonly MoveView[];
  readonly vortex: string;
  readonly trajectory: readonly { readonly rule: string; readonly mean: number; readonly runs: number }[];
  readonly crashes: readonly CrashView[];
  readonly chain: { readonly ok: boolean; readonly entries: number; readonly brokenAt: string | null };
  readonly unattendedMs: number;
  readonly humanInputs: number;
  readonly stretches: readonly RunStretchView[];
  readonly log: readonly LogEntryView[];
  readonly handover: HandoverView;
}

/** A human decision on one fix, as the record decisions workflow writes it to ladder.json. */
export interface DecisionView {
  readonly rule: string;
  readonly night: string | null;
  readonly batch: string;
  readonly prNumber: number | null;
  readonly verdict: "accepted" | "rejected" | "reverted";
  readonly source: string;
  readonly decidedAt: string;
}

export interface RuleView {
  readonly rule: string;
  readonly name: string | null;
  readonly impact: string | null;
  readonly state: RuleStateView;
  readonly accepted: number;
  readonly reviewed: number;
  readonly reverted: number;
  readonly planned: { readonly violations: number; readonly files: number; readonly night: string; readonly at: string } | null;
  readonly activation: (ActivationView & { readonly night: string }) | null;
  readonly moves: readonly MoveView[];
}

export interface Site {
  readonly builtAt: string;
  readonly repo: string;
  readonly timeZone: string;
  readonly nights: readonly NightView[];
  readonly rules: readonly RuleView[];
  /** Every decision on the ladder, newest first. */
  readonly decisions: readonly DecisionView[];
  readonly ladderUrl: string;
  readonly plugTest: PlugTestResult | null;
  readonly plugTestUrl: string;
  readonly settings: {
    readonly safetyFile: string;
    readonly configUrl: string;
    readonly evals: { readonly setOn: string; readonly thresholds: Readonly<Record<string, number>> } | null;
    readonly maxPrsPerNight: number;
    /** The tool firewall: every other tool is denied. */
    readonly firewall: { readonly allow: readonly string[]; readonly morningOnly: readonly string[] };
    readonly budget: { readonly maxRunUsdPerNight: number; readonly maxRunUsdPerRule: number };
  };
  /** Files that could not be read, shown as the error state instead of being skipped quietly. */
  readonly problems: readonly string[];
}
