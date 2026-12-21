import { readFile } from "node:fs/promises";
import { parse as parseYaml } from "yaml";
import { z } from "zod";

export const DEFAULT_CONFIG_PATH = "pawl.config.yaml";

// Tool names look like "github.draftPr.create": dot separated words.
const toolName = z
  .string()
  .regex(/^[a-z][A-Za-z0-9]*(\.[a-z][A-Za-z0-9]*)+$/, "tool names look like area.action, e.g. git.commit");

const nonEmpty = z.string().trim().min(1);
const usd = z.number().positive();

const budgetSchema = z
  .strictObject({
    maxRunUsdPerNight: usd,
    maxRunUsdPerRule: usd,
  })
  .refine((b) => b.maxRunUsdPerRule <= b.maxRunUsdPerNight, {
    error: "maxRunUsdPerRule cannot be larger than maxRunUsdPerNight",
    path: ["maxRunUsdPerRule"],
  });

const firewallSchema = z
  .strictObject({
    default: z.literal("deny"),
    allow: z.array(toolName),
    morningOnly: z.array(toolName).default([]),
  })
  .superRefine((fw, ctx) => {
    for (const tool of fw.allow) {
      if (fw.morningOnly.includes(tool)) {
        ctx.addIssue({ code: "custom", message: `${tool} is in both allow and morningOnly`, path: ["allow"] });
      }
      // SonarQube writes are never allowed at night, so only sonar.read may sit in allow.
      if (tool.startsWith("sonar.") && tool !== "sonar.read") {
        ctx.addIssue({ code: "custom", message: `${tool} is a SonarQube write and cannot be allowed at night`, path: ["allow"] });
      }
    }
  });

const evalsSchema = z.strictObject({
  setOn: z.iso.date(),
  thresholds: z.record(z.string(), z.number()),
});

export const configSchema = z.strictObject({
  allowedPaths: z.array(nonEmpty).min(1),
  deniedPaths: z.array(nonEmpty).default([]),
  maxPrsPerNight: z.int().positive(),
  maxLinesPerPr: z.int().positive(),
  // spread starts the night's batches at even gaps across the work hours. asap starts each one right after the last.
  pace: z.enum(["spread", "asap"]).default("asap"),
  budget: budgetSchema,
  ruleDenylist: z.array(nonEmpty).default([]),
  toolFirewall: firewallSchema,
  pauseLabel: nonEmpty,
  evals: evalsSchema.optional(),
});

export type PawlConfig = z.infer<typeof configSchema>;

export class ConfigError extends Error {
  readonly issues: readonly string[];

  constructor(source: string, issues: readonly string[]) {
    const list = issues.map((issue) => "  " + issue).join("\n");
    super(`Invalid config in ${source}:\n${list}`);
    this.name = "ConfigError";
    this.issues = issues;
  }
}

function formatIssues(error: z.ZodError): string[] {
  return error.issues.map((issue) => {
    const where = issue.path.length > 0 ? issue.path.join(".") : "(root)";
    return `${where}: ${issue.message}`;
  });
}

/** Parses and checks safety file text. Throws ConfigError with every problem found. */
export function parseConfig(text: string, source = DEFAULT_CONFIG_PATH): PawlConfig {
  let raw: unknown;
  try {
    raw = parseYaml(text);
  } catch (error) {
    throw new ConfigError(source, [`not valid YAML: ${(error as Error).message}`]);
  }
  const result = configSchema.safeParse(raw);
  if (!result.success) {
    throw new ConfigError(source, formatIssues(result.error));
  }
  return result.data;
}

/** Reads the safety file from disk and checks it. */
export async function loadConfig(path = DEFAULT_CONFIG_PATH): Promise<PawlConfig> {
  const text = await readFile(path, "utf8");
  return parseConfig(text, path);
}
