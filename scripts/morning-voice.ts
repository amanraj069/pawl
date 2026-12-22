// Reads a night's handover aloud and, with --send, sends it to Telegram as a voice note.
// Usage: node scripts/morning-voice.ts [--night 2026-12-23] [--out handover.ogg | --out-dir dir] [--send] [--text-only]
// --out-dir writes <night>.ogg into the folder, which is how the dashboard gets its player.
// Needs PIPER_VOICE, the path to a Piper .onnx voice. Sending needs TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID.
import { mkdir, readFile } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseConfig } from "../src/config.ts";
import { phoneFromEnv } from "../src/notify.ts";
import { scrubFromEnv } from "../src/scrub.ts";
import { PLUG_TEST_FILE, buildSite } from "../src/site.ts";
import { makeVoiceNote, sendVoiceNote, voiceFromEnv, type Run } from "../src/voice.ts";
import { ToolFirewall } from "../src/workflow.ts";

export interface VoiceIo {
  readonly out: (line: string) => void;
  readonly env: NodeJS.ProcessEnv;
  readonly now: () => Date;
  readonly run?: Run;
  readonly fetch?: typeof fetch;
  readonly sleep?: (ms: number) => Promise<void>;
}

function flag(argv: readonly string[], name: string): string | undefined {
  const at = argv.indexOf(name);
  return at === -1 ? undefined : argv[at + 1];
}

export async function main(argv: readonly string[], io: VoiceIo): Promise<number> {
  const root = flag(argv, "--root") ?? ".";
  const configPath = flag(argv, "--config") ?? join(root, "pawl.config.yaml");
  const site = await buildSite({
    runsDir: flag(argv, "--runs") ?? join(root, "runs"),
    ladderPath: flag(argv, "--ladder") ?? join(root, "ladder.json"),
    configPath,
    plugTestPath: join(root, PLUG_TEST_FILE),
    repo: (io.env.GITHUB_REPOSITORY ?? io.env.REPORT_REPO ?? "owner/pawl").trim(),
    now: io.now(),
  });
  const name = flag(argv, "--night");
  const night = name === undefined ? site.nights[0] : site.nights.find((n) => n.name === name);
  if (night === undefined) {
    io.out(name === undefined ? "No night has a morning report yet, so there is nothing to read." : `Night ${name} has no morning report in runs/.`);
    return 1;
  }
  // The handover is built from files the crew already scrubbed. This is a second guard before it leaves.
  const scrub = scrubFromEnv(io.env);
  const script = scrub(night.handover.voice);
  io.out(`Handover of ${night.name}: ${script}`);
  if (argv.includes("--text-only")) return 0;

  const tools = voiceFromEnv(io.env);
  if (tools === null) {
    io.out("Set PIPER_VOICE to a Piper .onnx voice to make the voice note.");
    return 1;
  }
  const dir = flag(argv, "--out-dir");
  if (dir !== undefined) await mkdir(dir, { recursive: true });
  const file = flag(argv, "--out") ?? join(dir ?? tmpdir(), dir === undefined ? `pawl-handover-${night.name}.ogg` : `${night.name}.ogg`);
  const bytes = await makeVoiceNote(script, file, io.run === undefined ? tools : { ...tools, run: io.run });
  io.out(`Wrote ${file}, ${String(Math.round(bytes / 1024))} KB`);
  if (!argv.includes("--send")) return 0;

  return send(file, scrub(night.handover.phone), configPath, io);
}

const SAID: Record<"off" | "denied", string> = {
  off: "Telegram is not set up, so the voice note was not sent.",
  denied: "The firewall kept the voice note back, because it is still the night window.",
};

/** Sends the voice note under the same morning only firewall rule as the phone message. */
async function send(file: string, caption: string, configPath: string, io: VoiceIo): Promise<number> {
  const config = parseConfig(await readFile(configPath, "utf8"), configPath);
  const outcome = await sendVoiceNote({
    settings: phoneFromEnv(io.env),
    file,
    caption,
    firewall: new ToolFirewall(config.toolFirewall, { now: io.now }),
    ...(io.fetch === undefined ? {} : { fetch: io.fetch }),
    ...(io.sleep === undefined ? {} : { sleep: io.sleep }),
  });
  if (outcome.status === "sent") io.out("Voice note sent to Telegram.");
  else if (outcome.status === "failed") io.out(`The voice note was not sent: ${outcome.error}`);
  else io.out(SAID[outcome.status]);
  return outcome.status === "failed" ? 1 : 0;
}

function isEntryPoint(): boolean {
  const entry = process.argv[1];
  return entry !== undefined && realpathSync(entry) === fileURLToPath(import.meta.url);
}

if (isEntryPoint()) {
  process.exitCode = await main(process.argv.slice(2), { out: (line) => { console.log(line); }, env: process.env, now: () => new Date() });
}
