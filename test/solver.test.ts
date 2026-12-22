import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { main } from "../scripts/solve-one.ts";
import { parseConfig } from "../src/config.ts";
import { Ledger } from "../src/ledger.ts";
import { BatchQueue, idempotencyKey, type BatchJob } from "../src/queue.ts";
import type { SonarIssue, SonarSource } from "../src/sonar/client.ts";
import {
  buildPrompt,
  cloudRegion,
  countFindings,
  headerFromStream,
  EXIT_PROVIDER_LOST,
  parseTirionResult,
  refusalReason,
  resolveCommand,
  SKILL_FILE,
  SolverError,
  solveBatch,
  tirionArgs,
  tirionEnv,
  vortexEnv,
  vortexFromStream,
  vortexSettingsFromEnv,
  type SolveOptions,
  type SolveOutcome,
  type VortexSettings,
} from "../src/solver.ts";
import { ToolDeniedError, ToolFirewall } from "../src/workflow.ts";

const execFileAsync = promisify(execFile);
const RULE = "typescript:S3358";
const FILES = ["src/a.ts", "src/b.ts"];
const JOB: BatchJob = {
  rule: RULE,
  ruleName: "Ternary operators should not be nested",
  batchId: "S3358-01",
  files: FILES,
  violations: 2,
  idempotencyKey: idempotencyKey(RULE, FILES),
};
const FAKE_VORTEX_TOKEN = "vortex-test-value-0000";
const VORTEX: VortexSettings = { cloud: "eu", organization: "org", project: "target", token: FAKE_VORTEX_TOKEN };

async function rejectionOf(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    return error as Error;
  }
  throw new Error("expected the promise to reject");
}

function tirionResult(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema_version: 1,
    session_id: "sess_fake01",
    outcome: { status: "completed" },
    exit_code: 0,
    exit_classification: "success",
    final_text: "src/a.ts: replaced the nested ternary with an if",
    tools: { calls: 3, successes: 3, errors: 0, denials: 0 },
    permissions: { mode: "fail-on-ask", auto_approved: 0, denied: 0 },
    usage: { session: { estimated_usd_micros: 124_052, subscription_covered_usd_micros: 124_052 } },
    provider: "claude_code",
    configured_model: "claude-opus-5-5",
    vortex: { phase: "ready", message: "Vortex is ready." },
    ...over,
  };
}

function analysis(findings: number): Record<string, unknown> {
  return {
    type: "tool_call_completed",
    data: {
      call_id: `call_${findings}`,
      tool_name: "vortex_analyze_changes",
      status: "Success",
      content: { findings: Array.from({ length: findings }, (_, line) => ({ rule: "typescript:S1854", line })) },
    },
  };
}

const getRule = { type: "tool_call_completed", data: { tool_name: "vortex_get_rule", status: "Success", content: { key: RULE } } };

describe("parseTirionResult", () => {
  it("reads the fields Pawl records", () => {
    const result = parseTirionResult(JSON.stringify(tirionResult({ effective_model: "claude-haiku-5-5" })));
    expect(result).toEqual({
      sessionId: "sess_fake01",
      status: "completed",
      exitCode: 0,
      classification: "success",
      finalText: "src/a.ts: replaced the nested ternary with an if",
      error: null,
      incompleteReason: null,
      toolCalls: 3,
      permissionDenials: 0,
      costUsd: 0.124052,
      subscriptionCoveredUsd: 0.124052,
      provider: "claude_code",
      model: "claude-haiku-5-5",
      vortexPhase: "ready",
      vortexMessage: "Vortex is ready.",
    });
  });

  it("keeps missing optional fields as null", () => {
    const result = parseTirionResult(JSON.stringify({ schema_version: 1, outcome: { status: "failed" }, exit_code: 1 }));
    expect(result.sessionId).toBeNull();
    expect(result.costUsd).toBeNull();
    expect(result.model).toBeNull();
    expect(result.toolCalls).toBe(0);
    expect(result.finalText).toBe("");
  });

  it("refuses text that is not a result", () => {
    expect(() => parseTirionResult("not json")).toThrow(SolverError);
    expect(() => parseTirionResult(JSON.stringify({ schema_version: 2 }))).toThrow(/unexpected shape/);
  });
});

describe("countFindings", () => {
  it("reads a count field, a list, or a nested list", () => {
    expect(countFindings({ finding_count: 4 })).toBe(4);
    expect(countFindings({ issues: [1, 2] })).toBe(2);
    expect(countFindings({ analysis: { files: { findings: [1, 2, 3] } } })).toBe(3);
  });

  it("returns null when nothing looks like findings", () => {
    expect(countFindings(null)).toBeNull();
    expect(countFindings("text")).toBeNull();
    expect(countFindings([1, 2])).toBeNull();
    expect(countFindings({ status: "ok" })).toBeNull();
    expect(countFindings({ a: { b: { c: { d: { e: { findings: [1] } } } } } })).toBeNull();
  });
});

describe("vortexFromStream", () => {
  it("reads the session id and model from the stream header", () => {
    const stream = ["not json \"stream_header\"", JSON.stringify({ type: "other", data: {} }), JSON.stringify({ type: "stream_header", data: { session_id: "sess_1", model: "m" } })].join("\n");
    expect(headerFromStream(stream)).toEqual({ sessionId: "sess_1", model: "m" });
    expect(headerFromStream(JSON.stringify({ type: "stream_header", data: { session_id: 7 } }))).toEqual({ sessionId: null, model: null });
    expect(headerFromStream("")).toEqual({ sessionId: null, model: null });
  });

  it("counts what Vortex introduced, solved and left", () => {
    const stream = [
      JSON.stringify({ type: "stream_header", data: { session_id: "s" } }),
      JSON.stringify(getRule),
      JSON.stringify(analysis(3)),
      "not json but mentions vortex_analyze_changes",
      JSON.stringify({ type: "tool_call_completed", data: { tool_name: "read_slice", content: { findings: [1] } } }),
      JSON.stringify(analysis(1)),
    ].join("\n");
    const { counts, raw } = vortexFromStream(stream, "ready");
    expect(counts).toEqual({
      phase: "ready",
      analyses: 2,
      introduced: 3,
      solvedByVortex: 2,
      remaining: 1,
      toolCalls: { vortex_get_rule: 1, vortex_analyze_changes: 2 },
    });
    expect(raw).toHaveLength(3);
  });

  it("reports nulls when Vortex never analysed", () => {
    expect(vortexFromStream("", null).counts).toEqual({
      phase: "unknown",
      analyses: 0,
      introduced: null,
      solvedByVortex: null,
      remaining: null,
      toolCalls: {},
    });
  });
});

describe("buildPrompt", () => {
  it("puts the skill first and the task after it, without the frontmatter", async () => {
    const skill = await readFile(SKILL_FILE, "utf8");
    const issues: SonarIssue[] = [
      { key: "i1", rule: RULE, file: "src/a.ts", line: 12, message: "Extract this nested ternary operation.", status: "OPEN" },
      { key: "i2", rule: RULE, file: "src/b.ts", line: null, message: "Extract this nested ternary operation.", status: "OPEN" },
    ];
    const prompt = buildPrompt(skill, JOB, issues);
    expect(prompt.startsWith("# Pawl fix")).toBe(true);
    expect(prompt).not.toContain("description:");
    expect(prompt).toContain("Never silence a warning");
    expect(prompt).toContain(`Rule: ${RULE}, Ternary operators should not be nested`);
    expect(prompt).toContain("1. src/a.ts\n2. src/b.ts");
    expect(prompt).toContain("Violations to fix (2):\n1. src/a.ts line 12: Extract this nested ternary operation.\n2. src/b.ts: Extract");
  });

  it("leaves out the violations list when there are none", () => {
    expect(buildPrompt("Body", JOB, [])).not.toContain("Violations");
  });
});

describe("tirionArgs", () => {
  const base = { prompt: "fix it", sessionId: "pawl-s3358-01-abc", resultFile: "/out/result.json", cwd: "/wt", timeoutSeconds: 900 };

  it("runs headless, fail on ask, with a time limit and its own session", () => {
    const args = tirionArgs({ ...base, resume: false });
    expect(args.slice(0, 2)).toEqual(["--prompt", "fix it"]);
    const pairs = Object.fromEntries(args.map((arg, i) => [arg, args[i + 1]]));
    expect(pairs["--prompt-permission-mode"]).toBe("fail-on-ask");
    expect(pairs["--access"]).toBe("workspace");
    expect(pairs["--timeout"]).toBe("900");
    expect(pairs["--format"]).toBe("jsonl");
    expect(pairs["--result-file"]).toBe("/out/result.json");
    expect(pairs["--session-id"]).toBe("pawl-s3358-01-abc");
    expect(pairs["-C"]).toBe("/wt");
    expect(args).toContain("--in-process");
    expect(args).not.toContain("--resume-existing");
    expect(args.some((arg) => arg.startsWith("--allow-network"))).toBe(false);
  });

  it("resumes the same session on a retry", () => {
    expect(tirionArgs({ ...base, resume: true })).toContain("--resume-existing");
  });
});

describe("tirionEnv", () => {
  it("passes only the allowlist, a PATH and the extras", () => {
    const env = tirionEnv(
      {
        HOME: "/home/u",
        USER: "u",
        LOGNAME: "u",
        LANG: "",
        GITHUB_TOKEN: "gh",
        SONAR_CLOUD_TOKEN: "sc",
        SONAR_LOCAL_TOKEN: "sl",
        FI_API_KEY: "fi",
        VORTEX_TOKEN: "vt",
        PATH: "/secret/bin",
      },
      "/opt/tirion/bin/tirion",
      { TIRION_VORTEX_PROJECT: "target" },
    );
    expect(Object.keys(env).sort((a, b) => a.localeCompare(b))).toEqual(["HOME", "LOGNAME", "PATH", "TIRION_VORTEX_PROJECT", "USER"]);
    expect(env.PATH?.split(":")[0]).toBe("/opt/tirion/bin");
    expect(env.PATH).not.toContain("/secret/bin");
  });
});

describe("resolveCommand", () => {
  it("finds a command on PATH, keeps an absolute path, and fails clearly", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pawl-bin-"));
    const tool = join(dir, "faketool");
    await writeFile(tool, "#!/bin/sh\n");
    await chmod(tool, 0o755);
    expect(await resolveCommand("faketool", `/nowhere::${dir}`)).toBe(tool);
    expect(await resolveCommand("/abs/tirion", undefined)).toBe("/abs/tirion");
    expect((await rejectionOf(resolveCommand("faketool", "/nowhere"))).message).toBe("faketool was not found on PATH");
  });
});

describe("Vortex settings", () => {
  it("maps the SonarQube Cloud URL to a Tirion region", () => {
    expect(cloudRegion("https://sonarcloud.io")).toBe("eu");
    expect(cloudRegion("https://api.sonarcloud.io")).toBe("eu");
    expect(cloudRegion("https://sonarqube.us")).toBe("us");
    expect(cloudRegion("https://sonar.example.com")).toBe("https://sonar.example.com");
  });

  it("is off without VORTEX_TOKEN and needs the Cloud project with it", () => {
    expect(vortexSettingsFromEnv({ SONAR_CLOUD_TOKEN: "x" })).toBeUndefined();
    expect(() => vortexSettingsFromEnv({ VORTEX_TOKEN: "t" })).toThrow(/SONAR_CLOUD_ORG/);
    expect(vortexSettingsFromEnv({ VORTEX_TOKEN: " t ", SONAR_CLOUD_ORG: "org", SONAR_CLOUD_PROJECT_KEY: "p" })).toEqual({
      cloud: "eu",
      organization: "org",
      project: "p",
      token: "t",
    });
  });

  it("passes the token as a file path, never as a value", () => {
    const env = vortexEnv(VORTEX, "/secrets/x/token", "/wt");
    expect(env).toEqual({
      TIRION_VORTEX_CLOUD: "eu",
      TIRION_VORTEX_ORGANIZATION: "org",
      TIRION_VORTEX_PROJECT: "target",
      TIRION_VORTEX_PROJECT_ROOT: "/wt",
      TIRION_VORTEX_TOKEN_FILE: "/secrets/x/token",
    });
    expect(Object.values(env)).not.toContain(FAKE_VORTEX_TOKEN);
  });
});

describe("refusalReason", () => {
  const plain = { exitCode: 1, timedOut: false, stderr: "", result: null };

  it("names the reason for each kind of stop", () => {
    expect(refusalReason({ ...plain, timedOut: true }, 900)).toBe("Tirion stopped at the 900 s time limit");
    expect(refusalReason({ ...plain, exitCode: 143 }, 600)).toBe("Tirion stopped at the 600 s time limit");
    expect(refusalReason({ ...plain, exitCode: EXIT_PROVIDER_LOST }, 900)).toMatch(/unreachable/);
    expect(refusalReason(plain, 900)).toBe("Tirion failed: exit code 1");
  });

  it("explains a fail on ask stop with the permission Tirion wanted", () => {
    const result = parseTirionResult(JSON.stringify(tirionResult({ exit_code: 1, incomplete: { reason: "fail_on_ask" } })));
    const stderr = "tirion: session s\npermission: shell, denied under fail-on-ask: Network access needs your approval\n";
    expect(refusalReason({ ...plain, stderr, result }, 900)).toBe(
      "Tirion asked for a permission and fail on ask refused it: shell, denied under fail-on-ask: Network access needs your approval",
    );
    expect(refusalReason({ ...plain, result }, 900)).toBe("Tirion asked for a permission and fail on ask refused it");
  });

  it("uses Tirion's own error text or class when there is one", () => {
    const withError = parseTirionResult(JSON.stringify(tirionResult({ exit_code: 1, error: "agent error: plan unavailable" })));
    expect(refusalReason({ ...plain, result: withError }, 900)).toBe("Tirion failed: agent error: plan unavailable");
    const withClass = parseTirionResult(JSON.stringify(tirionResult({ exit_code: 1, exit_classification: "step_limit" })));
    expect(refusalReason({ ...plain, result: withClass }, 900)).toBe("Tirion failed: step_limit");
  });

  it("names the check Tirion gave up on and the first real error it printed", () => {
    const stderr = "warning: stopped early. The check `npx --no-install tsc --noEmit` still fails, continue it in the session\n";
    const failed = (command: string, stdout: string) => JSON.stringify({ type: "tool_call_completed", data: { status: "Error", content: { command, stdout } } });
    const stdout = [
      "not json",
      JSON.stringify({ type: "tool_call_completed", data: { status: "Success", content: { command: "npx --no-install tsc --noEmit", stdout: "fine" } } }),
      failed("npx --no-install tsc --noEmit 2>&1 | tail -20", "TypeScript: 8 errors in 2 files\nTop codes: TS2307 (7x)\n\nsrc/a.ts (5 errors)\n  L4:70 TS2307 Cannot find module 'yjs' or its corresponding type declarations."),
      failed("npm test", "error TS9999 Not this one"),
    ].join("\n");
    expect(refusalReason({ ...plain, stderr, stdout }, 900)).toBe("Tirion gave up because its check `npx --no-install tsc --noEmit` still failed: L4:70 TS2307 Cannot find module 'yjs' or its corresponding type declarations.");
    // An error line without a code, and no output at all.
    expect(refusalReason({ ...plain, stderr, stdout: failed("npx --no-install tsc --noEmit", "Error: out of memory") }, 900)).toBe("Tirion gave up because its check `npx --no-install tsc --noEmit` still failed: Error: out of memory");
    expect(refusalReason({ ...plain, stderr }, 900)).toBe("Tirion gave up because its check `npx --no-install tsc --noEmit` still failed");
  });
});

// The real solver, with real git and Omega's supervisor, around a fake Tirion.

const FAKE_TIRION = `
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
const [scenarioFile, ...args] = process.argv.slice(2);
const scenario = JSON.parse(readFileSync(scenarioFile, "utf8"));
const countFile = scenarioFile + ".count";
const n = existsSync(countFile) ? Number(readFileSync(countFile, "utf8")) : 0;
writeFileSync(countFile, String(n + 1));
const step = scenario.steps[Math.min(n, scenario.steps.length - 1)];
const arg = (name) => { const i = args.indexOf(name); return i === -1 ? undefined : args[i + 1]; };
const cwd = arg("-C");
const tokenFile = process.env.TIRION_VORTEX_TOKEN_FILE;
const token = tokenFile ? readFileSync(tokenFile, "utf8") : null;
appendFileSync(scenarioFile + ".calls.jsonl", JSON.stringify({ args, envKeys: Object.keys(process.env).sort(), token, nodeModules: existsSync(join(cwd, "node_modules")) }) + "\\n");
for (const [file, content] of Object.entries(step.edits ?? {})) {
  mkdirSync(dirname(join(cwd, file)), { recursive: true });
  writeFileSync(join(cwd, file), content);
}
for (const event of step.stream ?? []) process.stdout.write(JSON.stringify(event) + "\\n");
if (step.echoToken && token) { process.stdout.write("token " + token + "\\n"); process.stderr.write("token " + token + "\\n"); }
if (step.stderr) process.stderr.write(step.stderr);
if (step.result) writeFileSync(arg("--result-file"), JSON.stringify(step.result));
process.exit(step.exit);
`;

interface Step {
  exit: number;
  edits?: Record<string, string>;
  stream?: unknown[];
  stderr?: string;
  result?: Record<string, unknown>;
  echoToken?: boolean;
}

interface Call {
  args: string[];
  envKeys: string[];
  token: string | null;
  nodeModules: boolean;
}

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", ["-c", "user.name=pawl-test", "-c", "user.email=test@example.invalid", ...args], { cwd });
  return stdout;
}

interface Fixture {
  root: string;
  repo: string;
  outDir: string;
  worktreesDir: string;
  scenario: string;
  options: (steps: Step[], over?: Partial<SolveOptions>) => Promise<SolveOptions>;
  calls: () => Promise<Call[]>;
}

async function fixture(): Promise<Fixture> {
  const root = await mkdtemp(join(tmpdir(), "pawl-solver-"));
  const origin = join(root, "origin.git");
  const seed = join(root, "seed");
  const repo = join(root, "repo");
  await mkdir(origin);
  await git(origin, "init", "--quiet", "--bare", "-b", "main");
  await mkdir(join(seed, "src"), { recursive: true });
  await git(seed, "init", "--quiet", "-b", "main");
  await writeFile(join(seed, ".gitignore"), "/node_modules\n");
  await writeFile(join(seed, "src/a.ts"), 'export const a = (x: boolean, y: boolean) => (x ? "x" : y ? "y" : "z");\n');
  await writeFile(join(seed, "src/b.ts"), "export const b = 1;\n");
  await git(seed, "add", "-A");
  await git(seed, "commit", "--quiet", "-m", "seed");
  await git(seed, "remote", "add", "origin", origin);
  await git(seed, "push", "--quiet", "origin", "main");
  await git(root, "clone", "--quiet", origin, repo);
  await mkdir(join(repo, "node_modules"));
  const fake = join(root, "fake-tirion.mjs");
  await writeFile(fake, FAKE_TIRION);
  const scenario = join(root, "scenario.json");
  const outDir = join(root, "out");
  const worktreesDir = join(root, "worktrees");
  return {
    root,
    repo,
    outDir,
    worktreesDir,
    scenario,
    options: async (steps, over = {}) => {
      await writeFile(scenario, JSON.stringify({ steps }));
      return {
        job: JOB,
        repo,
        runId: "run_test",
        outDir,
        worktreesDir,
        tirion: { command: process.execPath, prefixArgs: [fake, scenario] },
        env: { HOME: "/home/test", USER: "test", LOGNAME: "test", GITHUB_TOKEN: "gh-secret", SONAR_CLOUD_TOKEN: "sc-secret" },
        ...over,
      };
    },
    calls: async () =>
      (await readFile(`${scenario}.calls.jsonl`, "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as Call),
  };
}

async function branches(repo: string): Promise<string[]> {
  return (await git(repo, "branch", "--format=%(refname:short)")).trim().split("\n");
}

const FIXED = 'export const a = (x: boolean, y: boolean) => {\n  if (x) return "x";\n  return y ? "y" : "z";\n};\n';

describe("solveBatch", () => {
  it("fixes a batch in its own worktree, with Vortex counts and no tokens leaking", async () => {
    const f = await fixture();
    // A private temp folder, so a crew running on the same machine cannot touch the token check below.
    vi.stubEnv("TMPDIR", await mkdtemp(join(f.root, "tmp-")));
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    const ledger = new Ledger(join(f.root, "ledger.json"));
    const firewall = new ToolFirewall(parseConfig(CONFIG_TEXT).toolFirewall);
    const options = await f.options(
      [{ exit: 0, edits: { "src/a.ts": FIXED }, stream: [getRule, analysis(2), analysis(0)], result: tirionResult(), echoToken: true }],
      { vortex: VORTEX, ledger, firewall, issues: [{ file: "src/a.ts", line: 1, message: "Extract this nested ternary operation." }] },
    );
    const outcome = await solveBatch(options);

    expect(outcome.verdict).toBe("fixed");
    expect(outcome.reason).toBeNull();
    expect(outcome.tirionSessionId).toBe("sess_fake01");
    expect(outcome.attempts).toBe(1);
    expect(outcome.costUsd).toBeCloseTo(0.124052);
    expect(outcome.diff).toEqual({ files: ["src/a.ts"], added: 4, removed: 1, outsideBatch: [] });
    expect(outcome.vortex).toMatchObject({ phase: "ready", analyses: 2, introduced: 2, solvedByVortex: 2, remaining: 0 });
    expect(outcome.idempotencyKey).toBe(JOB.idempotencyKey);

    // Tirion saw the Vortex token file and nothing from Pawl's own secrets.
    const [call] = await f.calls();
    expect(call?.token).toBe(FAKE_VORTEX_TOKEN);
    expect(call?.envKeys).toContain("TIRION_VORTEX_TOKEN_FILE");
    expect(call?.envKeys).not.toContain("GITHUB_TOKEN");
    expect(call?.envKeys).not.toContain("SONAR_CLOUD_TOKEN");
    expect(call?.nodeModules).toBe(true);
    expect(call?.args.join(" ")).toContain("src/a.ts line 1: Extract this nested ternary operation.");

    // The outputs are written, redacted, and the token file and worktree are gone.
    const written = await readdir(f.outDir);
    expect(written).toEqual(expect.arrayContaining(["outcome.json", "stream.jsonl", "stderr.txt", "diff.patch", "vortex.json", "result.json"]));
    for (const name of ["outcome.json", "stream.jsonl", "stderr.txt", "diff.patch", "vortex.json"]) {
      expect(await readFile(join(f.outDir, name), "utf8")).not.toContain(FAKE_VORTEX_TOKEN);
    }
    expect(await readFile(join(f.outDir, "stream.jsonl"), "utf8")).toContain("token <redacted>");
    expect(await readFile(join(f.outDir, "diff.patch"), "utf8")).toContain('+  if (x) return "x";');
    expect((await readdir(tmpdir())).some((name) => name.startsWith("pawl-vortex-") && existsSync(join(tmpdir(), name, "token")))).toBe(false);
    expect(existsSync(outcome.worktree.dir)).toBe(false);
    expect(await branches(f.repo)).toEqual(["main"]);
    expect(await git(f.repo, "status", "--porcelain")).toBe("");
    expect((await ledger.entries()).map((e) => e.authorization.action)).toEqual(["worktree.write"]);
    await rm(f.root, { recursive: true, force: true });
  });

  it("retries once in the same session when the provider is lost", async () => {
    const f = await fixture();
    const options = await f.options([
      { exit: EXIT_PROVIDER_LOST, result: tirionResult({ exit_code: 75, outcome: { status: "failed" } }) },
      { exit: 0, edits: { "src/a.ts": FIXED }, result: tirionResult() },
    ]);
    const outcome = await solveBatch(options);
    expect(outcome.verdict).toBe("fixed");
    expect(outcome.attempts).toBe(2);
    expect(outcome.vortex.phase).toBe("ready");
    const [first, second] = await f.calls();
    const session = (call: Call | undefined): string | undefined => call?.args[(call.args.indexOf("--session-id") || 0) + 1];
    expect(session(second)).toBe(session(first));
    expect(first?.args).not.toContain("--resume-existing");
    expect(second?.args).toContain("--resume-existing");
    expect(second?.args[1]).toMatch(/Continue the same task/);
    await rm(f.root, { recursive: true, force: true });
  });

  it("writes Tirion's result to the output folder when that folder is given as a relative path", async () => {
    const f = await fixture();
    const relativeOut = relative(process.cwd(), f.outDir);
    expect(isAbsolute(relativeOut)).toBe(false);
    const outcome = await solveBatch(await f.options([{ exit: 0, edits: { "src/a.ts": FIXED }, result: tirionResult() }], { outDir: relativeOut }));
    expect(outcome.tirionSessionId).toBe("sess_fake01");
    expect(outcome.costUsd).not.toBeNull();
    expect(existsSync(join(f.outDir, "result.json"))).toBe(true);
    const [call] = await f.calls();
    const args = call?.args ?? [];
    expect(args[args.indexOf("--result-file") + 1]).toBe(join(f.outDir, "result.json"));
  });

  it("takes the session id and model from the stream when Tirion wrote no result", async () => {
    const f = await fixture();
    const header = { type: "stream_header", data: { session_id: "sess_stream01", model: "claude-opus-5-5" } };
    const outcome = await solveBatch(await f.options([{ exit: 0, edits: { "src/a.ts": FIXED }, stream: [header] }]));
    expect(outcome).toMatchObject({ verdict: "fixed", tirionSessionId: "sess_stream01", model: "claude-opus-5-5", costUsd: null });
  });

  it("refuses after the provider is lost twice and logs the refusal", async () => {
    const f = await fixture();
    const ledger = new Ledger(join(f.root, "ledger.json"));
    const outcome = await solveBatch(await f.options([{ exit: EXIT_PROVIDER_LOST }], { ledger }));
    expect(outcome.verdict).toBe("refused");
    expect(outcome.attempts).toBe(2);
    expect(outcome.reason).toMatch(/unreachable/);
    expect(outcome.vortex.phase).toBe("off");
    const entries = await ledger.entries();
    expect(entries.map((e) => e.authorization.action)).toEqual(["refusal"]);
    expect(entries[0]?.authorization.metadata).toMatchObject({ batch: "S3358-01", verdict: "refused", runId: "run_test" });
    await rm(f.root, { recursive: true, force: true });
  });

  it("refuses a fail on ask stop and records files outside the batch", async () => {
    const f = await fixture();
    const outcome = await solveBatch(
      await f.options([
        {
          exit: 1,
          edits: { "src/new.ts": "export const n = 1;\n" },
          stderr: "permission: shell, denied under fail-on-ask: Network access needs your approval\n",
          result: tirionResult({ exit_code: 1, outcome: { status: "failed" }, incomplete: { reason: "fail_on_ask" } }),
        },
      ]),
    );
    expect(outcome.verdict).toBe("refused");
    expect(outcome.reason).toMatch(/fail on ask refused it: shell/);
    expect(outcome.diff.files).toEqual(["src/new.ts"]);
    expect(outcome.diff.outsideBatch).toEqual(["src/new.ts"]);
    await rm(f.root, { recursive: true, force: true });
  });

  it("refuses a timeout", async () => {
    const f = await fixture();
    const outcome = await solveBatch(await f.options([{ exit: 143 }], { timeoutSeconds: 30 }));
    expect(outcome).toMatchObject({ verdict: "refused", reason: "Tirion stopped at the 30 s time limit", exitCode: 143 });
    await rm(f.root, { recursive: true, force: true });
  });

  it("calls a run with no change no-change and logs why", async () => {
    const f = await fixture();
    const ledger = new Ledger(join(f.root, "ledger.json"));
    const outcome = await solveBatch(await f.options([{ exit: 0, result: tirionResult() }], { ledger }));
    expect(outcome).toMatchObject({ verdict: "no-change", reason: "Tirion finished without changing any file" });
    expect((await ledger.entries())[0]?.authorization.metadata).toMatchObject({ verdict: "no-change" });
    await rm(f.root, { recursive: true, force: true });
  });

  it("throws on an exit code it does not expect, and still cleans up", async () => {
    const f = await fixture();
    const error = await rejectionOf(solveBatch(await f.options([{ exit: 2, stderr: "bad flag" }])));
    expect(error).toBeInstanceOf(SolverError);
    expect(error.message).toBe("Tirion exited with code 2: bad flag");
    expect(await branches(f.repo)).toEqual(["main"]);
    expect(await readdir(f.worktreesDir)).toEqual([]);
    await rm(f.root, { recursive: true, force: true });
  });

  it("stops before any worktree when the firewall denies it", async () => {
    const f = await fixture();
    const ledger = new Ledger(join(f.root, "ledger.json"));
    const firewall = new ToolFirewall(parseConfig(CONFIG_TEXT.replace("worktree.write, ", "")).toolFirewall);
    const error = await rejectionOf(solveBatch(await f.options([{ exit: 0 }], { firewall, ledger })));
    expect(error).toBeInstanceOf(ToolDeniedError);
    expect(existsSync(f.worktreesDir)).toBe(false);
    expect((await ledger.entries())[0]?.authorization.decision).toBe("deny");
    await rm(f.root, { recursive: true, force: true });
  });

  it("keeps the worktree when asked, on a branch named for the run", async () => {
    const f = await fixture();
    const outcome = await solveBatch(await f.options([{ exit: 0, edits: { "src/b.ts": "export const b = 2;\n" }, result: tirionResult() }], { keepWorktree: true, fetch: false, linkNodeModules: false }));
    expect(outcome.worktree.kept).toBe(true);
    expect(outcome.worktree.branch).toMatch(/^pawl\/run_test\/S3358-01-[0-9a-f]{8}$/);
    expect(await readFile(join(outcome.worktree.dir, "src/b.ts"), "utf8")).toBe("export const b = 2;\n");
    const [call] = await f.calls();
    expect(call?.nodeModules).toBe(false);
    await git(f.repo, "worktree", "remove", "--force", outcome.worktree.dir);
    await rm(f.root, { recursive: true, force: true });
  });
});

const CONFIG_TEXT = `
allowedPaths: ["src/**"]
maxPrsPerNight: 4
maxLinesPerPr: 200
budget: { maxRunUsdPerNight: 8, maxRunUsdPerRule: 2 }
toolFirewall: { default: deny, allow: [worktree.write, sonar.read] }
pauseLabel: pawl-pause
`;

// The solve-one script

const PLAN_JSON = {
  rules: [
    {
      key: RULE,
      name: "Ternary operators should not be nested",
      queuedBatches: 1,
      batches: [
        { id: "S3358-01", files: FILES, violations: 2 },
        { id: "S3358-02", files: ["src/c.ts"], violations: 1 },
      ],
    },
  ],
};

const ENV = {
  TARGET_APP_PATH: "/target",
  SONAR_LOCAL_URL: "http://localhost:9000",
  SONAR_LOCAL_TOKEN: "local-secret",
  SONAR_LOCAL_PROJECT_KEY: "target-app-candidates",
};

function fakeLocal(): SonarSource & { searchSpy: ReturnType<typeof vi.fn> } {
  const issue = (file: string, line: number): SonarIssue => ({ key: `${file}:${line}`, rule: RULE, file, line, message: "Extract this nested ternary operation.", status: "OPEN" });
  const searchSpy = vi.fn(() => Promise.resolve([issue("src/a.ts", 3), issue("src/b.ts", 7), issue("src/other.ts", 1)]));
  const fail = (): Promise<never> => Promise.reject(new Error("not used"));
  return { name: "fake", searchIssues: searchSpy, searchSpy, getRule: fail, qualityGate: fail, measureHistory: fail, analysisTask: fail, close: () => Promise.resolve() };
}

function outcomeFor(options: SolveOptions, over: Partial<SolveOutcome> = {}): SolveOutcome {
  return {
    verdict: "fixed",
    reason: null,
    rule: options.job.rule,
    batchId: options.job.batchId,
    idempotencyKey: options.job.idempotencyKey,
    runId: options.runId,
    tirionSessionId: "sess_fake01",
    exitCode: 0,
    attempts: 1,
    model: "claude-opus-5-5",
    costUsd: 0.12,
    subscriptionCoveredUsd: 0.12,
    vortex: { phase: "ready", analyses: 2, introduced: 2, solvedByVortex: 2, remaining: 0, toolCalls: {} },
    diff: { files: ["src/a.ts"], added: 4, removed: 1, outsideBatch: [] },
    worktree: { dir: "/wt", branch: "pawl/x", baseSha: "abc", kept: false },
    finalText: "",
    ...over,
  };
}

async function planDir(plan: unknown = PLAN_JSON): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "pawl-solve-one-"));
  await writeFile(join(dir, "plan.json"), JSON.stringify(plan));
  return dir;
}

describe("solve-one script", () => {
  it("needs the target and local SonarQube settings, and a plan", async () => {
    const lines: string[] = [];
    expect(await main([], { out: (l) => lines.push(l), env: {} })).toBe(1);
    expect(lines[0]).toBe("Missing settings in .env: TARGET_APP_PATH, SONAR_LOCAL_URL, SONAR_LOCAL_TOKEN, SONAR_LOCAL_PROJECT_KEY");
    expect(await main([], { out: (l) => lines.push(l), env: ENV })).toBe(1);
    expect(lines[1]).toMatch(/^Usage: npm run solve-one/);
  });

  it("refuses a batch the plan did not queue, and an empty plan", async () => {
    const lines: string[] = [];
    const dir = await planDir();
    expect(await main(["--plan", dir, "--batch", "S3358-02"], { out: (l) => lines.push(l), env: ENV, local: fakeLocal() })).toBe(1);
    expect(lines).toEqual(["Batch S3358-02 is not queued in the plan"]);
    const empty = await planDir({ rules: [] });
    expect(await main(["--plan", join(empty, "plan.json")], { out: (l) => lines.push(l), env: ENV, local: fakeLocal() })).toBe(1);
    expect(lines[1]).toBe("The plan has no queued batches");
  });

  it("solves the first queued batch with its real violations and prints the counts", async () => {
    const lines: string[] = [];
    const dir = await planDir();
    const out = join(dir, "out");
    const local = fakeLocal();
    const solve = vi.fn((options: SolveOptions) => Promise.resolve(outcomeFor(options)));
    const env = { ...ENV, VORTEX_TOKEN: FAKE_VORTEX_TOKEN, SONAR_CLOUD_ORG: "org", SONAR_CLOUD_PROJECT_KEY: "target" };
    const code = await main(["--plan", dir, "--out", out], { out: (l) => lines.push(l), env, local, solve, now: () => new Date("2026-12-19T02:00:00.000Z") });

    expect(code).toBe(0);
    expect(local.searchSpy).toHaveBeenCalledWith("target-app-candidates", { rules: [RULE] });
    const options = solve.mock.calls[0]?.[0];
    expect(options?.job.batchId).toBe("S3358-01");
    expect(options?.issues?.map((i) => i.file)).toEqual(["src/a.ts", "src/b.ts"]);
    expect(options?.repo).toBe("/target");
    expect(options?.runId).toBe("solve-one-2026-12-19T02-00-00-000Z");
    expect(options?.vortex).toEqual({ cloud: "eu", organization: "org", project: "target", token: FAKE_VORTEX_TOKEN });
    expect(options?.firewall).toBeInstanceOf(ToolFirewall);
    expect(lines).toEqual([
      "Solving S3358-01: typescript:S3358, 2 files, 2 violations",
      "Verdict: fixed",
      "Tirion session sess_fake01, exit 0, 1 attempt, model claude-opus-5-5",
      "Diff: 1 file, +4 -1",
      "Vortex ready: 2 analyses, introduced 2, solved by Vortex 2, left 0",
      "Cost $0.12, covered by the plan $0.12",
      `Files in ${out}`,
    ]);
    expect(lines.join("\n")).not.toContain(FAKE_VORTEX_TOKEN);

    const queue = BatchQueue.open(out);
    expect(queue.counts()).toEqual({ queued: 0, leased: 0, done: 1, failed: 0, dead: 0 });
    queue.close();
  });

  it("prints a refusal and exits 2", async () => {
    const lines: string[] = [];
    const solve = (options: SolveOptions): Promise<SolveOutcome> =>
      Promise.resolve(
        outcomeFor(options, {
          verdict: "refused",
          reason: "Tirion stopped at the 900 s time limit",
          tirionSessionId: null,
          model: null,
          costUsd: null,
          subscriptionCoveredUsd: null,
          vortex: { phase: "off", analyses: 0, introduced: null, solvedByVortex: null, remaining: null, toolCalls: {} },
          diff: { files: ["src/x.ts"], added: 1, removed: 0, outsideBatch: ["src/x.ts"] },
        }),
      );
    const dir = await planDir();
    expect(await main(["--plan", dir, "--out", join(dir, "out")], { out: (l) => lines.push(l), env: ENV, local: fakeLocal(), solve })).toBe(2);
    expect(lines[0]).toBe("Vortex off, VORTEX_TOKEN is not set");
    expect(lines).toContain("Verdict: refused, Tirion stopped at the 900 s time limit");
    expect(lines).toContain("Diff: 1 file, +1 -0, outside the batch: src/x.ts");
    expect(lines).toContain("Vortex off: 0 analyses, introduced not reported, solved by Vortex not reported, left not reported");
    expect(lines).toContain("Cost unknown");
  });

  it("fails the lease on a solver error, retryable only for solver errors", async () => {
    for (const [error, state] of [
      [new SolverError("worktree failed"), "queued"],
      [new Error("disk full"), "failed"],
    ] as const) {
      const lines: string[] = [];
      const dir = await planDir();
      const out = join(dir, "out");
      const solve = (): Promise<SolveOutcome> => Promise.reject(error);
      expect(await main(["--plan", dir, "--out", out], { out: (l) => lines.push(l), env: ENV, local: fakeLocal(), solve })).toBe(1);
      expect(lines.at(-1)).toBe(`Solver error: ${error.message}`);
      const queue = BatchQueue.open(out);
      expect(queue.counts()[state]).toBe(1);
      queue.close();
    }
  });
});
