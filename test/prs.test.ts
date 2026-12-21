import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config.ts";
import { Ledger } from "../src/ledger.ts";
import {
  branchFor,
  commitMessage,
  GitHubClient,
  GitHubError,
  KEY_PREFIX,
  markReadyIfGatePasses,
  openBatchPr,
  prBody,
  PROBATION_LABEL,
  prTitle,
  repoSlug,
  type OpenPrInput,
} from "../src/prs.ts";
import { buildReceipt, type Receipt } from "../src/receipts.ts";
import { ToolDeniedError, ToolFirewall } from "../src/workflow.ts";
import { FakeGitHub, REPO, solveOutcome, TOKEN, urlOf, verification } from "./fixtures.ts";


function receipt(over: Partial<Receipt> = {}): Receipt {
  return { ...buildReceipt({ solve: solveOutcome(), verification: verification(), omegaRunId: "night-1", now: () => new Date("2026-12-19T03:00:00.000Z") }), ...over };
}

function prInput(gh: FakeGitHub, over: Partial<OpenPrInput> = {}): OpenPrInput {
  return {
    client: new GitHubClient({ token: TOKEN, repo: REPO, fetch: gh.fetch }),
    receipt: receipt(),
    ruleName: "Ternary operators should not be nested",
    notes: "src/a.tsx: replaced the nested ternary with an if",
    files: [
      { path: "src/a.tsx", content: "export const a = 1;\n" },
      { path: "src/gone.tsx", content: null },
    ],
    baseSha: "9da015b",
    baseBranch: "main",
    trust: "probation",
    ...over,
  };
}

describe("repoSlug and branchFor", () => {
  it("reads owner/name from a URL and makes a safe branch from the key", () => {
    expect(repoSlug("https://github.com/owner/target.git")).toBe("owner/target");
    expect(repoSlug(" owner/target/ ")).toBe("owner/target");
    expect(branchFor("typescript:S3358:abcdef012345")).toBe("pawl/typescript-S3358-abcdef012345");
  });
});

describe("PR text", () => {
  it("carries the key, the checks and the proof, in plain sentences", () => {
    const body = prBody(receipt(), "Ternary operators should not be nested", "line one\nline two", "probation");
    expect(body.split("\n").at(-1)).toBe(`${KEY_PREFIX} typescript:S3358:abcdef012345`);
    expect(body).toContain("This rule is on probation, so this PR is a draft.");
    expect(body).toContain("✅ sonarqube: 5 to 0");
    expect(body).toContain("Violations of the rule: 5 before, 0 after");
    expect(body).toContain("Playwright: 19 of 19 passed in 3 specs");
    expect(body).toContain("Tirion session: sess_5f53285578a1d2a6, model claude-opus-5-5, cost $0.27");
    expect(body).toContain("Vortex: not measured, Vortex is unavailable for this SonarQube organization");
    expect(body).toContain("Still pending: prGate, vortex, trajectoryScore, observeTraceId");
    expect(body).toContain("> line one\n> line two");
    const off = prBody(receipt({ vortex: { phase: "off", introduced: null, solvedByVortex: null, leftAfterFreshAnalysis: null } }), "Ternary", "x", "probation");
    expect(off).toContain("Vortex: off, the fresh SonarQube analysis above checks the fix");
    const ours = body.split("### Notes from Tirion")[0] ?? "";
    expect(ours).not.toMatch(/;/);
    expect(ours.replace(/`[^`]*`/g, "")).not.toMatch(/ [-–—] /);
  });

  it("covers a promoted rule, measured Vortex, missing numbers and no notes", () => {
    const r = receipt({
      vortex: { phase: "ready", introduced: 2, solvedByVortex: 2, leftAfterFreshAnalysis: 0 },
      tests: null,
      costUsd: null,
      tirionSessionId: null,
      model: null,
      sonarAnalysisId: null,
      violations: { before: null, after: null },
      pending: [],
      checks: [{ name: "build", status: "failed", evidence: "x" }],
    });
    const body = prBody(r, "Rule", "  ", "promoted");
    expect(body).toContain("marked ready after SonarQube's PR analysis passed");
    expect(body).toContain("Vortex: introduced 2, solved by Vortex 2, left after the fresh analysis 0");
    expect(body).toContain("Playwright: not run");
    expect(body).toContain("Tirion session: none, model unknown, cost unknown");
    expect(body).toContain("Violations of the rule: unknown before, unknown after");
    expect(body).toContain("Still pending: nothing");
    expect(body).toContain("❌ build: x");
    expect(body).toContain("None.");
  });

  it("puts the Tirion session id in the commit trailer", () => {
    expect(prTitle(receipt(), "Ternary operators should not be nested")).toBe("Fix typescript:S3358 in 2 files: Ternary operators should not be nested");
    expect(commitMessage(receipt(), "R").split("\n").at(-1)).toBe("Tirion-Session-Id: sess_5f53285578a1d2a6");
    expect(commitMessage(receipt({ tirionSessionId: null }), "R")).not.toContain("Tirion-Session-Id");
  });
});

describe("openBatchPr", () => {
  it("opens a draft PR labelled probation, with one commit on the base", async () => {
    const gh = new FakeGitHub();
    const result = await openBatchPr(prInput(gh));
    expect(result.status).toBe("created");
    expect(result.branch).toBe("pawl/typescript-S3358-abcdef012345");
    expect(result.pr).toMatchObject({ number: 1, draft: true });
    expect(gh.pulls[0]?.labels).toEqual([PROBATION_LABEL]);
    expect(gh.labels.has(PROBATION_LABEL)).toBe(true);
    expect(gh.refs.get("refs/heads/pawl/typescript-S3358-abcdef012345")).toBe("sha3");
    const tree = gh.calls.find((c) => c.path.endsWith("/git/trees"))?.body as { base_tree: string; tree: { path: string; sha: string | null }[] };
    expect(tree.base_tree).toBe("base-tree");
    expect(tree.tree).toEqual([
      { path: "src/a.tsx", mode: "100644", type: "blob", sha: "sha1" },
      { path: "src/gone.tsx", mode: "100644", type: "blob", sha: null },
    ]);
    const commit = gh.calls.find((c) => c.path.endsWith("/git/commits") && c.method === "POST")?.body as { parents: string[]; message: string };
    expect(commit.parents).toEqual(["9da015b"]);
    expect(commit.message).toContain("Tirion-Session-Id: sess_5f53285578a1d2a6");
    expect(gh.calls.some((c) => c.path.includes("/merge"))).toBe(false);
  });

  it("never makes a duplicate when the PR step runs again", async () => {
    const gh = new FakeGitHub();
    const first = await openBatchPr(prInput(gh));
    const writes = gh.calls.filter((c) => c.method !== "GET").length;
    const again = await openBatchPr(prInput(gh));
    const third = await openBatchPr(prInput(gh));
    expect(first.status).toBe("created");
    expect([again.status, third.status]).toEqual(["existing", "existing"]);
    expect(again.pr.url).toBe(first.pr.url);
    expect(gh.pulls).toHaveLength(1);
    expect(gh.calls.filter((c) => c.method !== "GET")).toHaveLength(writes);
  });

  it("finds the key on a later page of open PRs", async () => {
    const gh = new FakeGitHub();
    await openBatchPr(prInput(gh));
    gh.extraOpenPulls = 150;
    expect((await openBatchPr(prInput(gh))).status).toBe("existing");
    expect(gh.calls.some((c) => c.path.includes("page=2"))).toBe(true);
  });

  it("does not match a key that only shares a prefix", async () => {
    const gh = new FakeGitHub();
    await openBatchPr(prInput(gh, { receipt: receipt({ idempotencyKey: "typescript:S3358:abcdef0123456789" }) }));
    expect((await openBatchPr(prInput(gh))).status).toBe("created");
  });

  it("reuses a branch left by an earlier try that made no PR", async () => {
    const gh = new FakeGitHub();
    gh.refs.set("refs/heads/pawl/typescript-S3358-abcdef012345", "old");
    await openBatchPr(prInput(gh));
    expect(gh.calls.some((c) => c.method === "PATCH")).toBe(true);
    expect(gh.refs.get("refs/heads/pawl/typescript-S3358-abcdef012345")).toBe("sha3");
  });

  it("opens a promoted rule's PR as a draft without the probation label", async () => {
    const gh = new FakeGitHub();
    const result = await openBatchPr(prInput(gh, { trust: "promoted" }));
    expect(result.pr.draft).toBe(true);
    expect(gh.pulls[0]?.labels).toEqual([]);
  });

  it("refuses a refused batch, and stops when the firewall denies the PR", async () => {
    const gh = new FakeGitHub();
    await expect(openBatchPr(prInput(gh, { receipt: receipt({ verdict: "refused" }) }))).rejects.toThrow("was refused, so it gets no PR");
    await expect(openBatchPr(prInput(gh, { receipt: receipt({ tirionSessionId: null }) }))).rejects.toThrow("has no Tirion session id, so it gets no PR");
    const dir = await mkdtemp(join(tmpdir(), "pawl-prs-"));
    const ledger = new Ledger(join(dir, "ledger.json"));
    const config = parseConfig(`
allowedPaths: ["src/**"]
maxPrsPerNight: 1
maxLinesPerPr: 200
budget: { maxRunUsdPerNight: 8, maxRunUsdPerRule: 2 }
toolFirewall: { default: deny, allow: [sonar.read] }
pauseLabel: pawl-pause
`);
    await expect(openBatchPr(prInput(gh, { firewall: new ToolFirewall(config.toolFirewall), ledger }))).rejects.toBeInstanceOf(ToolDeniedError);
    expect((await ledger.entries()).map((e) => `${e.authorization.action} ${e.authorization.decision}`)).toEqual(["github.draftPr.create deny"]);
    expect(gh.pulls).toHaveLength(0);
  });

  it("allows the PR through the firewall when the safety file lists it", async () => {
    const gh = new FakeGitHub();
    const config = parseConfig(`
allowedPaths: ["src/**"]
maxPrsPerNight: 1
maxLinesPerPr: 200
budget: { maxRunUsdPerNight: 8, maxRunUsdPerRule: 2 }
toolFirewall: { default: deny, allow: [github.draftPr.create, github.pr.create] }
pauseLabel: pawl-pause
`);
    expect((await openBatchPr(prInput(gh, { firewall: new ToolFirewall(config.toolFirewall) }))).status).toBe("created");
  });
});

describe("GitHubClient errors", () => {
  it("names the failed call and never shows the token", async () => {
    const gh = new FakeGitHub();
    gh.failNext = { status: 403, message: "Resource not accessible by personal access token" };
    const client = new GitHubClient({ token: TOKEN, repo: REPO, fetch: gh.fetch });
    const error = await client.findOpenPr("k").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GitHubError);
    expect((error as GitHubError).status).toBe(403);
    expect((error as Error).message).toContain(`GitHub GET /repos/${REPO}/pulls`);
    expect((error as Error).message).toContain("<redacted>");
    expect((error as Error).message).not.toContain(TOKEN);
  });

  it("keeps a plain text error and passes on errors it does not handle", async () => {
    const plain: typeof fetch = () => Promise.resolve(new Response("bad gateway", { status: 502 }));
    await expect(new GitHubClient({ token: TOKEN, repo: REPO, fetch: plain }).ensureLabel("x", "fff", "d")).rejects.toThrow("failed with 502: bad gateway");
    const gh = new FakeGitHub();
    const client = new GitHubClient({ token: TOKEN, repo: REPO, fetch: gh.fetch });
    gh.failNext = { status: 500, message: "boom" };
    await expect(client.commitFiles({ baseSha: "b", branch: "x", message: "m", files: [] })).rejects.toThrow("failed with 500");
  });

  it("passes on a ref error that is not an existing branch", async () => {
    const gh = new FakeGitHub();
    const client = new GitHubClient({ token: TOKEN, repo: REPO, fetch: gh.fetch });
    const wrapped: typeof fetch = (input, init) => {
      const path = urlOf(input).pathname;
      if (path.endsWith("/git/refs")) return Promise.resolve(new Response(JSON.stringify({ message: "forbidden" }), { status: 403 }));
      return gh.fetch(input, init);
    };
    await expect(new GitHubClient({ token: TOKEN, repo: REPO, fetch: wrapped }).commitFiles({ baseSha: "b", branch: "x", message: "m", files: [] })).rejects.toThrow("403");
    expect(client.repo).toBe(REPO);
  });
});

describe("markReadyIfGatePasses", () => {
  it("marks a draft ready only when the PR gate is OK", async () => {
    const gh = new FakeGitHub();
    const client = new GitHubClient({ token: TOKEN, repo: REPO, fetch: gh.fetch });
    const pr = { number: 1, url: "u", nodeId: "PR_1", draft: true, body: "" };
    expect((await markReadyIfGatePasses(client, pr, () => Promise.resolve({ status: "ERROR", failedConditions: ["new_coverage"] }))).status).toBe("ERROR");
    expect(gh.calls.some((c) => c.path === "/graphql")).toBe(false);
    expect((await markReadyIfGatePasses(client, pr, () => Promise.resolve({ status: "OK", failedConditions: [] }))).status).toBe("OK");
    const call = gh.calls.find((c) => c.path === "/graphql");
    expect((call?.body as { variables: { id: string } }).variables.id).toBe("PR_1");
  });
});
