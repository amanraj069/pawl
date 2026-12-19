// Writes the dashboard's data file from runs/, ladder.json, pawl.config.yaml and the last plug test.
import { mkdir } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { writeFileAtomic } from "../src/atomicFile.ts";
import { scrubFromEnv } from "../src/scrub.ts";
import { PLUG_TEST_FILE, SITE_FILE, buildSite } from "../src/site.ts";

export interface SiteDataIo {
  readonly out: (line: string) => void;
  readonly env: NodeJS.ProcessEnv;
  readonly now: () => Date;
}

function flag(argv: readonly string[], name: string): string | undefined {
  const at = argv.indexOf(name);
  return at === -1 ? undefined : argv[at + 1];
}

export async function main(argv: readonly string[], io: SiteDataIo): Promise<number> {
  const root = flag(argv, "--root") ?? ".";
  const repo = (flag(argv, "--repo") ?? io.env.GITHUB_REPOSITORY ?? io.env.REPORT_REPO ?? "").trim();
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) {
    io.out("Give the Pawl repo as owner/name with --repo, or set GITHUB_REPOSITORY or REPORT_REPO.");
    return 1;
  }
  const out = flag(argv, "--out") ?? join("dashboard", "data", SITE_FILE);
  const site = await buildSite({
    runsDir: flag(argv, "--runs") ?? join(root, "runs"),
    ladderPath: flag(argv, "--ladder") ?? join(root, "ladder.json"),
    configPath: flag(argv, "--config") ?? join(root, "pawl.config.yaml"),
    plugTestPath: flag(argv, "--plug-test") ?? join(root, PLUG_TEST_FILE),
    repo,
    now: io.now(),
  });
  // The crew already scrubs what it writes. This is a second guard for the published site.
  const text = scrubFromEnv(io.env)(`${JSON.stringify(site, null, 2)}\n`);
  await mkdir(dirname(out), { recursive: true });
  await writeFileAtomic(out, text);
  io.out(`Wrote ${out}: ${String(site.nights.length)} nights, ${String(site.rules.length)} rules, plug test ${site.plugTest === null ? "not run yet" : site.plugTest.finishedAt}`);
  for (const problem of site.problems) io.out(`* ${problem}`);
  return 0;
}

function isEntryPoint(): boolean {
  const entry = process.argv[1];
  return entry !== undefined && realpathSync(entry) === fileURLToPath(import.meta.url);
}

if (isEntryPoint()) {
  process.exitCode = await main(process.argv.slice(2), { out: (line) => { console.log(line); }, env: process.env, now: () => new Date() });
}
