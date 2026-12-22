// The target app's packages for a checkout of main. The clone's own install serves while main's
// lockfile matches it. When main changes its packages during a night, the checkout gets one install
// per lockfile, made once and kept for the rest of the run.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { access, copyFile, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const LOCK = "package-lock.json";
const DONE = ".pawl-installed";

/** Installs the packages of the package.json and lockfile in dir. */
export type Install = (dir: string) => Promise<void>;

export interface ModulesOptions {
  /** Where installs for other lockfiles are kept. A folder in the temp dir unless given. */
  readonly cacheDir?: string;
  readonly install?: Install;
}

const npmCi: Install = async (dir) => {
  // Install scripts stay off, as in the first install: they would run code from every package inside the crew.
  await execFileAsync("npm", ["ci", "--ignore-scripts", "--no-audit", "--no-fund"], { cwd: dir, maxBuffer: 64 * 1024 * 1024, timeout: 900_000 });
};

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function hashOf(file: string): Promise<string | null> {
  try {
    return createHash("sha256").update(await readFile(file)).digest("hex");
  } catch {
    return null;
  }
}

async function cachedInstall(dir: string, hash: string, options: ModulesOptions): Promise<string> {
  const root = join(options.cacheDir ?? join(tmpdir(), "pawl-modules"), hash.slice(0, 16));
  const modules = join(root, "node_modules");
  if (await exists(join(root, DONE))) return modules;
  // A half finished install from a stopped run is started again.
  await rm(root, { recursive: true, force: true });
  await mkdir(root, { recursive: true });
  await copyFile(join(dir, "package.json"), join(root, "package.json"));
  await copyFile(join(dir, LOCK), join(root, LOCK));
  try {
    await (options.install ?? npmCi)(root);
  } catch (error) {
    throw new Error(`could not install the target app's packages for its changed ${LOCK}: ${(error as Error).message}`, { cause: error });
  }
  await writeFile(join(root, DONE), `${hash}\n`);
  return modules;
}

/**
 * Links node_modules into a checkout of the target app, so type checks, lint and tests see the packages
 * its lockfile names. Returns the folder linked, or null when there is nothing to link.
 */
export async function linkModules(repo: string, dir: string, options: ModulesOptions = {}): Promise<string | null> {
  const want = await hashOf(join(dir, LOCK));
  const own = join(repo, "node_modules");
  let modules: string | null = null;
  if (want !== null && want !== (await hashOf(join(repo, LOCK)))) modules = await cachedInstall(dir, want, options);
  else if (await exists(own)) modules = own;
  if (modules !== null) await symlink(modules, join(dir, "node_modules"), "dir");
  return modules;
}
