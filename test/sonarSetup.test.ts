import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main, oneLine } from "../scripts/setup-sonar.ts";
import { SonarApiError, WebApiSource, type QualityProfile } from "../src/sonar/client.ts";
import { CANDIDATES_PROFILE, SetupError, setupLocalSonar, type SetupServer } from "../src/sonar/setup.ts";

const TOKEN = "squ_setup_test_token";

type FakeProfile = { -readonly [K in keyof QualityProfile]: QualityProfile[K] } & { rules: Set<string> };

/** A SonarQube in memory: profiles, their rules, projects and bindings. */
class FakeSonar implements SetupServer {
  state = "UP";
  profiles: FakeProfile[] = [
    { key: "core", name: "Sonar way core", isDefault: true, isBuiltIn: true, parentName: null, rules: new Set(["typescript:S1"]) },
  ];
  projects = new Set<string>();
  bindings = new Map<string, string>();
  /** Rules this server does not ship. */
  unknown = new Set<string>();
  /** When set, every write fails with this HTTP status. */
  writeStatus: number | null = null;
  writes: string[] = [];

  private write(what: string): void {
    if (this.writeStatus !== null) throw new SonarApiError("local SonarQube", what, `HTTP ${this.writeStatus}`, this.writeStatus);
    this.writes.push(what);
  }

  status(): Promise<string> {
    return Promise.resolve(this.state);
  }

  qualityProfiles(): Promise<QualityProfile[]> {
    return Promise.resolve(this.profiles.map((p) => ({ key: p.key, name: p.name, isDefault: p.isDefault, isBuiltIn: p.isBuiltIn, parentName: p.parentName })));
  }

  ensureProfile(name: string): Promise<string> {
    this.write("profile create");
    const key = `key-${name}`;
    this.profiles.push({ key, name, isDefault: false, isBuiltIn: false, parentName: null, rules: new Set() });
    return Promise.resolve(key);
  }

  setProfileParent(_language: string, profile: string, parent: string): Promise<void> {
    this.write("profile parent");
    const child = this.profiles.find((p) => p.name === profile);
    const from = this.profiles.find((p) => p.name === parent);
    if (child === undefined || from === undefined) throw new Error("no such profile");
    child.parentName = parent;
    for (const rule of from.rules) child.rules.add(rule);
    return Promise.resolve();
  }

  activeRules(key: string): Promise<string[]> {
    return Promise.resolve([...(this.profiles.find((p) => p.key === key)?.rules ?? [])]);
  }

  setRuleActive(key: string, rule: string): Promise<void> {
    if (this.unknown.has(rule)) throw new SonarApiError("local SonarQube", "rule activation", "HTTP 400 unknown rule", 400);
    this.write("rule activation");
    this.profiles.find((p) => p.key === key)?.rules.add(rule);
    return Promise.resolve();
  }

  projectExists(key: string): Promise<boolean> {
    return Promise.resolve(this.projects.has(key));
  }

  createProject(key: string): Promise<void> {
    this.write("project create");
    this.projects.add(key);
    return Promise.resolve();
  }

  bindProfile(_language: string, profile: string, project: string): Promise<void> {
    this.write("profile binding");
    this.bindings.set(project, profile);
    return Promise.resolve();
  }
}

const PROJECTS = ["target-app-candidates", "target-app-verify"];

async function run(server: FakeSonar, candidates = ["typescript:S1", "typescript:S2", "typescript:S3"]) {
  const lines: string[] = [];
  const result = await setupLocalSonar({ server, candidates, projects: PROJECTS, out: (l) => lines.push(l) });
  return { result, lines };
}

describe("local SonarQube setup", () => {
  it("builds everything on a fresh server, inheriting the default built in profile", async () => {
    const server = new FakeSonar();
    server.unknown.add("typescript:S3");
    const { result, lines } = await run(server);

    expect(result).toEqual({
      profileCreated: true,
      parent: "Sonar way core",
      activated: ["typescript:S2"],
      missing: ["typescript:S3"],
      projectsCreated: PROJECTS,
    });
    const profile = server.profiles.find((p) => p.name === CANDIDATES_PROFILE);
    expect([...(profile?.rules ?? [])].sort((a, b) => a.localeCompare(b))).toEqual(["typescript:S1", "typescript:S2"]);
    expect(server.bindings.get("target-app-verify")).toBe(CANDIDATES_PROFILE);
    expect(lines).toContain("Created the Pawl candidates profile, inheriting every rule of Sonar way core");
    expect(lines).toContain("Candidate rules: 1 already on, 1 turned on");
    expect(lines).toContain("Not on this SonarQube, so never planned: typescript:S3");
    expect(lines).toContain("Created the project target-app-candidates");
  });

  it("changes nothing the second time but the bindings, which SonarQube keeps as they are", async () => {
    const server = new FakeSonar();
    await run(server);
    server.writes = [];
    const { result, lines } = await run(server);
    expect(result.profileCreated).toBe(false);
    expect(result.activated).toEqual([]);
    expect(result.projectsCreated).toEqual([]);
    expect(server.writes).toEqual(["profile binding", "profile binding"]);
    expect(lines[0]).toBe("The Pawl candidates profile is already there, left as it is apart from missing candidate rules");
  });

  it("never gives an existing profile a parent", async () => {
    const server = new FakeSonar();
    server.profiles.push({ key: "mine", name: CANDIDATES_PROFILE, isDefault: false, isBuiltIn: false, parentName: null, rules: new Set(["typescript:S2"]) });
    const { result } = await run(server, ["typescript:S2"]);
    expect(result.parent).toBeNull();
    expect(server.writes).not.toContain("profile parent");
  });

  it("falls back to Sonar way, and to no parent when there is none", async () => {
    const named = new FakeSonar();
    named.profiles = [{ key: "sw", name: "Sonar way", isDefault: false, isBuiltIn: true, parentName: null, rules: new Set() }];
    expect((await run(named)).result.parent).toBe("Sonar way");
    const bare = new FakeSonar();
    bare.profiles = [];
    const { result, lines } = await run(bare);
    expect(result.parent).toBeNull();
    expect(lines[0]).toBe("Created the Pawl candidates profile");
  });

  it("stops with a plain reason when SonarQube is not up or the token is not an admin", async () => {
    const down = new FakeSonar();
    down.state = "STARTING";
    await expect(run(down)).rejects.toThrow("The local SonarQube is STARTING, not UP");
    const forbidden = new FakeSonar();
    forbidden.writeStatus = 403;
    const error = await run(forbidden).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SetupError);
    expect((error as Error).message).toContain("SONAR_LOCAL_TOKEN needs the Administer System and Administer Quality Profiles permissions");
  });

  it("passes any other SonarQube error on", async () => {
    const broken = new FakeSonar();
    broken.writeStatus = 500;
    await expect(run(broken)).rejects.toThrow("HTTP 500");
  });
});

describe("setup-sonar script", () => {
  async function candidatesFile(): Promise<string> {
    const path = join(await mkdtemp(join(tmpdir(), "pawl-setup-")), "candidates.yaml");
    await writeFile(path, "rules:\n  - key: typescript:S2\n    name: Two\n");
    return path;
  }

  it("prints every message on one line, whatever SonarQube sends back", async () => {
    const server = new FakeSonar();
    server.state = "DOWN\nDone. Nothing was missing";
    const lines: string[] = [];
    const env = { SONAR_LOCAL_URL: "http://sonar.test", SONAR_LOCAL_TOKEN: TOKEN };
    expect(await main({ out: (l) => lines.push(l), env, server: () => server, candidatesPath: await candidatesFile() })).toBe(1);
    expect(lines).toEqual(["The local SonarQube is DOWN Done. Nothing was missing, not UP. Wait for it to start, then run this again"]);
    expect(oneLine("a\r\nb\u2028c")).toBe("a b c");
  });

  it("asks for the settings it needs", async () => {
    const lines: string[] = [];
    expect(await main({ out: (l) => lines.push(l), env: {} })).toBe(1);
    expect(lines[0]).toBe("Missing settings in .env: SONAR_LOCAL_URL, SONAR_LOCAL_TOKEN");
  });

  it("sets up the projects from .env, then says nothing was missing on a second run", async () => {
    const server = new FakeSonar();
    const lines: string[] = [];
    const io = {
      out: (l: string) => lines.push(l),
      env: { SONAR_LOCAL_URL: "http://sonar.test", SONAR_LOCAL_TOKEN: TOKEN, SONAR_LOCAL_PROJECT_KEY: "mine" },
      server: () => server,
      candidatesPath: await candidatesFile(),
    };
    expect(await main(io)).toBe(0);
    expect([...server.projects]).toEqual(["mine", "target-app-verify"]);
    expect(lines.at(-1)).toBe("Done. The first night or trial analyses main before it plans, so the counts fill in then");
    expect(await main(io)).toBe(0);
    expect(lines.at(-1)).toBe("Done. Nothing was missing");
  });

  it("reports a setup problem and any other failure without a stack", async () => {
    const forbidden = new FakeSonar();
    forbidden.writeStatus = 401;
    const lines: string[] = [];
    const env = { SONAR_LOCAL_URL: "http://sonar.test", SONAR_LOCAL_TOKEN: TOKEN };
    const candidatesPath = await candidatesFile();
    expect(await main({ out: (l) => lines.push(l), env, server: () => forbidden, candidatesPath })).toBe(1);
    expect(lines.at(-1)).toMatch(/^SonarQube refused to create a quality profile/);
    const broken = new FakeSonar();
    broken.writeStatus = 500;
    expect(await main({ out: (l) => lines.push(l), env, server: () => broken, candidatesPath })).toBe(1);
    expect(lines.at(-1)).toMatch(/^Setup stopped: local SonarQube: profile create failed: HTTP 500/);
  });
});

describe("setup calls on the Web API", () => {
  function recorder(body: (url: URL) => unknown, status = 200) {
    const calls: { method: string; url: URL }[] = [];
    const fetchImpl = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const url = new URL(input instanceof Request ? input.url : input);
      calls.push({ method: init?.method ?? "GET", url });
      return Promise.resolve(new Response(JSON.stringify(body(url)), { status }));
    };
    return { calls, source: new WebApiSource({ name: "local SonarQube", baseUrl: "http://sonar.test", token: TOKEN, fetch: fetchImpl }) };
  }

  it("reads profiles with safe defaults and finds projects by key", async () => {
    const { source } = recorder((url) =>
      url.pathname === "/api/projects/search"
        ? { components: [{ key: "target-app-candidates" }] }
        : { profiles: [{ key: "a", name: "Sonar way core", isDefault: true, isBuiltIn: true }, { key: "b", name: "Mine", parentName: "Sonar way core" }] },
    );
    expect(await source.qualityProfiles("ts")).toEqual([
      { key: "a", name: "Sonar way core", isDefault: true, isBuiltIn: true, parentName: null },
      { key: "b", name: "Mine", isDefault: false, isBuiltIn: false, parentName: "Sonar way core" },
    ]);
    expect(await source.projectExists("target-app-candidates")).toBe(true);
    expect(await source.projectExists("other")).toBe(false);
  });

  it("posts the parent, project and binding writes with the right parameters", async () => {
    const { calls, source } = recorder(() => ({}));
    await source.setProfileParent("ts", "Pawl candidates", "Sonar way core");
    await source.createProject("target-app-verify", "target-app-verify");
    await source.bindProfile("ts", "Pawl candidates", "target-app-verify");
    expect(calls.map((c) => `${c.method} ${c.url.pathname}?${c.url.searchParams.toString()}`)).toEqual([
      "POST /api/qualityprofiles/change_parent?language=ts&qualityProfile=Pawl+candidates&parentQualityProfile=Sonar+way+core",
      "POST /api/projects/create?project=target-app-verify&name=target-app-verify",
      "POST /api/qualityprofiles/add_project?language=ts&qualityProfile=Pawl+candidates&project=target-app-verify",
    ]);
  });

  it("keeps the HTTP status on a refused call, and the token out of the message", async () => {
    const { source } = recorder(() => ({ errors: [{ msg: `bad ${TOKEN}` }] }), 403);
    const error = await source.createProject("x", "x").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SonarApiError);
    expect((error as SonarApiError).status).toBe(403);
    expect((error as Error).message).not.toContain(TOKEN);
  });
});
