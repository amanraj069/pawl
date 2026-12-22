// Proves a cleared rule can be switched on, and edits the target app's ESLint config to switch it on.
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import sonarjs from "eslint-plugin-sonarjs";
import { ensureRule, enforce, stateOf, unenforce, type Ladder } from "./ladder.ts";
import { keyOf, type FileChange, type MergedPull } from "./prs.ts";
import { pollAnalysis, startAnalysis, type SonarIssue, type SonarSource } from "./sonar/client.ts";
import { plural } from "./planner.ts";
import { createWorktree, removeWorktree } from "./solver.ts";
import { targetEnv, type CommandOutcome, type SpecResults, type VerifierPorts } from "./verifier.ts";

export const ACTIVATION_TOOL = "github.activationPr.create";
export const PROFILE_TOOL = "sonar.profile.write";
/** The quality profile on the local SonarQube server that holds every enforced rule. */
export const ENFORCED_PROFILE = "Pawl enforced";
export const PROFILE_LANGUAGE = "ts";
export const ESLINT_CONFIG = "eslint.config.mjs";
export const PLUGIN = "eslint-plugin-sonarjs";
/** The plugin version an activation PR adds, the same one Pawl lints itself with. */
export const PLUGIN_VERSION = "4.2.3";
export const BLOCK_START = "// pawl: enforced rules start";
export const BLOCK_END = "// pawl: enforced rules end";
const IMPORT_LINE = `import sonarjs from "${PLUGIN}";`;

export class ActivationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ActivationError";
  }
}

/** The idempotency key of a rule's activation PR. */
export function activationKey(rule: string): string {
  return `${rule}:activate`;
}

// SonarQube keys and eslint-plugin-sonarjs rule names

interface RuleMeta {
  readonly meta?: { readonly docs?: { readonly url?: string } };
}

const SONAR_ID = /\/rspec\/(S\d+)\//;

function ruleIndex(rules: Readonly<Record<string, RuleMeta>>): Map<string, string> {
  const index = new Map<string, string>();
  for (const [name, rule] of Object.entries(rules)) {
    const id = SONAR_ID.exec(rule.meta?.docs?.url ?? "")?.[1];
    if (id !== undefined && !index.has(id)) index.set(id, name);
  }
  return index;
}

const PLUGIN_RULES = ruleIndex((sonarjs as unknown as { rules: Record<string, RuleMeta> }).rules);

/** The ESLint rule for a SonarQube key, such as sonarjs/no-nested-conditional for typescript:S3358. */
export function eslintRuleFor(sonarKey: string, index: ReadonlyMap<string, string> = PLUGIN_RULES): string | null {
  const id = sonarKey.split(":").at(-1) ?? "";
  const name = index.get(id);
  return name === undefined ? null : `sonarjs/${name}`;
}

/** The SonarQube key for an ESLint rule. TypeScript keys, as the target app is TypeScript. */
export function sonarKeyFor(eslintRule: string, index: ReadonlyMap<string, string> = PLUGIN_RULES): string | null {
  const name = eslintRule.replace(/^sonarjs\//, "");
  for (const [id, rule] of index) if (rule === name) return `typescript:${id}`;
  return null;
}

export { PLUGIN_RULES };

// The target app's ESLint config

/** The ESLint rules in Pawl's block of the config, in order. */
export function enforcedRulesIn(config: string): string[] {
  const start = config.indexOf(BLOCK_START);
  const end = config.indexOf(BLOCK_END);
  if (start === -1 || end < start) return [];
  return [...config.slice(start, end).matchAll(/"(sonarjs\/[a-z0-9-]+)":\s*"error"/g)].map((m) => m[1] ?? "");
}

function block(rules: readonly string[], indent: string): string {
  const entries = rules.map((r) => `"${r}": "error"`).join(", ");
  return [`${indent}${BLOCK_START}`, `${indent}{ plugins: { sonarjs }, rules: { ${entries} } },`, `${indent}${BLOCK_END}`].join("\n");
}

/** The config with exactly these rules on as errors in Pawl's block. Everything else stays as it is. */
export function withEnforcedRules(config: string, rules: readonly string[]): string {
  const start = config.indexOf(BLOCK_START);
  const end = config.indexOf(BLOCK_END);
  if (start !== -1 && end > start) {
    const lineStart = config.lastIndexOf("\n", start) + 1;
    const indent = config.slice(lineStart, start);
    return config.slice(0, lineStart) + block(rules, indent) + config.slice(end + BLOCK_END.length);
  }
  // The array is either exported directly or defined before the export.
  const exported = config.indexOf("export default");
  const direct = /export default\s*\[/.test(config);
  const close = direct || exported === -1 ? config.lastIndexOf("];") : config.lastIndexOf("];", exported);
  if (close === -1) throw new ActivationError(`${ESLINT_CONFIG} has no config array that Pawl can add a rule to`);
  const lines = config.slice(0, close).trimEnd();
  const withComma = lines.endsWith(",") || lines.endsWith("[") ? lines : `${lines},`;
  const body = `${withComma}\n${block(rules, "  ")}\n${config.slice(close)}`;
  return body.includes(IMPORT_LINE) ? body : addImport(body);
}

function addImport(config: string): string {
  const imports = [...config.matchAll(/^import .*;$/gm)];
  const last = imports.at(-1);
  if (last === undefined) return `${IMPORT_LINE}\n${config}`;
  const at = last.index + last[0].length;
  return `${config.slice(0, at)}\n${IMPORT_LINE}${config.slice(at)}`;
}

// Proving a rule is ready

export type ActivationCheckName = "sonarqube" | "eslint" | "ratchet" | "full suite";

export interface ActivationCheck {
  readonly name: ActivationCheckName;
  readonly status: "passed" | "failed" | "skipped";
  readonly evidence: string;
}

export interface MainCheckout {
  readonly dir: string;
  readonly baseSha: string;
}

/** Everything the proof does to a throwaway worktree of the target app's main branch. */
export interface ActivationPorts {
  /** A full fresh analysis of the checkout. Returns every open issue it found. */
  scan(dir: string): Promise<{ readonly taskId: string; readonly issues: readonly SonarIssue[] }>;
  /** Installs the plugin when needed and writes the config. Returns the files the activation PR changes. */
  prepare(dir: string, rules: readonly string[]): Promise<FileChange[]>;
  /** ESLint as the target app's build runs it. */
  lint(dir: string): Promise<CommandOutcome>;
  /** Reverts one merged fix without committing. False when it does not apply cleanly. */
  revert(dir: string, sha: string): Promise<boolean>;
  /** Puts the checkout back as prepare left it. */
  restore(dir: string): Promise<void>;
  /** Every Playwright test of the target app. */
  fullSuite(dir: string): Promise<SpecResults>;
  /** Runs again, once each with no retries, the spec files that hold these test ids. */
  rerun(dir: string, testIds: readonly string[]): Promise<SpecResults>;
}

export interface ActivationProof {
  readonly rule: string;
  readonly eslintRule: string | null;
  readonly idempotencyKey: string;
  readonly baseSha: string;
  readonly ready: boolean;
  readonly reason: string | null;
  readonly violationsOnMain: number;
  readonly sonarTaskId: string;
  readonly tests: { readonly run: number; readonly passed: number } | null;
  readonly checks: readonly ActivationCheck[];
  /** The files the activation PR changes. Kept in the raw state, never in the public receipt. */
  readonly files: readonly FileChange[];
  readonly createdAt: string;
}

export interface ProveInput {
  /** Rules on the ladder that are not enforced yet, best first. */
  readonly rules: readonly string[];
  /** ESLint rules already on as errors on main. */
  readonly enforced: readonly string[];
  /** Merge commits of merged fix PRs, by rule. */
  readonly mergedFixes: ReadonlyMap<string, readonly string[]>;
  readonly checkout: MainCheckout;
  readonly ports: ActivationPorts;
  readonly now: () => Date;
}

function lastLines(text: string, n = 5): string {
  return text.trim().split("\n").slice(-n).join(" ").slice(0, 400);
}

/** Reverts merged fixes one at a time until one applies, and checks ESLint now fails on the rule. */
async function ratchet(ports: ActivationPorts, dir: string, eslintRule: string, shas: readonly string[]): Promise<ActivationCheck> {
  for (const sha of shas) {
    if (!(await ports.revert(dir, sha))) {
      await ports.restore(dir);
      continue;
    }
    const lint = await ports.lint(dir);
    await ports.restore(dir);
    const caught = !lint.ok && lint.output.includes(eslintRule);
    return {
      name: "ratchet",
      status: caught ? "passed" : "failed",
      evidence: caught
        ? `reverting merged fix ${sha.slice(0, 7)} in a throwaway worktree makes ESLint fail on ${eslintRule}`
        : `reverting merged fix ${sha.slice(0, 7)} did not make ESLint fail on ${eslintRule}`,
    };
  }
  return { name: "ratchet", status: "failed", evidence: shas.length === 0 ? "no merged fix to revert yet" : "no merged fix reverts cleanly on main" };
}

type SuiteResult = { check: ActivationCheck; tests: { run: number; passed: number } };

/** Reverts every fix it can, starting again without a fix that does not apply. Returns the ones reverted. */
async function revertAll(ports: ActivationPorts, dir: string, shas: readonly string[]): Promise<string[]> {
  let applied: string[] = [];
  for (const sha of shas) {
    if (await ports.revert(dir, sha)) {
      applied.push(sha);
      continue;
    }
    // A conflict leaves the tree half reverted, so go back and apply the ones that worked again.
    await ports.restore(dir);
    const again: string[] = [];
    for (const done of applied) if (await ports.revert(dir, done)) again.push(done);
    applied = again;
  }
  return applied;
}

/**
 * The full suite on main. A test that fails there is held against the rule unless it also fails with
 * every merged fix for the rule reverted: the standard the verifier holds each fix to, so a failure
 * Pawl did not cause never blocks the rule, and one it did always does.
 */
async function suiteCheck(ports: ActivationPorts, dir: string, shas: readonly string[]): Promise<SuiteResult> {
  const results = await ports.fullSuite(dir);
  const outcomes = [...results.values()];
  const failing = [...results].filter(([, o]) => o === "failed").map(([id]) => id);
  const passed = outcomes.filter((o) => o === "passed" || o === "flaky").length;
  const run = outcomes.filter((o) => o !== "skipped").length;
  const flaky = outcomes.filter((o) => o === "flaky").length;
  const tests = { run, passed };
  const failed = (evidence: string): SuiteResult => ({ check: { name: "full suite", status: "failed", evidence }, tests });
  if (run === 0) return failed("no test ran on main");
  if (failing.length === 0) return { check: { name: "full suite", status: "passed", evidence: `${passed} of ${run} tests passed on main, ${flaky} flaky` }, tests };
  const onMain = `${failing.length} of ${run} tests failed on main`;
  const reverted = await revertAll(ports, dir, shas);
  if (reverted.length < shas.length) {
    await ports.restore(dir);
    return failed(`${onMain}, and only ${reverted.length} of the rule's ${plural(shas.length, "merged fix", "merged fixes")} could be reverted to check them: ${failing.slice(0, 5).join(", ")}`);
  }
  const without = await ports.rerun(dir, failing);
  await ports.restore(dir);
  const caused = failing.filter((id) => without.get(id) !== "failed");
  if (caused.length > 0) return failed(`${onMain}, ${caused.length} of them pass once the rule's merged fixes are reverted: ${caused.slice(0, 5).join(", ")}`);
  return {
    check: { name: "full suite", status: "passed", evidence: `${passed} of ${run} tests passed on main, ${flaky} flaky. The ${failing.length} that fail also fail with all ${plural(shas.length, "merged fix", "merged fixes")} for this rule reverted, so none of them is caused by Pawl: ${failing.slice(0, 5).join(", ")}` },
    tests,
  };
}

function proof(input: ProveInput, rule: string, fields: Partial<ActivationProof> & Pick<ActivationProof, "violationsOnMain" | "sonarTaskId" | "checks">): ActivationProof {
  const reason = fields.checks.find((c) => c.status === "failed");
  return {
    rule,
    eslintRule: fields.eslintRule ?? null,
    idempotencyKey: activationKey(rule),
    baseSha: input.checkout.baseSha,
    ready: reason === undefined && fields.checks.some((c) => c.name === "full suite"),
    reason: reason === undefined ? null : `${reason.name}: ${reason.evidence}`,
    tests: fields.tests ?? null,
    files: fields.files ?? [],
    createdAt: input.now().toISOString(),
    ...fields,
  };
}

/**
 * Proves at most one cleared rule ready to switch on: no open violation on main in a fresh analysis,
 * ESLint passes with it on, reverting a merged fix makes ESLint fail, and no test fails on main because of
 * the rule's merged fixes.
 * Returns a proof for every rule with no open violation, ready or not, and none for the others.
 */
export async function proveReadyRule(input: ProveInput): Promise<ActivationProof[]> {
  const { ports, checkout } = input;
  const scan = await ports.scan(checkout.dir);
  const proofs: ActivationProof[] = [];
  for (const rule of input.rules) {
    const count = scan.issues.filter((i) => i.rule === rule).length;
    if (count > 0) continue;
    const base = { violationsOnMain: 0, sonarTaskId: scan.taskId };
    const sonarCheck: ActivationCheck = { name: "sonarqube", status: "passed", evidence: `fresh analysis ${scan.taskId} of main finds no open ${rule} violation` };
    const eslintRule = eslintRuleFor(rule);
    if (eslintRule === null) {
      proofs.push(proof(input, rule, { ...base, checks: [sonarCheck, { name: "eslint", status: "failed", evidence: `${PLUGIN} has no rule for ${rule}` }] }));
      continue;
    }
    const files = await ports.prepare(checkout.dir, [...input.enforced, eslintRule]);
    const lint = await ports.lint(checkout.dir);
    const lintCheck: ActivationCheck = lint.ok
      ? { name: "eslint", status: "passed", evidence: `ESLint passes on main with ${eslintRule} as an error` }
      : { name: "eslint", status: "failed", evidence: `ESLint fails on main with ${eslintRule} as an error: ${lastLines(lint.output)}` };
    const checks = [sonarCheck, lintCheck];
    if (lint.ok) checks.push(await ratchet(ports, checkout.dir, eslintRule, input.mergedFixes.get(rule) ?? []));
    if (checks.some((c) => c.status === "failed")) {
      proofs.push(proof(input, rule, { ...base, eslintRule, checks }));
      continue;
    }
    // The full suite runs once, for the one rule the activation PR is for.
    const suite = await suiteCheck(ports, checkout.dir, input.mergedFixes.get(rule) ?? []);
    proofs.push(proof(input, rule, { ...base, eslintRule, checks: [...checks, suite.check], tests: suite.tests, files }));
    break;
  }
  return proofs;
}

// The real ports, on a throwaway worktree of the target app's main branch

export interface DefaultActivationOptions {
  readonly repo: string;
  /** Where the throwaway worktree goes. */
  readonly workDir: string;
  readonly env: NodeJS.ProcessEnv;
  readonly sonar: { readonly source: SonarSource; readonly hostUrl: string; readonly token: string; readonly project: string };
  /** Runs the target app's Playwright suite, as the verifier does. */
  readonly tests: Pick<VerifierPorts, "specFiles" | "runSpecs">;
  /** The plugin version to add, the same one Pawl uses. */
  readonly pluginVersion: string;
}

const NODE_BIN = dirname(process.execPath);

async function exec(command: string, args: readonly string[], cwd: string, env: Record<string, string>, timeoutMs = 900_000): Promise<CommandOutcome> {
  return new Promise((resolve) => {
    execFile(join(NODE_BIN, command), args, { cwd, env: { ...env, PATH: [NODE_BIN, env.PATH ?? ""].join(delimiter) }, timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024 }, (error, stdout, stderr) => {
      resolve({ ok: error === null, output: `${stdout}${stderr}` });
    });
  });
}

async function gitIn(dir: string, args: readonly string[]): Promise<CommandOutcome> {
  return new Promise((resolve) => {
    execFile("/usr/bin/git", args, { cwd: dir, maxBuffer: 32 * 1024 * 1024 }, (error, stdout, stderr) => {
      resolve({ ok: error === null, output: `${stdout}${stderr}` });
    });
  });
}

async function must(outcome: Promise<CommandOutcome>, what: string): Promise<string> {
  const done = await outcome;
  if (!done.ok) throw new ActivationError(`${what} failed: ${lastLines(done.output)}`);
  return done.output;
}

/** A fresh worktree of origin/main with no linked node_modules, so installing the plugin never touches the clone. */
export async function checkoutMain(options: Pick<DefaultActivationOptions, "repo" | "workDir">, now: Date): Promise<MainCheckout & { readonly cleanup: () => Promise<void> }> {
  const branch = `pawl/activation-check-${now.getTime()}`;
  const worktree = await createWorktree({ repo: options.repo, dir: join(options.workDir, "main"), branch, baseRef: "origin/main", fetch: ["origin", "main"] });
  return { dir: worktree.dir, baseSha: worktree.baseSha, cleanup: () => removeWorktree(options.repo, worktree) };
}

export function defaultActivationPorts(options: DefaultActivationOptions): ActivationPorts {
  const env = targetEnv(options.env);
  return {
    scan: async (dir) => {
      const workDir = await mkdtemp(join(tmpdir(), "pawl-activation-scan-"));
      try {
        const taskId = await startAnalysis({ projectDir: dir, projectKey: options.sonar.project, hostUrl: options.sonar.hostUrl, token: options.sonar.token, workDir });
        const task = await pollAnalysis(options.sonar.source, taskId);
        if (task.status !== "SUCCESS") throw new ActivationError(`analysis ${taskId} ended ${task.status}`);
        return { taskId, issues: await options.sonar.source.searchIssues(options.sonar.project) };
      } finally {
        await rm(workDir, { recursive: true, force: true });
      }
    },
    prepare: async (dir, rules) => {
      await must(exec("npm", ["ci", "--no-audit", "--no-fund"], dir, env), "npm ci");
      const pkg = JSON.parse(await readFile(join(dir, "package.json"), "utf8")) as { dependencies?: object; devDependencies?: object };
      if (!(PLUGIN in (pkg.devDependencies ?? {})) && !(PLUGIN in (pkg.dependencies ?? {}))) {
        await must(exec("npm", ["install", "--save-dev", "--save-exact", "--no-audit", "--no-fund", `${PLUGIN}@${options.pluginVersion}`], dir, env), `installing ${PLUGIN}`);
      }
      const configPath = join(dir, ESLINT_CONFIG);
      await writeFile(configPath, withEnforcedRules(await readFile(configPath, "utf8"), rules));
      const changed = (await must(gitIn(dir, ["diff", "--name-only"]), "git diff")).split("\n").filter(Boolean);
      const files = await Promise.all(changed.map(async (path) => ({ path, content: await readFile(join(dir, path), "utf8") })));
      // A local commit in the throwaway worktree, never pushed, so restore can go back to it.
      await must(gitIn(dir, ["-c", "user.name=pawl", "-c", "user.email=pawl@localhost", "commit", "--quiet", "--no-verify", "-am", "pawl activation check"]), "git commit");
      return files;
    },
    lint: (dir) => exec("npx", ["--no-install", "next", "lint"], dir, env),
    revert: async (dir, sha) => {
      const parents = (await gitIn(dir, ["rev-list", "--parents", "-n", "1", sha])).output.trim().split(" ").length - 1;
      return (await gitIn(dir, ["revert", "--no-commit", ...(parents > 1 ? ["-m", "1"] : []), sha])).ok;
    },
    restore: async (dir) => {
      await gitIn(dir, ["revert", "--abort"]);
      await must(gitIn(dir, ["reset", "--hard", "--quiet", "HEAD"]), "git reset");
    },
    fullSuite: async (dir) => options.tests.runSpecs(dir, await options.tests.specFiles(dir)),
    rerun: async (dir, testIds) => {
      // A test id starts with its spec file, relative to the test folder.
      const files = new Set(testIds.map((id) => id.split(" › ")[0] ?? ""));
      const specs = (await options.tests.specFiles(dir)).filter((spec) => [...files].some((f) => f !== "" && (spec === f || spec.endsWith(`/${f}`))));
      // One try is enough: a test that fails once without the rule's fixes fails without Pawl.
      return options.tests.runSpecs(dir, specs, 0);
    },
  };
}

// Following main: merged fixes, merged activation PRs and reverts

/** The rule a Pawl key belongs to, such as typescript:S3358 for typescript:S3358:f9db7f55ca9c. */
function ruleOfKey(key: string): string {
  return key.slice(0, key.lastIndexOf(":"));
}

/** Merge commits of merged fix PRs, by rule, newest first. Activation PRs are left out. */
export function mergedFixesByRule(merged: readonly MergedPull[]): Map<string, string[]> {
  const byRule = new Map<string, string[]>();
  for (const pr of merged) {
    const key = keyOf(pr.body);
    if (key === null || key.endsWith(":activate")) continue;
    const rule = ruleOfKey(key);
    byRule.set(rule, [...(byRule.get(rule) ?? []), pr.mergeSha]);
  }
  return byRule;
}

/** The number of the merged activation PR for a rule, or null. */
export function activationPrFor(merged: readonly MergedPull[], rule: string): number | null {
  return merged.find((pr) => keyOf(pr.body) === activationKey(rule))?.number ?? null;
}

export interface MainSync {
  readonly ladder: Ladder;
  readonly changes: readonly string[];
}

/**
 * Follows the ESLint config on main. A rule on there through a merged activation PR is enforced.
 * An enforced rule that is no longer on, after a revert, is switched off.
 */
export function syncLadderWithMain(ladder: Ladder, config: string | null, merged: readonly MergedPull[], now: Date): MainSync {
  const onMain = new Set(enforcedRulesIn(config ?? "").map((r) => sonarKeyFor(r)).filter((k): k is string => k !== null));
  let next = ladder;
  const changes: string[] = [];
  for (const rule of onMain) {
    if (stateOf(next, rule) === "enforced") continue;
    const pr = activationPrFor(merged, rule);
    if (pr === null) {
      changes.push(`${rule} is on in the ESLint config on main without a Pawl activation PR, so the ladder leaves it as it is`);
      continue;
    }
    next = enforce(ensureRule(next, rule, now), rule, pr, now);
    changes.push(`${rule} is enforced: you merged activation PR #${pr}`);
  }
  for (const [rule, entry] of Object.entries(next.rules)) {
    if (entry.state !== "enforced" || onMain.has(rule)) continue;
    next = unenforce(next, rule, now);
    changes.push(`${rule} was switched off: it is no longer on in the ESLint config on main`);
  }
  return { ladder: next, changes };
}

/** The SonarQube profile writes the crew makes, outside the night window only. */
export interface ProfileWriter {
  ensureProfile(name: string, language: string): Promise<string>;
  setRuleActive(profileKey: string, rule: string, active: boolean): Promise<void>;
  activeRules(profileKey: string): Promise<string[]>;
}

/** Makes the enforced profile on the local SonarQube server hold exactly the enforced rules. */
export async function syncProfile(writer: ProfileWriter, enforced: readonly string[]): Promise<{ activated: string[]; deactivated: string[] }> {
  const key = await writer.ensureProfile(ENFORCED_PROFILE, PROFILE_LANGUAGE);
  const active = new Set(await writer.activeRules(key));
  const wanted = new Set(enforced);
  const activated = enforced.filter((r) => !active.has(r));
  const deactivated = [...active].filter((r) => !wanted.has(r));
  for (const rule of activated) await writer.setRuleActive(key, rule, true);
  for (const rule of deactivated) await writer.setRuleActive(key, rule, false);
  return { activated, deactivated };
}

/** Rules that may be asked about: not enforced and not demoted, most accepted fixes first. */
export function activationCandidates(ladder: Ladder): string[] {
  return Object.entries(ladder.rules)
    .filter(([, e]) => e.state === "probation" || e.state === "promoted")
    .sort((a, b) => b[1].reviews.filter((r) => r.verdict === "accepted").length - a[1].reviews.filter((r) => r.verdict === "accepted").length || a[0].localeCompare(b[0]))
    .map(([rule]) => rule);
}
