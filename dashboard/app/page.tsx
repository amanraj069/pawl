import Link from "next/link";
import { Empty, LoadError, Problems } from "@/components/Empty";
import { StateWord } from "@/components/Glyph";
import { Stat } from "@/components/Stat";
import { Timeline } from "@/components/Timeline";
import { hoursMinutes, num, plural, usd } from "@/lib/format";
import { latestNight, loadSite, nightLabel, type ActivationView, type BatchView, type NightView } from "@/lib/site";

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

function DecideTable({ night, fixes }: { readonly night: NightView; readonly fixes: readonly BatchView[] }) {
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
              <td className="mono">{b.rule}</td>
              <td><FileCell files={b.files} /></td>
              <td className="right num" title={b.diff === null ? undefined : `${String(b.diff.added)} added, ${String(b.diff.removed)} removed`}>{b.diff === null ? "" : `${String(b.diff.added + b.diff.removed)} lines`}</td>
              <td className="right num">{b.reviewMinutes === null ? "" : `${String(b.reviewMinutes)} min`}</td>
              <td><Link href={`/receipts/${night.name}/${b.batch}/`}>{b.batch}</Link></td>
              <td className="num">{b.prNumber === null ? <span className="quiet">not opened</span> : `#${String(b.prNumber)}`}</td>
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

function Quality({ night }: { readonly night: NightView }) {
  return (
    <section className="stack ruled" aria-labelledby="quality">
      <h2 className="section-title" id="quality">Agent quality</h2>
      <p>Vortex: {night.vortex}</p>
      {night.trajectory.length === 0 ? (
        <Empty>Trajectory scores: none recorded this night. They start once the eval thresholds are written down.</Empty>
      ) : (
        <ul style={{ margin: 0, paddingLeft: 16 }}>
          {night.trajectory.map((t) => <li key={t.rule}><span className="mono">{t.rule}</span>: average trajectory score {t.mean} over {plural(t.runs, "run")}</li>)}
        </ul>
      )}
    </section>
  );
}

function Rail({ night, ladderUrl }: { readonly night: NightView; readonly ladderUrl: string }) {
  const n = night.numbers;
  return (
    <aside className="stats" aria-label="The night in numbers">
      <Stat value={num(n.removed)} label="violations removed, pending your merge" source="Receipts with the fresh analysis" href={night.receiptsUrl} />
      <Stat value={num(n.promoted)} label={`rules promoted, ${String(n.demoted)} demoted`} source="ladder.json" href={ladderUrl} />
      <Stat value={usd(n.perFixUsd)} label={`per verified fix, ${usd(n.costUsd)} in total`} source="Cost in each receipt" href={night.receiptsUrl} />
      <Stat value={hoursMinutes(night.unattendedMs)} label={`unattended, ${plural(night.humanInputs, "human input event")}`} source="Hash chained log" href={night.ledgerUrl} />
      <div className="stack" style={{ gap: 8 }}>
        <span className="label">{`Limits hit (${String(night.limits.length)})`}</span>
        {night.limits.length === 0 ? <span className="quiet">None</span> : night.limits.map((l) => <span key={l}>{l}</span>)}
      </div>
    </aside>
  );
}

export default function Morning() {
  const loaded = loadSite();
  if (loaded.site === null) return <LoadError message={loaded.error} />;
  const night = latestNight(loaded.site);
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
  return (
    <>
      <header className="page-head">
        <span className="label">{nightLabel(night)}</span>
        <h1 className="page-title">{night.verdict}</h1>
      </header>
      <Problems problems={loaded.site.problems} />
      <div className="split">
        <div className="stack-lg">
          <section className="stack" aria-labelledby="decide">
            <h2 className="section-title" id="decide">{`Decide, about ${plural(night.numbers.reviewMinutes, "minute")}`}</h2>
            {fixes.length === 0 ? (
              <Empty>Nothing to review from this night.</Empty>
            ) : (
              <>
                <p className="quiet">Tick the fixes you accept in the morning report. Merging or closing a draft PR counts the same way.</p>
                <DecideTable night={night} fixes={fixes} />
              </>
            )}
          </section>
          <section className="stack" aria-labelledby="activation">
            <h2 className="section-title" id="activation">Switch a rule on</h2>
            <Activation items={night.activations} />
            <div>
              <a className="button primary" href={night.reportUrl}>Open morning report</a>
            </div>
          </section>
        </div>
        <Rail night={night} ladderUrl={loaded.site.ladderUrl} />
      </div>
      <Refusals night={night} />
      <Quality night={night} />
      <section className="stack ruled" aria-labelledby="timeline">
        <h2 className="section-title" id="timeline">Timeline</h2>
        <Timeline night={night} />
      </section>
    </>
  );
}
