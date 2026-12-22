import { mkdir, mkdtemp, readlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { linkModules } from "../src/modules.ts";

async function project(root: string, name: string, lock: string | null, modules: boolean): Promise<string> {
  const dir = join(root, name);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "package.json"), '{ "name": "app" }\n');
  if (lock !== null) await writeFile(join(dir, "package-lock.json"), lock);
  if (modules) await mkdir(join(dir, "node_modules"));
  return dir;
}

describe("linkModules", () => {
  it("links the clone's own packages while main's lockfile matches them", async () => {
    const root = await mkdtemp(join(tmpdir(), "pawl-modules-"));
    const repo = await project(root, "repo", '{ "v": 1 }', true);
    const dir = await project(root, "checkout", '{ "v": 1 }', false);
    const installs: string[] = [];
    expect(await linkModules(repo, dir, { cacheDir: join(root, "cache"), install: (d) => { installs.push(d); return Promise.resolve(); } })).toBe(join(repo, "node_modules"));
    expect(await readlink(join(dir, "node_modules"))).toBe(join(repo, "node_modules"));
    expect(installs).toEqual([]);
  });

  it("installs once for a lockfile main changed during the night, and reuses that install", async () => {
    const root = await mkdtemp(join(tmpdir(), "pawl-modules-"));
    const repo = await project(root, "repo", '{ "v": 1 }', true);
    const installs: string[] = [];
    const options = { cacheDir: join(root, "cache"), install: (d: string) => { installs.push(d); return mkdir(join(d, "node_modules")).then(() => undefined); } };
    const first = await linkModules(repo, await project(root, "a", '{ "v": 2 }', false), options);
    const second = await linkModules(repo, await project(root, "b", '{ "v": 2 }', false), options);
    expect(first).toBe(second);
    expect(first?.startsWith(join(root, "cache"))).toBe(true);
    expect(installs).toHaveLength(1);
  });

  it("starts a stopped install again, and says why an install failed", async () => {
    const root = await mkdtemp(join(tmpdir(), "pawl-modules-"));
    const repo = await project(root, "repo", '{ "v": 1 }', true);
    const cacheDir = join(root, "cache");
    await expect(linkModules(repo, await project(root, "a", '{ "v": 3 }', false), { cacheDir, install: () => Promise.reject(new Error("npm ci exited 1")) })).rejects.toThrow(
      "could not install the target app's packages for its changed package-lock.json: npm ci exited 1",
    );
    let installs = 0;
    await linkModules(repo, await project(root, "b", '{ "v": 3 }', false), { cacheDir, install: () => { installs += 1; return Promise.resolve(); } });
    expect(installs).toBe(1);
  });

  it("links nothing when there are no packages and no lockfile to install from", async () => {
    const root = await mkdtemp(join(tmpdir(), "pawl-modules-"));
    expect(await linkModules(await project(root, "repo", null, false), await project(root, "checkout", null, false))).toBeNull();
  });
});
