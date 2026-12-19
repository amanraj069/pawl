// Keeps the target app's name out of everything the crew writes into runs/ and the report.
import { basename, join } from "node:path";

export const TARGET_PLACEHOLDER = "target-app";

/** Raw crew state for a night: the queue, Tirion's raw output and full file contents. Gitignored. */
export const STATE_DIR = ".state";

export function stateDir(nightDir: string): string {
  return join(nightDir, STATE_DIR);
}

export type Scrub = (text: string) => string;

/** Matches a name in any case, with or without a space, dash or underscore between its words. */
export function namePattern(name: string): RegExp | null {
  const words = name
    .split(/(?<=[a-z0-9])(?=[A-Z])|[\s_.-]+/)
    .map((w) => w.trim())
    .filter((w) => w.length > 0);
  if (words.join("").length < 3) return null;
  const escaped = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`));
  return new RegExp(escaped.join(String.raw`[\s_-]?`), "gi");
}

/** One scrubber for several names. Longer names go first, so a key like owner_name goes whole. */
export function makeScrub(names: readonly string[]): Scrub {
  const patterns = [...new Set(names.map((n) => n.trim()).filter((n) => n.length > 0))]
    .sort((a, b) => b.length - a.length)
    .map(namePattern)
    .filter((p): p is RegExp => p !== null);
  return (text) => patterns.reduce((out, pattern) => out.replace(pattern, TARGET_PLACEHOLDER), text);
}

/** The name to hide is the target repo's name. Its pattern also covers the clone folder and the cloud project key. */
export function targetNames(env: NodeJS.ProcessEnv): string[] {
  const repo = (env.TARGET_REPO ?? "").trim().replace(/\.git$/, "").replace(/\/$/, "");
  return repo === "" ? [] : [basename(repo)];
}

export function scrubFromEnv(env: NodeJS.ProcessEnv): Scrub {
  return makeScrub(targetNames(env));
}

/** Scrubs every string in a JSON value, keys included. */
export function scrubJson<T>(value: T, scrub: Scrub): T {
  return JSON.parse(scrub(JSON.stringify(value))) as T;
}
