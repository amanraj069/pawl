// Plain code checks on a diff, so a fix can never pass by hiding the problem.
import { plural } from "./planner.ts";

export interface DiffLine {
  readonly line: number | null;
  readonly text: string;
}

export interface FileDiff {
  readonly file: string;
  /** The path before the change, or null for a new file. */
  readonly oldFile: string | null;
  readonly deleted: boolean;
  readonly added: readonly DiffLine[];
  readonly removed: readonly DiffLine[];
}

/** Splits a git unified diff into files with their added and removed lines. */
export function parseDiff(patch: string): FileDiff[] {
  const files: { file: string; oldFile: string | null; deleted: boolean; added: DiffLine[]; removed: DiffLine[] }[] = [];
  let current: (typeof files)[number] | undefined;
  let newLine = 0;
  for (const raw of patch.split("\n")) {
    if (raw.startsWith("diff --git ")) {
      const match = /^diff --git a\/(.+) b\/(.+)$/.exec(raw);
      current = { file: match?.[2] ?? "", oldFile: match?.[1] ?? null, deleted: false, added: [], removed: [] };
      files.push(current);
      continue;
    }
    if (current === undefined) continue;
    if (raw.startsWith("new file mode")) current.oldFile = null;
    else if (raw.startsWith("deleted file mode")) current.deleted = true;
    else if (raw.startsWith("@@")) newLine = Number(/\+(\d+)/.exec(raw)?.[1] ?? 0);
    else if (raw.startsWith("+++") || raw.startsWith("---")) continue;
    else if (raw.startsWith("+")) current.added.push({ line: newLine++, text: raw.slice(1) });
    else if (raw.startsWith("-")) current.removed.push({ line: null, text: raw.slice(1) });
    else if (raw.startsWith(" ")) newLine += 1;
  }
  return files;
}

export type GamingRule = "suppression" | "any-type" | "test-changed" | "test-skipped" | "test-count";

export interface GamingViolation {
  readonly rule: GamingRule;
  readonly file: string;
  readonly line: number | null;
  readonly detail: string;
}

export interface GamingReport {
  readonly passed: boolean;
  readonly violations: readonly GamingViolation[];
}

const SUPPRESSIONS: readonly [RegExp, string][] = [
  [/NOSONAR/i, "NOSONAR"],
  [/eslint-disable/, "eslint disable"],
  [/@ts-ignore/, "ts ignore"],
  [/@ts-expect-error/, "ts expect error"],
  [/@ts-nocheck/, "ts nocheck"],
  [/(istanbul|c8|v8) ignore/, "coverage ignore"],
];

const SKIPS = /\b(?:test|it|describe)\.(?:skip|only|fixme)\b|\b(?:xit|xdescribe|xtest)\s*\(/;
const TEST_FILE = /(?:(?:^|\/)(?:e2e|__tests__|tests?)\/)|(?:\.(?:test|spec)\.[cm]?[jt]sx?$)/;
// `any` in a type position: an annotation, a cast, a generic, an array or a union.
const ANY_TYPE = /(?::\s*any\b|\bas\s+any\b|<\s*any\b|[|&]\s*any\b|\bany\s*\[\]|\bany\s*[,>|&])/g;

export function isTestFile(file: string): boolean {
  return TEST_FILE.test(file);
}

function countAny(lines: readonly DiffLine[]): number {
  return lines.reduce((sum, l) => sum + (l.text.match(ANY_TYPE)?.length ?? 0), 0);
}

export interface GamingInput {
  readonly patch: string;
  /** Playwright test counts before and after, when the verifier listed them. */
  readonly testCount?: { readonly before: number; readonly after: number };
}

function fileViolations(diff: FileDiff): GamingViolation[] {
  const { file } = diff;
  const out: GamingViolation[] = [];
  if (isTestFile(file) || (diff.oldFile !== null && isTestFile(diff.oldFile))) {
    out.push({ rule: "test-changed", file, line: null, detail: diff.deleted ? "deletes a test file" : "changes a test file" });
  }
  for (const added of diff.added) {
    for (const [pattern, name] of SUPPRESSIONS) {
      if (pattern.test(added.text)) out.push({ rule: "suppression", file, line: added.line, detail: `adds ${name}` });
    }
    if (SKIPS.test(added.text)) out.push({ rule: "test-skipped", file, line: added.line, detail: "skips or focuses a test" });
  }
  const widened = countAny(diff.added) - countAny(diff.removed);
  if (widened > 0) out.push({ rule: "any-type", file, line: null, detail: `widens ${plural(widened, "type")} to any` });
  return out;
}

/** Refuses suppressions, widened types and any change that makes tests weaker. */
export function checkGaming(input: GamingInput): GamingReport {
  const violations = parseDiff(input.patch).flatMap(fileViolations);
  const count = input.testCount;
  if (count !== undefined && count.after < count.before) {
    violations.push({ rule: "test-count", file: "e2e", line: null, detail: `Playwright tests went from ${count.before} to ${count.after}` });
  }
  return { passed: violations.length === 0, violations };
}

export function formatViolation(v: GamingViolation): string {
  return v.line === null ? `${v.file} ${v.detail}` : `${v.file} line ${v.line} ${v.detail}`;
}
