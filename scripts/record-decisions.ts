// Records your morning decisions in ladder.json. Run by .github/workflows/record-decisions.yml.
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { recordDecisions } from "../src/decisions.ts";
import { LADDER_FILE, loadLadder, saveLadder } from "../src/ladder.ts";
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
  try {
    const result = await recordDecisions({
      ladder: await loadLadder(ladderPath),
      reports: new GitHubClient({ token, repo: reportRepo, ...fetchFn }),
      target: new GitHubClient({ token, repo: targetRepo, ...fetchFn }),
      now: (io.now ?? (() => new Date()))(),
    });
    if (result.status === "night") {
      io.out("The night window is open, so decisions wait until 07:00 IST.");
      return 0;
    }
    if (result.recorded.length === 0) {
      io.out("No new decisions.");
      return 0;
    }
    await saveLadder(ladderPath, result.ladder);
    for (const line of result.recorded) io.out(`Recorded ${line}`);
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
