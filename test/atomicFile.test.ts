import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { writeFileAtomic } from "../src/atomicFile.ts";

describe("writeFileAtomic", () => {
  it("replaces the file in one step and leaves no temp file", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pawl-atomic-"));
    const file = join(dir, "receipt.json");
    await writeFile(file, "old");
    await writeFileAtomic(file, "new");
    expect(await readFile(file, "utf8")).toBe("new");
    expect(await readdir(dir)).toEqual(["receipt.json"]);
    await rm(dir, { recursive: true, force: true });
  });

  it("cleans up its temp file when the write fails", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pawl-atomic-"));
    await expect(writeFileAtomic(join(dir, "missing", "x.json"), "x")).rejects.toThrow();
    expect(await readdir(dir)).toEqual([]);
    await rm(dir, { recursive: true, force: true });
  });
});
