import type { Metadata } from "next";
import { ChainStrip } from "@/components/ChainStrip";
import { Empty, LoadError } from "@/components/Empty";
import { StateWord } from "@/components/Glyph";
import { LogSearch, type LogNight } from "@/components/LogSearch";
import { clock, dateTime, hoursMinutes, num, plural, ZONE_LABEL } from "@/lib/format";
import { loadSite, nightLabel, type NightView } from "@/lib/site";

export const metadata: Metadata = { title: "Log" };

function chainLine(n: NightView): string {
  const state = n.chain.ok ? "Chain verified" : `Chain broken at ${n.chain.brokenAt ?? "an unknown entry"}`;
  return `${state}, ${num(n.chain.entries)} entries, ${hoursMinutes(n.unattendedMs)} unattended, ${plural(n.humanInputs, "human input event")}`;
}

export default function Log() {
  const loaded = loadSite();
  if (loaded.site === null) return <LoadError message={loaded.error} />;
  const { nights } = loaded.site;
  const latest = nights[0];
  const searchable: LogNight[] = nights.map((n) => ({ name: n.name, label: nightLabel(n), entries: n.log.map((e) => ({ ...e, time: clock(e.at) })) }));
  return (
    <>
      <header className="page-head">
        <span className="label">Log</span>
        <h1 className="page-title">{latest === undefined ? "No log yet" : chainLine(latest)}</h1>
        {latest === undefined ? null : <p className="quiet">{`${nightLabel(latest)}. Check any night yourself with npm run verify-log.`}</p>}
      </header>
      {latest === undefined ? (
        <Empty>The hash chained log of each night appears here once its morning report is written.</Empty>
      ) : (
        <>
          <section className="stack" aria-labelledby="chain">
            <h2 className="section-title" id="chain">How the chain holds</h2>
            <p className="quiet">Each entry stores the hash of the one before it. Change any entry and every hash after it stops matching, which npm run verify-log reports.</p>
            <ChainStrip entries={latest.log} />
          </section>
          <section className="stack ruled" aria-labelledby="stretches">
            <h2 className="section-title" id="stretches">Unattended stretches</h2>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Night</th>
                    <th scope="col">Chain</th>
                    <th scope="col">Run</th>
                    <th scope="col">From</th>
                    <th scope="col">To</th>
                    <th scope="col" className="right">Longest unattended</th>
                    <th scope="col">Ended</th>
                  </tr>
                </thead>
                <tbody>
                  {nights.flatMap((n) =>
                    n.stretches.map((s) => (
                      <tr key={`${n.name}-${s.runId}`}>
                        <td><a href={n.ledgerUrl}>{nightLabel(n)}</a></td>
                        <td>{n.chain.ok ? <StateWord kind="accepted">Verified</StateWord> : <StateWord kind="refused">Broken</StateWord>}</td>
                        <td className="mono">{s.runId}</td>
                        <td className="num">{dateTime(s.start)}</td>
                        <td className="num">{clock(s.end)}</td>
                        <td className="right num">{hoursMinutes(s.longestUnattendedMs)}</td>
                        <td>{s.finished === "completed" ? "completed" : s.finished === "failed" ? "failed" : "stopped, picked up by the next run"}</td>
                      </tr>
                    )),
                  )}
                </tbody>
              </table>
            </div>
            <p className="label">{`Times in ${ZONE_LABEL}`}</p>
          </section>
          <section className="stack ruled" aria-labelledby="entries">
            <h2 className="section-title" id="entries">Entries</h2>
            <LogSearch nights={searchable} />
          </section>
        </>
      )}
    </>
  );
}
