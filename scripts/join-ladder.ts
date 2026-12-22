// Joins the crew's ladder with the one on main, so a logs PR never undoes a decision or promotion
// recorded on main while the night ran. Run by scripts/actions-state.sh publish.
//   node scripts/join-ladder.ts <crew ladder.json> <main ladder.json>   writes the joined ladder over the second file
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { mergeLadders } from "../src/decisions.ts";
import { loadLadder, saveLadder } from "../src/ladder.ts";

export interface JoinIo {
  readonly out: (line: string) => void;
}

export async function main(argv: readonly string[], io: JoinIo): Promise<number> {
  const [crewPath, mainPath] = argv;
  if (crewPath === undefined || mainPath === undefined) {
    io.out("Usage: node scripts/join-ladder.ts <crew ladder.json> <main ladder.json>");
    return 1;
  }
  try {
    // A missing file reads as an empty ladder, so a main without one keeps the crew's as it is.
    const joined = mergeLadders(await loadLadder(crewPath), await loadLadder(mainPath));
    await saveLadder(mainPath, joined);
    io.out(`Joined the crew's ladder with main: ${Object.keys(joined.rules).length} rules, ${joined.moves.length} moves`);
    return 0;
  } catch (error) {
    io.out(`Could not join the ladders: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

function isEntryPoint(): boolean {
  const entry = process.argv[1];
  return entry !== undefined && realpathSync(entry) === fileURLToPath(import.meta.url);
}

if (isEntryPoint()) {
  process.exitCode = await main(process.argv.slice(2), { out: (line) => { console.log(line); } });
}
