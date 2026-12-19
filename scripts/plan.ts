import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../src/config.ts";
import { buildPlan, formatPlan, loadCandidates, writePlan } from "../src/planner.ts";
import { scrubFromEnv, stateDir } from "../src/scrub.ts";
import { cloudMcpSource, WebApiSource, withFallback, type SonarSource } from "../src/sonar/client.ts";

export interface PlanIo {
  readonly out: (line: string) => void;
  readonly env: NodeJS.ProcessEnv;
  /** Builds the sources. Tests pass fakes here. */
  readonly sources?: (env: Required<SonarEnv>, log: (line: string) => void) => { local: SonarSource; cloud: SonarSource };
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
    const plan = await buildPlan({
      candidates: await loadCandidates(),
      config: await loadConfig(),
      local,
      project: env.SONAR_LOCAL_PROJECT_KEY,
      backlog: { source: cloud, project: env.SONAR_CLOUD_PROJECT_KEY },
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
