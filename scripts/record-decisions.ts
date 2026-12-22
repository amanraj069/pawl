// Records your morning decisions in ladder.json, follows activation PRs you merged on the target app,
// then applies the promotions and demotions your decisions lead to.
// Run every hour by .github/workflows/record-decisions.yml, never inside the night window.
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ESLINT_CONFIG, syncLadderWithMain } from "../src/activation.ts";
import { recordDecisions } from "../src/decisions.ts";
import { LADDER_FILE, loadLadder, reviewBetweenNights, saveLadder } from "../src/ladder.ts";
import { GitHubClient } from "../src/prs.ts";
import { scrubFromEnv } from "../src/scrub.ts";

export interface RecordIo {
  readonly out: (line: string) => void;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly now?: () => Date;
  readonly fetch?: typeof fetch;
  readonly ladderPath?: string;
}

const REQUIRED = ["GITHUB_TOKEN", "REPORT_REPO", "TARGET_REPO"] as const;

export async function main(io: RecordIo): Promise<number> {
  const missing = REQUIRED.filter((key) => (io.env[key] ?? "").trim() === "");
  if (missing.length > 0) {
    io.out(`Missing settings: ${missing.join(", ")}`);
    return 1;
  }
  const [token, reportRepo, targetRepo] = REQUIRED.map((key) => (io.env[key] ?? "").trim()) as [string, string, string];
  const fetchFn = io.fetch === undefined ? {} : { fetch: io.fetch };
  const ladderPath = io.ladderPath ?? LADDER_FILE;
  // The target's name never reaches the log, which is public on GitHub.
  const scrub = scrubFromEnv(io.env);
  const now = (io.now ?? (() => new Date()))();
  try {
    const target = new GitHubClient({ token, repo: targetRepo, ...fetchFn });
    const result = await recordDecisions({
      ladder: await loadLadder(ladderPath),
      reports: new GitHubClient({ token, repo: reportRepo, ...fetchFn }),
      target,
      now,
    });
    if (result.status === "night") {
      io.out("The night window is open, so decisions wait until 07:00 IST.");
      return 0;
    }
    // A rule you switched on by merging its activation PR shows as enforced within the hour. The local
    // SonarQube profile follows at the start of the next night, where that server runs.
    const sync = syncLadderWithMain(result.ladder, await target.readFile(ESLINT_CONFIG), await target.mergedPulls(), now);
    // Promotion follows your decisions within the hour, so it never depends on when the night starts.
    const between = reviewBetweenNights(sync.ladder, now);
    for (const h of between.held) io.out(`${h.rule} stays on probation: ${h.reason}`);
    const enforcement = sync.ladder === result.ladder ? [] : sync.changes;
    if (result.recorded.length === 0 && enforcement.length === 0 && between.moves.length === 0) {
      io.out("No new decisions.");
      return 0;
    }
    await saveLadder(ladderPath, between.ladder);
    for (const line of result.recorded) io.out(`Recorded ${line}`);
    for (const line of enforcement) io.out(line);
    for (const m of between.moves) io.out(`${m.rule} moved to ${m.to}: ${m.reason}`);
    return 0;
  } catch (error) {
    io.out(scrub(`Recording decisions failed: ${error instanceof Error ? error.message : String(error)}`));
    return 1;
  }
}

function isEntryPoint(): boolean {
  const entry = process.argv[1];
  return entry !== undefined && realpathSync(entry) === fileURLToPath(import.meta.url);
}

if (isEntryPoint()) {
  process.exitCode = await main({ out: (line) => { console.log(line); }, env: process.env });
}
