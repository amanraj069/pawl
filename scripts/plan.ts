import { realpathSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../src/config.ts";
import { averageBatchUsd, buildPlan, formatPlan, loadCandidates, writePlan } from "../src/planner.ts";
import { GitHubClient } from "../src/prs.ts";
import { readReceipts } from "../src/receipts.ts";
import { scrubFromEnv, stateDir } from "../src/scrub.ts";
import { cloudMcpSource, WebApiSource, withFallback, type SonarSource } from "../src/sonar/client.ts";

export interface PlanIo {
  readonly out: (line: string) => void;
  readonly env: NodeJS.ProcessEnv;
  /** Builds the sources. Tests pass fakes here. */
  readonly sources?: (env: Required<SonarEnv>, log: (line: string) => void) => { local: SonarSource; cloud: SonarSource };
  /** Keys of the fixes already in an open PR on the target app. Tests pass a fake. */
  readonly inReview?: () => Promise<string[]>;
  /** Costs of earlier batches, from the receipts in runs/. Tests pass a fake. */
  readonly pastCosts?: () => Promise<(number | null)[]>;
}

/** The keys of open crew PRs on the target app, or none when GitHub is not set up. */
function openPrKeys(env: NodeJS.ProcessEnv): Promise<string[]> {
  const token = (env.GITHUB_TOKEN ?? "").trim();
  const repo = (env.TARGET_REPO ?? "").trim();
  if (token === "" || repo === "") return Promise.resolve([]);
  return new GitHubClient({ token, repo }).openKeys();
}

/** Open PR keys, or none when GitHub cannot be read. The night still checks each batch before solving it. */
async function inReviewKeys(io: PlanIo): Promise<Set<string>> {
  try {
    return new Set(await (io.inReview ?? (() => openPrKeys(io.env)))());
  } catch (error) {
    io.out(`Could not read open PRs, so batches in review are not left out of the plan: ${(error as Error).message}`);
    return new Set();
  }
}

/** The cost of every earlier batch with a receipt, from each night folder under runs/. */
async function receiptCosts(root: string): Promise<(number | null)[]> {
  let nights: string[];
  try {
    nights = await readdir(root);
  } catch {
    return [];
  }
  const all = await Promise.all(nights.map((night) => readReceipts(join(root, night)).catch(() => [])));
  return all.flat().map((r) => r.costUsd);
}

interface SonarEnv {
  SONAR_LOCAL_URL?: string;
  SONAR_LOCAL_TOKEN?: string;
  SONAR_LOCAL_PROJECT_KEY?: string;
  SONAR_CLOUD_URL?: string;
  SONAR_CLOUD_TOKEN?: string;
  SONAR_CLOUD_ORG?: string;
  SONAR_CLOUD_PROJECT_KEY?: string;
}

const REQUIRED = [
  "SONAR_LOCAL_URL",
  "SONAR_LOCAL_TOKEN",
  "SONAR_LOCAL_PROJECT_KEY",
  "SONAR_CLOUD_URL",
  "SONAR_CLOUD_TOKEN",
  "SONAR_CLOUD_ORG",
  "SONAR_CLOUD_PROJECT_KEY",
] as const;

function defaultSources(env: Required<SonarEnv>, log: (line: string) => void): { local: SonarSource; cloud: SonarSource } {
  const local = new WebApiSource({ name: "local SonarQube", baseUrl: env.SONAR_LOCAL_URL, token: env.SONAR_LOCAL_TOKEN });
  const cloudApi = new WebApiSource({
    name: "SonarQube Cloud Web API",
    baseUrl: env.SONAR_CLOUD_URL,
    token: env.SONAR_CLOUD_TOKEN,
    organization: env.SONAR_CLOUD_ORG,
  });
  const cloud = withFallback(cloudMcpSource({ token: env.SONAR_CLOUD_TOKEN, organization: env.SONAR_CLOUD_ORG }), cloudApi, log);
  return { local, cloud };
}

/** Prints a ranked plan from real SonarQube data. Writes plan.json only with --write <night dir>. */
export async function main(argv: readonly string[], io: PlanIo): Promise<number> {
  const missing = REQUIRED.filter((key) => (io.env[key] ?? "").trim() === "");
  if (missing.length > 0) {
    io.out(`Missing settings in .env: ${missing.join(", ")}`);
    return 1;
  }
  const env = Object.fromEntries(REQUIRED.map((key) => [key, (io.env[key] ?? "").trim()])) as Required<SonarEnv>;
  const writeFlag = argv.indexOf("--write");
  const nightDir = writeFlag === -1 ? undefined : argv[writeFlag + 1];
  if (writeFlag !== -1 && nightDir === undefined) {
    io.out("--write needs the night folder, for example --write runs/2026-12-21");
    return 1;
  }

  const { local, cloud } = (io.sources ?? defaultSources)(env, io.out);
  try {
    const inReview = await inReviewKeys(io);
    const runsRoot = nightDir === undefined ? "runs" : dirname(nightDir);
    const batchUsd = averageBatchUsd(await (io.pastCosts ?? (() => receiptCosts(runsRoot)))());
    const plan = await buildPlan({
      candidates: await loadCandidates(),
      config: await loadConfig(),
      local,
      project: env.SONAR_LOCAL_PROJECT_KEY,
      backlog: { source: cloud, project: env.SONAR_CLOUD_PROJECT_KEY },
      inReview,
      batchUsd,
    });
    io.out(formatPlan(plan));
    if (nightDir !== undefined) {
      // The crew reads the raw plan. The copy in the night folder has the target's name scrubbed.
      await writePlan(plan, stateDir(nightDir));
      io.out(`Plan written to ${await writePlan(plan, nightDir, scrubFromEnv(io.env))}`);
    }
    return 0;
  } finally {
    await local.close?.();
    await cloud.close?.();
  }
}

function isEntryPoint(): boolean {
  const entry = process.argv[1];
  return entry !== undefined && realpathSync(entry) === fileURLToPath(import.meta.url);
}

if (isEntryPoint()) {
  process.exitCode = await main(process.argv.slice(2), { out: (line) => { console.log(line); }, env: process.env });
}
