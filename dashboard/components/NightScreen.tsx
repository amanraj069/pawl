import Link from "next/link";
import type { NightView, Site } from "@/lib/site";
import { clock, hoursMinutes, plural, ZONE_LABEL, usd } from "@/lib/format";
import { nightLabel } from "@/lib/site";
import { BatchTable, type BatchRow } from "./BatchTable";
import { Empty } from "./Empty";
import { Handover, PhoneShot } from "./Handover";
import { Timeline } from "./Timeline";

function rows(night: NightView): BatchRow[] {
  return night.batches.map((b) => ({ batch: b.batch, time: clock(b.at), rule: b.rule, files: b.files.length, checks: b.checks, verdict: b.verdict, cost: usd(b.costUsd) }));
}

export function NightScreen({ site, night }: { readonly site: Site; readonly night: NightView }) {
  const n = night.numbers;
  return (
    <>
      <nav aria-label="Runs">
        <ul className="run-links">
          {site.nights.map((x) => (
            <li key={x.name}>
              <Link href={`/night/${x.name}/`} aria-current={x.name === night.name ? "page" : undefined}>{nightLabel(x)}</Link>
            </li>
          ))}
        </ul>
      </nav>
      <header className="page-head">
        <span className="label">{nightLabel(night)}</span>
        <h1 className="page-title">{`${plural(night.batches.length, "batch", "batches")} from ${clock(night.openedAt)} to ${clock(night.closedAt)} ${ZONE_LABEL}`}</h1>
        <p className="quiet">
          {`${plural(n.accepted, "fix", "fixes")} proved, ${plural(n.refused, "refusal")}, ${usd(n.costUsd)} spent, ${hoursMinutes(night.unattendedMs)} unattended, ${night.crashes.length === 0 ? "no crash" : `${plural(night.crashes.length, "crash", "crashes")} recovered`}.`}
          {night.closeReason === null ? null : ` The window closed because ${night.closeReason}.`}
        </p>
      </header>
      <div className="handover-row">
        <Handover night={night} more="#batches" />
        <PhoneShot night={night} />
      </div>
      <Timeline night={night} />
      <section className="stack" aria-labelledby="batches">
        <h2 className="section-title" id="batches">Batches</h2>
        {night.batches.length === 0 ? <Empty>No batch ran this night.</Empty> : <BatchTable night={night.name} rows={rows(night)} />}
        <p className="label">Checks: A anti gaming, S scope, B build, T tests, Q SonarQube, E eval</p>
      </section>
    </>
  );
}
