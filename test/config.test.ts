import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig, parseConfig } from "../src/config.ts";

const VALID = `
allowedPaths: ["src/**"]
deniedPaths: ["e2e/**"]
maxPrsPerNight: 15
maxLinesPerPr: 200
budget:
  maxRunUsdPerNight: 8
  maxRunUsdPerRule: 2
ruleDenylist: []
toolFirewall:
  default: deny
  allow: [git.commit, sonar.read]
  morningOnly: [github.activationPr.create]
pauseLabel: pawl-pause
`;

function issuesOf(text: string): readonly string[] {
  try {
    parseConfig(text);
  } catch (error) {
    if (error instanceof ConfigError) return error.issues;
    throw error;
  }
  throw new Error("expected a ConfigError");
}

describe("loadConfig", () => {
  it("loads the real safety file in the repo", async () => {
    const config = await loadConfig("pawl.config.yaml");
    expect(config.toolFirewall.default).toBe("deny");
    expect(config.toolFirewall.allow).toContain("sonar.read");
    expect(config.toolFirewall.morningOnly).toEqual(["github.activationPr.create", "sonar.profile.write", "notify.phone"]);
    expect(config.budget).toEqual({ maxRunUsdPerNight: 8, maxRunUsdPerRule: 2 });
    expect(config.pauseLabel).toBe("pawl-pause");
    expect(config.evals).toEqual({
      setOn: "2026-12-21",
      thresholds: { minScore: 0.8, maxFilesOutsideScope: 0, maxDiffLinesPerViolation: 50, maxRetries: 2, maxDeniedCalls: 1 },
    });
  });

  it("names the file in the error when it is invalid", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pawl-config-"));
    const path = join(dir, "bad.yaml");
    await writeFile(path, "allowedPaths: []\n");
    await expect(loadConfig(path)).rejects.toThrow(`Invalid config in ${path}`);
  });
});

describe("parseConfig", () => {
  it("accepts a valid file and fills defaults", () => {
    const config = parseConfig(VALID.replace("ruleDenylist: []\n", "").replace('deniedPaths: ["e2e/**"]\n', ""));
    expect(config.ruleDenylist).toEqual([]);
    expect(config.deniedPaths).toEqual([]);
    expect(config.maxPrsPerNight).toBe(15);
  });

  it("accepts eval thresholds with the date they were set", () => {
    const config = parseConfig(`${VALID}evals:\n  setOn: "2026-12-22"\n  thresholds:\n    minTrajectoryScore: 0.8\n`);
    expect(config.evals).toEqual({ setOn: "2026-12-22", thresholds: { minTrajectoryScore: 0.8 } });
  });

  it("rejects a firewall that is not default deny", () => {
    expect(issuesOf(VALID.replace("default: deny", "default: allow"))[0]).toMatch(/^toolFirewall\.default:/);
  });

  it("rejects any SonarQube write in the night allow list", () => {
    expect(issuesOf(VALID.replace("sonar.read]", "sonar.read, sonar.profile.write]"))).toEqual([
      "toolFirewall.allow: sonar.profile.write is a SonarQube write and cannot be allowed at night",
    ]);
  });

  it("rejects a tool listed as both allowed and morning only", () => {
    expect(issuesOf(VALID.replace("allow: [git.commit,", "allow: [github.activationPr.create, git.commit,"))).toEqual([
      "toolFirewall.allow: github.activationPr.create is in both allow and morningOnly",
    ]);
  });

  it("rejects badly named tools", () => {
    expect(issuesOf(VALID.replace("git.commit", "Git Commit"))[0]).toContain("tool names look like area.action");
  });

  it("rejects a rule budget above the night budget", () => {
    expect(issuesOf(VALID.replace("maxRunUsdPerRule: 2", "maxRunUsdPerRule: 9"))).toEqual([
      "budget.maxRunUsdPerRule: maxRunUsdPerRule cannot be larger than maxRunUsdPerNight",
    ]);
  });

  it("rejects zero or negative caps and budgets", () => {
    const issues = issuesOf(VALID.replace("maxPrsPerNight: 15", "maxPrsPerNight: 0").replace("maxRunUsdPerNight: 8", "maxRunUsdPerNight: -1"));
    expect(issues.some((i) => i.startsWith("maxPrsPerNight:"))).toBe(true);
    expect(issues.some((i) => i.startsWith("budget.maxRunUsdPerNight:"))).toBe(true);
  });

  it("rejects unknown keys so typos are caught", () => {
    expect(issuesOf(`${VALID}maxPrPerNight: 3\n`)[0]).toContain("maxPrPerNight");
  });

  it("reports every missing field at once", () => {
    const issues = issuesOf("pauseLabel: pawl-pause\n");
    for (const field of ["allowedPaths", "maxPrsPerNight", "maxLinesPerPr", "budget", "toolFirewall"]) {
      expect(issues.some((i) => i.startsWith(`${field}:`))).toBe(true);
    }
  });

  it("rejects text that is not YAML", () => {
    expect(issuesOf("allowedPaths: [\n")[0]).toMatch(/^not valid YAML/);
  });

  it("rejects an empty file", () => {
    expect(issuesOf("")[0]).toMatch(/^\(root\):/);
  });
});
