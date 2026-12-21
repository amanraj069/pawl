import type { Metadata } from "next";
import { Empty, LoadError } from "@/components/Empty";
import { StateWord } from "@/components/Glyph";
import { date, usd } from "@/lib/format";
import { loadSite } from "@/lib/site";

export const metadata: Metadata = { title: "Safety file" };

/** What each eval threshold means for one Tirion run, in plain words. */
const MEANING: Readonly<Record<string, string>> = {
  minScore: "Lowest trajectory score a fix may have, from 0 to 1",
  maxFilesOutsideScope: "Files a fix may touch outside its batch",
  maxDiffLinesPerViolation: "Diff lines allowed for each violation removed",
  maxRetries: "Retries Tirion may take before the batch is refused",
  maxDeniedCalls: "Tool calls the firewall may deny before the batch is refused",
};

/** What each tool on the firewall lets the crew do. */
const TOOL: Readonly<Record<string, string>> = {
  "worktree.write": "Write files in the batch's own worktree of the target app",
  "git.commit": "Commit in that worktree",
  "github.draftPr.create": "Open a draft PR on the target app",
  "github.pr.create": "Open a PR on the target app",
  "sonar.read": "Read issues and analyses from SonarQube",
  "scan.local": "Run a fresh analysis of one batch on the local verify project",
  "github.report.write": "Post the morning report as an issue on the Pawl repo",
  "github.activationPr.create": "Open the PR that switches a rule on as an error",
  "sonar.profile.write": "Keep the enforced SonarQube profile in step with main",
  "notify.phone": "Send the five line summary to your phone",
};

function Firewall({ allow, morningOnly }: { readonly allow: readonly string[]; readonly morningOnly: readonly string[] }) {
  const rows = [...allow.map((t) => ({ tool: t, morning: false })), ...morningOnly.map((t) => ({ tool: t, morning: true }))];
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th scope="col">Tool</th>
            <th scope="col">What it lets the crew do</th>
            <th scope="col">When</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.tool}>
              <td className="mono">{r.tool}</td>
              <td className="what">{TOOL[r.tool] ?? ""}</td>
              <td>{r.morning ? <StateWord kind="pending">Morning only, after 07:00</StateWord> : <StateWord kind="accepted">Day and night</StateWord>}</td>
            </tr>
          ))}
          <tr>
            <td className="mono">anything else</td>
            <td className="what">Any tool not listed here, such as merging a PR or pushing to main</td>
            <td><StateWord kind="refused">Denied</StateWord></td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

export default function Settings() {
  const loaded = loadSite();
  if (loaded.site === null) return <LoadError message={loaded.error} />;
  const { safetyFile, configUrl, evals, firewall, budget, maxPrsPerNight } = loaded.site.settings;
  const thresholds = evals === null ? [] : Object.entries(evals.thresholds);
  return (
    <>
      <header className="page-head">
        <span className="label">Safety file</span>
        <h1 className="page-title">The safety file, read only</h1>
        <p className="quiet">Changes happen in a pull request to <a href={configUrl}>pawl.config.yaml</a>, never here.</p>
      </header>
      <section className="stack" aria-labelledby="firewall">
        <h2 className="section-title" id="firewall">Tool firewall, default deny</h2>
        <p>{`Omega checks every tool call against this list. Spend is capped at ${usd(budget.maxRunUsdPerNight)} a night and ${usd(budget.maxRunUsdPerRule)} a rule, with at most ${String(maxPrsPerNight)} PRs a night.`}</p>
        <Firewall allow={firewall.allow} morningOnly={firewall.morningOnly} />
      </section>
      <section className="stack ruled" aria-labelledby="evals">
        <h2 className="section-title" id="evals">Eval thresholds</h2>
        {evals === null ? (
          <Empty>Not written down yet. They are set from the first night&apos;s scores before the second night, and never changed during a run.</Empty>
        ) : (
          <>
            <p>{`Written on ${date(`${evals.setOn}T12:00:00.000Z`)}, before the second night, and never changed during a run. A fix that misses any of them is refused.`}</p>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Threshold</th>
                    <th scope="col">What it means</th>
                    <th scope="col" className="right">Value</th>
                  </tr>
                </thead>
                <tbody>
                  {thresholds.map(([name, value]) => (
                    <tr key={name}>
                      <td className="mono">{name}</td>
                      <td className="what">{MEANING[name] ?? ""}</td>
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
