import type { Metadata } from "next";
import Link from "next/link";
import { Empty, LoadError } from "@/components/Empty";
import { StateTag } from "@/components/Glyph";
import { LadderSummary } from "@/components/LadderSummary";
import { num } from "@/lib/format";
import { nextStep, PROMOTE_AFTER, stateKind, stateWord, violationsLine } from "@/lib/rules";
import { loadSite, rulePath, type RuleView } from "@/lib/site";

export const metadata: Metadata = { title: "Rules" };

const ORDER: Record<RuleView["state"], number> = { enforced: 0, promoted: 1, probation: 2, demoted: 3 };


export default function Rules() {
  const loaded = loadSite();
  if (loaded.site === null) return <LoadError message={loaded.error} />;
  const site = loaded.site;
  const rules = [...site.rules].sort((a, b) => ORDER[a.state] - ORDER[b.state] || b.accepted - a.accepted || a.rule.localeCompare(b.rule));
  const enforced = rules.filter((r) => r.state === "enforced").length;
  return (
    <>
      <header className="page-head">
        <span className="label">Rules</span>
        <h1 className="page-title">{rules.length === 0 ? "No rule is on the ladder yet" : `${num(rules.length)} ${rules.length === 1 ? "rule" : "rules"} on the ladder, ${num(enforced)} switched on for good`}</h1>
        <p className="lede">
          {`Every rule starts on probation. After ${String(PROMOTE_AFTER)} fixes you accepted, Omega's promotion kernel can promote it. A rule is enforced only when you merge its activation PR, and a rejected or reverted fix drops it below the track.`}
        </p>
      </header>
      {rules.length === 0 ? (
        <Empty>A rule joins the ladder on probation the first night the planner picks it.</Empty>
      ) : (
        <>
          <LadderSummary rules={rules} />
          <section className="stack" aria-labelledby="all-rules">
            <h2 className="section-title" id="all-rules">Each rule</h2>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Rule</th>
                    <th scope="col">State</th>
                    <th scope="col" className="right">Accepted</th>
                    <th scope="col">Next step</th>
                    <th scope="col">Violations when planned</th>
                  </tr>
                </thead>
                <tbody>
                  {rules.map((r) => (
                    <tr key={r.rule}>
                      <td className="what">
                        <Link className="mono" href={rulePath(r.rule)}>{r.rule}</Link>
                        {r.name === null ? null : <span className="sub">{r.name}</span>}
                      </td>
                      <td><StateTag kind={stateKind(r.state)}>{stateWord(r.state)}</StateTag></td>
                      <td className="right num">{`${num(r.accepted)} of ${num(r.reviewed)}`}</td>
                      <td className="what">{nextStep(r)}</td>
                      <td className="num">{violationsLine(r)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="label">
              Source <a href={site.ladderUrl}>ladder.json</a>
            </p>
          </section>
        </>
      )}
    </>
  );
}
