// Read only access to SonarQube Cloud and the local server. MCP first where it is
// offered, with a Web API fallback that returns the same types.
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { McpHttpClient, type JsonObject, type McpClient } from "@future-agi/omega-core";
import { z } from "zod";

export const CLOUD_MCP_URL = "https://api.sonarcloud.io/mcp";
export const SCANNER_PACKAGE = "@sonar/scan@5.1.0";
const OPEN_STATUSES = ["OPEN", "CONFIRMED"] as const;
const PAGE_SIZE = 500;

// Types shared by every source

export const SOFTWARE_QUALITIES = ["SECURITY", "RELIABILITY", "MAINTAINABILITY"] as const;
export const IMPACT_SEVERITIES = ["INFO", "LOW", "MEDIUM", "HIGH", "BLOCKER"] as const;

const impactSchema = z.object({
  softwareQuality: z.enum(SOFTWARE_QUALITIES),
  severity: z.enum(IMPACT_SEVERITIES),
});
export type Impact = z.infer<typeof impactSchema>;

export interface SonarIssue {
  readonly key: string;
  readonly rule: string;
  readonly file: string;
  readonly line: number | null;
  readonly message: string;
  readonly status: string;
}

export interface SonarRule {
  readonly key: string;
  readonly name: string;
  readonly impacts: readonly Impact[];
  /** Estimated minutes to fix one violation, when the source knows it. */
  readonly effortMinutes: number | null;
}

export interface GateStatus {
  readonly status: "OK" | "WARN" | "ERROR" | "NONE";
  readonly failedConditions: readonly string[];
}

export interface AnalysisTask {
  readonly id: string;
  readonly status: "PENDING" | "IN_PROGRESS" | "SUCCESS" | "FAILED" | "CANCELED";
  readonly analysisId: string | null;
  readonly error: string | null;
}

export interface MeasurePoint {
  readonly metric: string;
  readonly date: string;
  readonly value: number | null;
}

export interface IssueQuery {
  readonly rules?: readonly string[];
  readonly branch?: string;
}

export interface SonarSource {
  readonly name: string;
  searchIssues(project: string, query?: IssueQuery): Promise<SonarIssue[]>;
  getRule(key: string): Promise<SonarRule>;
  qualityGate(project: string, branch?: string): Promise<GateStatus>;
  measureHistory(project: string, metrics: readonly string[]): Promise<MeasurePoint[]>;
  analysisTask(taskId: string): Promise<AnalysisTask>;
  /** The server's status, UP once it can answer. Sources without one are taken as up. */
  status?(): Promise<string>;
  close?(): Promise<void>;
}

export class SonarApiError extends Error {
  /** The HTTP status when SonarQube answered with an error, otherwise null. */
  readonly status: number | null;

  constructor(source: string, what: string, detail: string, status: number | null = null) {
    super(`${source}: ${what} failed: ${detail}`);
    this.name = "SonarApiError";
    this.status = status;
  }
}

export class NotSupportedError extends Error {
  constructor(source: string, what: string) {
    super(`${source}: ${what} is not offered by this source`);
    this.name = "NotSupportedError";
  }
}

// Response schemas. z.object drops unknown fields, so author names and emails never leave this file.

const issueSchema = z.object({
  key: z.string(),
  rule: z.string(),
  project: z.string().optional(),
  component: z.string(),
  status: z.string(),
  message: z.string().default(""),
  textRange: z.object({ startLine: z.number() }).optional(),
});
const issuePageSchema = z.object({
  issues: z.array(issueSchema),
  paging: z.object({ pageIndex: z.number(), pageSize: z.number(), total: z.number() }),
});
const ruleFields = {
  key: z.string(),
  name: z.string(),
  impacts: z.array(impactSchema).default([]),
  remFnBaseEffort: z.string().optional(),
  defaultRemFnBaseEffort: z.string().optional(),
};
const ruleSchema = z.object(ruleFields);
const gateConditionSchema = z.object({ status: z.string(), metricKey: z.string() });
const gateSchema = z.object({
  status: z.enum(["OK", "WARN", "ERROR", "NONE"]),
  conditions: z.array(gateConditionSchema).default([]),
});
const ceTaskSchema = z.object({
  task: z.object({
    id: z.string(),
    status: z.enum(["PENDING", "IN_PROGRESS", "SUCCESS", "FAILED", "CANCELED"]),
    analysisId: z.string().optional(),
    errorMessage: z.string().optional(),
  }),
});
const historySchema = z.object({
  measures: z.array(z.object({
    metric: z.string(),
    history: z.array(z.object({ date: z.string(), value: z.string().optional() })),
  })),
});

const EFFORT_UNITS: Readonly<Record<string, number>> = { d: 480, h: 60, min: 1 };

/** Parses "5min", "1h30min" or "1d" (8 hours) into minutes. */
export function parseEffort(text: string | undefined): number | null {
  const compact = text?.replaceAll(" ", "") ?? "";
  if (compact === "") return null;
  let minutes = 0;
  let consumed = 0;
  for (const [token, amount = "", unit = ""] of compact.matchAll(/(\d{1,6})(min|h|d)/g)) {
    minutes += Number(amount) * (EFFORT_UNITS[unit] ?? 0);
    consumed += token.length;
  }
  return consumed === compact.length ? minutes : null;
}

function toIssue(raw: z.infer<typeof issueSchema>): SonarIssue {
  const colon = raw.component.indexOf(":");
  return {
    key: raw.key,
    rule: raw.rule,
    file: colon === -1 ? raw.component : raw.component.slice(colon + 1),
    line: raw.textRange?.startLine ?? null,
    message: raw.message,
    status: raw.status,
  };
}

function toRule(raw: z.infer<typeof ruleSchema>): SonarRule {
  return {
    key: raw.key,
    name: raw.name,
    impacts: raw.impacts,
    effortMinutes: parseEffort(raw.remFnBaseEffort ?? raw.defaultRemFnBaseEffort),
  };
}

function toGate(raw: z.infer<typeof gateSchema>): GateStatus {
  return { status: raw.status, failedConditions: raw.conditions.filter((c) => c.status === "ERROR").map((c) => c.metricKey) };
}

function redact(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const secret of secrets) if (secret !== "") out = out.split(secret).join("[redacted]");
  return out;
}

function parseWith<T>(schema: z.ZodType<T>, data: unknown, source: string, what: string): T {
  const result = schema.safeParse(data);
  if (!result.success) throw new SonarApiError(source, what, `unexpected response: ${result.error.issues[0]?.message ?? "invalid"}`);
  return result.data;
}

// Web API source

const profilesSchema = z.looseObject({ profiles: z.array(z.looseObject({ key: z.string(), name: z.string() })) });
const createdProfileSchema = z.looseObject({ profile: z.looseObject({ key: z.string() }) });
const statusSchema = z.looseObject({ status: z.string() });
const qualityProfilesSchema = z.looseObject({
  profiles: z.array(
    z.looseObject({ key: z.string(), name: z.string(), isDefault: z.boolean().optional(), isBuiltIn: z.boolean().optional(), parentName: z.string().optional() }),
  ),
});
const projectSearchSchema = z.looseObject({ components: z.array(z.looseObject({ key: z.string() })) });

export interface QualityProfile {
  readonly key: string;
  readonly name: string;
  readonly isDefault: boolean;
  readonly isBuiltIn: boolean;
  readonly parentName: string | null;
}
const ruleKeysSchema = z.looseObject({ total: z.number(), rules: z.array(z.looseObject({ key: z.string() })) });

export interface WebApiOptions {
  readonly name: string;
  readonly baseUrl: string;
  readonly token: string;
  /** SonarQube Cloud organization. Leave out for a self hosted server. */
  readonly organization?: string;
  readonly fetch?: typeof fetch;
}

export class WebApiSource implements SonarSource {
  readonly name: string;
  private readonly options: WebApiOptions;
  private readonly fetchImpl: typeof fetch;

  constructor(options: WebApiOptions) {
    this.name = options.name;
    this.options = options;
    this.fetchImpl = options.fetch ?? fetch;
  }

  private get(path: string, params: Record<string, string>, what: string): Promise<unknown> {
    return this.call("GET", path, params, what);
  }

  private async call(method: "GET" | "POST", path: string, params: Record<string, string>, what: string): Promise<unknown> {
    const url = new URL(path, this.options.baseUrl);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    if (this.options.organization !== undefined) url.searchParams.set("organization", this.options.organization);
    let response: Response;
    try {
      response = await this.fetchImpl(url, { method, headers: { Authorization: `Bearer ${this.options.token}` } });
    } catch (error) {
      throw new SonarApiError(this.name, what, redact((error as Error).message, [this.options.token]));
    }
    const text = await response.text();
    if (!response.ok) {
      throw new SonarApiError(this.name, what, `HTTP ${response.status} ${redact(text, [this.options.token]).slice(0, 200)}`, response.status);
    }
    return text === "" ? null : (JSON.parse(text) as unknown);
  }

  /** The key of a quality profile by name, creating it when it does not exist. A SonarQube write: callers check the firewall first. */
  async ensureProfile(name: string, language: string): Promise<string> {
    const found = parseWith(profilesSchema, await this.get("/api/qualityprofiles/search", { language, qualityProfile: name }, "profile search"), this.name, "profile search");
    const existing = found.profiles.find((p) => p.name === name);
    if (existing !== undefined) return existing.key;
    const created = parseWith(createdProfileSchema, await this.call("POST", "/api/qualityprofiles/create", { name, language }, "profile create"), this.name, "profile create");
    return created.profile.key;
  }

  /** Every quality profile for a language. */
  async qualityProfiles(language: string): Promise<QualityProfile[]> {
    const data = parseWith(qualityProfilesSchema, await this.get("/api/qualityprofiles/search", { language }, "profile list"), this.name, "profile list");
    return data.profiles.map((p) => ({ key: p.key, name: p.name, isDefault: p.isDefault ?? false, isBuiltIn: p.isBuiltIn ?? false, parentName: p.parentName ?? null }));
  }

  /** Makes a profile inherit every rule its parent has. A SonarQube write. */
  async setProfileParent(language: string, profile: string, parent: string): Promise<void> {
    await this.call("POST", "/api/qualityprofiles/change_parent", { language, qualityProfile: profile, parentQualityProfile: parent }, "profile parent");
  }

  /** Whether a project exists on the server. */
  async projectExists(key: string): Promise<boolean> {
    const data = parseWith(projectSearchSchema, await this.get("/api/projects/search", { projects: key }, "project search"), this.name, "project search");
    return data.components.some((c) => c.key === key);
  }

  /** Creates a project. A SonarQube write. */
  async createProject(key: string, name: string): Promise<void> {
    await this.call("POST", "/api/projects/create", { project: key, name }, "project create");
  }

  /** Makes a project use a quality profile for one language. A SonarQube write. */
  async bindProfile(language: string, profile: string, project: string): Promise<void> {
    await this.call("POST", "/api/qualityprofiles/add_project", { language, qualityProfile: profile, project }, "profile binding");
  }

  /** Turns one rule on or off in a quality profile. A SonarQube write: callers check the firewall first. */
  async setRuleActive(profileKey: string, rule: string, active: boolean): Promise<void> {
    const path = active ? "/api/qualityprofiles/activate_rule" : "/api/qualityprofiles/deactivate_rule";
    await this.call("POST", path, { key: profileKey, rule }, active ? "rule activation" : "rule deactivation");
  }

  /** The rule keys active in a quality profile. */
  async activeRules(profileKey: string): Promise<string[]> {
    const rules: string[] = [];
    for (let page = 1; ; page += 1) {
      const params = { qprofile: profileKey, activation: "true", ps: String(PAGE_SIZE), p: String(page), f: "name" };
      const data = parseWith(ruleKeysSchema, await this.get("/api/rules/search", params, "profile rules"), this.name, "profile rules");
      rules.push(...data.rules.map((r) => r.key));
      if (page * PAGE_SIZE >= data.total || data.rules.length === 0) return rules;
    }
  }

  async searchIssues(project: string, query: IssueQuery = {}): Promise<SonarIssue[]> {
    const issues: SonarIssue[] = [];
    for (let page = 1; ; page += 1) {
      const params: Record<string, string> = {
        components: project,
        issueStatuses: OPEN_STATUSES.join(","),
        ps: String(PAGE_SIZE),
        p: String(page),
      };
      if (query.rules !== undefined) params["rules"] = query.rules.join(",");
      if (query.branch !== undefined) params["branch"] = query.branch;
      const data = parseWith(issuePageSchema, await this.get("/api/issues/search", params, "issue search"), this.name, "issue search");
      // SonarQube Cloud can return issues of other projects for "components", so keep only this one.
      issues.push(...data.issues.filter((i) => i.project === undefined || i.project === project).map(toIssue));
      if (data.issues.length === 0 || page * PAGE_SIZE >= data.paging.total) return issues;
    }
  }

  async getRule(key: string): Promise<SonarRule> {
    const data = parseWith(z.object({ rule: ruleSchema }), await this.get("/api/rules/show", { key }, "rule details"), this.name, "rule details");
    return toRule(data.rule);
  }

  async qualityGate(project: string, branch?: string): Promise<GateStatus> {
    const params: Record<string, string> = { projectKey: project };
    if (branch !== undefined) params["branch"] = branch;
    const data = parseWith(z.object({ projectStatus: gateSchema }), await this.get("/api/qualitygates/project_status", params, "quality gate"), this.name, "quality gate");
    return toGate(data.projectStatus);
  }

  async measureHistory(project: string, metrics: readonly string[]): Promise<MeasurePoint[]> {
    const raw = await this.get("/api/measures/search_history", { component: project, metrics: metrics.join(","), ps: "1000" }, "measure history");
    const data = parseWith(historySchema, raw, this.name, "measure history");
    return data.measures.flatMap((m) => m.history.map((h) => ({ metric: m.metric, date: h.date, value: h.value === undefined ? null : Number(h.value) })));
  }

  async status(): Promise<string> {
    return parseWith(statusSchema, await this.get("/api/system/status", {}, "status"), this.name, "status").status;
  }

  async analysisTask(taskId: string): Promise<AnalysisTask> {
    const data = parseWith(ceTaskSchema, await this.get("/api/ce/task", { id: taskId }, "analysis task"), this.name, "analysis task");
    return { id: data.task.id, status: data.task.status, analysisId: data.task.analysisId ?? null, error: data.task.errorMessage ?? null };
  }
}

// MCP source, through Omega's MCP client

export class McpSource implements SonarSource {
  readonly name: string;
  private readonly client: McpClient & { close?(): Promise<void> };
  private readonly secrets: readonly string[];

  constructor(name: string, client: McpClient & { close?(): Promise<void> }, secrets: readonly string[] = []) {
    this.name = name;
    this.client = client;
    this.secrets = secrets;
  }

  private async call(tool: string, args: JsonObject): Promise<unknown> {
    let result;
    try {
      result = await this.client.callTool(tool, args);
    } catch (error) {
      throw new SonarApiError(this.name, tool, redact((error as Error).message, this.secrets));
    }
    const first = result.content?.[0];
    const text = typeof first === "object" && first !== null && !Array.isArray(first) && typeof first["text"] === "string" ? first["text"] : undefined;
    if (result.isError === true) throw new SonarApiError(this.name, tool, redact(text ?? "tool error", this.secrets).slice(0, 200));
    if (result.structuredContent !== undefined) return result.structuredContent;
    if (text === undefined) throw new SonarApiError(this.name, tool, "empty response");
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new SonarApiError(this.name, tool, "response was not JSON");
    }
  }

  async searchIssues(project: string, query: IssueQuery = {}): Promise<SonarIssue[]> {
    // The MCP tool has no rule filter, so filter here.
    const wanted = query.rules === undefined ? undefined : new Set(query.rules);
    const issues: SonarIssue[] = [];
    for (let page = 1; ; page += 1) {
      const args: JsonObject = { projectKeys: [project], issueStatuses: [...OPEN_STATUSES], pageSize: PAGE_SIZE, pageIndex: page };
      if (query.branch !== undefined) args["branch"] = query.branch;
      const data = parseWith(issuePageSchema, await this.call("search_sonar_issues_in_projects", args), this.name, "issue search");
      issues.push(...data.issues.map(toIssue).filter((i) => wanted === undefined || wanted.has(i.rule)));
      if (data.issues.length === 0 || page * PAGE_SIZE >= data.paging.total) return issues;
    }
  }

  async getRule(key: string): Promise<SonarRule> {
    return toRule(parseWith(ruleSchema, await this.call("show_rule", { key }), this.name, "rule details"));
  }

  async qualityGate(project: string, branch?: string): Promise<GateStatus> {
    const args: JsonObject = { projectKey: project };
    if (branch !== undefined) args["branch"] = branch;
    return toGate(parseWith(gateSchema, await this.call("get_project_quality_gate_status", args), this.name, "quality gate"));
  }

  measureHistory(): Promise<MeasurePoint[]> {
    return Promise.reject(new NotSupportedError(this.name, "measure history"));
  }

  analysisTask(): Promise<AnalysisTask> {
    return Promise.reject(new NotSupportedError(this.name, "analysis task"));
  }

  async close(): Promise<void> {
    await this.client.close?.();
  }
}

/** The hosted SonarQube Cloud MCP server, always in read only mode. */
export function cloudMcpSource(options: { token: string; organization: string; url?: string }): McpSource {
  const client = new McpHttpClient({
    url: options.url ?? CLOUD_MCP_URL,
    authToken: options.token,
    redact: [options.token],
    headers: { SONARQUBE_ORG: options.organization, SONARQUBE_READ_ONLY: "true" },
  });
  return new McpSource("SonarQube Cloud MCP", client, [options.token]);
}

// Fallback

export type FallbackLog = (message: string) => void;

/** Tries the primary source and falls back to the second on any error, with a log line. */
export function withFallback(primary: SonarSource, fallback: SonarSource, log: FallbackLog = () => undefined): SonarSource {
  const attempt = async <T>(what: string, run: (s: SonarSource) => Promise<T>): Promise<T> => {
    try {
      return await run(primary);
    } catch (error) {
      log(`${primary.name} ${what} failed, using ${fallback.name}: ${(error as Error).message}`);
      return run(fallback);
    }
  };
  return {
    name: `${primary.name} with ${fallback.name} fallback`,
    searchIssues: (project, query) => attempt("issue search", (s) => s.searchIssues(project, query)),
    getRule: (key) => attempt("rule details", (s) => s.getRule(key)),
    qualityGate: (project, branch) => attempt("quality gate", (s) => s.qualityGate(project, branch)),
    measureHistory: (project, metrics) => attempt("measure history", (s) => s.measureHistory(project, metrics)),
    analysisTask: (taskId) => attempt("analysis task", (s) => s.analysisTask(taskId)),
    close: async () => {
      await primary.close?.();
      await fallback.close?.();
    },
  };
}

// Starting and polling an analysis

export type CommandRunner = (command: string, args: readonly string[], env: NodeJS.ProcessEnv) => Promise<number | null>;

/** Runs a command and resolves with its exit code. */
export const runCommand: CommandRunner = (command, args, env) =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, { env, stdio: ["ignore", "ignore", "inherit"] });
    child.once("error", reject);
    child.once("exit", (code) => { resolve(code); });
  });

export interface StartAnalysisOptions {
  readonly projectDir: string;
  readonly projectKey: string;
  readonly hostUrl: string;
  readonly token: string;
  /** Scanner work folder. Keep it outside the target app so the scan writes nothing there. */
  readonly workDir: string;
  readonly sources?: string;
  /** Only these files are analysed, for a quick before and after check of one batch. */
  readonly inclusions?: readonly string[];
  readonly run?: CommandRunner;
}

/** Runs the SonarScanner and returns the compute task id to poll. The token goes by env, never argv. */
export async function startAnalysis(options: StartAnalysisOptions): Promise<string> {
  const args = [
    "--yes",
    SCANNER_PACKAGE,
    `-Dsonar.host.url=${options.hostUrl}`,
    `-Dsonar.projectKey=${options.projectKey}`,
    `-Dsonar.projectBaseDir=${options.projectDir}`,
    `-Dsonar.sources=${options.sources ?? "src"}`,
    `-Dsonar.working.directory=${options.workDir}`,
    "-Dsonar.scm.disabled=true",
    ...(options.inclusions === undefined || options.inclusions.length === 0 ? [] : [`-Dsonar.inclusions=${options.inclusions.join(",")}`]),
  ];
  const code = await (options.run ?? runCommand)("npx", args, { ...process.env, SONAR_TOKEN: options.token });
  if (code !== 0) throw new SonarApiError("scanner", "analysis start", `scanner exited with code ${code}`);
  const report = await readFile(join(options.workDir, "report-task.txt"), "utf8");
  const taskId = /^ceTaskId=(.+)$/m.exec(report)?.[1]?.trim();
  if (taskId === undefined) throw new SonarApiError("scanner", "analysis start", "no ceTaskId in report-task.txt");
  return taskId;
}

export interface PollOptions {
  readonly intervalMs?: number;
  readonly timeoutMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
}

/** Polls a compute task until it ends. Restarts can call this again with the saved task id. */
export async function pollAnalysis(source: SonarSource, taskId: string, options: PollOptions = {}): Promise<AnalysisTask> {
  const interval = options.intervalMs ?? 2000;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); }));
  const deadline = Date.now() + (options.timeoutMs ?? 600_000);
  for (;;) {
    const task = await source.analysisTask(taskId);
    if (task.status !== "PENDING" && task.status !== "IN_PROGRESS") return task;
    if (Date.now() >= deadline) throw new SonarApiError(source.name, "analysis poll", `task ${taskId} still ${task.status} after timeout`);
    await sleep(interval);
  }
}
