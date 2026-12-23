import type { Metadata } from "next";
import Link from "next/link";
import { ScoreMeter } from "@/components/Charts";
import { Empty, LoadError, Problems } from "@/components/Empty";
import { Handover } from "@/components/Handover";
import { StateWord } from "@/components/Glyph";
import { Stat } from "@/components/Stat";
import { Timeline } from "@/components/Timeline";
import { clock, date, hoursMinutes, limitLine, num, plural, usd, ZONE_LABEL } from "@/lib/format";
import { decisionFor, latestNight, loadSite, nightLabel, rulePath, type ActivationView, type BatchView, type DecisionView, type NightView, type Site } from "@/lib/site";

export const metadata: Metadata = { title: "Morning" };

function Decision({ decision }: { readonly decision: DecisionView | null }) {
  if (decision === null) return <StateWord kind="pending">Waiting</StateWord>;
  const word = decision.verdict === "accepted" ? (decision.source === "merge" ? "Merged" : "Accepted") : decision.verdict === "reverted" ? "Reverted" : "Rejected";
  return (
    <span title={`${word} on ${date(decision.decidedAt)}`}>
      <StateWord kind={decision.verdict === "accepted" ? "accepted" : "refused"}>{word}</StateWord>
    </span>
  );
}

function FileCell({ files }: { readonly files: readonly string[] }) {
  const [first, ...rest] = files;
  if (first === undefined) return <span className="quiet">none</span>;
  return (
    <span>
      <span className="mono" title={files.join("\n")}>{first.split("/").at(-1)}</span>
      {rest.length === 0 ? null : <span className="quiet">{` and ${String(rest.length)} more`}</span>}
    </span>
  );
}

function DecideTable({ site, night, fixes }: { readonly site: Site; readonly night: NightView; readonly fixes: readonly BatchView[] }) {
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th scope="col">Rule</th>
            <th scope="col">File</th>
            <th scope="col" className="right">Diff</th>
            <th scope="col" className="right">Review</th>
            <th scope="col">Receipt</th>
            <th scope="col">Target app PR</th>
          </tr>
        </thead>
        <tbody>
          {fixes.map((b) => (
            <tr key={b.batch}>
              <td className="mono"><Link href={rulePath(b.rule)}>{b.rule}</Link></td>
              <td><FileCell files={b.files} /></td>
              <td className="right num" title={b.diff === null ? undefined : `${String(b.diff.added)} added, ${String(b.diff.removed)} removed`}>{b.diff === null ? "" : `${String(b.diff.added + b.diff.removed)} lines`}</td>
              <td className="right num">{b.reviewMinutes === null ? "" : `${String(b.reviewMinutes)} min`}</td>
              <td><Link href={`/receipts/${night.name}/${b.batch}/`}>{b.batch}</Link></td>
              <td className="num">
                {b.prNumber === null ? <span className="quiet">not opened</span> : `#${String(b.prNumber)}`}
                <span className="sub"><Decision decision={decisionFor(site, night.name, b.batch)} /></span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Activation({ items }: { readonly items: readonly ActivationView[] }) {
  if (items.length === 0) return <Empty>No rule is ready to switch on yet. A rule is asked about once it has no open violations left on main.</Empty>;
  return (
    <ul className="stack" style={{ margin: 0, paddingLeft: 16 }}>
      {items.map((a) =>
        a.ready && a.prNumber !== null ? (
          <li key={a.rule}>
            <StateWord kind="promoted">Ready</StateWord>{" "}
            <span className="mono">{a.rule}</span> has no open violation on main. Merge target app PR #{a.prNumber} to turn <span className="mono">{a.eslintRule ?? a.rule}</span> on as an error.
          </li>
        ) : (
          <li key={a.rule}>
            <StateWord kind="pending">Not ready</StateWord> <span className="mono">{a.rule}</span>: {a.reason ?? "no reason recorded"}
          </li>
        ),
      )}
    </ul>
  );
}

function Refusals({ night }: { readonly night: NightView }) {
  const refused = night.batches.filter((b) => b.verdict === "refused");
  return (
    <section className="stack ruled" aria-labelledby="refusals">
      <h2 className="section-title" id="refusals">{`Refusals (${String(refused.length)})`}</h2>
      {refused.length === 0 ? (
        <Empty>No refusals this night.</Empty>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th scope="col">Batch</th>
                <th scope="col">Rule</th>
                <th scope="col">Reason</th>
              </tr>
            </thead>
            <tbody>
              {refused.map((b) => (
                <tr key={b.batch}>
                  <td><Link href={`/receipts/${night.name}/${b.batch}/`}>{b.batch}</Link></td>
                  <td className="mono">{b.rule}</td>
                  <td>{b.reason ?? "no reason recorded"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function Quality({ night, minScore }: { readonly night: NightView; readonly minScore: number | null }) {
  return (
    <section className="stack ruled" aria-labelledby="quality">
      <h2 className="section-title" id="quality">Agent quality</h2>
      <p className="quiet">{`Vortex: ${night.vortex}`}</p>
      {night.trajectory.length === 0 ? (
        <Empty>Trajectory scores: none recorded this night. They start once the eval thresholds are written down.</Empty>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th scope="col">Rule</th>
                <th scope="col">{minScore === null ? "Average trajectory score" : `Average trajectory score, the mark is the ${String(minScore)} threshold`}</th>
                <th scope="col" className="right">Runs</th>
              </tr>
            </thead>
            <tbody>
              {night.trajectory.map((t) => (
                <tr key={t.rule}>
                  <td className="mono">{t.rule}</td>
                  <td>
                    <span className="cell-chart num">
                      <ScoreMeter score={t.mean} threshold={minScore} />
                      {t.mean.toFixed(2)}
                    </span>
                  </td>
                  <td className="right num">{num(t.runs)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/** Violations removed by this night's proved fixes, split by whether you have merged them yet. */
function removedSplit(site: Site, night: NightView): { merged: number; pending: number } {
  let merged = 0;
  let pending = 0;
  for (const b of night.batches) {
    const v = b.receipt?.violations;
    if (b.verdict !== "accepted" || v === undefined || v.before === null || v.after === null) continue;
    if (decisionFor(site, night.name, b.batch)?.verdict === "accepted") merged += v.before - v.after;
    else pending += v.before - v.after;
  }
  return { merged, pending };
}

function Rail({ site, night, ladderUrl }: { readonly site: Site; readonly night: NightView; readonly ladderUrl: string }) {
  const n = night.numbers;
  const split = removedSplit(site, night);
  return (
    <aside className="stats" aria-label="The night in numbers">
      <Stat value={num(n.removed)} label={`violations removed, ${num(split.merged)} merged, ${num(split.pending)} pending your merge`} source="Receipts with the fresh analysis" href={night.receiptsUrl} />
      <Stat value={num(n.promoted)} label={`rules promoted, ${String(n.demoted)} demoted`} source="ladder.json" href={ladderUrl} />
      <Stat value={usd(n.perFixUsd)} label={`per verified fix, ${usd(n.costUsd)} in total`} source="Cost in each receipt" href={night.receiptsUrl} />
      <Stat value={hoursMinutes(night.unattendedMs)} label={`unattended, ${plural(night.humanInputs, "human input event")}`} source="Hash chained log" href={night.ledgerUrl} />
      <div className="stack" style={{ gap: 8 }}>
        <span className="label">{`Limits hit (${String(night.limits.length)})`}</span>
        {night.limits.length === 0 ? <span className="quiet">None</span> : night.limits.map((l) => <span key={l}>{limitLine(l)}</span>)}
      </div>
    </aside>
  );
}

/** Rules an earlier night proved ready whose activation PR still waits for a merge. */
function stillWaiting(site: Site, night: NightView): NightView["activations"] {
  if (site.nights[0]?.name !== night.name) return [];
  return site.rules.flatMap((r) => (r.activation !== null && r.activation.ready && r.state !== "enforced" && r.activation.night !== night.name ? [r.activation] : []));
}

export default function Morning() {
  const loaded = loadSite();
  if (loaded.site === null) return <LoadError message={loaded.error} />;
  const site = loaded.site;
  const night = latestNight(site);
  if (night === null) {
    return (
      <div className="stack">
        <span className="label">Morning</span>
        <h1 className="page-title">No night has run yet</h1>
        <Empty>The first morning report appears here after the first night closes at 07:00 IST.</Empty>
        <Problems problems={loaded.site.problems} />
      </div>
    );
  }
  const fixes = night.batches.filter((b) => b.verdict === "accepted");
  const waiting = fixes.filter((b) => decisionFor(site, night.name, b.batch) === null).length;
  const refusedCount = night.batches.filter((b) => b.verdict === "refused").length;
  const decided = fixes.length - waiting;
  const headline =
    fixes.length === 0
      ? `No fix proved, ${plural(refusedCount, "batch", "batches")} refused with a reason`
      : `${plural(fixes.length, "fix", "fixes")} proved, ${waiting === 0 ? `all ${String(fixes.length)} decided by you` : `${String(waiting)} waiting for you, ${String(decided)} decided`}, ${plural(refusedCount, "refusal")} with a reason`;
  const decideTitle =
    waiting === 0 && fixes.length > 0
      ? "Fixes from this run"
      : `Decide, ${plural(waiting, "fix", "fixes")} waiting, about ${plural(night.numbers.reviewMinutes, "minute")}`;
  return (
    <>
      <header className="page-head">
        <span className="label">{`${nightLabel(night)}, closed at ${clock(night.closedAt)} ${ZONE_LABEL}`}</span>
        <h1 className="page-title">{headline}</h1>
      </header>
      <Handover night={night} />
      <Problems problems={loaded.site.problems} />
      <div className="split">
        <div className="stack-lg">
          <section className="stack" aria-labelledby="decide">
            <h2 className="section-title" id="decide">{decideTitle}</h2>
            {fixes.length === 0 ? (
              <Empty>Nothing to review from this night.</Empty>
            ) : (
              <>
                {waiting === 0 ? null : <p className="quiet">Tick the fixes you accept in the morning report. Merging or closing a draft PR counts the same way.</p>}
                <DecideTable site={site} night={night} fixes={fixes} />
              </>
            )}
          </section>
          <section className="stack" aria-labelledby="activation">
            <h2 className="section-title" id="activation">Switch a rule on</h2>
            <Activation items={[...night.activations, ...stillWaiting(site, night)]} />
          </section>
        </div>
        <Rail site={site} night={night} ladderUrl={site.ladderUrl} />
      </div>
      <Refusals night={night} />
      <Quality night={night} minScore={site.settings.evals?.thresholds["minScore"] ?? null} />
      <section className="stack ruled" aria-labelledby="timeline">
        <h2 className="section-title" id="timeline">Timeline</h2>
        <Timeline night={night} />
      </section>
    </>
  );
}
