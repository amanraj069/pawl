import type { Metadata } from "next";
import { Empty, LoadError } from "@/components/Empty";
import { StateTag, StateWord, type GlyphKind } from "@/components/Glyph";
import { KillPoints } from "@/components/KillPoints";
import { dateTime, hoursMinutes, plural, ZONE_LABEL } from "@/lib/format";
import { loadSite, type PlugTestResult } from "@/lib/site";

export const metadata: Metadata = { title: "Plug test" };

type Round = PlugTestResult["runs"][number]["rounds"][number];
type Verdict = Round["finished"];

const COLUMNS: readonly { key: keyof Pick<Round, "noRerun" | "noDuplicatePr" | "leaseReturned" | "analysisPolled" | "finished">; label: string }[] = [
  { key: "noRerun", label: "No finished step ran again" },
  { key: "noDuplicatePr", label: "No duplicate PR" },
  { key: "leaseReturned", label: "Lease returned to the queue" },
  { key: "analysisPolled", label: "Analysis polled, not restarted" },
  { key: "finished", label: "Crew finished" },
];

const KIND: Record<Verdict, GlyphKind> = { pass: "accepted", fail: "refused", "not needed": "pending" };
const WORD: Record<Verdict, string> = { pass: "Pass", fail: "Fail", "not needed": "Not needed" };

function PassTable({ rounds }: { readonly rounds: readonly Round[] }) {
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th scope="col">Kill point</th>
            {COLUMNS.map((c) => <th key={c.key} scope="col">{c.label}</th>)}
          </tr>
        </thead>
        <tbody>
          {rounds.map((r) => (
            <tr key={r.point}>
              <td>{r.killed ? r.point : `${r.point}, finished first`}</td>
              {COLUMNS.map((c) => <td key={c.key}><StateWord kind={KIND[r[c.key]]}>{WORD[r[c.key]]}</StateWord></td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function PlugTest() {
  const loaded = loadSite();
  if (loaded.site === null) return <LoadError message={loaded.error} />;
  const result = loaded.site.plugTest;
  const last = result?.runs.at(-1);
  const problems = result?.runs.flatMap((run) => run.rounds.flatMap((r) => r.problems.map((p) => `Run ${String(run.run)}, ${r.point}: ${p}`))) ?? [];
  return (
    <>
      <header className="page-head">
        <span className="label">Plug test</span>
        <h1 className="page-title">
          {result === null ? "The plug test has not been saved yet" : result.passed ? `${plural(result.cleanRuns, "clean run")} in a row, ${plural(result.runs.reduce((n, r) => n + r.rounds.filter((x) => x.killed).length, 0), "kill")} with SIGKILL` : `Run ${String(result.cleanRuns + 1)} failed after ${plural(result.cleanRuns, "clean run")}`}
        </h1>
      </header>
      {last === undefined ? null : (
        <section className="stack" aria-labelledby="where">
          <h2 className="section-title" id="where">Where the plug is pulled</h2>
          <KillPoints points={last.rounds.map((r) => r.point)} />
        </section>
      )}
      <section className="stack narrow" aria-labelledby="command">
        <h2 className="section-title" id="command">Run it yourself</h2>
        <pre className="safety mono">npm run plug-test -- --times 20</pre>
        <p className="quiet">Each run kills the crew with SIGKILL at four named points and one random point, restarts it and checks the night still ends right. In quick mode Tirion, SonarQube and GitHub are labelled test doubles. The crew, its queue, checkpoints, verifier and log are the real code.</p>
      </section>
      {result === null || last === undefined ? (
        <Empty>The pass table appears here after npm run plug-test saves plug-test.json.</Empty>
      ) : (
        <section className="stack" aria-labelledby="table">
          <div className="row">
            <h2 className="section-title" id="table">{`Pass table from run ${String(last.run)} of ${String(result.runsAsked)}`}</h2>
            <StateTag kind={result.passed ? "accepted" : "refused"}>{result.passed ? "Passed" : "Failed"}</StateTag>
          </div>
          <PassTable rounds={last.rounds} />
          <p className="quiet">
            {`Started ${dateTime(result.startedAt)}, finished ${dateTime(result.finishedAt)} ${ZONE_LABEL}, ${hoursMinutes(Date.parse(result.finishedAt) - Date.parse(result.startedAt))} for ${plural(result.runs.length, "run")} and ${plural(result.runs.length * last.rounds.length, "kill")}. Doubles: ${result.doubles.join(", ")}. `}
            <a href={loaded.site.plugTestUrl}>plug-test.json</a>
          </p>
          {problems.length === 0 ? null : (
            <ul className="stack error-line" style={{ margin: 0, paddingLeft: 16 }}>
              {problems.map((p) => <li key={p}>{p}</li>)}
            </ul>
          )}
        </section>
      )}
    </>
  );
}
