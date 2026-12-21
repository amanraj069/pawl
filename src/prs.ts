// Pull requests on the target repo, through the GitHub API. Each one carries its idempotency key,
// and the crew looks for that key in open PRs before it opens one.
import type { Ledger } from "./ledger.ts";
import { plural } from "./planner.ts";
import type { ActivationProof } from "./activation.ts";
import type { Receipt } from "./receipts.ts";
import type { GateStatus } from "./sonar/client.ts";
import { ToolDeniedError, type ToolFirewall } from "./workflow.ts";

export const KEY_PREFIX = "Pawl-Key:";
export const PROBATION_LABEL = "probation";
const API = "https://api.github.com";

export type Trust = "probation" | "promoted";

export class GitHubError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "GitHubError";
    this.status = status;
  }
}

export interface PullRequest {
  readonly number: number;
  readonly url: string;
  readonly nodeId: string;
  readonly draft: boolean;
  readonly body: string;
}

export interface FileChange {
  readonly path: string;
  /** New content, or null to delete the file. */
  readonly content: string | null;
}

export interface GitHubOptions {
  readonly token: string;
  /** owner/name, or a github.com URL. */
  readonly repo: string;
  readonly fetch?: typeof fetch;
  readonly apiUrl?: string;
}

export function repoSlug(repo: string): string {
  return repo
    .trim()
    .replace(/^https:\/\/github\.com\//, "")
    .replace(/\.git$/, "")
    .replace(/\/$/, "");
}

interface PullJson {
  number: number;
  html_url: string;
  node_id: string;
  draft?: boolean;
  body?: string | null;
  merged_at?: string | null;
  merge_commit_sha?: string | null;
}

/** A merged PR, with the commit its merge made on the base branch. */
export interface MergedPull {
  readonly number: number;
  readonly body: string;
  readonly mergeSha: string;
  readonly mergedAt: string;
}

/** The idempotency key a Pawl PR body carries, or null. */
export function keyOf(body: string): string | null {
  for (const line of body.split("\n")) {
    const t = line.trim();
    if (t.startsWith(`${KEY_PREFIX} `)) return t.slice(KEY_PREFIX.length + 1).trim();
  }
  return null;
}

function toPull(p: PullJson): PullRequest {
  return { number: p.number, url: p.html_url, nodeId: p.node_id, draft: p.draft === true, body: p.body ?? "" };
}

export class GitHubClient {
  readonly repo: string;
  private readonly token: string;
  private readonly fetchFn: typeof fetch;
  private readonly api: string;

  constructor(options: GitHubOptions) {
    this.repo = repoSlug(options.repo);
    this.token = options.token;
    this.fetchFn = options.fetch ?? fetch;
    this.api = options.apiUrl ?? API;
  }

  async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await this.fetchFn(`${this.api}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "pawl",
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    if (!res.ok) {
      let message = text;
      try {
        message = (JSON.parse(text) as { message?: string }).message ?? text;
      } catch {
        // Not JSON, keep the text.
      }
      throw new GitHubError(res.status, `GitHub ${method} ${path} failed with ${res.status}: ${message.split(this.token).join("<redacted>").slice(0, 300)}`);
    }
    return (text === "" ? null : JSON.parse(text)) as T;
  }

  /** The open PR whose body carries this key, if any. Reads every page. */
  async findOpenPr(key: string): Promise<PullRequest | undefined> {
    const line = `${KEY_PREFIX} ${key}`;
    for (let page = 1; ; page += 1) {
      const pulls = await this.request<PullJson[]>("GET", `/repos/${this.repo}/pulls?state=open&per_page=100&page=${page}`);
      const hit = pulls.find((p) => (p.body ?? "").split("\n").some((l) => l.trim() === line));
      if (hit !== undefined) return toPull(hit);
      if (pulls.length < 100) return undefined;
    }
  }

  /** The Pawl keys of every open PR. */
  async openKeys(): Promise<string[]> {
    const keys: string[] = [];
    for (let page = 1; ; page += 1) {
      const pulls = await this.request<PullJson[]>("GET", `/repos/${this.repo}/pulls?state=open&per_page=100&page=${page}`);
      for (const p of pulls) {
        const key = keyOf(p.body ?? "");
        if (key !== null) keys.push(key);
      }
      if (pulls.length < 100) return keys;
    }
  }

  /** Every merged PR, newest first. Reads every page of closed PRs. */
  async mergedPulls(): Promise<MergedPull[]> {
    const merged: MergedPull[] = [];
    for (let page = 1; ; page += 1) {
      const pulls = await this.request<PullJson[]>("GET", `/repos/${this.repo}/pulls?state=closed&per_page=100&page=${page}`);
      for (const p of pulls) {
        if (p.merged_at == null || p.merge_commit_sha == null) continue;
        merged.push({ number: p.number, body: p.body ?? "", mergeSha: p.merge_commit_sha, mergedAt: p.merged_at });
      }
      if (pulls.length < 100) return merged;
    }
  }

  /** A text file on a branch, or null when it does not exist. */
  async readFile(path: string, ref = "main"): Promise<string | null> {
    try {
      const file = await this.request<{ content: string }>("GET", `/repos/${this.repo}/contents/${path}?ref=${ref}`);
      return Buffer.from(file.content, "base64").toString("utf8");
    } catch (error) {
      if (error instanceof GitHubError && error.status === 404) return null;
      throw error;
    }
  }

  async ensureLabel(name: string, color: string, description: string): Promise<void> {
    try {
      await this.request("GET", `/repos/${this.repo}/labels/${encodeURIComponent(name)}`);
    } catch (error) {
      if (!(error instanceof GitHubError) || error.status !== 404) throw error;
      await this.request("POST", `/repos/${this.repo}/labels`, { name, color, description });
    }
  }

  /** Makes one commit on top of baseSha with the given files and points the branch at it. */
  async commitFiles(input: { baseSha: string; branch: string; message: string; files: readonly FileChange[] }): Promise<string> {
    const base = await this.request<{ tree: { sha: string } }>("GET", `/repos/${this.repo}/git/commits/${input.baseSha}`);
    const tree = [];
    for (const file of input.files) {
      if (file.content === null) {
        tree.push({ path: file.path, mode: "100644", type: "blob", sha: null });
        continue;
      }
      const blob = await this.request<{ sha: string }>("POST", `/repos/${this.repo}/git/blobs`, {
        content: Buffer.from(file.content, "utf8").toString("base64"),
        encoding: "base64",
      });
      tree.push({ path: file.path, mode: "100644", type: "blob", sha: blob.sha });
    }
    const newTree = await this.request<{ sha: string }>("POST", `/repos/${this.repo}/git/trees`, { base_tree: base.tree.sha, tree });
    const commit = await this.request<{ sha: string }>("POST", `/repos/${this.repo}/git/commits`, {
      message: input.message,
      tree: newTree.sha,
      parents: [input.baseSha],
    });
    try {
      await this.request("POST", `/repos/${this.repo}/git/refs`, { ref: `refs/heads/${input.branch}`, sha: commit.sha });
    } catch (error) {
      // A branch left by an earlier try with no PR on it. Point it at the new commit.
      if (!(error instanceof GitHubError) || error.status !== 422) throw error;
      await this.request("PATCH", `/repos/${this.repo}/git/refs/heads/${input.branch}`, { sha: commit.sha, force: true });
    }
    return commit.sha;
  }

  async createPull(input: { title: string; head: string; base: string; body: string; draft: boolean }): Promise<PullRequest> {
    return toPull(await this.request<PullJson>("POST", `/repos/${this.repo}/pulls`, input));
  }

  async addLabels(number: number, labels: readonly string[]): Promise<void> {
    await this.request("POST", `/repos/${this.repo}/issues/${number}/labels`, { labels });
  }

  async markReady(pr: PullRequest): Promise<void> {
    await this.request("POST", "/graphql", {
      query: "mutation($id: ID!) { markPullRequestReadyForReview(input: { pullRequestId: $id }) { pullRequest { isDraft } } }",
      variables: { id: pr.nodeId },
    });
  }
}

// PR text. User facing copy: plain sentences, no semicolons and no dashes.

export function branchFor(key: string): string {
  return `pawl/${key.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "")}`;
}

export function prTitle(receipt: Receipt, ruleName: string): string {
  return `Fix ${receipt.rule} in ${plural(receipt.files.length, "file")}: ${ruleName}`;
}

export function commitMessage(receipt: Receipt, ruleName: string): string {
  const lines = [prTitle(receipt, ruleName), "", `Pawl batch ${receipt.batch}. Checked by a fresh SonarQube analysis, typecheck, lint and Playwright.`];
  if (receipt.tirionSessionId !== null) lines.push("", `Tirion-Session-Id: ${receipt.tirionSessionId}`);
  return lines.join("\n");
}

function vortexLine(receipt: Receipt): string {
  const v = receipt.vortex;
  if (v.introduced === null && v.phase === "off") return "Vortex: off, the fresh SonarQube analysis above checks the fix";
  if (v.introduced === null) return `Vortex: not measured, Vortex is ${v.phase} for this SonarQube organization`;
  return `Vortex: introduced ${v.introduced}, solved by Vortex ${v.solvedByVortex ?? 0}, left after the fresh analysis ${v.leftAfterFreshAnalysis ?? 0}`;
}

export function prBody(receipt: Receipt, ruleName: string, notes: string, trust: Trust): string {
  const checks = receipt.checks.map((c) => `${c.status === "passed" ? "✅" : "❌"} ${c.name}: ${c.evidence}`);
  const tests = receipt.tests === null ? "not run" : `${receipt.tests.passed} of ${receipt.tests.testsRun} passed in ${plural(receipt.tests.specsRun, "spec")}`;
  const cost = receipt.costUsd === null ? "unknown" : `$${receipt.costUsd.toFixed(2)}`;
  const intro =
    trust === "probation"
      ? "This rule is on probation, so this PR is a draft. Merge it only if you agree with the change. Pawl never merges its own PRs."
      : "This rule is promoted, so this PR was marked ready after SonarQube's PR analysis passed. Pawl never merges its own PRs.";
  return [
    `Pawl fixed every violation of \`${receipt.rule}\` (${ruleName}) in ${plural(receipt.files.length, "file")}.`,
    "",
    intro,
    "",
    "### Checks",
    "",
    ...checks,
    "",
    "### Proof",
    "",
    `Violations of the rule: ${receipt.violations.before ?? "unknown"} before, ${receipt.violations.after ?? "unknown"} after`,
    `Fresh analysis: ${receipt.sonarAnalysisId ?? "none"}`,
    `Playwright: ${tests}`,
    `Tirion session: ${receipt.tirionSessionId ?? "none"}, model ${receipt.model ?? "unknown"}, cost ${cost}`,
    vortexLine(receipt),
    `Omega run: ${receipt.omegaRunId}`,
    `Still pending: ${receipt.pending.length === 0 ? "nothing" : receipt.pending.join(", ")}`,
    "",
    "### Notes from Tirion",
    "",
    notes.trim() === "" ? "None." : notes.trim().split("\n").map((l) => `> ${l}`).join("\n"),
    "",
    `${KEY_PREFIX} ${receipt.idempotencyKey}`,
  ].join("\n");
}

// Opening one PR

export interface OpenPrInput {
  readonly client: GitHubClient;
  readonly receipt: Receipt;
  readonly ruleName: string;
  readonly notes: string;
  readonly files: readonly FileChange[];
  readonly baseSha: string;
  readonly baseBranch: string;
  readonly trust: Trust;
  readonly firewall?: ToolFirewall;
  readonly ledger?: Ledger;
}

export interface OpenPrResult {
  readonly status: "created" | "existing";
  readonly pr: PullRequest;
  readonly branch: string;
}

/** Opens a draft PR for one accepted batch, unless an open PR already has its key. */
export async function openBatchPr(input: OpenPrInput): Promise<OpenPrResult> {
  const { client, receipt } = input;
  if (receipt.verdict !== "accepted") throw new Error(`Batch ${receipt.batch} was refused, so it gets no PR`);
  // Every commit made with Tirion carries its session id, so a receipt without one gets no PR.
  if (receipt.tirionSessionId === null) throw new Error(`Batch ${receipt.batch} has no Tirion session id, so it gets no PR`);
  const branch = branchFor(receipt.idempotencyKey);
  const existing = await client.findOpenPr(receipt.idempotencyKey);
  if (existing !== undefined) return { status: "existing", pr: existing, branch };

  // Every PR opens as a draft. A promoted rule's PR is marked ready later, only when its gate passes.
  const tool = input.trust === "probation" ? "github.draftPr.create" : "github.pr.create";
  if (input.firewall !== undefined) {
    const decision = input.firewall.check(tool, { batch: receipt.batch, rule: receipt.rule });
    await input.ledger?.recordDecision(decision);
    if (decision.decision !== "allow") throw new ToolDeniedError(decision);
  }
  await client.commitFiles({ baseSha: input.baseSha, branch, message: commitMessage(receipt, input.ruleName), files: input.files });
  const pr = await client.createPull({
    title: prTitle(receipt, input.ruleName),
    head: branch,
    base: input.baseBranch,
    body: prBody(receipt, input.ruleName, input.notes, input.trust),
    draft: true,
  });
  if (input.trust === "probation") {
    await client.ensureLabel(PROBATION_LABEL, "fbca04", "A Pawl fix for a rule still on probation");
    await client.addLabels(pr.number, [PROBATION_LABEL]);
  }
  return { status: "created", pr, branch };
}

/** For a promoted rule: marks the PR ready only when SonarQube's PR gate is OK. */
export async function markReadyIfGatePasses(client: GitHubClient, pr: PullRequest, gate: () => Promise<GateStatus>): Promise<GateStatus> {
  const status = await gate();
  if (status.status === "OK" && pr.draft) await client.markReady(pr);
  return status;
}

// Activation PRs. User facing copy: plain sentences, no semicolons and no dashes.

/** The only files an activation PR may change. The lockfile is exempt from the line cap. */
export const ACTIVATION_FILES = ["eslint.config.mjs", "package.json", "package-lock.json"] as const;
export const ACTIVATION_LABEL = "pawl-activation";

export interface ActivationPrInput {
  readonly client: GitHubClient;
  readonly proof: ActivationProof;
  readonly ruleName: string;
  readonly baseBranch: string;
  readonly firewall?: ToolFirewall;
  readonly ledger?: Ledger;
}

export function activationTitle(proof: ActivationProof, ruleName: string): string {
  return `Switch on ${proof.rule} as an error: ${ruleName}`;
}

export function activationBody(proof: ActivationProof, ruleName: string): string {
  const checks = proof.checks.map((c) => `${c.status === "passed" ? "✅" : "❌"} ${c.name}: ${c.evidence}`);
  const files = proof.files.map((f) => `\`${f.path}\``).join(", ");
  return [
    `Every violation of \`${proof.rule}\` (${ruleName}) is gone from main. Merging this PR turns \`${proof.eslintRule ?? proof.rule}\` on as an error in the ESLint config.`,
    "",
    "The production build runs ESLint, so after this is merged any PR that brings the violation back fails CI. Revert this PR to switch the rule off again. Pawl reads the ESLint config on main every evening and follows it. Pawl never merges its own PRs.",
    "",
    "### Checks on main",
    "",
    ...checks,
    "",
    "### Proof",
    "",
    `Main at ${proof.baseSha.slice(0, 7)}, open violations of the rule: ${proof.violationsOnMain}`,
    `Fresh analysis task: ${proof.sonarTaskId}`,
    `Playwright: ${proof.tests === null ? "not run" : String(proof.tests.passed) + " of " + String(proof.tests.run) + " passed"}`,
    `Files changed: ${files}. The lockfile change only adds ${ACTIVATION_PLUGIN} and is not counted against the line cap.`,
    "",
    `${KEY_PREFIX} ${proof.idempotencyKey}`,
  ].join("\n");
}

const ACTIVATION_PLUGIN = "eslint-plugin-sonarjs";

/** Opens the activation PR for a rule proved ready, unless one with its key is already open. Morning only. */
export async function openActivationPr(input: ActivationPrInput): Promise<OpenPrResult> {
  const { client, proof } = input;
  if (!proof.ready) throw new Error(`${proof.rule} is not proved ready, so it gets no activation PR`);
  const outside = proof.files.filter((f) => !(ACTIVATION_FILES as readonly string[]).includes(f.path)).map((f) => f.path);
  if (outside.length > 0) throw new Error(`An activation PR may only change ${ACTIVATION_FILES.join(", ")}, not ${outside.join(", ")}`);
  const branch = branchFor(proof.idempotencyKey);
  const existing = await client.findOpenPr(proof.idempotencyKey);
  if (existing !== undefined) return { status: "existing", pr: existing, branch };
  if (input.firewall !== undefined) {
    const decision = input.firewall.check("github.activationPr.create", { rule: proof.rule });
    await input.ledger?.recordDecision(decision);
    if (decision.decision !== "allow") throw new ToolDeniedError(decision);
  }
  const title = activationTitle(proof, input.ruleName);
  await client.commitFiles({ baseSha: proof.baseSha, branch, message: `${title}\n\nPawl activation for ${proof.rule}, proved on main at ${proof.baseSha.slice(0, 7)}.`, files: proof.files });
  const pr = await client.createPull({ title, head: branch, base: input.baseBranch, body: activationBody(proof, input.ruleName), draft: false });
  await client.ensureLabel(ACTIVATION_LABEL, "0e8a16", "Pawl asks to switch a cleared rule on");
  await client.addLabels(pr.number, [ACTIVATION_LABEL]);
  return { status: "created", pr, branch };
}
