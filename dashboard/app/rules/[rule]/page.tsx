import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Empty, LoadError } from "@/components/Empty";
import { StateTag, StateWord } from "@/components/Glyph";
import { RatchetTrack } from "@/components/RatchetTrack";
import { clock, date, num, usd } from "@/lib/format";
import { staticRules } from "@/lib/params";
import { nextStep, stateKind, stateWord, violationsLine } from "@/lib/rules";
import { allBatches, decisionFor, loadSite, nightLabel, ruleSlug, type DecisionView } from "@/lib/site";

export const dynamicParams = false;

type Params = Promise<{ rule: string }>;

export function generateStaticParams(): { rule: string }[] {
  return staticRules();
}

export async function generateMetadata({ params }: { readonly params: Params }): Promise<Metadata> {
  return { title: `Rule ${(await params).rule}` };
}

function DecisionCell({ decision, prNumber }: { readonly decision: DecisionView | null; readonly prNumber: number | null }) {
  if (decision !== null) {
    const word = decision.verdict === "accepted" ? (decision.source === "merge" ? "Merged" : "Accepted") : decision.verdict === "reverted" ? "Reverted" : "Rejected";
    return <StateWord kind={decision.verdict === "accepted" ? "accepted" : "refused"}>{`${word} ${date(decision.decidedAt)}`}</StateWord>;
  }
  return prNumber === null ? <span className="quiet">no PR</span> : <StateWord kind="pending">Waiting for you</StateWord>;
}

export default async function RulePage({ params }: { readonly params: Params }) {
  const { rule: slug } = await params;
  const loaded = loadSite();
  if (loaded.site === null) return <LoadError message={loaded.error} />;
  const site = loaded.site;
  const rule = site.rules.find((r) => ruleSlug(r.rule) === slug);
  if (rule === undefined) notFound();
  const fixes = allBatches(site).filter((x) => x.batch.rule === rule.rule);
  const cost = fixes.reduce((a, x) => a + (x.batch.costUsd ?? 0), 0);
  return (
    <>
      <header className="page-head">
        <span className="label"><Link href="/rules/">Rules</Link></span>
        <h1 className="page-title mono">{rule.rule}</h1>
        <div className="row">
          <StateTag kind={stateKind(rule.state)}>{stateWord(rule.state)}</StateTag>
          {rule.name === null ? null : <span className="quiet">{rule.name}</span>}
        </div>
      </header>
      <div className="split">
        <div className="stack-lg">
          <section className="stack" aria-labelledby="track">
            <h2 className="section-title" id="track">On the ratchet</h2>
            <RatchetTrack rule={rule} />
            <p>{nextStep(rule)}</p>
          </section>
          <section className="stack" aria-labelledby="fixes">
            <h2 className="section-title" id="fixes">{`Every batch for this rule (${num(fixes.length)})`}</h2>
            {fixes.length === 0 ? (
              <Empty>No batch has run for this rule yet.</Empty>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th scope="col">Run</th>
                      <th scope="col">Batch</th>
                      <th scope="col">Verdict</th>
                      <th scope="col">PR</th>
                      <th scope="col">Your decision</th>
                      <th scope="col">Receipt</th>
                    </tr>
                  </thead>
                  <tbody>
                    {fixes.map(({ night, batch }) => (
                      <tr key={`${night.name}/${batch.batch}`}>
                        <td><Link href={`/night/${night.name}/`}>{nightLabel(night)}</Link><span className="sub">{`${date(batch.at)} ${clock(batch.at)}`}</span></td>
                        <td className="mono num">{batch.batch}</td>
                        <td><StateWord kind={batch.verdict === "accepted" ? "accepted" : "refused"}>{batch.verdict === "accepted" ? "Proved" : "Refused"}</StateWord></td>
                        <td className="num">{batch.prNumber === null ? <span className="quiet">none</span> : `#${String(batch.prNumber)}`}</td>
                        <td>{batch.verdict === "accepted" ? <DecisionCell decision={decisionFor(site, night.name, batch.batch)} prNumber={batch.prNumber} /> : <span className="quiet">{batch.reason ?? "refused"}</span>}</td>
                        <td><Link href={`/receipts/${night.name}/${batch.batch}/`}>Open</Link></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
          <section className="stack" aria-labelledby="moves">
            <h2 className="section-title" id="moves">Moves on the ladder</h2>
            {rule.moves.length === 0 ? (
              <Empty>No move recorded yet.</Empty>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th scope="col">Date</th>
                      <th scope="col">Move</th>
                      <th scope="col">Why</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rule.moves.map((m) => (
                      <tr key={`${m.at}${m.to}`}>
                        <td className="num">{date(m.at)}</td>
                        <td>{m.from === null ? `Joined on ${stateWord(m.to).toLowerCase()}` : `${stateWord(m.from)} to ${stateWord(m.to).toLowerCase()}`}</td>
                        <td className="what">{m.reason}{m.evidence.prNumbers.length === 0 ? "" : `, PRs ${m.evidence.prNumbers.map((p) => `#${String(p)}`).join(", ")}`}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
        <dl className="stack" style={{ margin: 0, gap: 16 }}>
          <div>
            <dt className="label">Fixes accepted</dt>
            <dd className="big" style={{ margin: 0 }}>{`${num(rule.accepted)} of ${num(rule.reviewed)}`}</dd>
          </div>
          <div>
            <dt className="label">Impact</dt>
            <dd style={{ margin: 0 }}>{rule.impact === null ? "not in a plan yet" : rule.impact.replace(":", ", ").toLowerCase()}</dd>
          </div>
          <div>
            <dt className="label">Violations when planned</dt>
            <dd style={{ margin: 0 }} className="num">{violationsLine(rule)}</dd>
          </div>
          <div>
            <dt className="label">Switching on</dt>
            <dd style={{ margin: 0 }}>{rule.activation === null ? "Not checked yet" : rule.activation.ready ? `Ready, activation PR ${rule.activation.prNumber === null ? "not opened yet" : `#${String(rule.activation.prNumber)}`}` : `Not ready, ${rule.activation.reason ?? "no reason recorded"}`}</dd>
          </div>
          <div>
            <dt className="label">Spent on this rule</dt>
            <dd style={{ margin: 0 }} className="num">{usd(cost)}</dd>
          </div>
          <div>
            <dt className="label">Source</dt>
            <dd style={{ margin: 0 }}><a href={site.ladderUrl}>ladder.json</a></dd>
          </div>
        </dl>
      </div>
    </>
  );
}
