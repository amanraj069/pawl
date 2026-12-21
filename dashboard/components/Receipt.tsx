import type { BatchView, DecisionView, NightView } from "@/lib/site";
import { date, dateTime, usd, ZONE_LABEL } from "@/lib/format";
import { StateTag } from "./Glyph";
import { MidCut } from "./MidCut";

function Line({ label, children }: { readonly label: string; readonly children: React.ReactNode }) {
  return (
    <div className="leader">
      <span>{label}</span>
      <span className="dots" aria-hidden="true" />
      <span className="value">{children}</span>
    </div>
  );
}

function pendingOr(value: string | number | null | undefined, pending: boolean): string {
  if (pending || value === null || value === undefined) return "pending";
  return String(value);
}

/** The receipt: every proof in the chain as a label and a value, with the verdict at the bottom. */
function verdictWords(batch: BatchView, decision: DecisionView | null): string {
  if (batch.verdict === "refused") return "Refused";
  if (decision === null) return "Proved, pending your merge";
  if (decision.verdict === "accepted") return `Proved, ${decision.source === "merge" ? "merged" : "accepted"} by you on ${date(decision.decidedAt)}`;
  return `Proved, ${decision.verdict} by you on ${date(decision.decidedAt)}`;
}

export function Receipt({ night, batch, decision = null }: { readonly night: NightView; readonly batch: BatchView; readonly decision?: DecisionView | null }) {
  const r = batch.receipt;
  const pending = new Set(r?.pending ?? []);
  return (
    <div className="receipt" aria-label={`Receipt for ${batch.batch}`}>
      <Line label="Batch">{batch.batch}</Line>
      <Line label="Rule">{batch.rule}</Line>
      <Line label="Night">{night.name}</Line>
      <Line label="Files">{batch.files.length === 0 ? "none" : batch.files.length}</Line>
      {r === null ? (
        <Line label="Receipt">none, the batch stopped before it had one</Line>
      ) : (
        <>
          <Line label="Idempotency key">{r.idempotencyKey}</Line>
          <Line label="Violations before">{pendingOr(r.violations.before, false)}</Line>
          <Line label="Violations after">{pendingOr(r.violations.after, false)}</Line>
          <Line label="SonarQube analysis">{r.sonarAnalysisId === null ? "pending" : <MidCut value={r.sonarAnalysisId} keep={8} />}</Line>
          <Line label="Analysis task before">{r.sonarTaskIds.before === null ? "pending" : <MidCut value={r.sonarTaskIds.before} keep={8} />}</Line>
          <Line label="Analysis task after">{r.sonarTaskIds.after === null ? "pending" : <MidCut value={r.sonarTaskIds.after} keep={8} />}</Line>
          <Line label="Tests">{r.tests === null ? "not run" : `${String(r.tests.passed)} of ${String(r.tests.testsRun)} in ${String(r.tests.specsRun)} specs`}</Line>
          <Line label="Tirion session">{pendingOr(r.tirionSessionId, false)}</Line>
          <Line label="Model">{pendingOr(r.model, false)}</Line>
          <Line label="Omega run">
            <a href={night.ledgerUrl}>{r.omegaRunId}</a>
          </Line>
          <Line label="Verified task tree">{r.verifiedTreeRunId === null ? "pending" : <MidCut value={r.verifiedTreeRunId} keep={8} />}</Line>
          <Line label="Observe trace">{pendingOr(r.observeTraceId, pending.has("observeTraceId"))}</Line>
          <Line label="Vortex">{r.vortex.introduced === null ? r.vortex.phase : `introduced ${String(r.vortex.introduced)}, solved ${String(r.vortex.solvedByVortex ?? 0)}`}</Line>
          <Line label="Trajectory score">{pendingOr(r.trajectoryScore, pending.has("trajectoryScore"))}</Line>
          <Line label="Target app PR">{r.prNumber === null ? "not opened" : `#${String(r.prNumber)}`}</Line>
          <Line label="PR gate">{pendingOr(r.prGate, pending.has("prGate"))}</Line>
          <Line label="Diff">{`${String(r.diff.added)} added, ${String(r.diff.removed)} removed`}</Line>
          <Line label="Cost">{usd(r.costUsd)}</Line>
          <Line label="Written">{`${dateTime(r.createdAt)} ${ZONE_LABEL}`}</Line>
          <Line label="Receipt file">{batch.receiptUrl === null ? "none" : <a href={batch.receiptUrl}>{`${batch.batch}.json`}</a>}</Line>
        </>
      )}
      {batch.reason === null ? null : <Line label="Reason">{batch.reason}</Line>}
      <div style={{ paddingTop: 12 }}>
        <StateTag kind={batch.verdict === "refused" || (decision !== null && decision.verdict !== "accepted") ? "refused" : "accepted"}>{verdictWords(batch, decision)}</StateTag>
      </div>
    </div>
  );
}
