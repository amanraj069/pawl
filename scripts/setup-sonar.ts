// Sets up the local SonarQube for Pawl: the candidates profile and both projects. Safe to run again.
//   npm run setup-sonar
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { loadCandidates } from "../src/planner.ts";
import { WebApiSource } from "../src/sonar/client.ts";
import { SetupError, setupLocalSonar, type SetupServer } from "../src/sonar/setup.ts";

export interface SetupIo {
  readonly out: (line: string) => void;
  readonly env: NodeJS.ProcessEnv;
  /** The SonarQube to set up. Tests pass a fake. */
  readonly server?: (url: string, token: string) => SetupServer;
  readonly candidatesPath?: string;
}

const DEFAULT_PROJECT = "target-app-candidates";
const DEFAULT_VERIFY_PROJECT = "target-app-verify";

function setting(env: NodeJS.ProcessEnv, key: string, fallback = ""): string {
  return (env[key] ?? "").trim() || fallback;
}

/** One printed line per message, so text from SonarQube or .env can never forge an extra log line. */
export function oneLine(text: string): string {
  return text.replace(/[\r\n\u2028\u2029]+/g, " ");
}

export async function main(setupIo: SetupIo): Promise<number> {
  const io: SetupIo = { ...setupIo, out: (line) => { setupIo.out(oneLine(line)); } };
  const url = setting(io.env, "SONAR_LOCAL_URL");
  const token = setting(io.env, "SONAR_LOCAL_TOKEN");
  const missing = [url === "" ? "SONAR_LOCAL_URL" : null, token === "" ? "SONAR_LOCAL_TOKEN" : null].filter((k) => k !== null);
  if (missing.length > 0) {
    io.out(`Missing settings in .env: ${missing.join(", ")}`);
    io.out("Start SonarQube, sign in as admin, and make a user token under My Account, Security");
    return 1;
  }
  const projects = [setting(io.env, "SONAR_LOCAL_PROJECT_KEY", DEFAULT_PROJECT), setting(io.env, "SONAR_LOCAL_VERIFY_PROJECT_KEY", DEFAULT_VERIFY_PROJECT)];
  const server = (io.server ?? ((u, t) => new WebApiSource({ name: "local SonarQube", baseUrl: u, token: t })))(url, token);
  try {
    const candidates = (await loadCandidates(io.candidatesPath)).map((c) => c.key);
    const result = await setupLocalSonar({ server, candidates, projects, out: io.out });
    io.out(
      result.projectsCreated.length > 0 || result.profileCreated
        ? "Done. The first night or trial analyses main before it plans, so the counts fill in then"
        : "Done. Nothing was missing",
    );
    return 0;
  } catch (error) {
    if (error instanceof SetupError) {
      io.out(error.message);
      return 1;
    }
    io.out(`Setup stopped: ${(error as Error).message}`);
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
