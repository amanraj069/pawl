import Link from "next/link";
import { Empty, LoadError, Problems } from "@/components/Empty";
import { StateWord } from "@/components/Glyph";
import { Stat } from "@/components/Stat";
import { clock, date, hoursMinutes, num, plural, usd, ZONE_LABEL } from "@/lib/format";
import { allBatches, latestNight, loadSite, nightLabel, totals, type Site, type Totals } from "@/lib/site";

function runsUrl(site: Site): string {
  return `https://github.com/${site.repo}/tree/main/runs`;
}

/** The six steps every fix goes through, each with its count so far and where to see it. */
function Steps({ site, t }: { readonly site: Site; readonly t: Totals }) {
  const night = latestNight(site);
  const example = allBatches(site).find((x) => x.batch.verdict === "accepted");
  const enforced = site.rules.filter((r) => r.state === "enforced").length;
  const promoted = site.rules.filter((r) => r.state === "promoted").length;
  const steps = [
    {
      name: "Plan",
      what: "A fresh SonarQube analysis of main ranks the rules by impact and by how much each fix would touch.",
      count: plural(site.rules.length, "rule") + " picked so far",
      proof: <Link href="/rules/">Rules</Link>,
    },
    {
      name: "Fix",
      what: "Tirion fixes one small batch of files for one rule in its own worktree. It never sees a token.",
      count: plural(t.batches, "batch", "batches") + " run",
      proof: night === null ? <span className="quiet">none yet</span> : <Link href={`/night/${night.name}/`}>Latest night</Link>,
    },
    {
      name: "Prove",
      what: "Six checks before any pull request: anti gaming, scope, build, tests, a fresh SonarQube analysis and the trajectory eval.",
      count: `${num(t.accepted)} passed, ${num(t.refused)} refused with a reason`,
      proof: example === undefined ? <span className="quiet">none yet</span> : <Link href={`/receipts/${example.night.name}/${example.batch.batch}/`}>{`Receipt ${example.batch.batch}`}</Link>,
    },
    {
      name: "Open a draft PR",
      what: "One draft PR per proved fix, carrying its idempotency key. The crew never pushes to main and never merges.",
      count: plural(t.prsOpened, "draft PR") + " opened",
      proof: <Link href="/settings/">Tool firewall</Link>,
    },
    {
      name: "You decide",
      what: "Merging a PR accepts the fix and closing it rejects it. A workflow writes each decision to ladder.json.",
      count: `${num(t.merged)} accepted, ${num(t.rejected)} rejected`,
      proof: <a href={site.ladderUrl}>ladder.json</a>,
    },
    {
      name: "Switch the rule on",
      what: "Once a rule has no violation left on main and the tests pass, Pawl opens an activation PR after 07:00. Only your merge enforces it.",
      count: `${num(promoted)} promoted, ${num(enforced)} enforced`,
      proof: <Link href="/rules/">Ratchet tracks</Link>,
    },
  ];
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th scope="col"><span className="visually-hidden">Step number</span></th>
            <th scope="col">Step</th>
            <th scope="col">So far</th>
            <th scope="col">See it</th>
          </tr>
        </thead>
        <tbody>
          {steps.map((s, i) => (
            <tr key={s.name}>
              <td className="step-no num">{i + 1}</td>
              <td className="what">
                <strong>{s.name}</strong>
                <span className="sub">{s.what}</span>
              </td>
              <td>{s.count}</td>
              <td>{s.proof}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Runs({ site }: { readonly site: Site }) {
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th scope="col">Run</th>
            <th scope="col">Window</th>
            <th scope="col" className="right">Batches</th>
            <th scope="col" className="right">Accepted</th>
            <th scope="col" className="right">Refused</th>
            <th scope="col" className="right">Cost</th>
            <th scope="col" className="right">Unattended</th>
            <th scope="col">Log chain</th>
          </tr>
        </thead>
        <tbody>
          {site.nights.map((n) => (
            <tr key={n.name}>
              <td><Link href={`/night/${n.name}/`}>{nightLabel(n)}</Link></td>
              <td className="num">{`${date(n.openedAt)}, ${clock(n.openedAt)} to ${clock(n.closedAt)}`}</td>
              <td className="right num">{num(n.batches.length)}</td>
              <td className="right num">{num(n.numbers.accepted)}</td>
              <td className="right num">{num(n.numbers.refused)}</td>
              <td className="right num">{usd(n.numbers.costUsd)}</td>
              <td className="right num">{hoursMinutes(n.unattendedMs)}</td>
              <td>{n.chain.ok ? <StateWord kind="accepted">Verified</StateWord> : <StateWord kind="refused">Broken</StateWord>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="label" style={{ paddingTop: 8 }}>{`Times in ${ZONE_LABEL}`}</p>
    </div>
  );
}

function budgetLine(safetyFile: string): string {
  const night = /maxRunUsdPerNight:\s*([\d.]+)/.exec(safetyFile)?.[1];
  const rule = /maxRunUsdPerRule:\s*([\d.]+)/.exec(safetyFile)?.[1];
  if (night === undefined || rule === undefined) return "Budgets are in the safety file";
  return `At most $${night} a night and $${rule} a rule, enforced by Omega budgets`;
}

/** Each claim Pawl makes, the evidence for it, and the page where anyone can check it. */
function Claims({ site, t }: { readonly site: Site; readonly t: Totals }) {
  const refused = allBatches(site).find((x) => x.batch.verdict === "refused");
  const accepted = allBatches(site).find((x) => x.batch.verdict === "accepted");
  const plug = site.plugTest;
  const kills = plug === null ? 0 : plug.runs.reduce((a, r) => a + r.rounds.filter((x) => x.killed).length, 0);
  const evals = site.settings.evals;
  const claims = [
    {
      claim: "It works through the night with nobody watching",
      evidence: `${hoursMinutes(t.unattendedMs)} unattended across ${plural(t.runs, "run")}, ${plural(t.humanInputs, "human input event")}`,
      where: <Link href="/log/">Log</Link>,
    },
    {
      claim: "Its log cannot be edited after the fact",
      evidence: `${num(t.chainsVerified)} of ${num(t.runs)} hash chains verify, ${num(t.chainEntries)} entries`,
      where: <Link href="/log/">Log</Link>,
    },
    {
      claim: "It survives being killed mid run",
      evidence: plug === null ? "Not run yet" : `${num(plug.cleanRuns)} of ${num(plug.runsAsked)} clean runs after ${num(kills)} kills with SIGKILL`,
      where: <Link href="/plug-test/">Plug test</Link>,
    },
    {
      claim: "Every fix is proved before a person sees it",
      evidence: "Each receipt names its six checks, both SonarQube analyses, the Tirion session and the cost",
      where: accepted === undefined ? <span className="quiet">none yet</span> : <Link href={`/receipts/${accepted.night.name}/${accepted.batch.batch}/`}>{`Receipt ${accepted.batch.batch}`}</Link>,
    },
    {
      claim: "It refuses instead of guessing",
      evidence: `${plural(t.refused, "refusal")}, each with its reason in the receipt and the morning report`,
      where: refused === undefined ? <span className="quiet">none yet</span> : <Link href={`/receipts/${refused.night.name}/${refused.batch.batch}/`}>{`Receipt ${refused.batch.batch}`}</Link>,
    },
    {
      claim: "It cannot merge, push to main or switch a rule on by itself",
      evidence: "Default deny tool firewall. Activation PRs and SonarQube profile writes are allowed only after 07:00",
      where: <Link href="/settings/">Safety file</Link>,
    },
    {
      claim: "The bar for a good fix was set before it was needed",
      evidence: evals === null ? "Eval thresholds are not written yet" : `Eval thresholds written on ${evals.setOn} and never changed during a run`,
      where: <Link href="/settings/">Safety file</Link>,
    },
    {
      claim: "Spend is capped",
      evidence: `${budgetLine(site.settings.safetyFile)}. ${usd(t.costUsd)} spent so far`,
      where: <a href={runsUrl(site)}>Receipts in runs/</a>,
    },
  ];
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th scope="col">Claim</th>
            <th scope="col">Evidence</th>
            <th scope="col">Check it</th>
          </tr>
        </thead>
        <tbody>
          {claims.map((c) => (
            <tr key={c.claim}>
              <td className="what"><strong>{c.claim}</strong></td>
              <td className="what">{c.evidence}</td>
              <td>{c.where}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function Overview() {
  const loaded = loadSite();
  if (loaded.site === null) return <LoadError message={loaded.error} />;
  const site = loaded.site;
  const t = totals(site);
  const night = latestNight(site);
  const enforced = site.rules.filter((r) => r.state === "enforced").length;
  const title =
    t.runs === 0
      ? "No night has run yet"
      : `${plural(t.accepted, "fix", "fixes")} proved across ${plural(t.runs, "run")}, ${num(t.merged)} merged by a person, ${plural(enforced, "rule")} switched on for good`;
  return (
    <>
      <header className="page-head">
        <span className="label">{t.firstNight === null ? "Overview" : `Overview since ${date(t.firstNight.openedAt)}`}</span>
        <h1 className="page-title">{title}</h1>
        <p className="lede">
          Pawl is an overnight crew of agents on Omega that makes the target app stricter one SonarQube rule at a time. Tirion writes each fix, Pawl proves it before anyone sees it, and a person decides every morning. A rule is switched on for good only when a person merges its activation PR, so code quality only moves forward.
        </p>
      </header>
      <Problems problems={site.problems} />
      {night === null ? (
        <Empty>The first morning report appears here after the first night closes at 07:00 IST.</Empty>
      ) : (
        <div className="split">
          <div className="stack-lg">
            <section className="stack" aria-labelledby="latest">
              <h2 className="section-title" id="latest">The latest morning</h2>
              <p>{night.verdict}</p>
              <div className="row">
                <a className="button primary" href={night.reportUrl}>Open morning report</a>
                <Link className="button" href="/morning/">Review on the dashboard</Link>
              </div>
            </section>
            <section className="stack" aria-labelledby="how">
              <h2 className="section-title" id="how">How a fix earns its way in</h2>
              <Steps site={site} t={t} />
            </section>
          </div>
          <aside className="stats" aria-label="Every run in numbers">
            <Stat value={num(t.accepted)} label={`fixes proved, ${num(t.refused)} refused with a reason`} source="Receipts in runs/" href={runsUrl(site)} />
            <Stat value={num(t.merged)} label={`accepted by a person, ${num(t.rejected)} rejected`} source="Decisions in ladder.json" href={site.ladderUrl} />
            <Stat value={usd(t.costUsd)} label={`in total, ${usd(t.accepted === 0 ? null : t.costUsd / t.accepted)} per proved fix`} source="Cost in each receipt" href={runsUrl(site)} />
            <Stat value={hoursMinutes(t.unattendedMs)} label={`unattended, ${plural(t.humanInputs, "human input event")}`} source="Hash chained logs" href="/log/" />
          </aside>
        </div>
      )}
      {t.runs === 0 ? null : (
        <section className="stack ruled" aria-labelledby="runs">
          <h2 className="section-title" id="runs">{`Every run (${num(t.runs)})`}</h2>
          <Runs site={site} />
        </section>
      )}
      <section className="stack ruled" aria-labelledby="claims">
        <h2 className="section-title" id="claims">Check each claim yourself</h2>
        <p className="quiet">Every number on this dashboard is read from runs/, ladder.json and the safety file in the repo, and the dashboard is rebuilt after every night.</p>
        <Claims site={site} t={t} />
      </section>
    </>
  );
}
