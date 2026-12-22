import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config.ts";
import { Ledger } from "../src/ledger.ts";
import { idempotencyKey, type BatchJob } from "../src/queue.ts";
import { SonarApiError, type AnalysisTask, type SonarIssue, type SonarSource } from "../src/sonar/client.ts";
import {
  CHECKS,
  compareIssues,
  defaultPorts,
  listSome,
  parsePlaywrightReport,
  playwrightTimeoutMs,
  portOpen,
  resumableScan,
  specsFor,
  targetEnv,
  verifyBatch,
  VerifierError,
  withBaseCheckout,
  withNodeOnPath,
  type ScanResult,
  type VerifierPorts,
  type VerifyInput,
} from "../src/verifier.ts";
import { ToolDeniedError, ToolFirewall } from "../src/workflow.ts";

const execFileAsync = promisify(execFile);
const RULE = "typescript:S3358";
const FILES = ["src/app/dashboard/inbox/page.tsx", "src/app/dashboard/notes/components/DocumentOutline.tsx"];
const JOB: BatchJob = { rule: RULE, ruleName: "Ternary operators should not be nested", batchId: "S3358-01", files: FILES, violations: 3, idempotencyKey: idempotencyKey(RULE, FILES) };
const CONFIG = parseConfig(`
allowedPaths: ["src/**"]
deniedPaths: ["**/*.test.ts", "e2e/**"]
maxPrsPerNight: 4
maxLinesPerPr: 200
budget: { maxRunUsdPerNight: 8, maxRunUsdPerRule: 2 }
toolFirewall: { default: deny, allow: [worktree.write, sonar.read, scan.local] }
pauseLabel: pawl-pause
`);

const PATCH = [
  `diff --git a/${FILES[0]} b/${FILES[0]}`,
  `--- a/${FILES[0]}`,
  `+++ b/${FILES[0]}`,
  "@@ -1,2 +1,3 @@",
  '-  return a ? "x" : b ? "y" : "z";',
  '+  if (a) return "x";',
  '+  return b ? "y" : "z";',
].join("\n");

function issue(rule: string, file: string, line: number): SonarIssue {
  return { key: `${rule}:${file}:${line}`, rule, file, line, message: "m", status: "OPEN" };
}

const BEFORE = [issue(RULE, FILES[0] ?? "", 3), issue(RULE, FILES[0] ?? "", 9), issue(RULE, FILES[1] ?? "", 4), issue("typescript:S1854", FILES[1] ?? "", 2)];
const AFTER = [issue("typescript:S1854", FILES[1] ?? "", 2)];

function scan(issues: readonly SonarIssue[], id: string): ScanResult {
  return { taskId: `task-${id}`, analysisId: `analysis-${id}`, issues };
}

function ports(over: Partial<VerifierPorts> = {}): VerifierPorts & { calls: string[] } {
  const calls: string[] = [];
  const log = (name: string, dir: string): void => {
    calls.push(`${name} ${dir}`);
  };
  return {
    calls,
    typecheck: (dir) => {
      log("typecheck", dir);
      return Promise.resolve({ ok: true, output: "" });
    },
    lint: (dir) => {
      log("lint", dir);
      return Promise.resolve({ ok: true, output: "" });
    },
    specFiles: () => Promise.resolve(["e2e/academia.spec.ts", "e2e/inbox.spec.ts", "e2e/notes-editor.spec.ts", "e2e/smoke.spec.ts"]),
    listTests: (dir) => {
      log("listTests", dir);
      return Promise.resolve(223);
    },
    runSpecs: (dir, specs) => {
      log(`runSpecs ${specs.join(",")}`, dir);
      return Promise.resolve(new Map([["e2e/inbox.spec.ts › empty inbox", "passed" as const], ["e2e/notes-editor.spec.ts › outline", "passed" as const]]));
    },
    scan: (dir, _files, label) => {
      log(`scan ${label}`, dir);
      return Promise.resolve(label === "before" ? scan(BEFORE, "b") : scan(AFTER, "a"));
    },
    ...over,
  };
}

function input(p: VerifierPorts, over: Partial<VerifyInput> = {}): VerifyInput {
  return { job: JOB, patch: PATCH, changedFiles: [FILES[0] ?? ""], addedLines: 2, removedLines: 1, baseDir: "/base", fixDir: "/fix", config: CONFIG, ports: p, ...over };
}

describe("specsFor", () => {
  const specs = ["e2e/academia.spec.ts", "e2e/inbox.spec.ts", "e2e/notes-editor.spec.ts", "e2e/notes-navigation.spec.ts", "e2e/smoke.spec.ts"];

  it("picks specs that share a route segment with the change", () => {
    expect(specsFor(["src/app/dashboard/inbox/page.tsx"], specs)).toEqual(["e2e/inbox.spec.ts"]);
    expect(specsFor(["src/app/dashboard/notes/components/DocumentOutline.tsx"], specs)).toEqual(["e2e/notes-editor.spec.ts", "e2e/notes-navigation.spec.ts"]);
    expect(specsFor(["src/app/(main)/[academia]/page.tsx"], specs)).toEqual(["e2e/academia.spec.ts"]);
  });

  it("runs every spec when nothing matches", () => {
    expect(specsFor(["src/lib/utils.ts"], specs)).toEqual(specs);
  });
});

describe("compareIssues", () => {
  it("counts the rule before and after and finds new issues by rule and file", () => {
    expect(compareIssues(RULE, BEFORE, AFTER)).toEqual({ ruleBefore: 3, ruleAfter: 0, newIssues: [] });
    const worse = [...AFTER, issue("typescript:S1854", FILES[1] ?? "", 30), issue("typescript:S1481", FILES[0] ?? "", 5)];
    expect(compareIssues(RULE, BEFORE, worse).newIssues).toEqual([
      `typescript:S1854 in ${FILES[1] ?? ""}: 1 to 2`,
      `typescript:S1481 in ${FILES[0] ?? ""}: 0 to 1`,
    ]);
  });
});

describe("parsePlaywrightReport", () => {
  it("names each test by file, describe blocks and title", () => {
    const report = {
      suites: [
        {
          title: "inbox.spec.ts",
          specs: [
            { title: "empty inbox", ok: true, file: "inbox.spec.ts", tests: [{ status: "expected" }] },
            { title: "slow page", ok: true, file: "inbox.spec.ts", tests: [{ status: "flaky" }] },
            { title: "later", ok: true, file: "inbox.spec.ts", tests: [{ status: "skipped" }] },
          ],
          suites: [{ title: "tabs", specs: [{ title: "counts", ok: false, file: "inbox.spec.ts", tests: [{ status: "unexpected" }] }] }],
        },
      ],
    };
    expect([...parsePlaywrightReport(JSON.stringify(report))]).toEqual([
      ["inbox.spec.ts › empty inbox", "passed"],
      ["inbox.spec.ts › slow page", "flaky"],
      ["inbox.spec.ts › later", "skipped"],
      ["inbox.spec.ts › tabs › counts", "failed"],
    ]);
    expect(parsePlaywrightReport("{}").size).toBe(0);
  });

  it("names a test the same way in the base and the fix checkouts", () => {
    const report = (dir: string): string =>
      JSON.stringify({ suites: [{ title: "x", specs: [{ title: "works", ok: true, file: `../../../wt/${dir}/e2e/inbox.spec.ts` }] }] });
    const base = parsePlaywrightReport(report("S1-base"), { rootDir: "/work/pw/run", testDir: "/wt/S1-base/e2e" });
    const fix = parsePlaywrightReport(report("S1"), { rootDir: "/work/pw/run", testDir: "/wt/S1/e2e" });
    expect([...base.keys()]).toEqual(["inbox.spec.ts › works"]);
    expect([...fix.keys()]).toEqual([...base.keys()]);
    const outside = parsePlaywrightReport(report("S1"), { rootDir: "/work/pw/run", testDir: "/elsewhere/e2e" });
    expect([...outside.keys()]).toEqual(["../../../wt/S1/e2e/inbox.spec.ts › works"]);
  });
});

describe("listSome", () => {
  it("shows the first few and counts the rest", () => {
    expect(listSome(["a", "b"])).toBe("a, b");
    expect(listSome(["a", "b", "c", "d"], 2)).toBe("a, b and 2 more");
  });
});

describe("targetEnv", () => {
  it("gives the target app no token from Pawl's environment", () => {
    const env = targetEnv({ HOME: "/h", PATH: "/bin", GITHUB_TOKEN: "x", SONAR_LOCAL_TOKEN: "y", VORTEX_TOKEN: "z", PW_CHROME: "/c", USER: "" });
    expect(env).toEqual({ NEXT_TELEMETRY_DISABLED: "1", CI: "1", HOME: "/h", PATH: "/bin", PW_CHROME: "/c" });
  });

  it("puts the Node that runs Pawl first on PATH", () => {
    expect(withNodeOnPath({ PATH: "/usr/bin" }).PATH?.split(":")).toEqual([process.execPath.slice(0, process.execPath.lastIndexOf("/")), "/usr/bin"]);
    expect(withNodeOnPath({}).PATH).toBe(process.execPath.slice(0, process.execPath.lastIndexOf("/")));
  });
});

describe("verifyBatch", () => {
  it("accepts a batch when every check passes in the verified task tree", async () => {
    const p = ports();
    const v = await verifyBatch(input(p, { runId: "run_1:S3358-01" }));
    expect(v.accepted).toBe(true);
    expect(v.reason).toBeNull();
    expect(v.treeVerified).toBe(true);
    expect(v.treeRunId).toBe("run_1:S3358-01");
    expect(v.checks.map((c) => `${c.name} ${c.status}`)).toEqual(CHECKS.map((c) => `${c} passed`));
    expect(v.checks.find((c) => c.name === "sonarqube")?.evidence).toBe(`${RULE} went from 3 to 0 in a fresh analysis, with no new issues`);
    expect(v.checks.find((c) => c.name === "scope")?.evidence).toBe("1 file from the batch, 3 of 200 lines");
    expect(v.sonar?.after.analysisId).toBe("analysis-a");
    expect(v.tests).toEqual({ specsRun: 1, testsRun: 2, passed: 2 });
    expect(p.calls).toContain("runSpecs e2e/inbox.spec.ts /base");
    expect(p.calls).toContain("scan after /fix");
  });

  it("refuses a bad diff and skips every later check", async () => {
    const p = ports();
    const bad = PATCH.replace('+  if (a) return "x";', '+  // eslint-disable-next-line\n+  if (a) return "x";');
    const v = await verifyBatch(input(p, { patch: bad }));
    expect(v.accepted).toBe(false);
    expect(v.treeVerified).toBe(false);
    expect(v.reason).toMatch(/^anti-gaming: .* adds eslint disable$/);
    expect(v.checks.slice(1).map((c) => c.status)).toEqual(["skipped", "skipped", "skipped", "skipped"]);
    expect(v.checks[1]?.evidence).toBe("not run because anti-gaming failed");
    expect(p.calls.some((c) => c.startsWith("scan"))).toBe(false);
  });

  it("refuses a lower test count", async () => {
    let n = 0;
    const v = await verifyBatch(input(ports({ listTests: () => Promise.resolve(n++ === 0 ? 223 : 220) })));
    expect(v.reason).toBe("anti-gaming: e2e Playwright tests went from 223 to 220");
  });

  it("refuses files outside the batch or the allowed paths, and diffs over the cap", async () => {
    const v = await verifyBatch(input(ports(), { changedFiles: ["src/other.ts", "e2e/x.ts"], addedLines: 150, removedLines: 60 }));
    expect(v.reason).toBe(
      "scope: changes files outside the batch: src/other.ts, e2e/x.ts, changes files outside the allowed paths: e2e/x.ts, changes 210 lines, over the cap of 200",
    );
    const none = await verifyBatch(input(ports(), { changedFiles: [], addedLines: 0, removedLines: 0 }));
    expect(none.reason).toBe("scope: changes no file");
  });

  it("refuses a fix that breaks the typecheck or lint, but not one the base already failed", async () => {
    const broken = ports({ typecheck: (dir) => Promise.resolve({ ok: dir === "/base", output: "error TS2322: bad" }) });
    expect((await verifyBatch(input(broken))).reason).toBe("build: typecheck fails after the fix: error TS2322: bad");
    const lint = ports({ lint: (dir) => Promise.resolve({ ok: dir === "/base", output: "Error: no-unused-vars" }) });
    expect((await verifyBatch(input(lint))).reason).toBe("build: lint fails after the fix: Error: no-unused-vars");
    const alreadyRed = ports({ typecheck: () => Promise.resolve({ ok: false, output: "old error" }) });
    const v = await verifyBatch(input(alreadyRed));
    expect(v.accepted).toBe(true);
    expect(v.checks.find((c) => c.name === "build")?.evidence).toBe("typecheck and lint on 1 file pass, the base already failed one of them");
  });

  it("refuses a test that passed before the fix and fails after it", async () => {
    const p = ports({
      runSpecs: (dir) =>
        Promise.resolve(
          new Map([
            ["inbox › a", "passed"],
            ["inbox › b", dir === "/base" ? "passed" : "failed"],
            ["inbox › c", "failed"],
            ["inbox › d", dir === "/base" ? "passed" : "skipped"],
          ]),
        ),
    });
    const v = await verifyBatch(input(p));
    expect(v.reason).toBe("tests: 2 tests passed before the fix and fail after it: inbox › b, inbox › d");
    expect(v.tests).toEqual({ specsRun: 1, testsRun: 4, passed: 1 });
  });

  it("notes tests that already failed on the base, and refuses when nothing ran", async () => {
    const red = ports({ runSpecs: () => Promise.resolve(new Map([["a", "passed" as const], ["b", "failed" as const]])) });
    expect((await verifyBatch(input(red))).checks.find((c) => c.name === "tests")?.evidence).toBe("1 of 2 tests in 1 spec pass, 1 already failed on the base");
    const flaky = ports({ runSpecs: (dir) => Promise.resolve(new Map([["a", dir === "/base" ? ("passed" as const) : ("flaky" as const)]])) });
    const v = await verifyBatch(input(flaky));
    expect(v.accepted).toBe(true);
    expect(v.checks.find((c) => c.name === "tests")?.evidence).toBe("1 of 1 tests in 1 spec pass, 1 test passed only on a retry: a");
    const empty = ports({ runSpecs: () => Promise.resolve(new Map()) });
    expect((await verifyBatch(input(empty))).reason).toBe("tests: no Playwright test ran for e2e/inbox.spec.ts");
  });

  it("refuses when the rule is still there or the fix adds an issue", async () => {
    const left = ports({ scan: (_d, _f, label) => Promise.resolve(label === "before" ? scan(BEFORE, "b") : scan([issue(RULE, FILES[0] ?? "", 3)], "a")) });
    expect((await verifyBatch(input(left))).reason).toBe(`sonarqube: ${RULE} still has 1 violation`);
    const worse = ports({ scan: (_d, _f, label) => Promise.resolve(label === "before" ? scan([], "b") : scan([issue("typescript:S1481", FILES[0] ?? "", 5)], "a")) });
    expect((await verifyBatch(input(worse))).reason).toBe(`sonarqube: new issues: typescript:S1481 in ${FILES[0] ?? ""}: 0 to 1`);
  });

  it("sends the fresh analysis through the firewall as scan.local", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pawl-verify-"));
    const ledger = new Ledger(join(dir, "ledger.json"));
    const allowed = await verifyBatch(input(ports(), { firewall: new ToolFirewall(CONFIG.toolFirewall), ledger }));
    expect(allowed.accepted).toBe(true);
    expect((await ledger.entries()).map((e) => `${e.authorization.action} ${e.authorization.decision}`)).toEqual(["scan.local allow"]);

    const deny = new ToolFirewall({ ...CONFIG.toolFirewall, allow: ["sonar.read"] });
    const error = await verifyBatch(input(ports(), { firewall: deny })).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ToolDeniedError);
  });

  it("passes a port error up, so the queue can retry the batch", async () => {
    const error = await verifyBatch(input(ports({ scan: () => Promise.reject(new VerifierError("port 3000 is in use")) }))).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(VerifierError);
  });
});

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", ["-c", "user.name=pawl-test", "-c", "user.email=test@example.invalid", ...args], { cwd });
  return stdout;
}

describe("withBaseCheckout", () => {
  it("checks out the base commit with node_modules linked, then removes it", async () => {
    const root = await mkdtemp(join(tmpdir(), "pawl-base-"));
    const repo = join(root, "repo");
    await mkdir(join(repo, "node_modules"), { recursive: true });
    await git(repo, "init", "--quiet", "-b", "main");
    await writeFile(join(repo, ".gitignore"), "/node_modules\n");
    await writeFile(join(repo, "a.ts"), "export const a = 1;\n");
    await git(repo, "add", "-A");
    await git(repo, "commit", "--quiet", "-m", "one");
    const base = (await git(repo, "rev-parse", "HEAD")).trim();
    await writeFile(join(repo, "a.ts"), "export const a = 2;\n");
    await git(repo, "commit", "--quiet", "-am", "two");

    const dir = join(root, "base");
    const seen = await withBaseCheckout(repo, base, dir, async (d) => ({ content: await readFile(join(d, "a.ts"), "utf8"), modules: existsSync(join(d, "node_modules")) }));
    expect(seen).toEqual({ content: "export const a = 1;\n", modules: true });
    expect(existsSync(dir)).toBe(false);
    expect((await git(repo, "worktree", "list")).trim().split("\n")).toHaveLength(1);

    // A crew killed mid check leaves its checkout behind. The restart clears it and checks out again.
    await git(repo, "worktree", "add", "--quiet", "--detach", dir, base);
    const again = await withBaseCheckout(repo, base, dir, (d) => readFile(join(d, "a.ts"), "utf8"));
    expect(again).toBe("export const a = 1;\n");
    await mkdir(dir);
    await writeFile(join(dir, "stray.txt"), "left by a crash");
    expect(await withBaseCheckout(repo, base, dir, (d) => readFile(join(d, "a.ts"), "utf8"))).toBe("export const a = 1;\n");
    await rm(root, { recursive: true, force: true });
  });
});

describe("portOpen", () => {
  it("tells a listening port from a free one", async () => {
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const port = typeof address === "object" && address !== null ? address.port : 0;
    expect(await portOpen(port)).toBe(true);
    await new Promise<void>((resolve) => server.close(() => { resolve(); }));
    expect(await portOpen(port)).toBe(false);
  });
});

// The real ports, against a fake project whose tsc, next and playwright are small scripts.

const FAKE_BINS: Record<string, string> = {
  tsc: `#!/usr/bin/env node
const fs = require("node:fs");
if (fs.existsSync("broken.flag")) { console.log("error TS2322: broken"); process.exit(2); }
console.log("ok");`,
  next: `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args[0] === "lint") { console.log("linted " + args.filter((a) => a !== "--file").slice(1).join(" ")); process.exit(0); }
if (args[0] === "dev") {
  const port = Number(args[args.indexOf("-p") + 1]);
  if (process.env.GITHUB_TOKEN) { console.error("token leaked"); process.exit(9); }
  require("node:http").createServer((_q, r) => r.end("ok")).listen(port);
}`,
  playwright: `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
if (args.includes("--list")) { console.log("Listing tests:\\n  inbox.spec.ts:3:5 a\\nTotal: 7 tests in 2 files"); process.exit(0); }
const path = require("node:path");
const configPath = args[args.indexOf("--config") + 1];
const config = fs.readFileSync(configPath, "utf8");
const out = /outputFile: "([^"]+)"/.exec(config)[1];
const testDir = /testDir: "([^"]+)"/.exec(config)[1];
const specs = args.slice(args.indexOf("--config") + 2).filter((a) => !a.startsWith("--"));
// Like Playwright, report each file relative to the config's folder.
const file = (s) => path.relative(path.dirname(configPath), path.join(testDir, s));
fs.writeFileSync(out, JSON.stringify({ suites: specs.map((s) => ({ title: s, specs: [{ title: "works", ok: true, file: file(s), tests: [{ status: args.includes("--retries=2") ? "flaky" : "expected" }] }] })) }));
process.exit(0);`,
};

async function fakeProject(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "pawl-fake-target-"));
  await mkdir(join(dir, "node_modules", ".bin"), { recursive: true });
  await mkdir(join(dir, "e2e"));
  await writeFile(join(dir, "package.json"), '{ "name": "fake-target", "private": true }\n');
  for (const [name, body] of Object.entries(FAKE_BINS)) {
    const bin = join(dir, "node_modules", ".bin", name);
    await writeFile(bin, body);
    await chmod(bin, 0o755);
  }
  await writeFile(join(dir, "e2e", "inbox.spec.ts"), "");
  await writeFile(join(dir, "e2e", "smoke.spec.ts"), "");
  await writeFile(join(dir, "e2e", "app-mock.ts"), "");
  return dir;
}

function fakeSonar(tasks: Record<string, AnalysisTask>, issues: SonarIssue[]): SonarSource {
  const fail = (): Promise<never> => Promise.reject(new Error("not used"));
  return {
    name: "fake local",
    searchIssues: () => Promise.resolve(issues),
    analysisTask: (id) => {
      const task = tasks[id];
      return task === undefined ? Promise.reject(new Error(`no task ${id}`)) : Promise.resolve(task);
    },
    getRule: fail,
    qualityGate: fail,
    measureHistory: fail,
  };
}

describe("resumableScan", () => {
  const pending: AnalysisTask = { id: "x", status: "PENDING", analysisId: null, error: null };
  const done = (id: string): AnalysisTask => ({ id, status: "SUCCESS", analysisId: `analysis-${id}`, error: null });

  function source(poll: (id: string) => Promise<AnalysisTask>): SonarSource {
    return { ...fakeSonar({}, [{ key: "i", rule: "typescript:S3358", file: "src/a.ts", line: 1, message: "m", status: "OPEN" }]), analysisTask: poll };
  }

  it("saves the task id before polling, so a restart polls it instead of starting another", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "pawl-resume-"));
    const starts: string[] = [];
    let polls = 0;
    const scan = resumableScan({
      source: source((id) => { polls += 1; return Promise.resolve(polls < 2 ? pending : done(id)); }),
      sonarProject: "verify",
      stateDir,
      start: (dir) => { starts.push(dir); return Promise.resolve("task-1"); },
      poll: { intervalMs: 1 },
    });
    expect((await scan("/w/fix", ["src/a.ts"], "after")).issues).toHaveLength(1);
    const again = await scan("/w/fix", ["src/a.ts"], "after");
    expect(again.taskId).toBe("task-1");
    expect(starts).toEqual(["/w/fix"]);
    expect(JSON.parse(await readFile(join(stateDir, "analysis-after.json"), "utf8"))).toMatchObject({ taskId: "task-1", starts: 1 });
    await rm(stateDir, { recursive: true, force: true });
  });

  it("runs exactly one new analysis when the server dropped the saved task, and says why", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "pawl-resume-"));
    await writeFile(join(stateDir, "analysis-before.json"), "{}");
    const first = resumableScan({ source: source((id) => Promise.resolve(done(id))), sonarProject: "verify", stateDir, start: () => Promise.resolve("task-old") });
    await first("/w/base", ["src/a.ts"], "before");
    const reasons: string[] = [];
    let starts = 0;
    const gone = new SonarApiError("local", "analysis task", "HTTP 404 not found");
    const scan = resumableScan({
      source: source((id) => (id === "task-old" ? Promise.reject(gone) : Promise.resolve(done(id)))),
      sonarProject: "verify",
      stateDir,
      start: () => { starts += 1; return Promise.resolve("task-new"); },
      onRestart: (reason) => { reasons.push(reason); return Promise.resolve(); },
    });
    expect((await scan("/w/base", ["src/a.ts"], "before")).taskId).toBe("task-new");
    expect(starts).toBe(1);
    expect(reasons).toEqual(["analysis task-old was no longer on the server, so one new analysis ran"]);
    expect(JSON.parse(await readFile(join(stateDir, "analysis-before.json"), "utf8"))).toMatchObject({ taskId: "task-new", starts: 2 });
    await rm(stateDir, { recursive: true, force: true });
  });

  it("does not start again for any other error, and fails on a task that did not succeed", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "pawl-resume-"));
    const down = resumableScan({ source: source(() => Promise.reject(new SonarApiError("local", "analysis task", "HTTP 500 down"))), sonarProject: "verify", stateDir, start: () => Promise.resolve("t") });
    await expect(down("/w/a", ["src/a.ts"], "after")).rejects.toThrow("HTTP 500");
    await expect(down("/w/a", ["src/a.ts"], "after")).rejects.toThrow("HTTP 500");
    const failed = resumableScan({ source: source((id) => Promise.resolve({ id, status: "FAILED", analysisId: null, error: null })), sonarProject: "verify", stateDir, start: () => Promise.resolve("f") });
    await expect(failed("/w/b", ["src/a.ts"], "before")).rejects.toThrow("analysis f ended FAILED: no error given");
    await rm(stateDir, { recursive: true, force: true });
  });
});

describe("defaultPorts", () => {
  async function setup(tasks: Record<string, AnalysisTask> = {}, issues: SonarIssue[] = []) {
    const dir = await fakeProject();
    const stateDir = join(dir, ".state");
    const p = defaultPorts({
      env: withNodeOnPath({ ...process.env, GITHUB_TOKEN: "must-not-reach" }),
      sonar: { source: fakeSonar(tasks, issues), hostUrl: "http://localhost:9", token: "t", project: "verify" },
      stateDir,
      devPort: 0,
    });
    return { dir, stateDir, p };
  }

  it("runs typecheck, lint and the test listing in the project", async () => {
    const { dir, p } = await setup();
    expect(await p.typecheck(dir)).toEqual({ ok: true, output: "ok\n" });
    await writeFile(join(dir, "broken.flag"), "");
    const broken = await p.typecheck(dir);
    expect(broken.ok).toBe(false);
    expect(broken.output).toContain("error TS2322: broken");
    expect((await p.lint(dir, ["src/a.ts", "src/b.ts"])).output).toBe("linted src/a.ts src/b.ts\n");
    expect(await p.listTests(dir)).toBe(7);
    expect(await p.specFiles(dir)).toEqual(["e2e/inbox.spec.ts", "e2e/smoke.spec.ts"]);
    await rm(dir, { recursive: true, force: true });
  });

  it("starts a dev server without Pawl's tokens, runs the specs and stops the server", async () => {
    const dir = await fakeProject();
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const port = typeof address === "object" && address !== null ? address.port : 0;
    await new Promise<void>((resolve) => server.close(() => { resolve(); }));

    const p = defaultPorts({
      env: withNodeOnPath({ ...process.env, GITHUB_TOKEN: "must-not-reach" }),
      sonar: { source: fakeSonar({}, []), hostUrl: "h", token: "t", project: "verify" },
      stateDir: join(dir, ".state"),
      devPort: port,
    });
    const results = await p.runSpecs(dir, ["e2e/inbox.spec.ts"]);
    expect([...results]).toEqual([["inbox.spec.ts › works", "flaky"]]);
    expect(await portOpen(port)).toBe(false);
    // With no retries the same test passes on its one try.
    expect([...(await p.runSpecs(dir, ["e2e/inbox.spec.ts"], 0))]).toEqual([["inbox.spec.ts › works", "passed"]]);
    await rm(dir, { recursive: true, force: true });
  });

  it("gives every try of every test its time, spread over the workers", () => {
    expect(playwrightTimeoutMs(7, 2, 2)).toBe(15 * 60_000);
    // 47 tests in 3 specs that already fail on main used up 18 minutes on a GitHub runner.
    expect(playwrightTimeoutMs(47, 2, 2)).toBe(47 * 60_000);
    expect(playwrightTimeoutMs(37, 0, 2)).toBe(15 * 60_000);
    expect(playwrightTimeoutMs(223, 2, 2)).toBe(223 * 60_000);
    expect(playwrightTimeoutMs(30, 2, 0)).toBe(60 * 60_000);
  });

  it("says what Playwright printed when it wrote no report", async () => {
    const dir = await fakeProject();
    // A Playwright that stops before it writes anything, as one killed at its time limit does.
    await writeFile(join(dir, "node_modules", ".bin", "playwright"), "#!/bin/sh\ncase \"$*\" in *--list*) echo 'Total: 7 tests in 1 file'; exit 0;; esac\necho 'Running 7 tests using 2 workers'\nexit 1\n");
    const probe = createServer();
    await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
    const address = probe.address();
    const port = typeof address === "object" && address !== null ? address.port : 0;
    await new Promise<void>((resolve) => probe.close(() => { resolve(); }));
    const p = defaultPorts({ env: withNodeOnPath(process.env), sonar: { source: fakeSonar({}, []), hostUrl: "h", token: "t", project: "v" }, stateDir: join(dir, ".state"), devPort: port });
    await expect(p.runSpecs(dir, ["e2e/inbox.spec.ts"])).rejects.toThrow("Playwright wrote no report for 7 tests in 1 spec within 15 minutes: Running 7 tests using 2 workers");
    expect(await portOpen(port)).toBe(false);
    await rm(dir, { recursive: true, force: true });
  });

  it("says so when it cannot count the tests it would run", async () => {
    const dir = await fakeProject();
    await writeFile(join(dir, "node_modules", ".bin", "playwright"), "#!/bin/sh\necho 'Error: no tests found'\nexit 1\n");
    const p = defaultPorts({ env: withNodeOnPath(process.env), sonar: { source: fakeSonar({}, []), hostUrl: "h", token: "t", project: "v" }, stateDir: join(dir, ".state"), devPort: 0 });
    await expect(p.runSpecs(dir, ["e2e/inbox.spec.ts"])).rejects.toThrow("could not count the Playwright tests in 1 spec: Error: no tests found");
    await rm(dir, { recursive: true, force: true });
  });

  it("refuses to start a dev server on a port that is already in use", async () => {
    const dir = await fakeProject();
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const port = typeof address === "object" && address !== null ? address.port : 0;
    const p = defaultPorts({ env: process.env, sonar: { source: fakeSonar({}, []), hostUrl: "h", token: "t", project: "v" }, stateDir: dir, devPort: port });
    await expect(p.runSpecs(dir, ["e2e/inbox.spec.ts"])).rejects.toThrow(`port ${port} is in use`);
    await new Promise<void>((resolve) => server.close(() => { resolve(); }));
    await rm(dir, { recursive: true, force: true });
  });

  it("fails clearly when the test listing has no total", async () => {
    const dir = await fakeProject();
    await writeFile(join(dir, "node_modules", ".bin", "playwright"), "#!/usr/bin/env node\nconsole.log('nothing');\n");
    const p = defaultPorts({ env: withNodeOnPath(process.env), sonar: { source: fakeSonar({}, []), hostUrl: "h", token: "t", project: "v" }, stateDir: dir });
    await expect(p.listTests(dir)).rejects.toThrow("could not count the Playwright tests: nothing");
    await rm(dir, { recursive: true, force: true });
  });

  it("polls a saved analysis instead of starting another, and keeps only the batch files", async () => {
    const ok: AnalysisTask = { id: "task-7", status: "SUCCESS", analysisId: "an-7", error: null };
    const { dir, stateDir, p } = await setup({ "task-7": ok }, [issue(RULE, "src/a.ts", 1), issue(RULE, "src/other.ts", 2)]);
    const { createHash } = await import("node:crypto");
    const fingerprint = createHash("sha256").update([dir, "src/a.ts"].join("\n")).digest("hex").slice(0, 16);
    await mkdir(stateDir, { recursive: true });
    await writeFile(join(stateDir, "analysis-after.json"), JSON.stringify({ taskId: "task-7", fingerprint }));
    const result = await p.scan(dir, ["src/a.ts"], "after");
    expect(result.taskId).toBe("task-7");
    expect(result.analysisId).toBe("an-7");
    expect(result.issues.map((i) => i.file)).toEqual(["src/a.ts"]);
    await rm(dir, { recursive: true, force: true });
  });

  it("fails when the saved analysis did not succeed", async () => {
    const failed: AnalysisTask = { id: "task-8", status: "FAILED", analysisId: null, error: "out of memory" };
    const { dir, stateDir, p } = await setup({ "task-8": failed });
    const { createHash } = await import("node:crypto");
    const fingerprint = createHash("sha256").update([dir, "src/a.ts"].join("\n")).digest("hex").slice(0, 16);
    await mkdir(stateDir, { recursive: true });
    await writeFile(join(stateDir, "analysis-before.json"), JSON.stringify({ taskId: "task-8", fingerprint }));
    await expect(p.scan(dir, ["src/a.ts"], "before")).rejects.toThrow("analysis task-8 ended FAILED: out of memory");
    await rm(dir, { recursive: true, force: true });
  });
});
