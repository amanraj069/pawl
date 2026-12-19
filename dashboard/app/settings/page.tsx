import type { Metadata } from "next";
import { Empty, LoadError } from "@/components/Empty";
import { date } from "@/lib/format";
import { loadSite } from "@/lib/site";

export const metadata: Metadata = { title: "Settings" };

export default function Settings() {
  const loaded = loadSite();
  if (loaded.site === null) return <LoadError message={loaded.error} />;
  const { safetyFile, configUrl, evals } = loaded.site.settings;
  const thresholds = evals === null ? [] : Object.entries(evals.thresholds);
  return (
    <>
      <header className="page-head">
        <span className="label">Settings</span>
        <h1 className="page-title">The safety file, read only</h1>
        <p className="quiet">Changes happen in a pull request to <a href={configUrl}>pawl.config.yaml</a>, never here.</p>
      </header>
      <section className="stack" aria-labelledby="evals">
        <h2 className="section-title" id="evals">Eval thresholds</h2>
        {evals === null ? (
          <Empty>Not written down yet. They are set from the first night&apos;s scores before the second night, and never changed during a run.</Empty>
        ) : (
          <>
            <p>{`Set on ${date(`${evals.setOn}T12:00:00.000Z`)}.`}</p>
            <div className="table-wrap narrow">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Score</th>
                    <th scope="col" className="right">Threshold</th>
                  </tr>
                </thead>
                <tbody>
                  {thresholds.map(([name, value]) => (
                    <tr key={name}>
                      <td className="mono">{name}</td>
                      <td className="right num">{value}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>
      <section className="stack ruled" aria-labelledby="safety">
        <h2 className="section-title" id="safety">pawl.config.yaml</h2>
        <pre className="safety mono" tabIndex={0} aria-label="pawl.config.yaml">{safetyFile}</pre>
      </section>
    </>
  );
}
