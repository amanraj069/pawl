import Link from "next/link";
import type { NightView, Site } from "@/lib/site";
import { clock, ZONE_LABEL, usd } from "@/lib/format";
import { nightLabel } from "@/lib/site";
import { BatchTable, type BatchRow } from "./BatchTable";
import { Empty } from "./Empty";
import { Timeline } from "./Timeline";

function rows(night: NightView): BatchRow[] {
  return night.batches.map((b) => ({ batch: b.batch, time: clock(b.at), rule: b.rule, files: b.files.length, checks: b.checks, verdict: b.verdict, cost: usd(b.costUsd) }));
}

export function NightScreen({ site, night }: { readonly site: Site; readonly night: NightView }) {
  const others = site.nights.filter((n) => n.name !== night.name);
  return (
    <>
      <header className="page-head">
        <span className="label">{nightLabel(night)}</span>
        <h1 className="page-title">{`${String(night.batches.length)} batches from ${clock(night.openedAt)} to ${clock(night.closedAt)} ${ZONE_LABEL}`}</h1>
        {night.closeReason === null ? null : <p className="quiet">{`The window closed because ${night.closeReason}`}</p>}
      </header>
      <Timeline night={night} />
      <section className="stack" aria-labelledby="batches">
        <h2 className="section-title" id="batches">Batches</h2>
        {night.batches.length === 0 ? <Empty>No batch ran this night.</Empty> : <BatchTable night={night.name} rows={rows(night)} />}
        <p className="label">Checks: A anti gaming, S scope, B build, T tests, Q SonarQube, E eval</p>
      </section>
      {others.length === 0 ? null : (
        <section className="stack ruled" aria-labelledby="nights">
          <h2 className="section-title" id="nights">Other nights</h2>
          <ul className="row" style={{ margin: 0, padding: 0, listStyle: "none" }}>
            {others.map((n) => <li key={n.name}><Link href={`/night/${n.name}/`}>{nightLabel(n)}</Link></li>)}
          </ul>
        </section>
      )}
    </>
  );
}
