import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  activationCandidates,
  activationKey,
  activationPrFor,
  ActivationError,
  checkoutMain,
  defaultActivationPorts,
  eslintRuleFor,
  enforcedRulesIn,
  mergedFixesByRule,
  PLUGIN_VERSION,
  proveReadyRule,
  sonarKeyFor,
  syncLadderWithMain,
  syncProfile,
  withEnforcedRules,
  type ActivationPorts,
  type ActivationProof,
  type ProfileWriter,
} from "../src/activation.ts";
import { parseConfig } from "../src/config.ts";
import { emptyLadder, ensureRule, enforce, stateOf, unenforce, type Ladder } from "../src/ladder.ts";
import { activationBody, GitHubClient, keyOf, openActivationPr, type MergedPull } from "../src/prs.ts";
import { WebApiSource, type SonarIssue } from "../src/sonar/client.ts";
import type { SpecResults } from "../src/verifier.ts";
import { ToolDeniedError, ToolFirewall } from "../src/workflow.ts";
import { FakeGitHub, REPO, TOKEN, urlOf } from "./fixtures.ts";

const RULE = "typescript:S4634";
const ESLINT_RULE = "sonarjs/prefer-promise-shorthand";
// 10:00 IST, outside the night window.
const DAY = new Date("2026-12-20T04:30:00.000Z");

const CONFIG = `import { dirname } from "path";
import { FlatCompat } from "@eslint/eslintrc";

const compat = new FlatCompat({ baseDirectory: dirname(".") });

const eslintConfig = [
  ...compat.extends("next/core-web-vitals", "next/typescript"),
];

export default eslintConfig;
`;

function merged(number: number, key: string, sha: string): MergedPull {
  return { number, body: `Fix\n\nPawl-Key: ${key}`, mergeSha: sha, mergedAt: "2026-12-20T03:00:00Z" };
}

describe("rule names", () => {
  it("maps SonarQube keys to eslint-plugin-sonarjs rules and back", () => {
    expect(eslintRuleFor("typescript:S3358")).toBe("sonarjs/no-nested-conditional");
    expect(eslintRuleFor(RULE)).toBe(ESLINT_RULE);
    expect(eslintRuleFor("typescript:S0")).toBeNull();
    expect(sonarKeyFor(ESLINT_RULE)).toBe(RULE);
    expect(sonarKeyFor("sonarjs/not-a-rule")).toBeNull();
    expect(eslintRuleFor("typescript:S1", new Map([["S1", "x"]]))).toBe("sonarjs/x");
  });

  it("adds the plugin version Pawl itself uses", async () => {
    const pkg = JSON.parse(await readFile("package.json", "utf8")) as { devDependencies: Record<string, string> };
    expect(pkg.devDependencies["eslint-plugin-sonarjs"]).toBe(PLUGIN_VERSION);
  });

  it("reads the key of a Pawl PR body", () => {
    expect(keyOf("text\n  Pawl-Key: a:b:c  \nmore")).toBe("a:b:c");
    expect(keyOf("no key")).toBeNull();
    expect(activationKey(RULE)).toBe(`${RULE}:activate`);
  });
});

describe("the ESLint config", () => {
  it("adds the import and a marked block, and leaves the rest as it is", () => {
    const once = withEnforcedRules(CONFIG, ["sonarjs/no-nested-conditional"]);
    expect(once).toBe(`import { dirname } from "path";
import { FlatCompat } from "@eslint/eslintrc";
import sonarjs from "eslint-plugin-sonarjs";

const compat = new FlatCompat({ baseDirectory: dirname(".") });

const eslintConfig = [
  ...compat.extends("next/core-web-vitals", "next/typescript"),
  // pawl: enforced rules start
  { plugins: { sonarjs }, rules: { "sonarjs/no-nested-conditional": "error" } },
  // pawl: enforced rules end
];

export default eslintConfig;
`);
    expect(enforcedRulesIn(once)).toEqual(["sonarjs/no-nested-conditional"]);
  });

  it("rewrites only the block on later activations, and comes back to the same text", () => {
    const once = withEnforcedRules(CONFIG, ["sonarjs/no-nested-conditional"]);
    const twice = withEnforcedRules(once, ["sonarjs/no-nested-conditional", ESLINT_RULE]);
    expect(enforcedRulesIn(twice)).toEqual(["sonarjs/no-nested-conditional", ESLINT_RULE]);
    expect(twice.match(/import sonarjs/g)).toHaveLength(1);
    expect(withEnforcedRules(twice, ["sonarjs/no-nested-conditional"])).toBe(once);
    expect(enforcedRulesIn(CONFIG)).toEqual([]);
  });

  it("copes with a config with no imports or a trailing comma, and refuses one with no array", () => {
    const bare = withEnforcedRules("export default [\n  { rules: {} },\n];\n", [ESLINT_RULE]);
    expect(bare.startsWith('import sonarjs from "eslint-plugin-sonarjs";\nexport default [\n  { rules: {} },\n  // pawl')).toBe(true);
    expect(() => withEnforcedRules("module.exports = {};\n", [ESLINT_RULE])).toThrow(ActivationError);
  });
});

// Fake ports for the proof

interface FakePortsOptions {
  issues?: SonarIssue[];
  lintOk?: (reverted: string | null) => boolean;
  revertable?: (sha: string) => boolean;
  suite?: SpecResults;
  /** Results of the rerun, given the fixes reverted at the time. The same failures by default. */
  rerun?: (reverted: readonly string[]) => SpecResults;
}

function fakePorts(o: FakePortsOptions = {}): { ports: ActivationPorts; calls: string[] } {
  const calls: string[] = [];
  let reverted: string | null = null;
  let all: string[] = [];
  const ports: ActivationPorts = {
    scan: () => {
      calls.push("scan");
      return Promise.resolve({ taskId: "task-1", issues: o.issues ?? [] });
    },
    prepare: (_dir, rules) => {
      calls.push(`prepare ${rules.join(",")}`);
      return Promise.resolve([{ path: "eslint.config.mjs", content: "x" }, { path: "package.json", content: "{}" }]);
    },
    lint: () => {
      calls.push(reverted === null ? "lint" : `lint after ${reverted}`);
      const ok = (o.lintOk ?? ((r) => r === null))(reverted);
      return Promise.resolve({ ok, output: ok ? "No ESLint warnings or errors" : `Error: x  ${ESLINT_RULE}` });
    },
    revert: (_dir, sha) => {
      calls.push(`revert ${sha}`);
      const ok = (o.revertable ?? (() => true))(sha);
      if (ok) {
        reverted = sha;
        all = [...all, sha];
      }
      return Promise.resolve(ok);
    },
    restore: () => {
      calls.push("restore");
      reverted = null;
      all = [];
      return Promise.resolve();
    },
    fullSuite: () => {
      calls.push("suite");
      return Promise.resolve(o.suite ?? new Map([["a.spec.ts > one", "passed"], ["a.spec.ts > two", "flaky"], ["b.spec.ts > three", "skipped"]]));
    },
    rerun: (_dir, ids) => {
      calls.push(`rerun ${ids.join(",")} without ${all.join(",")}`);
      return Promise.resolve(o.rerun?.(all) ?? new Map(ids.map((id) => [id, "failed" as const])));
    },
  };
  return { ports, calls };
}

function prove(ports: ActivationPorts, rules: string[] = [RULE], fixes = new Map([[RULE, ["sha-a", "sha-b"]]])): Promise<ActivationProof[]> {
  return proveReadyRule({ rules, enforced: ["sonarjs/no-nested-conditional"], mergedFixes: fixes, checkout: { dir: "/w/main", baseSha: "9da015b0000" }, ports, now: () => DAY });
}

describe("proveReadyRule", () => {
  it("proves a cleared rule ready with every check, running the full suite once", async () => {
    const { ports, calls } = fakePorts({ revertable: (sha) => sha === "sha-b" });
    const [proof] = await prove(ports);
    expect(proof).toMatchObject({ rule: RULE, eslintRule: ESLINT_RULE, ready: true, reason: null, violationsOnMain: 0, sonarTaskId: "task-1", idempotencyKey: `${RULE}:activate`, baseSha: "9da015b0000", tests: { run: 2, passed: 2 } });
    expect(proof?.checks.map((c) => `${c.name} ${c.status}`)).toEqual(["sonarqube passed", "eslint passed", "ratchet passed", "full suite passed"]);
    expect(proof?.checks[2]?.evidence).toBe(`reverting merged fix sha-b in a throwaway worktree makes ESLint fail on ${ESLINT_RULE}`);
    expect(proof?.checks[3]?.evidence).toBe("2 of 2 tests passed on main, 1 flaky");
    expect(proof?.files.map((f) => f.path)).toEqual(["eslint.config.mjs", "package.json"]);
    expect(calls).toEqual(["scan", `prepare sonarjs/no-nested-conditional,${ESLINT_RULE}`, "lint", "revert sha-a", "restore", "revert sha-b", "lint after sha-b", "restore", "suite"]);
  });

  it("skips rules with open violations and stops after the first ready rule", async () => {
    const issue = { key: "i", rule: "typescript:S3358", file: "src/a.ts", line: 1, message: "m", effortMinutes: 5, impacts: [] } as unknown as SonarIssue;
    const { ports } = fakePorts({ issues: [issue] });
    const fixes = new Map([["typescript:S3358", ["s"]], [RULE, ["s"]], ["typescript:S5843", ["s"]]]);
    const proofs = await prove(ports, ["typescript:S3358", RULE, "typescript:S5843"], fixes);
    expect(proofs.map((p) => p.rule)).toEqual([RULE]);
  });

  it("holds a rule with no ESLint rule, or that ESLint already fails on", async () => {
    expect((await prove(fakePorts().ports, ["typescript:S0"], new Map([["typescript:S0", ["s"]]])))[0]?.reason).toBe("eslint: eslint-plugin-sonarjs has no rule for typescript:S0");
    const [failed] = await prove(fakePorts({ lintOk: () => false }).ports);
    expect(failed?.ready).toBe(false);
    expect(failed?.reason).toMatch(/^eslint: ESLint fails on main with sonarjs\/prefer-promise-shorthand as an error: Error/);
  });

  it("holds a rule when the ratchet does not bite or has nothing to revert", async () => {
    const [blunt] = await prove(fakePorts({ lintOk: () => true }).ports);
    expect(blunt?.reason).toBe(`ratchet: reverting merged fix sha-a did not make ESLint fail on ${ESLINT_RULE}`);
    const [none] = await prove(fakePorts().ports, [RULE], new Map([[RULE, []]]));
    expect(none?.reason).toBe("ratchet: no merged fix to revert yet");
    const [stuck] = await prove(fakePorts({ revertable: () => false }).ports);
    expect(stuck?.reason).toBe("ratchet: no merged fix reverts cleanly on main");
  });

  it("does not hold a rule for tests that fail on main without its fixes too", async () => {
    const suite = new Map([["a > one", "passed"], ["a > two", "failed"], ["b > three", "failed"]] as const);
    const { ports, calls } = fakePorts({ suite });
    const [proof] = await prove(ports);
    expect(proof?.ready).toBe(true);
    expect(proof?.tests).toEqual({ run: 3, passed: 1 });
    expect(proof?.checks.at(-1)?.evidence).toBe(
      "1 of 3 tests passed on main, 0 flaky. The 2 that fail also fail with all 2 merged fixes for this rule reverted, so none of them is caused by Pawl: a > two, b > three",
    );
    expect(calls.slice(-5)).toEqual(["suite", "revert sha-a", "revert sha-b", "rerun a > two,b > three without sha-a,sha-b", "restore"]);
  });

  it("reverts the fixes that apply when one does not, and holds the rule if any could not be reverted", async () => {
    const suite = new Map([["a > two", "failed"]] as const);
    const { ports, calls } = fakePorts({ suite, revertable: (sha) => sha !== "sha-a" });
    const [proof] = await prove(ports, [RULE], new Map([[RULE, ["sha-b", "sha-a", "sha-c"]]]));
    expect(proof?.reason).toBe("full suite: 1 of 1 tests failed on main, and only 2 of the rule's 3 merged fixes could be reverted to check them: a > two");
    expect(calls.slice(-7)).toEqual(["suite", "revert sha-b", "revert sha-a", "restore", "revert sha-b", "revert sha-c", "restore"]);
  });

  it("holds a rule when a test fails on main, or when no test ran", async () => {
    const suite = new Map([["a > one", "passed"], ["a > two", "failed"]] as const);
    const [broken] = await prove(fakePorts({ suite, rerun: () => new Map([["a > two", "passed"]]) }).ports);
    expect(broken?.reason).toBe("full suite: 1 of 2 tests failed on main, 1 of them pass once the rule's merged fixes are reverted: a > two");
    expect(broken?.tests).toEqual({ run: 2, passed: 1 });
    const [empty] = await prove(fakePorts({ suite: new Map() }).ports);
    expect(empty?.ready).toBe(false);
  });
});

describe("following main", () => {
  const fixes = [merged(60, `${RULE}:abc`, "m1"), merged(61, "typescript:S3358:def", "m2"), merged(62, `${RULE}:activate`, "m3"), { ...merged(63, "x", "m4"), body: "no key" }];

  it("finds merged fixes by rule and the merged activation PR", () => {
    expect(mergedFixesByRule(fixes)).toEqual(new Map([[RULE, ["m1"]], ["typescript:S3358", ["m2"]]]));
    expect(activationPrFor(fixes, RULE)).toBe(62);
    expect(activationPrFor(fixes, "typescript:S3358")).toBeNull();
  });

  it("enforces a rule once its activation PR is on main", () => {
    const config = withEnforcedRules(CONFIG, [ESLINT_RULE, "sonarjs/no-nested-conditional"]);
    const sync = syncLadderWithMain(ensureRule(emptyLadder(), RULE, DAY), config, fixes, DAY);
    expect(stateOf(sync.ladder, RULE)).toBe("enforced");
    expect(sync.changes).toEqual([`${RULE} is enforced: you merged activation PR #62`, "typescript:S3358 is on in the ESLint config on main without a Pawl activation PR, so the ladder leaves it as it is"]);
    expect(syncLadderWithMain(sync.ladder, config, fixes, DAY).changes).toEqual(["typescript:S3358 is on in the ESLint config on main without a Pawl activation PR, so the ladder leaves it as it is"]);
  });

  it("switches a rule off when a revert takes it out of the config", () => {
    const enforced = enforce(ensureRule(emptyLadder(), RULE, DAY), RULE, 62, DAY);
    const sync = syncLadderWithMain(enforced, CONFIG, fixes, DAY);
    expect(stateOf(sync.ladder, RULE)).toBe("demoted");
    expect(sync.changes).toEqual([`${RULE} was switched off: it is no longer on in the ESLint config on main`]);
    expect(syncLadderWithMain(enforced, null, [], DAY).changes).toHaveLength(1);
  });

  it("unenforce leaves other states alone and waits for the morning", () => {
    const ladder = ensureRule(emptyLadder(), RULE, DAY);
    expect(unenforce(ladder, RULE, DAY)).toBe(ladder);
    expect(() => unenforce(ladder, RULE, new Date("2026-12-19T20:30:00.000Z"))).toThrow(/waits until the night window closes/);
  });

  it("keeps the enforced profile holding exactly the enforced rules", async () => {
    const calls: string[] = [];
    const writer: ProfileWriter = {
      ensureProfile: (name, language) => {
        calls.push(`profile ${name} ${language}`);
        return Promise.resolve("p1");
      },
      activeRules: () => Promise.resolve(["typescript:S1854", RULE]),
      setRuleActive: (key, rule, active) => {
        calls.push(`${active ? "on" : "off"} ${key} ${rule}`);
        return Promise.resolve();
      },
    };
    expect(await syncProfile(writer, [RULE, "typescript:S3358"])).toEqual({ activated: ["typescript:S3358"], deactivated: ["typescript:S1854"] });
    expect(calls).toEqual(["profile Pawl enforced ts", "on p1 typescript:S3358", "off p1 typescript:S1854"]);
  });

  it("asks about rules on probation or promoted, most accepted fixes first", () => {
    const review = (fix: string) => ({ fix, batch: fix, receipt: "r", prNumber: 1, verdict: "accepted" as const, source: "merge" as const, decidedAt: "2026-12-20T03:00:00Z" });
    const ladder: Ladder = {
      version: 1,
      rules: {
        "typescript:S5843": { state: "probation", reviews: [review("a")] },
        [RULE]: { state: "promoted", reviews: [review("b"), review("c")] },
        "typescript:S2871": { state: "probation", reviews: [review("d")] },
        "typescript:S3358": { state: "demoted", reviews: [] },
        "typescript:S1854": { state: "enforced", reviews: [] },
      },
      moves: [],
    };
    expect(activationCandidates(ladder)).toEqual([RULE, "typescript:S2871", "typescript:S5843"]);
  });
});

describe("the activation PR", () => {
  const proof: ActivationProof = {
    rule: RULE,
    eslintRule: ESLINT_RULE,
    idempotencyKey: `${RULE}:activate`,
    baseSha: "9da015b0000",
    ready: true,
    reason: null,
    violationsOnMain: 0,
    sonarTaskId: "task-1",
    tests: { run: 223, passed: 223 },
    checks: [{ name: "sonarqube", status: "passed", evidence: "fresh analysis task-1 of main finds no open violation" }],
    files: [{ path: "eslint.config.mjs", content: "x" }, { path: "package.json", content: "{}" }, { path: "package-lock.json", content: "{}" }],
    createdAt: DAY.toISOString(),
  };

  it("opens a ready PR with its key and label, and finds it on a rerun", async () => {
    const gh = new FakeGitHub();
    const client = new GitHubClient({ token: TOKEN, repo: REPO, fetch: gh.fetch });
    const first = await openActivationPr({ client, proof, ruleName: ESLINT_RULE, baseBranch: "main" });
    expect(first.status).toBe("created");
    expect(gh.pulls[0]).toMatchObject({ draft: false, head: "pawl/typescript-S4634-activate", labels: ["pawl-activation"] });
    expect(gh.pulls[0]?.body).toContain(`Pawl-Key: ${RULE}:activate`);
    expect((await openActivationPr({ client, proof, ruleName: ESLINT_RULE, baseBranch: "main" })).status).toBe("existing");
    expect(gh.pulls).toHaveLength(1);
  });

  it("refuses a proof that is not ready, or files outside the config and manifests", async () => {
    const client = new GitHubClient({ token: TOKEN, repo: REPO, fetch: new FakeGitHub().fetch });
    await expect(openActivationPr({ client, proof: { ...proof, ready: false }, ruleName: "r", baseBranch: "main" })).rejects.toThrow("is not proved ready");
    await expect(openActivationPr({ client, proof: { ...proof, files: [{ path: "src/a.ts", content: "" }] }, ruleName: "r", baseBranch: "main" })).rejects.toThrow("not src/a.ts");
  });

  it("is morning only", async () => {
    const config = parseConfig(`
allowedPaths: ["src/**"]
maxPrsPerNight: 1
maxLinesPerPr: 200
budget: { maxRunUsdPerNight: 8, maxRunUsdPerRule: 2 }
toolFirewall: { default: deny, allow: [sonar.read], morningOnly: [github.activationPr.create] }
pauseLabel: pawl-pause
`);
    const gh = new FakeGitHub();
    const client = new GitHubClient({ token: TOKEN, repo: REPO, fetch: gh.fetch });
    const night = new ToolFirewall(config.toolFirewall, { now: () => new Date("2026-12-19T20:30:00.000Z") });
    await expect(openActivationPr({ client, proof, ruleName: "r", baseBranch: "main", firewall: night })).rejects.toBeInstanceOf(ToolDeniedError);
    expect(gh.pulls).toHaveLength(0);
    const morning = new ToolFirewall(config.toolFirewall, { now: () => DAY });
    expect((await openActivationPr({ client, proof, ruleName: "r", baseBranch: "main", firewall: morning })).status).toBe("created");
  });

  it("explains the switch and how to undo it, with no semicolons", () => {
    const body = activationBody({ ...proof, tests: null, eslintRule: null }, ESLINT_RULE);
    expect(body).toContain("Revert this PR to switch the rule off again.");
    expect(body).toContain("Playwright: not run");
    expect(body.replace(/`[^`]*`/g, "")).not.toMatch(/;/);
  });
});

describe("GitHub reads for activation", () => {
  it("lists merged PRs and open keys, and reads a file on main", async () => {
    const gh = new FakeGitHub();
    gh.closedPulls.push({ number: 5, html_url: "u", node_id: "n", body: "Pawl-Key: a:b", merged_at: "2026-12-20T01:00:00Z", merge_commit_sha: "abc" }, { number: 6, html_url: "u", node_id: "n", body: "", merged_at: null, merge_commit_sha: null });
    gh.pulls.push({ number: 7, html_url: "u", node_id: "n", draft: true, body: "Pawl-Key: r:activate", head: "h", labels: [] }, { number: 8, html_url: "u", node_id: "n", draft: true, body: "none", head: "h", labels: [] });
    gh.files.set("eslint.config.mjs", CONFIG);
    const client = new GitHubClient({ token: TOKEN, repo: REPO, fetch: gh.fetch });
    expect(await client.mergedPulls()).toEqual([{ number: 5, body: "Pawl-Key: a:b", mergeSha: "abc", mergedAt: "2026-12-20T01:00:00Z" }]);
    expect(await client.openKeys()).toEqual(["r:activate"]);
    expect(await client.readFile("eslint.config.mjs")).toBe(CONFIG);
    expect(await client.readFile("missing.txt")).toBeNull();
    gh.failNext = { status: 500, message: "boom" };
    await expect(client.readFile("eslint.config.mjs")).rejects.toThrow(/500/);
  });
});

describe("SonarQube profile writes", () => {
  it("finds or creates the profile and switches rules on and off", async () => {
    const seen: string[] = [];
    let created = false;
    const fetchFn: typeof fetch = (input, init) => {
      const url = urlOf(input);
      seen.push(`${init?.method ?? "GET"} ${url.pathname}?${url.searchParams.toString()}`);
      if (url.pathname === "/api/qualityprofiles/search") return Promise.resolve(Response.json({ profiles: created ? [{ key: "p1", name: "Pawl enforced" }] : [] }));
      if (url.pathname === "/api/qualityprofiles/create") {
        created = true;
        return Promise.resolve(Response.json({ profile: { key: "p1" } }));
      }
      if (url.pathname === "/api/rules/search") return Promise.resolve(Response.json({ total: 1, rules: [{ key: RULE }] }));
      return Promise.resolve(new Response(null, { status: 204 }));
    };
    const sonar = new WebApiSource({ name: "local", baseUrl: "https://sonar.local", token: "local-token", fetch: fetchFn });
    expect(await sonar.ensureProfile("Pawl enforced", "ts")).toBe("p1");
    expect(await sonar.ensureProfile("Pawl enforced", "ts")).toBe("p1");
    await sonar.setRuleActive("p1", RULE, true);
    await sonar.setRuleActive("p1", RULE, false);
    expect(await sonar.activeRules("p1")).toEqual([RULE]);
    expect(seen.filter((s) => s.startsWith("POST"))).toEqual([
      "POST /api/qualityprofiles/create?name=Pawl+enforced&language=ts",
      `POST /api/qualityprofiles/activate_rule?key=p1&rule=${encodeURIComponent(RULE)}`,
      `POST /api/qualityprofiles/deactivate_rule?key=p1&rule=${encodeURIComponent(RULE)}`,
    ]);
  });
});

const GIT = "/usr/bin/git";

describe("the real ports on a throwaway worktree", () => {
  function git(dir: string, ...args: string[]): string {
    return execFileSync(GIT, args, { cwd: dir, encoding: "utf8" });
  }

  it("checks out main without touching the clone, reverts a fix and restores", async () => {
    const root = await mkdtemp(join(tmpdir(), "pawl-activation-real-"));
    const origin = join(root, "origin");
    execFileSync(GIT, ["init", "--quiet", "-b", "main", origin]);
    git(origin, "config", "user.email", "t@t");
    git(origin, "config", "user.name", "t");
    await writeFile(join(origin, "a.ts"), "const x = 1;\n");
    git(origin, "add", ".");
    git(origin, "commit", "--quiet", "-m", "base");
    await writeFile(join(origin, "a.ts"), "const x = 2;\n");
    git(origin, "commit", "--quiet", "-am", "fix");
    const fix = git(origin, "rev-parse", "HEAD").trim();
    const clone = join(root, "clone");
    execFileSync(GIT, ["clone", "--quiet", origin, clone]);

    const checkout = await checkoutMain({ repo: clone, workDir: join(root, "work") }, DAY);
    expect(checkout.baseSha).toBe(fix);
    const ports = defaultActivationPorts({ repo: clone, workDir: join(root, "work"), env: process.env, sonar: { source: {} as never, hostUrl: "", token: "", project: "" }, tests: { specFiles: () => Promise.resolve(["e2e/a.spec.ts", "e2e/b.spec.ts"]), runSpecs: (_d, specs, retries) => Promise.resolve(new Map(specs.map((s) => [s, retries === 0 ? ("passed" as const) : ("flaky" as const)]))) }, pluginVersion: PLUGIN_VERSION });
    expect(await ports.revert(checkout.dir, fix)).toBe(true);
    expect(await readFile(join(checkout.dir, "a.ts"), "utf8")).toBe("const x = 1;\n");
    await ports.restore(checkout.dir);
    expect(await readFile(join(checkout.dir, "a.ts"), "utf8")).toBe("const x = 2;\n");
    expect(await ports.revert(checkout.dir, "0000000")).toBe(false);
    await ports.restore(checkout.dir);
    expect(await ports.fullSuite(checkout.dir)).toEqual(new Map([["e2e/a.spec.ts", "flaky"], ["e2e/b.spec.ts", "flaky"]]));
    // A rerun runs only the spec files the failing test ids come from, each test tried once.
    expect(await ports.rerun(checkout.dir, ["b.spec.ts › links › opens", "b.spec.ts › copies", "gone.spec.ts › x"])).toEqual(new Map([["e2e/b.spec.ts", "passed"]]));
    await checkout.cleanup();
    expect(git(clone, "worktree", "list").trim().split("\n")).toHaveLength(1);
  });
});
