import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main } from "../scripts/join-ladder.ts";
import { emptyLadder, ensureRule, loadLadder, recordReview, reviewBetweenNights, saveLadder, stateOf, type Ladder } from "../src/ladder.ts";

const RULE = "typescript:S4624";
const PLANNED = new Date("2026-12-21T18:00:00.000Z");
const MORNING = new Date("2026-12-22T03:00:00.000Z");

async function files(crew: Ladder, onMain: Ladder | null): Promise<{ crewPath: string; mainPath: string; lines: string[] }> {
  const dir = await mkdtemp(join(tmpdir(), "pawl-join-"));
  const crewPath = join(dir, "crew.json");
  const mainPath = join(dir, "ladder.json");
  await saveLadder(crewPath, crew);
  if (onMain !== null) await saveLadder(mainPath, onMain);
  return { crewPath, mainPath, lines: [] };
}

describe("join-ladder script", () => {
  it("keeps a promotion recorded on main while the crew ran, and the rules the crew added", async () => {
    const before = ensureRule(emptyLadder(), RULE, PLANNED);
    const crew = ensureRule(before, "typescript:S7773", MORNING);
    const reviewed = [1, 2, 3].reduce((l, i) => recordReview(l, RULE, { fix: `${RULE}:f${String(i)}`, batch: `S4624-0${String(i)}`, receipt: `runs/n/receipts/S4624-0${String(i)}.json`, prNumber: i, verdict: "accepted", source: "merge", decidedAt: MORNING.toISOString() }, MORNING), before);
    const promoted = reviewBetweenNights(reviewed, MORNING).ladder;
    expect(stateOf(promoted, RULE)).toBe("promoted");
    const s = await files(crew, promoted);
    expect(await main([s.crewPath, s.mainPath], { out: (l) => s.lines.push(l) })).toBe(0);
    const joined = await loadLadder(s.mainPath);
    expect(joined.rules[RULE]?.reviews).toHaveLength(3);
    expect(stateOf(joined, RULE)).toBe("promoted");
    expect(stateOf(joined, "typescript:S7773")).toBe("probation");
    expect(s.lines).toEqual(["Joined the crew's ladder with main: 2 rules, 3 moves"]);
  });

  it("keeps the crew's ladder when main has none yet", async () => {
    const s = await files(ensureRule(emptyLadder(), RULE, PLANNED), null);
    expect(await main([s.crewPath, s.mainPath], { out: (l) => s.lines.push(l) })).toBe(0);
    expect(stateOf(await loadLadder(s.mainPath), RULE)).toBe("probation");
  });

  it("needs both paths, and says why a broken file cannot be joined", async () => {
    const lines: string[] = [];
    expect(await main(["only-one.json"], { out: (l) => lines.push(l) })).toBe(1);
    const s = await files(emptyLadder(), null);
    await writeFile(s.mainPath, "{ not json");
    expect(await main([s.crewPath, s.mainPath], { out: (l) => lines.push(l) })).toBe(1);
    expect(lines[0]).toMatch(/^Usage/);
    expect(lines[1]).toMatch(/^Could not join the ladders/);
  });
});
