import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { JsonObject, McpCallToolResult, McpClient } from "@future-agi/omega-core";
import { describe, expect, it, vi } from "vitest";
import {
  cloudMcpSource,
  McpSource,
  NotSupportedError,
  parseEffort,
  pollAnalysis,
  runCommand,
  SCANNER_PACKAGE,
  SonarApiError,
  startAnalysis,
  WebApiSource,
  withFallback,
  type AnalysisTask,
  type SonarSource,
} from "../src/sonar/client.ts";

const TOKEN = "squ_test_token_value";

/** The error a promise rejects with. Fails the test if it resolves. */
async function rejectionOf(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    return error as Error;
  }
  throw new Error("expected the promise to reject");
}
const PROJECT = "target-project";

function rawIssue(key: string, rule: string, file: string, project = PROJECT): JsonObject {
  return {
    key,
    rule,
    project,
    component: `${project}:${file}`,
    status: "OPEN",
    message: `fix ${rule}`,
    author: "someone@example.com",
    textRange: { startLine: 7, endLine: 9 },
  };
}

function page(issues: JsonObject[], pageIndex: number, total: number): JsonObject {
  return { issues, paging: { pageIndex, pageSize: 500, total } };
}

type Route = (url: URL) => { status?: number; body: unknown };

function fakeFetch(route: Route): { fetch: typeof fetch; calls: { url: URL; auth: string | null }[] } {
  const calls: { url: URL; auth: string | null }[] = [];
  const impl = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : input);
    calls.push({ url, auth: new Headers(init?.headers).get("authorization") });
    const { status = 200, body } = route(url);
    return Promise.resolve(new Response(typeof body === "string" ? body : JSON.stringify(body), { status }));
  };
  return { fetch: impl, calls };
}

function webApi(route: Route, organization?: string): { source: WebApiSource; calls: { url: URL; auth: string | null }[] } {
  const fake = fakeFetch(route);
  const options = { name: "local", baseUrl: "http://sonar.test", token: TOKEN, fetch: fake.fetch };
  return { source: new WebApiSource(organization === undefined ? options : { ...options, organization }), calls: fake.calls };
}

describe("parseEffort", () => {
  it("reads minutes, hours and days", () => {
    expect(parseEffort("5min")).toBe(5);
    expect(parseEffort("1h30min")).toBe(90);
    expect(parseEffort("1d 2h")).toBe(600);
  });

  it("returns null for missing or unknown text", () => {
    expect(parseEffort(undefined)).toBeNull();
    expect(parseEffort("")).toBeNull();
    expect(parseEffort("soon")).toBeNull();
    expect(parseEffort("5min later")).toBeNull();
  });
});

describe("WebApiSource", () => {
  it("pages through open issues with a bearer token and maps them", async () => {
    const { source, calls } = webApi((url) => {
      const p = Number(url.searchParams.get("p"));
      const issues = p === 1
        ? Array.from({ length: 500 }, (_, i) => rawIssue(`k${i}`, "typescript:S3358", `src/a${i}.ts`))
        : [rawIssue("last", "typescript:S1854", "src/b.ts")];
      return { body: page(issues, p, 501) };
    });

    const issues = await source.searchIssues(PROJECT, { rules: ["typescript:S3358", "typescript:S1854"], branch: "main" });
    expect(issues).toHaveLength(501);
    expect(issues.at(-1)).toEqual({ key: "last", rule: "typescript:S1854", file: "src/b.ts", line: 7, message: "fix typescript:S1854", status: "OPEN" });
    expect(calls).toHaveLength(2);
    expect(calls[0]?.auth).toBe(`Bearer ${TOKEN}`);
    expect(calls[0]?.url.pathname).toBe("/api/issues/search");
    expect(Object.fromEntries(calls[0]?.url.searchParams ?? [])).toMatchObject({
      components: PROJECT,
      issueStatuses: "OPEN,CONFIRMED",
      rules: "typescript:S3358,typescript:S1854",
      branch: "main",
      p: "1",
    });
    expect(calls.every((c) => !c.url.href.includes(TOKEN))).toBe(true);
  });

  it("drops issues of other projects and never keeps author data", async () => {
    const { source } = webApi(() => ({
      body: page([rawIssue("mine", "typescript:S1", "src/a.ts"), rawIssue("theirs", "typescript:S1", "src/x.ts", "other-project")], 1, 2),
    }));
    const issues = await source.searchIssues(PROJECT);
    expect(issues.map((i) => i.key)).toEqual(["mine"]);
    expect(JSON.stringify(issues)).not.toContain("example.com");
  });

  it("stops on an empty page", async () => {
    const { source, calls } = webApi(() => ({ body: page([], 1, 900) }));
    await expect(source.searchIssues(PROJECT)).resolves.toEqual([]);
    expect(calls).toHaveLength(1);
  });

  it("keeps a component with no project prefix as the file", async () => {
    const issue: JsonObject = { key: "k", rule: "typescript:S1", component: "src/plain.ts", status: "OPEN", message: "m" };
    const { source } = webApi(() => ({ body: page([issue], 1, 1) }));
    expect((await source.searchIssues(PROJECT))[0]).toMatchObject({ file: "src/plain.ts", line: null });
  });

  it("adds the organization for SonarQube Cloud", async () => {
    const { source, calls } = webApi(() => ({ body: { rule: { key: "typescript:S1", name: "R", impacts: [] } } }), "my-org");
    await source.getRule("typescript:S1");
    expect(calls[0]?.url.searchParams.get("organization")).toBe("my-org");
  });

  it("reads rule impacts and effort, falling back to the default effort", async () => {
    const rules: Record<string, unknown> = {
      "typescript:S1": { key: "typescript:S1", name: "One", impacts: [{ softwareQuality: "RELIABILITY", severity: "HIGH" }], remFnBaseEffort: "10min" },
      "typescript:S2": { key: "typescript:S2", name: "Two", defaultRemFnBaseEffort: "1h" },
      "typescript:S3": { key: "typescript:S3", name: "Three" },
    };
    const { source } = webApi((url) => ({ body: { rule: rules[url.searchParams.get("key") ?? ""] } }));
    await expect(source.getRule("typescript:S1")).resolves.toEqual({
      key: "typescript:S1", name: "One", impacts: [{ softwareQuality: "RELIABILITY", severity: "HIGH" }], effortMinutes: 10,
    });
    expect((await source.getRule("typescript:S2")).effortMinutes).toBe(60);
    expect(await source.getRule("typescript:S3")).toMatchObject({ impacts: [], effortMinutes: null });
  });

  it("reads the quality gate and lists failed conditions", async () => {
    const { source, calls } = webApi(() => ({
      body: { projectStatus: { status: "ERROR", conditions: [{ status: "ERROR", metricKey: "new_coverage" }, { status: "OK", metricKey: "new_violations" }] } },
    }));
    await expect(source.qualityGate(PROJECT, "main")).resolves.toEqual({ status: "ERROR", failedConditions: ["new_coverage"] });
    expect(calls[0]?.url.searchParams.get("branch")).toBe("main");
    await source.qualityGate(PROJECT);
    expect(calls[1]?.url.searchParams.has("branch")).toBe(false);
  });

  it("reads measure history", async () => {
    const { source, calls } = webApi(() => ({
      body: { measures: [{ metric: "violations", history: [{ date: "2026-12-18T18:33:12+0000", value: "194" }, { date: "2026-12-19T01:00:00+0000" }] }] },
    }));
    await expect(source.measureHistory(PROJECT, ["violations"])).resolves.toEqual([
      { metric: "violations", date: "2026-12-18T18:33:12+0000", value: 194 },
      { metric: "violations", date: "2026-12-19T01:00:00+0000", value: null },
    ]);
    expect(calls[0]?.url.searchParams.get("metrics")).toBe("violations");
  });

  it("reads an analysis task", async () => {
    const { source } = webApi((url) => ({
      body: url.searchParams.get("id") === "t1"
        ? { task: { id: "t1", status: "SUCCESS", analysisId: "A1" } }
        : { task: { id: "t2", status: "FAILED", errorMessage: "boom" } },
    }));
    await expect(source.analysisTask("t1")).resolves.toEqual({ id: "t1", status: "SUCCESS", analysisId: "A1", error: null });
    await expect(source.analysisTask("t2")).resolves.toEqual({ id: "t2", status: "FAILED", analysisId: null, error: "boom" });
  });

  it("reads the server status", async () => {
    const { source, calls } = webApi(() => ({ body: { id: "x", version: "25.1", status: "STARTING" } }));
    await expect(source.status()).resolves.toBe("STARTING");
    expect(calls[0]?.url.pathname).toBe("/api/system/status");
  });

  it("reports HTTP errors without the token", async () => {
    const { source } = webApi(() => ({ status: 401, body: `token ${TOKEN} is not valid` }));
    const error = await rejectionOf(source.getRule("typescript:S1"));
    expect(error).toBeInstanceOf(SonarApiError);
    expect(error.message).toContain("HTTP 401");
    expect(error.message).not.toContain(TOKEN);
  });

  it("reports network errors without the token", async () => {
    const source = new WebApiSource({
      name: "local", baseUrl: "http://sonar.test", token: TOKEN,
      fetch: () => Promise.reject(new Error(`connect failed for ${TOKEN}`)),
    });
    const error = await rejectionOf(source.qualityGate(PROJECT));
    expect(error.message).toBe("local: quality gate failed: connect failed for [redacted]");
  });

  it("rejects a response with the wrong shape", async () => {
    const { source } = webApi(() => ({ body: { surprise: true } }));
    await expect(source.searchIssues(PROJECT)).rejects.toThrow("local: issue search failed: unexpected response");
  });
});

function fakeMcp(handler: (tool: string, args: JsonObject) => McpCallToolResult | Promise<McpCallToolResult>) {
  const calls: { tool: string; args: JsonObject }[] = [];
  const close = vi.fn(() => Promise.resolve());
  const client: McpClient & { close(): Promise<void> } = {
    listTools: () => Promise.resolve([]),
    callTool: async (tool, args) => {
      calls.push({ tool, args });
      return handler(tool, args);
    },
    close,
  };
  return { client, calls, close };
}

const asText = (value: unknown): McpCallToolResult => ({ content: [{ type: "text", text: JSON.stringify(value, null, 2) }] });

describe("McpSource", () => {
  it("pages through issues and filters rules on the client", async () => {
    const { client, calls } = fakeMcp((_tool, args) => {
      const index = Number(args["pageIndex"]);
      const issues = index === 1
        ? Array.from({ length: 500 }, (_, i) => rawIssue(`k${i}`, i % 2 === 0 ? "typescript:S1" : "typescript:S2", `src/f${i}.ts`))
        : [rawIssue("last", "typescript:S1", "src/z.ts")];
      return asText(page(issues, index, 501));
    });
    const source = new McpSource("cloud mcp", client);
    const issues = await source.searchIssues(PROJECT, { rules: ["typescript:S1"], branch: "main" });
    expect(issues).toHaveLength(251);
    expect(issues.every((i) => i.rule === "typescript:S1")).toBe(true);
    expect(calls[0]).toEqual({
      tool: "search_sonar_issues_in_projects",
      args: { projectKeys: [PROJECT], issueStatuses: ["OPEN", "CONFIRMED"], pageSize: 500, pageIndex: 1, branch: "main" },
    });
  });

  it("returns every issue when no rule filter is given", async () => {
    const { client } = fakeMcp(() => asText(page([rawIssue("a", "typescript:S1", "src/a.ts")], 1, 1)));
    await expect(new McpSource("m", client).searchIssues(PROJECT)).resolves.toHaveLength(1);
  });

  it("stops when a page comes back empty", async () => {
    const { client, calls } = fakeMcp(() => asText(page([], 1, 5000)));
    await expect(new McpSource("m", client).searchIssues(PROJECT)).resolves.toEqual([]);
    expect(calls).toHaveLength(1);
  });

  it("reads structured content when the server sends it", async () => {
    const { client } = fakeMcp(() => ({ structuredContent: { key: "typescript:S1", name: "One", impacts: [{ softwareQuality: "SECURITY", severity: "HIGH" }] } }));
    await expect(new McpSource("m", client).getRule("typescript:S1")).resolves.toEqual({
      key: "typescript:S1", name: "One", impacts: [{ softwareQuality: "SECURITY", severity: "HIGH" }], effortMinutes: null,
    });
  });

  it("reads the quality gate with and without a branch", async () => {
    const { client, calls } = fakeMcp(() => asText({ status: "OK", conditions: [] }));
    const source = new McpSource("m", client);
    await expect(source.qualityGate(PROJECT, "main")).resolves.toEqual({ status: "OK", failedConditions: [] });
    await source.qualityGate(PROJECT);
    expect(calls.map((c) => c.args)).toEqual([{ projectKey: PROJECT, branch: "main" }, { projectKey: PROJECT }]);
  });

  it("says history and analysis tasks are not offered", async () => {
    const source = new McpSource("m", fakeMcp(() => asText({})).client);
    await expect(source.measureHistory()).rejects.toThrow(NotSupportedError);
    await expect(source.analysisTask()).rejects.toThrow("analysis task is not offered");
  });

  it("turns tool errors into SonarApiError without the token", async () => {
    const { client } = fakeMcp(() => ({ isError: true, content: [{ type: "text", text: `bad token ${TOKEN}` }] }));
    const error = await rejectionOf(new McpSource("m", client, [TOKEN]).getRule("typescript:S1"));
    expect(error).toBeInstanceOf(SonarApiError);
    expect(error.message).toBe("m: show_rule failed: bad token [redacted]");
  });

  it("names a tool error even without text", async () => {
    const { client } = fakeMcp(() => ({ isError: true }));
    await expect(new McpSource("m", client).getRule("typescript:S1")).rejects.toThrow("show_rule failed: tool error");
  });

  it("redacts the token when the transport fails", async () => {
    const { client } = fakeMcp(() => { throw new Error(`401 for ${TOKEN}`); });
    await expect(new McpSource("m", client, [TOKEN]).getRule("typescript:S1")).rejects.toThrow("m: show_rule failed: 401 for [redacted]");
  });

  it("rejects empty and non JSON responses", async () => {
    await expect(new McpSource("m", fakeMcp(() => ({ content: [] })).client).getRule("x:S1")).rejects.toThrow("empty response");
    await expect(new McpSource("m", fakeMcp(() => ({ content: ["plain"] })).client).getRule("x:S1")).rejects.toThrow("empty response");
    await expect(new McpSource("m", fakeMcp(() => ({ content: [{ type: "text", text: "not json" }] })).client).getRule("x:S1")).rejects.toThrow("response was not JSON");
  });

  it("closes the MCP client", async () => {
    const fake = fakeMcp(() => asText({}));
    await new McpSource("m", fake.client).close();
    expect(fake.close).toHaveBeenCalledOnce();
  });

  it("builds a read only SonarQube Cloud source", async () => {
    const source = cloudMcpSource({ token: TOKEN, organization: "org", url: "http://127.0.0.1:9/mcp" });
    expect(source).toBeInstanceOf(McpSource);
    expect(source.name).toBe("SonarQube Cloud MCP");
    const error = await rejectionOf(source.getRule("typescript:S1"));
    expect(error).toBeInstanceOf(SonarApiError);
    expect(error.message).not.toContain(TOKEN);
    await source.close();
  });
});

function stubSource(name: string, overrides: Partial<SonarSource> = {}): SonarSource {
  const fail = (): Promise<never> => Promise.reject(new Error(`${name} down`));
  return {
    name,
    searchIssues: fail,
    getRule: fail,
    qualityGate: fail,
    measureHistory: fail,
    analysisTask: fail,
    ...overrides,
  };
}

describe("withFallback", () => {
  it("uses the primary source when it works", async () => {
    const log = vi.fn();
    const source = withFallback(stubSource("mcp", { qualityGate: () => Promise.resolve({ status: "OK", failedConditions: [] }) }), stubSource("api"), log);
    await expect(source.qualityGate(PROJECT)).resolves.toEqual({ status: "OK", failedConditions: [] });
    expect(log).not.toHaveBeenCalled();
    expect(source.name).toBe("mcp with api fallback");
  });

  it("falls back on every call, with a log line, and closes both", async () => {
    const log = vi.fn();
    const task: AnalysisTask = { id: "t", status: "SUCCESS", analysisId: null, error: null };
    const closeA = vi.fn(() => Promise.resolve());
    const fallback = stubSource("api", {
      searchIssues: () => Promise.resolve([]),
      getRule: (key) => Promise.resolve({ key, name: "r", impacts: [], effortMinutes: 1 }),
      qualityGate: () => Promise.resolve({ status: "NONE", failedConditions: [] }),
      measureHistory: () => Promise.resolve([]),
      analysisTask: () => Promise.resolve(task),
    });
    const source = withFallback({ ...stubSource("mcp"), close: closeA }, fallback, log);
    await expect(source.searchIssues(PROJECT)).resolves.toEqual([]);
    await expect(source.getRule("x:S1")).resolves.toMatchObject({ key: "x:S1" });
    await expect(source.qualityGate(PROJECT)).resolves.toMatchObject({ status: "NONE" });
    await expect(source.measureHistory(PROJECT, ["violations"])).resolves.toEqual([]);
    await expect(source.analysisTask("t")).resolves.toEqual(task);
    expect(log).toHaveBeenCalledTimes(5);
    expect(log).toHaveBeenCalledWith("mcp issue search failed, using api: mcp down");
    await source.close?.();
    expect(closeA).toHaveBeenCalledOnce();
  });

  it("works with the default quiet log", async () => {
    const source = withFallback(stubSource("mcp"), stubSource("api", { searchIssues: () => Promise.resolve([]) }));
    await expect(source.searchIssues(PROJECT)).resolves.toEqual([]);
  });
});

describe("startAnalysis", () => {
  it("runs the scanner with the token in env only and returns the task id", async () => {
    const workDir = await mkdtemp(join(tmpdir(), "pawl-scan-"));
    let seen: { command: string; args: readonly string[]; token: string | undefined } | undefined;
    const taskId = await startAnalysis({
      projectDir: "/code/app",
      projectKey: "candidates",
      hostUrl: "http://localhost:9000",
      token: TOKEN,
      workDir,
      run: async (command, args, env) => {
        seen = { command, args, token: env["SONAR_TOKEN"] };
        await writeFile(join(workDir, "report-task.txt"), "projectKey=candidates\nceTaskId=task-123\n");
        return 0;
      },
    });
    expect(taskId).toBe("task-123");
    expect(seen?.command).toBe("npx");
    expect(seen?.args).toContain(SCANNER_PACKAGE);
    expect(seen?.args).toContain(`-Dsonar.working.directory=${workDir}`);
    expect(seen?.args).toContain("-Dsonar.sources=src");
    expect(seen?.token).toBe(TOKEN);
    expect(seen?.args.join(" ")).not.toContain(TOKEN);
  });

  it("limits the analysis to the given files", async () => {
    const workDir = await mkdtemp(join(tmpdir(), "pawl-scan-"));
    let args: readonly string[] = [];
    await writeFile(join(workDir, "report-task.txt"), "ceTaskId=task-9\n");
    await startAnalysis({
      projectDir: ".",
      projectKey: "verify",
      hostUrl: "h",
      token: TOKEN,
      workDir,
      inclusions: ["src/a.ts", "src/b.tsx"],
      run: (_command, a) => {
        args = a;
        return Promise.resolve(0);
      },
    });
    expect(args).toContain("-Dsonar.inclusions=src/a.ts,src/b.tsx");
  });

  it("fails when the scanner fails", async () => {
    const workDir = await mkdtemp(join(tmpdir(), "pawl-scan-"));
    await expect(startAnalysis({ projectDir: ".", projectKey: "p", hostUrl: "h", token: TOKEN, workDir, sources: "app", run: () => Promise.resolve(2) }))
      .rejects.toThrow("scanner exited with code 2");
  });

  it("fails when the report has no task id", async () => {
    const workDir = await mkdtemp(join(tmpdir(), "pawl-scan-"));
    await writeFile(join(workDir, "report-task.txt"), "projectKey=p\n");
    await expect(startAnalysis({ projectDir: ".", projectKey: "p", hostUrl: "h", token: TOKEN, workDir, run: () => Promise.resolve(0) }))
      .rejects.toThrow("no ceTaskId");
  });

});

describe("runCommand", () => {
  it("resolves with the exit code and passes the environment", async () => {
    const script = "process.exit(process.env.PAWL_TEST_CODE === '3' ? 3 : 1)";
    await expect(runCommand(process.execPath, ["-e", script], { ...process.env, PAWL_TEST_CODE: "3" })).resolves.toBe(3);
  });

  it("rejects when the command cannot start", async () => {
    await expect(runCommand("pawl-no-such-command", [], process.env)).rejects.toThrow();
  });
});

describe("pollAnalysis", () => {
  function sequence(statuses: AnalysisTask["status"][]): SonarSource {
    let i = 0;
    return stubSource("local", {
      analysisTask: (id) => {
        const status = statuses[Math.min(i, statuses.length - 1)] ?? "PENDING";
        i += 1;
        return Promise.resolve({ id, status, analysisId: status === "SUCCESS" ? "A1" : null, error: null });
      },
    });
  }

  it("polls until the task ends", async () => {
    const sleep = vi.fn(() => Promise.resolve());
    const task = await pollAnalysis(sequence(["PENDING", "IN_PROGRESS", "SUCCESS"]), "t1", { sleep, intervalMs: 5 });
    expect(task).toMatchObject({ status: "SUCCESS", analysisId: "A1" });
    expect(sleep).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(5);
  });

  it("returns a failed task as it is", async () => {
    await expect(pollAnalysis(sequence(["FAILED"]), "t1")).resolves.toMatchObject({ status: "FAILED" });
  });

  it("gives up after the timeout", async () => {
    await expect(pollAnalysis(sequence(["PENDING"]), "t1", { timeoutMs: 0, sleep: () => Promise.resolve() }))
      .rejects.toThrow("task t1 still PENDING after timeout");
  });

  it("waits with a real timer by default", async () => {
    await expect(pollAnalysis(sequence(["PENDING", "SUCCESS"]), "t1", { intervalMs: 1 })).resolves.toMatchObject({ status: "SUCCESS" });
  });
});
