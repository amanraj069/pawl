// Runs Tirion headless on one batch, in its own git worktree, under Omega's SubagentSupervisor.
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import {
  CommandSubagentRunner,
  FileSubagentSessionStore,
  LocalSandbox,
  SubagentSupervisor,
  type JsonObject,
} from "@future-agi/omega-core";
import type { Ledger } from "./ledger.ts";
import { linkModules } from "./modules.ts";
import type { BatchJob } from "./queue.ts";
import { ToolDeniedError, type ToolFirewall } from "./workflow.ts";

const execFileAsync = promisify(execFile);

export const TIRION_TIMEOUT_SECONDS = 900;
export const SKILL_FILE = "skills/pawl-fix/SKILL.md";
export const EXIT_OK = 0;
export const EXIT_FAILED = 1;
export const EXIT_PROVIDER_LOST = 75;
export const EXIT_TERMINATED = 143;
/** The supervisor's own limit sits past Tirion's, so Tirion can stop itself first. */
const SUPERVISOR_GRACE_MS = 60_000;
const CONTINUE_PROMPT = "The connection to the model dropped. Continue the same task from where you stopped.";
const VORTEX_ANALYSIS_TOOL = "vortex_analyze_changes";

// Only these reach Tirion. No token from Pawl's own environment is ever passed on.
const ENV_ALLOWLIST = ["HOME", "USER", "LOGNAME", "LANG", "LC_ALL", "TERM"] as const;
const SYSTEM_PATH = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"];

export class SolverError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SolverError";
  }
}

// Tirion result-json

const resultSchema = z.looseObject({
  schema_version: z.literal(1),
  session_id: z.string().optional(),
  outcome: z.looseObject({ status: z.string() }),
  exit_code: z.number().int(),
  exit_classification: z.string().optional(),
  final_text: z.string().optional(),
  error: z.string().optional(),
  incomplete: z.looseObject({ reason: z.string().optional() }).optional(),
  tools: z.looseObject({ calls: z.number(), errors: z.number(), denials: z.number() }).optional(),
  permissions: z.looseObject({ denied: z.number() }).optional(),
  usage: z
    .looseObject({
      session: z
        .looseObject({
          estimated_usd_micros: z.number().nullable().optional(),
          subscription_covered_usd_micros: z.number().nullable().optional(),
        })
        .optional(),
    })
    .optional(),
  provider: z.string().optional(),
  configured_model: z.string().optional(),
  effective_model: z.string().optional(),
  vortex: z.looseObject({ phase: z.string().optional(), message: z.string().optional() }).optional(),
});

export interface TirionResult {
  readonly sessionId: string | null;
  readonly status: string;
  readonly exitCode: number;
  readonly classification: string | null;
  readonly finalText: string;
  readonly error: string | null;
  readonly incompleteReason: string | null;
  readonly toolCalls: number;
  readonly permissionDenials: number;
  readonly costUsd: number | null;
  readonly subscriptionCoveredUsd: number | null;
  readonly provider: string | null;
  readonly model: string | null;
  readonly vortexPhase: string | null;
  readonly vortexMessage: string | null;
}

function usd(micros: number | null | undefined): number | null {
  return typeof micros === "number" ? micros / 1_000_000 : null;
}

export function parseTirionResult(text: string): TirionResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SolverError("Tirion result is not JSON");
  }
  const parsed = resultSchema.safeParse(raw);
  if (!parsed.success) throw new SolverError(`Tirion result has an unexpected shape: ${parsed.error.issues[0]?.message ?? "unknown"}`);
  const r = parsed.data;
  return {
    sessionId: r.session_id ?? null,
    status: r.outcome.status,
    exitCode: r.exit_code,
    classification: r.exit_classification ?? null,
    finalText: r.final_text ?? "",
    error: r.error ?? null,
    incompleteReason: r.incomplete?.reason ?? null,
    toolCalls: r.tools?.calls ?? 0,
    permissionDenials: r.permissions?.denied ?? 0,
    costUsd: usd(r.usage?.session?.estimated_usd_micros),
    subscriptionCoveredUsd: usd(r.usage?.session?.subscription_covered_usd_micros),
    provider: r.provider ?? null,
    model: r.effective_model ?? r.configured_model ?? null,
    vortexPhase: r.vortex?.phase ?? null,
    vortexMessage: r.vortex?.message ?? null,
  };
}

// Vortex counts from the JSONL stream

export interface VortexCounts {
  /** Vortex readiness as Tirion reported it, or "unknown". */
  readonly phase: string;
  /** How many times Vortex analysed the change. */
  readonly analyses: number;
  /** Issues the first analysis found in Tirion's own change. */
  readonly introduced: number | null;
  /** Issues from the first analysis that the last one no longer found. */
  readonly solvedByVortex: number | null;
  /** Issues the last analysis still found. */
  readonly remaining: number | null;
  /** Calls per Vortex tool. */
  readonly toolCalls: Readonly<Record<string, number>>;
}

const toolEventSchema = z.looseObject({
  type: z.literal("tool_call_completed"),
  data: z.looseObject({ tool_name: z.string(), status: z.string().optional(), content: z.unknown().optional() }),
});

const COUNT_FIELDS = ["finding_count", "findings_count", "issue_count", "issues_count"];
const LIST_FIELDS = ["findings", "issues"];

/** Number of findings in one analysis result, or null when the shape holds none. */
export function countFindings(content: unknown, depth = 0): number | null {
  if (depth > 4 || content === null || typeof content !== "object") return null;
  if (Array.isArray(content)) return null;
  const record = content as Record<string, unknown>;
  for (const field of COUNT_FIELDS) {
    const value = record[field];
    if (typeof value === "number") return value;
  }
  for (const field of LIST_FIELDS) {
    const value = record[field];
    if (Array.isArray(value)) return value.length;
  }
  for (const value of Object.values(record)) {
    const nested = countFindings(value, depth + 1);
    if (nested !== null) return nested;
  }
  return null;
}

export interface VortexEvents {
  readonly counts: VortexCounts;
  /** Every Vortex tool result, kept for the receipt. */
  readonly raw: readonly JsonObject[];
}

export function vortexFromStream(stream: string, phase: string | null): VortexEvents {
  const toolCalls: Record<string, number> = {};
  const findings: (number | null)[] = [];
  const raw: JsonObject[] = [];
  for (const line of stream.split("\n")) {
    if (!line.includes("vortex_")) continue;
    let event: unknown;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    const parsed = toolEventSchema.safeParse(event);
    if (!parsed.success || !parsed.data.data.tool_name.startsWith("vortex_")) continue;
    const { tool_name: tool, content } = parsed.data.data;
    toolCalls[tool] = (toolCalls[tool] ?? 0) + 1;
    raw.push(parsed.data.data as JsonObject);
    if (tool === VORTEX_ANALYSIS_TOOL) findings.push(countFindings(content));
  }
  const first = findings[0] ?? null;
  const last = findings.at(-1) ?? null;
  return {
    counts: {
      phase: phase ?? "unknown",
      analyses: findings.length,
      introduced: first,
      solvedByVortex: first !== null && last !== null ? Math.max(0, first - last) : null,
      remaining: last,
      toolCalls,
    },
    raw,
  };
}

// Prompt and command line

export interface SolverIssue {
  readonly file: string;
  readonly line: number | null;
  readonly message: string;
}

function skillBody(skill: string): string {
  return skill.replace(/^---\n[\s\S]*?\n---\n/, "").trim();
}

/** The pawl-fix skill followed by the task. The prompt never carries a token. */
export function buildPrompt(skill: string, job: BatchJob, issues: readonly SolverIssue[]): string {
  const lines = [
    skillBody(skill),
    "",
    "## Task",
    "",
    `Rule: ${job.rule}, ${job.ruleName}`,
    "",
    "Files you may change:",
    ...job.files.map((file, i) => `${i + 1}. ${file}`),
  ];
  if (issues.length > 0) {
    lines.push("", `Violations to fix (${issues.length}):`);
    issues.forEach((issue, i) => {
      const where = issue.line === null ? issue.file : `${issue.file} line ${issue.line}`;
      lines.push(`${i + 1}. ${where}: ${issue.message}`);
    });
  }
  return lines.join("\n");
}

export interface TirionArgsInput {
  readonly prompt: string;
  readonly sessionId: string;
  readonly resume: boolean;
  readonly resultFile: string;
  readonly cwd: string;
  readonly timeoutSeconds: number;
}

export function tirionArgs(input: TirionArgsInput): string[] {
  return [
    "--prompt",
    input.prompt,
    "-C",
    input.cwd,
    "--format",
    "jsonl",
    "--result-file",
    input.resultFile,
    "--prompt-permission-mode",
    "fail-on-ask",
    "--access",
    "workspace",
    "--timeout",
    String(input.timeoutSeconds),
    "--session-id",
    input.sessionId,
    ...(input.resume ? ["--resume-existing"] : []),
    // Keep the session in this process, so a kill or timeout stops the real work.
    "--in-process",
    "--no-memory-auto-save",
  ];
}

/** A minimal environment for Tirion: who the user is, where things are, and nothing secret. */
export function tirionEnv(base: NodeJS.ProcessEnv, commandPath: string, extra: Readonly<Record<string, string>> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of ENV_ALLOWLIST) {
    const value = base[key];
    if (value !== undefined && value !== "") env[key] = value;
  }
  const dirs = [dirname(commandPath), dirname(process.execPath), ...SYSTEM_PATH];
  env.PATH = [...new Set(dirs)].join(delimiter);
  return { ...env, ...extra };
}

export async function resolveCommand(name: string, pathValue: string | undefined): Promise<string> {
  if (isAbsolute(name)) return name;
  for (const dir of (pathValue ?? "").split(delimiter)) {
    if (dir === "") continue;
    const candidate = join(dir, name);
    try {
      await access(candidate, constants.X_OK);
      return candidate;
    } catch {
      // Not in this folder.
    }
  }
  throw new SolverError(`${name} was not found on PATH`);
}

// Vortex settings

export interface VortexSettings {
  /** "eu", "us" or a Cloud URL, as TIRION_VORTEX_CLOUD takes it. */
  readonly cloud: string;
  readonly organization: string;
  readonly project: string;
  /** The Vortex only token. Never Pawl's own SonarQube or GitHub token. */
  readonly token: string;
}

export function cloudRegion(url: string): string {
  const host = new URL(url).hostname;
  if (host === "sonarcloud.io" || host.endsWith(".sonarcloud.io")) return "eu";
  if (host === "sonarqube.us" || host.endsWith(".sonarqube.us")) return "us";
  return url;
}

/** Vortex settings from .env, or undefined when VORTEX_TOKEN is not set. */
export function vortexSettingsFromEnv(env: NodeJS.ProcessEnv): VortexSettings | undefined {
  const token = env.VORTEX_TOKEN?.trim() ?? "";
  if (token === "") return undefined;
  const organization = env.SONAR_CLOUD_ORG?.trim() ?? "";
  const project = env.SONAR_CLOUD_PROJECT_KEY?.trim() ?? "";
  if (organization === "" || project === "") throw new SolverError("VORTEX_TOKEN needs SONAR_CLOUD_ORG and SONAR_CLOUD_PROJECT_KEY too");
  return { cloud: cloudRegion(env.SONAR_CLOUD_URL?.trim() || "https://sonarcloud.io"), organization, project, token };
}

export function vortexEnv(settings: VortexSettings, tokenFile: string, root: string): Record<string, string> {
  return {
    TIRION_VORTEX_CLOUD: settings.cloud,
    TIRION_VORTEX_ORGANIZATION: settings.organization,
    TIRION_VORTEX_PROJECT: settings.project,
    TIRION_VORTEX_PROJECT_ROOT: root,
    TIRION_VORTEX_TOKEN_FILE: tokenFile,
  };
}

// Git worktree and diff

async function git(cwd: string, args: readonly string[]): Promise<string> {
  // Hooks are off, so making a worktree never runs the target app's own scripts.
  const { stdout } = await execFileAsync("git", ["-c", "core.hooksPath=/dev/null", ...args], { cwd, maxBuffer: 64 * 1024 * 1024 });
  return stdout;
}

export interface Worktree {
  readonly dir: string;
  readonly branch: string;
  readonly baseSha: string;
}

export interface WorktreeInput {
  readonly repo: string;
  readonly dir: string;
  readonly branch: string;
  readonly baseRef: string;
  /** Fetches this remote branch first, for example ["origin", "main"]. */
  readonly fetch?: readonly [string, string];
  /** Links the packages main's lockfile names into the worktree, so offline type checks work. */
  readonly linkNodeModules?: boolean;
}

export async function createWorktree(input: WorktreeInput): Promise<Worktree> {
  if (input.fetch !== undefined) await git(input.repo, ["fetch", "--quiet", ...input.fetch]);
  await mkdir(dirname(input.dir), { recursive: true });
  await git(input.repo, ["worktree", "add", "--quiet", "-b", input.branch, input.dir, input.baseRef]);
  if (input.linkNodeModules === true) await linkModules(input.repo, input.dir);
  return { dir: input.dir, branch: input.branch, baseSha: (await git(input.dir, ["rev-parse", "HEAD"])).trim() };
}

export async function removeWorktree(repo: string, worktree: Worktree): Promise<void> {
  await git(repo, ["worktree", "remove", "--force", worktree.dir]);
  await git(repo, ["branch", "-D", worktree.branch]);
}

export interface BatchDiff {
  readonly files: readonly string[];
  readonly added: number;
  readonly removed: number;
  /** Changed files that the batch did not list. The verifier refuses these. */
  readonly outsideBatch: readonly string[];
  readonly patch: string;
}

export async function collectDiff(dir: string, batchFiles: readonly string[]): Promise<BatchDiff> {
  const untracked = (await git(dir, ["ls-files", "--others", "--exclude-standard", "-z"])).split("\0").filter(Boolean);
  if (untracked.length > 0) await git(dir, ["add", "--intent-to-add", "--", ...untracked]);
  const numstat = await git(dir, ["diff", "--numstat", "-z", "HEAD"]);
  const files: string[] = [];
  let added = 0;
  let removed = 0;
  for (const entry of numstat.split("\0").filter(Boolean)) {
    const [plus = "0", minus = "0", file = ""] = entry.split("\t");
    files.push(file);
    added += Number(plus) || 0;
    removed += Number(minus) || 0;
  }
  const allowed = new Set(batchFiles);
  return { files, added, removed, outsideBatch: files.filter((f) => !allowed.has(f)), patch: await git(dir, ["diff", "HEAD"]) };
}

// One batch

export type SolveVerdict = "fixed" | "no-change" | "refused";

export interface TirionCommand {
  readonly command: string;
  /** Arguments before Tirion's own, for a wrapper. Tests use this for a fake Tirion. */
  readonly prefixArgs?: readonly string[];
}

export interface SolveOptions {
  readonly job: BatchJob;
  readonly issues?: readonly SolverIssue[];
  /** The target app clone. */
  readonly repo: string;
  readonly baseRef?: string;
  readonly fetch?: readonly [string, string] | false;
  readonly runId: string;
  /** Where the result, stream, patch and outcome files go. */
  readonly outDir: string;
  readonly worktreesDir?: string;
  readonly skillPath?: string;
  readonly tirion?: TirionCommand;
  readonly timeoutSeconds?: number;
  readonly vortex?: VortexSettings;
  readonly env?: NodeJS.ProcessEnv;
  readonly firewall?: ToolFirewall;
  readonly ledger?: Ledger;
  readonly keepWorktree?: boolean;
  readonly linkNodeModules?: boolean;
}

export interface SolveOutcome {
  readonly verdict: SolveVerdict;
  readonly reason: string | null;
  readonly rule: string;
  readonly batchId: string;
  readonly idempotencyKey: string;
  readonly runId: string;
  readonly tirionSessionId: string | null;
  readonly exitCode: number;
  readonly attempts: number;
  readonly model: string | null;
  readonly costUsd: number | null;
  readonly subscriptionCoveredUsd: number | null;
  readonly vortex: VortexCounts;
  readonly diff: Omit<BatchDiff, "patch">;
  readonly worktree: Worktree & { readonly kept: boolean };
  readonly finalText: string;
}

interface Attempt {
  readonly exitCode: number;
  readonly timedOut: boolean;
  readonly stdout: string;
  readonly stderr: string;
  readonly result: TirionResult | null;
}

/** Why a run that did not finish cleanly is refused. */
export function refusalReason(attempt: Pick<Attempt, "exitCode" | "timedOut" | "stderr" | "result"> & Partial<Pick<Attempt, "stdout">>, timeoutSeconds: number): string {
  if (attempt.timedOut || attempt.exitCode === EXIT_TERMINATED) return `Tirion stopped at the ${timeoutSeconds} s time limit`;
  if (attempt.exitCode === EXIT_PROVIDER_LOST) return "The model provider was unreachable on the first try and on the retry";
  if (attempt.result?.incompleteReason === "fail_on_ask") {
    const asked = attempt.stderr.split("\n").find((line) => line.startsWith("permission:"));
    const what = asked === undefined ? "" : `: ${asked.replace(/^permission:\s*/, "")}`;
    return `Tirion asked for a permission and fail on ask refused it${what}`;
  }
  const gaveUp = checkStillFailing({ stderr: attempt.stderr, stdout: attempt.stdout ?? "" });
  if (gaveUp !== null) return gaveUp;
  const detail = attempt.result?.error ?? attempt.result?.classification ?? `exit code ${attempt.exitCode}`;
  return `Tirion failed: ${detail}`;
}

/** The first error a failed check printed, such as a TS2307 line from tsc. */
function firstError(output: string): string | null {
  const lines = output.split("\n").map((l) => l.trim()).filter((l) => l !== "");
  // A real error has a message after its code, unlike a summary such as "Top codes: TS2307 (7x)".
  return lines.find((l) => /\bTS\d{4}:? [A-Z]/.test(l)) ?? lines.find((l) => /error/i.test(l) && !/^TypeScript:/.test(l)) ?? null;
}

/**
 * Tirion stops when its own completion check still fails after it tried to recover, and only says incomplete.
 * The check is named in its warning and its output is in the event stream, so the refusal says which check
 * failed and the first error it printed.
 */
function checkStillFailing(attempt: Pick<Attempt, "stderr" | "stdout">): string | null {
  const check = /The check `([^`]+)` still fails/.exec(attempt.stderr)?.[1];
  if (check === undefined) return null;
  let error: string | null = null;
  for (const line of attempt.stdout.split("\n")) {
    try {
      const event = JSON.parse(line) as { type?: string; data?: { status?: string; content?: { command?: string; stdout?: string; stderr?: string } } };
      const content = event.data?.content;
      if (event.type === "tool_call_completed" && event.data?.status === "Error" && content?.command?.includes(check) === true) {
        error = firstError(`${content.stdout ?? ""}\n${content.stderr ?? ""}`) ?? error;
      }
    } catch {
      // Not an event line.
    }
  }
  const first = error === null ? "" : `: ${error}`;
  return `Tirion gave up because its check \`${check}\` still failed${first}`;
}

function redact(text: string, secrets: readonly string[]): string {
  return secrets.reduce((out, secret) => (secret === "" ? out : out.split(secret).join("<redacted>")), text);
}

async function readIfPresent(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return null;
  }
}

async function checkFirewall(options: SolveOptions): Promise<void> {
  if (options.firewall === undefined) return;
  const decision = options.firewall.check("worktree.write", { batch: options.job.batchId, rule: options.job.rule });
  await options.ledger?.recordDecision(decision);
  if (decision.decision !== "allow") throw new ToolDeniedError(decision);
}

/** Writes the Vortex token to a private temp file for this run only. */
async function vortexFiles(settings: VortexSettings | undefined, root: string): Promise<{ dir: string | null; env: Record<string, string> }> {
  if (settings === undefined) return { dir: null, env: {} };
  const dir = await mkdtemp(join(tmpdir(), "pawl-vortex-"));
  const tokenFile = join(dir, "token");
  await writeFile(tokenFile, settings.token, { mode: 0o600 });
  return { dir, env: vortexEnv(settings, tokenFile, root) };
}

interface RunContext {
  readonly supervisor: SubagentSupervisor;
  readonly sandbox: LocalSandbox;
  readonly tirion: TirionCommand;
  readonly job: BatchJob;
  readonly runId: string;
  readonly prompt: string;
  readonly sessionId: string;
  readonly resultFile: string;
  readonly cwd: string;
  readonly timeoutSeconds: number;
}

async function runTirion(ctx: RunContext, resume: boolean): Promise<Attempt> {
  await rm(ctx.resultFile, { force: true });
  const args = tirionArgs({
    prompt: resume ? CONTINUE_PROMPT : ctx.prompt,
    sessionId: ctx.sessionId,
    resume,
    resultFile: ctx.resultFile,
    cwd: ctx.cwd,
    timeoutSeconds: ctx.timeoutSeconds,
  });
  const session = await ctx.supervisor.start({
    task: `Fix ${ctx.job.rule} in batch ${ctx.job.batchId}`,
    profile: { id: "pawl-solver", name: "Pawl solver", runtime: "code-agent", command: ctx.tirion.command, args: [...(ctx.tirion.prefixArgs ?? []), ...args] },
    sandbox: ctx.sandbox,
    cwd: ctx.cwd,
    // Empty stdin, so the runner does not pipe the task text into Tirion's prompt.
    stdin: "",
    timeoutMs: ctx.timeoutSeconds * 1000 + SUPERVISOR_GRACE_MS,
    traceValueFree: true,
    metadata: { batch: ctx.job.batchId, rule: ctx.job.rule, runId: ctx.runId },
  });
  const record = await ctx.supervisor.wait(session.id);
  const run = record.result;
  if (run === undefined) throw new SolverError(`Supervisor gave no result for ${ctx.job.batchId}: ${record.status}`);
  const resultText = await readIfPresent(ctx.resultFile);
  return {
    exitCode: run.exitCode,
    timedOut: run.timedOut,
    stdout: run.stdout,
    stderr: run.stderr,
    result: resultText === null ? null : parseTirionResult(resultText),
  };
}

/** The session id and model from the stream header, for when Tirion wrote no result file. */
export function headerFromStream(stream: string): { sessionId: string | null; model: string | null } {
  for (const line of stream.split("\n")) {
    if (!line.includes('"stream_header"')) continue;
    try {
      const event = JSON.parse(line) as { type?: string; data?: { session_id?: unknown; model?: unknown } };
      if (event.type !== "stream_header") continue;
      const { session_id: id, model } = event.data ?? {};
      return { sessionId: typeof id === "string" ? id : null, model: typeof model === "string" ? model : null };
    } catch {
      // Not JSON, keep looking.
    }
  }
  return { sessionId: null, model: null };
}

/** Runs Tirion, and once more in the same session if the provider was lost. */
async function runWithRetry(ctx: RunContext): Promise<{ attempt: Attempt; attempts: number }> {
  const first = await runTirion(ctx, false);
  if (first.exitCode !== EXIT_PROVIDER_LOST || first.timedOut) return { attempt: first, attempts: 1 };
  return { attempt: await runTirion(ctx, true), attempts: 2 };
}

function verdictOf(attempt: Attempt, changedFiles: number, timeoutSeconds: number): { verdict: SolveVerdict; reason: string | null } {
  if (attempt.exitCode !== EXIT_OK || attempt.timedOut) return { verdict: "refused", reason: refusalReason(attempt, timeoutSeconds) };
  if (changedFiles === 0) return { verdict: "no-change", reason: "Tirion finished without changing any file" };
  return { verdict: "fixed", reason: null };
}

async function writeOutputs(outDir: string, attempt: Attempt, patch: string, vortexRaw: readonly JsonObject[], secrets: readonly string[]): Promise<void> {
  await writeFile(join(outDir, "stream.jsonl"), redact(attempt.stdout, secrets));
  await writeFile(join(outDir, "stderr.txt"), redact(attempt.stderr, secrets));
  await writeFile(join(outDir, "diff.patch"), patch);
  await writeFile(join(outDir, "vortex.json"), redact(JSON.stringify(vortexRaw, null, 2), secrets));
}

const HANDLED_EXITS = new Set([EXIT_OK, EXIT_FAILED, EXIT_PROVIDER_LOST, EXIT_TERMINATED]);

export async function solveBatch(input: SolveOptions): Promise<SolveOutcome> {
  // Tirion runs inside the worktree, so a relative output path would land there instead.
  const options: SolveOptions = { ...input, outDir: resolve(input.outDir) };
  const { job } = options;
  const env = options.env ?? process.env;
  const timeoutSeconds = options.timeoutSeconds ?? TIRION_TIMEOUT_SECONDS;
  await checkFirewall(options);

  const tirion = options.tirion ?? { command: await resolveCommand("tirion", env.PATH) };
  const skill = await readFile(options.skillPath ?? SKILL_FILE, "utf8");
  const suffix = randomUUID().slice(0, 8);
  await mkdir(options.outDir, { recursive: true });

  const worktree = await createWorktree({
    repo: options.repo,
    dir: join(options.worktreesDir ?? join(tmpdir(), "pawl-worktrees"), `${job.batchId}-${suffix}`),
    branch: `pawl/${options.runId}/${job.batchId}-${suffix}`,
    baseRef: options.baseRef ?? "origin/main",
    ...(options.fetch === false ? {} : { fetch: options.fetch ?? ["origin", "main"] }),
    linkNodeModules: options.linkNodeModules ?? true,
  });

  const secrets = options.vortex === undefined ? [] : [options.vortex.token];
  const supervisor = new SubagentSupervisor({
    runner: new CommandSubagentRunner(),
    store: new FileSubagentSessionStore(join(options.outDir, "subagents.json")),
  });
  let secretDir: string | null = null;
  try {
    const vortexSetup = await vortexFiles(options.vortex, worktree.dir);
    secretDir = vortexSetup.dir;
    const sandbox = new LocalSandbox({
      mode: "local",
      root: worktree.dir,
      inheritEnv: false,
      // Tirion needs the network to reach its model. Its own shell stays offline under fail on ask.
      network: "full",
      env: tirionEnv(env, tirion.command, vortexSetup.env),
    });
    const { attempt, attempts } = await runWithRetry({
      supervisor,
      sandbox,
      tirion,
      job,
      runId: options.runId,
      prompt: buildPrompt(skill, job, options.issues ?? []),
      sessionId: `pawl-${job.batchId}-${suffix}`.toLowerCase(),
      resultFile: join(options.outDir, "result.json"),
      cwd: worktree.dir,
      timeoutSeconds,
    });
    if (!attempt.timedOut && !HANDLED_EXITS.has(attempt.exitCode)) {
      throw new SolverError(`Tirion exited with code ${attempt.exitCode}: ${redact(attempt.stderr.trim().slice(-300), secrets)}`);
    }

    const { patch, ...diff } = await collectDiff(worktree.dir, job.files);
    const vortex = vortexFromStream(attempt.stdout, attempt.result?.vortexPhase ?? (options.vortex === undefined ? "off" : null));
    const { verdict, reason } = verdictOf(attempt, diff.files.length, timeoutSeconds);
    await writeOutputs(options.outDir, attempt, patch, vortex.raw, secrets);

    const header = headerFromStream(attempt.stdout);
    const outcome: SolveOutcome = {
      verdict,
      reason,
      rule: job.rule,
      batchId: job.batchId,
      idempotencyKey: job.idempotencyKey,
      runId: options.runId,
      tirionSessionId: attempt.result?.sessionId ?? header.sessionId,
      exitCode: attempt.timedOut ? EXIT_TERMINATED : attempt.exitCode,
      attempts,
      model: attempt.result?.model ?? header.model,
      costUsd: attempt.result?.costUsd ?? null,
      subscriptionCoveredUsd: attempt.result?.subscriptionCoveredUsd ?? null,
      vortex: vortex.counts,
      diff,
      worktree: { ...worktree, kept: options.keepWorktree === true },
      finalText: redact(attempt.result?.finalText ?? "", secrets),
    };
    await writeFile(join(options.outDir, "outcome.json"), `${JSON.stringify(outcome, null, 2)}\n`);
    if (verdict !== "fixed") {
      await options.ledger?.log("refusal", options.runId, { batch: job.batchId, rule: job.rule, verdict, reason: reason ?? "" });
    }
    return outcome;
  } finally {
    supervisor.dispose();
    if (secretDir !== null) await rm(secretDir, { recursive: true, force: true });
    if (options.keepWorktree !== true) await removeWorktree(options.repo, worktree);
  }
}
