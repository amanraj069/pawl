import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { findLedgers, formatSummary, verifyLedgerFile } from "../src/ledger.ts";

export interface VerifyLogIo {
  readonly out: (line: string) => void;
  readonly env: NodeJS.ProcessEnv;
}

function runsDirFrom(argv: readonly string[], env: NodeJS.ProcessEnv): string {
  const flag = argv.indexOf("--runs-dir");
  const value = flag === -1 ? undefined : argv[flag + 1];
  return value ?? env["PAWL_RUNS_DIR"] ?? "runs";
}

/** Checks every ledger under the runs folder. Returns the process exit code. */
export async function main(argv: readonly string[], io: VerifyLogIo): Promise<number> {
  const runsDir = runsDirFrom(argv, io.env);
  const ledgers = await findLedgers(runsDir);
  if (ledgers.length === 0) {
    io.out(`No ledgers found in ${runsDir}. Nothing to verify yet.`);
    return 0;
  }
  let broken = 0;
  for (const file of ledgers) {
    const summary = await verifyLedgerFile(file);
    if (!summary.chain.ok) broken += 1;
    io.out(formatSummary(file, summary));
  }
  io.out(broken === 0 ? `All ${ledgers.length} ledgers verified.` : `${broken} of ${ledgers.length} ledgers have a broken chain.`);
  return broken === 0 ? 0 : 1;
}

function isEntryPoint(): boolean {
  const entry = process.argv[1];
  return entry !== undefined && realpathSync(entry) === fileURLToPath(import.meta.url);
}

if (isEntryPoint()) {
  process.exitCode = await main(process.argv.slice(2), { out: (line) => { console.log(line); }, env: process.env });
}
