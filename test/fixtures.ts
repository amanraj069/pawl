// Shared fakes for the stage 4 tests.
import type { SolveOutcome } from "../src/solver.ts";
import type { Verification } from "../src/verifier.ts";

export const TOKEN = "github_pat_test_value_000";
export const REPO = "owner/MoonBase";

export function solveOutcome(over: Partial<SolveOutcome> = {}): SolveOutcome {
  return {
    verdict: "fixed",
    reason: null,
    rule: "typescript:S3358",
    batchId: "S3358-01",
    idempotencyKey: "typescript:S3358:abcdef012345",
    runId: "night-1",
    tirionSessionId: "sess_5f53285578a1d2a6",
    exitCode: 0,
    attempts: 1,
    model: "claude-opus-5-5",
    costUsd: 0.27,
    subscriptionCoveredUsd: 0.27,
    vortex: { phase: "unavailable", analyses: 0, introduced: null, solvedByVortex: null, remaining: null, toolCalls: {} },
    diff: { files: ["src/a.tsx", "src/b.tsx"], added: 28, removed: 15, outsideBatch: [] },
    worktree: { dir: "/wt/S3358-01", branch: "pawl/night-1/S3358-01", baseSha: "9da015b", kept: true },
    finalText: "src/a.tsx: replaced the nested ternary",
    ...over,
  };
}

export function verification(over: Partial<Verification> = {}): Verification {
  return {
    accepted: true,
    reason: null,
    checks: [
      { name: "anti-gaming", status: "passed", evidence: "no suppressions" },
      { name: "scope", status: "passed", evidence: "2 files" },
      { name: "build", status: "passed", evidence: "typecheck and lint pass" },
      { name: "tests", status: "passed", evidence: "19 of 19 pass" },
      { name: "sonarqube", status: "passed", evidence: "5 to 0" },
    ],
    treeVerified: true,
    treeRunId: "night-1:S3358-01",
    sonar: {
      before: { taskId: "task-b", analysisId: "an-b", issues: [] },
      after: { taskId: "task-a", analysisId: "an-a", issues: [] },
      delta: { ruleBefore: 5, ruleAfter: 0, newIssues: [] },
    },
    tests: { specsRun: 3, testsRun: 19, passed: 19 },
    ...over,
  };
}

export function urlOf(input: Parameters<typeof fetch>[0]): URL {
  if (typeof input === "string") return new URL(input);
  return new URL(input instanceof URL ? input.href : input.url);
}

interface Call {
  method: string;
  path: string;
  body: unknown;
}

/** A small in memory GitHub that keeps pulls, labels and refs, so reruns see earlier writes. */
export class FakeGitHub {
  readonly calls: Call[] = [];
  pulls: { number: number; html_url: string; node_id: string; draft: boolean; body: string; head: string; labels: string[] }[] = [];
  labels = new Set<string>();
  refs = new Map<string, string>();
  failNext: { status: number; message: string } | undefined;
  extraOpenPulls = 0;
  private sha = 0;

  readonly fetch: typeof fetch = (input, init) => {
    const url = urlOf(input);
    const method = init?.method ?? "GET";
    const body: unknown = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    const auth = new Headers(init?.headers).get("Authorization");
    this.calls.push({ method, path: `${url.pathname}${url.search}`, body });
    if (auth !== `Bearer ${TOKEN}`) return Promise.resolve(new Response(JSON.stringify({ message: "Bad credentials" }), { status: 401 }));
    if (this.failNext !== undefined) {
      const { status, message } = this.failNext;
      this.failNext = undefined;
      return Promise.resolve(new Response(JSON.stringify({ message: `${message} ${TOKEN}` }), { status }));
    }
    return Promise.resolve(this.handle(method, url, body as Record<string, unknown> | undefined));
  };

  private json(data: unknown, status = 200): Response {
    return new Response(data === null ? "" : JSON.stringify(data), { status });
  }

  private nextSha(): string {
    this.sha += 1;
    return `sha${this.sha}`;
  }

  private handle(method: string, url: URL, body: Record<string, unknown> | undefined): Response {
    const p = url.pathname.replace(`/repos/${REPO}`, "");
    if (url.pathname === "/graphql") return this.json({ data: { markPullRequestReadyForReview: { pullRequest: { isDraft: false } } } });
    if (p === "/pulls") return method === "GET" ? this.listPulls(url) : this.createPull(body);
    if (method === "GET" && /^\/pulls\/\d+$/.test(p)) return this.pullState(Number(p.split("/")[2]));
    if (method === "GET" && p.startsWith("/contents/")) return this.content(p.slice("/contents/".length));
    if (p.startsWith("/labels")) return this.label(method, p, body);
    if (p.startsWith("/git/")) return this.gitData(method, p, body);
    if (p === "/issues" || /^\/issues\/\d+$/.test(p)) return this.issue(method, p, url, body);
    if (method === "POST" && /^\/issues\/\d+\/labels$/.test(p)) {
      const pr = this.pulls.find((x) => x.number === Number(p.split("/")[2]));
      pr?.labels.push(...(body?.labels as string[]));
      return this.json([]);
    }
    return this.json({ message: `unexpected ${method} ${p}` }, 500);
  }

  issues: { number: number; html_url: string; title: string; body: string }[] = [];
  /** States of target PRs by number, for the decision recorder. Unknown numbers are 404. */
  pullStates = new Map<number, { state: "open" | "closed"; merged_at: string | null; closed_at: string | null }>();
  /** Files on main by path, for the contents API. */
  files = new Map<string, string>();

  private pullState(n: number): Response {
    const state = this.pullStates.get(n);
    return state === undefined ? this.json({ message: "Not Found" }, 404) : this.json({ number: n, ...state });
  }

  private content(path: string): Response {
    const text = this.files.get(path);
    return text === undefined ? this.json({ message: "Not Found" }, 404) : this.json({ path, content: Buffer.from(text, "utf8").toString("base64") });
  }

  private issue(method: string, p: string, url: URL, body: Record<string, unknown> | undefined): Response {
    if (method === "GET") {
      const page = Number(url.searchParams.get("page") ?? 1);
      return this.json(this.issues.slice((page - 1) * 100, page * 100));
    }
    if (method === "POST") {
      const number = 900 + this.issues.length + 1;
      const issue = { number, html_url: `https://github.com/${REPO}/issues/${number}`, title: String(body?.title), body: String(body?.body) };
      this.issues.push(issue);
      return this.json(issue, 201);
    }
    const found = this.issues.find((i) => i.number === Number(p.split("/")[2]));
    if (found === undefined) return this.json({ message: "Not Found" }, 404);
    found.title = String(body?.title);
    found.body = String(body?.body);
    return this.json(found);
  }

  /** Closed PRs, merged or not, for state=closed listings. */
  closedPulls: { number: number; html_url: string; node_id: string; body: string; merged_at: string | null; merge_commit_sha: string | null }[] = [];

  private listPulls(url: URL): Response {
    const page = Number(url.searchParams.get("page") ?? 1);
    if (url.searchParams.get("state") === "closed") return this.json(this.closedPulls.slice((page - 1) * 100, page * 100));
    const filler = Array.from({ length: this.extraOpenPulls }, (_, i) => ({ number: 1000 + i, html_url: `u${i}`, node_id: `n${i}`, body: "other work" }));
    return this.json([...filler, ...this.pulls].slice((page - 1) * 100, page * 100));
  }

  private createPull(body: Record<string, unknown> | undefined): Response {
    const number = this.pulls.length + 1;
    const pr = { number, html_url: `https://github.com/${REPO}/pull/${number}`, node_id: `PR_${number}`, draft: body?.draft === true, body: String(body?.body), head: String(body?.head), labels: [] };
    this.pulls.push(pr);
    return this.json(pr, 201);
  }

  private label(method: string, p: string, body: Record<string, unknown> | undefined): Response {
    if (method === "GET") return this.labels.has(decodeURIComponent(p.slice(8))) ? this.json({}) : this.json({ message: "Not Found" }, 404);
    this.labels.add(String(body?.name));
    return this.json({}, 201);
  }

  private gitData(method: string, p: string, body: Record<string, unknown> | undefined): Response {
    if (method === "GET") return this.json({ tree: { sha: "base-tree" } });
    if (method === "PATCH") {
      this.refs.set(`refs/${p.slice(10)}`, String(body?.sha));
      return this.json({});
    }
    if (p === "/git/refs") {
      const ref = String(body?.ref);
      if (this.refs.has(ref)) return this.json({ message: "Reference already exists" }, 422);
      this.refs.set(ref, String(body?.sha));
      return this.json({}, 201);
    }
    return this.json({ sha: this.nextSha() }, 201);
  }
}

