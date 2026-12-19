import type { Metadata } from "next";
import { Empty, LoadError } from "@/components/Empty";
import { StateTag, type GlyphKind } from "@/components/Glyph";
import { RatchetTrack } from "@/components/RatchetTrack";
import { date, num } from "@/lib/format";
import { loadSite, type RuleView } from "@/lib/site";

export const metadata: Metadata = { title: "Rules" };

const GROUPS: readonly { state: RuleView["state"]; title: string; kind: GlyphKind }[] = [
  { state: "enforced", title: "Enforced", kind: "enforced" },
  { state: "promoted", title: "Promoted", kind: "promoted" },
  { state: "probation", title: "Probation", kind: "probation" },
  { state: "demoted", title: "Demoted", kind: "demoted" },
];

function Evidence({ rule }: { readonly rule: RuleView }) {
  const last = rule.moves[0];
  if (last === undefined) return <span className="quiet">No move recorded</span>;
  const prs = last.evidence.prNumbers.map((p) => `#${String(p)}`).join(", ");
  return (
    <span>
      {`Moved from ${last.from ?? "nothing"} to ${last.to} on ${date(last.at)} because ${last.reason}`}
      {prs === "" ? null : <span className="quiet">{`. Target app PRs ${prs}`}</span>}
      {last.evidence.promotionDecisionId === null ? null : <span className="quiet">{`. Omega decision ${last.evidence.promotionDecisionId}`}</span>}
    </span>
  );
}

function violationsLine(rule: RuleView): string {
  const checked = rule.activation?.violationsOnMain;
  if (rule.activation !== null && checked !== undefined && checked !== null) return `${num(checked)} when checked for switching on, ${rule.activation.night}`;
  if (rule.planned === null) return "not counted yet";
  return `${num(rule.planned.violations)} in ${num(rule.planned.files)} files when planned on ${date(rule.planned.at)}`;
}

function Rule({ rule, ladderUrl }: { readonly rule: RuleView; readonly ladderUrl: string }) {
  return (
    <article className="split ruled" aria-labelledby={`rule-${rule.rule}`}>
      <div className="stack">
        <div className="stack" style={{ gap: 4 }}>
          <h3 className="section-title mono" id={`rule-${rule.rule}`}>{rule.rule}</h3>
          {rule.name === null ? null : <span className="quiet">{rule.name}</span>}
        </div>
        <RatchetTrack rule={rule} />
        <p>
          <span className="label">Last move </span>
          <Evidence rule={rule} />
        </p>
      </div>
      <dl className="stack" style={{ margin: 0, gap: 12 }}>
        <div>
          <dt className="label">Impact</dt>
          <dd style={{ margin: 0 }}>{rule.impact === null ? "not in a plan yet" : rule.impact.replace(":", ", ").toLowerCase()}</dd>
        </div>
        <div>
          <dt className="label">Violations on main</dt>
          <dd style={{ margin: 0 }} className="num">{violationsLine(rule)}</dd>
        </div>
        <div>
          <dt className="label">Source</dt>
          <dd style={{ margin: 0 }}><a href={ladderUrl}>ladder.json</a></dd>
        </div>
      </dl>
    </article>
  );
}

export default function Rules() {
  const loaded = loadSite();
  if (loaded.site === null) return <LoadError message={loaded.error} />;
  const { rules, ladderUrl } = loaded.site;
  return (
    <>
      <header className="page-head">
        <span className="label">Rules</span>
        <h1 className="page-title">{rules.length === 0 ? "No rule is on the ladder yet" : `${String(rules.length)} ${rules.length === 1 ? "rule" : "rules"} on the ladder`}</h1>
      </header>
      {rules.length === 0 ? <Empty>A rule joins the ladder on probation the first night the planner picks it.</Empty> : null}
      {GROUPS.map((g) => {
        const inGroup = rules.filter((r) => r.state === g.state);
        if (inGroup.length === 0) return null;
        return (
          <section key={g.state} className="stack" aria-label={g.title}>
            <h2 className="section-title"><StateTag kind={g.kind}>{g.title}</StateTag></h2>
            {inGroup.map((r) => <Rule key={r.rule} rule={r} ladderUrl={ladderUrl} />)}
          </section>
        );
      })}
    </>
  );
}
