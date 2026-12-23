// Reads a night's handover aloud and, with --send, sends it to Telegram as the one morning message:
// the audio note with the written handover as its caption. Without audio, the written handover goes alone.
// Usage: node scripts/morning-voice.ts [--night 2026-12-23] [--out handover.mp3 | --out-dir dir] [--send] [--text-only]
// --out-dir writes <night>.mp3 into the folder, which is how the dashboard gets its player.
// Needs PIPER_VOICE, the path to a Piper .onnx voice. Sending needs TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID.
import { mkdir, readFile } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseConfig } from "../src/config.ts";
import { audioTitle, factsFromNight, phoneText, type HandoverFacts } from "../src/handover.ts";
import { phoneFromEnv, sendPhoneSummary, type SendOutcome } from "../src/notify.ts";
import { scrubFromEnv } from "../src/scrub.ts";
import { PLUG_TEST_FILE, buildSite } from "../src/site.ts";
import { findReportUrl, makeVoiceNote, sendVoiceNote, voiceFromEnv, type LinkButton, type Run, type VoiceTools } from "../src/voice.ts";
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

  const decided = new Set(site.decisions.filter((d) => d.night === null || d.night === night.name).map((d) => d.batch));
  // The newest handover keeps asking for a rule an earlier night proved ready, until its PR is merged.
  const waiting = night.name === site.nights[0]?.name ? site.rules.flatMap((r) => (r.activation?.ready === true && r.activation.prNumber !== null && r.state !== "enforced" ? [{ rule: r.rule, prNumber: r.activation.prNumber }] : [])) : [];
  const facts = factsFromNight(night, decided, waiting);
  const message: Message = { facts, scrub, link: night.reportUrl };
  const tools = voiceFromEnv(io.env);
  if (tools === null) {
    io.out("Set PIPER_VOICE to a Piper .onnx voice to make the voice note.");
    return argv.includes("--send") ? sendText(message, configPath, io) : 1;
  }
  const file = await audioPath(argv, night.name);
  const made = await makeAudio(script, file, io.run === undefined ? tools : { ...tools, run: io.run }, io);
  // The morning never goes quiet: without the audio, the written handover goes out on its own.
  if (!made) return argv.includes("--send") ? sendText(message, configPath, io) : 1;
  if (!argv.includes("--send")) return 0;
  return send(file, message, configPath, io);
}

/** Where the audio goes: --out, a <night>.mp3 in --out-dir, or a temporary file. */
async function audioPath(argv: readonly string[], night: string): Promise<string> {
  const out = flag(argv, "--out");
  if (out !== undefined) return out;
  const dir = flag(argv, "--out-dir");
  if (dir === undefined) return join(tmpdir(), `pawl-handover-${night}.mp3`);
  await mkdir(dir, { recursive: true });
  return join(dir, `${night}.mp3`);
}

async function makeAudio(script: string, file: string, tools: VoiceTools, io: VoiceIo): Promise<boolean> {
  try {
    const bytes = await makeVoiceNote(script, file, tools);
    io.out(`Wrote ${file}, ${String(Math.round(bytes / 1024))} KB`);
    return true;
  } catch (error) {
    io.out(`The voice note could not be made: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
}

interface Message {
  readonly facts: HandoverFacts;
  readonly scrub: (text: string) => string;
  /** The report link to fall back on when GitHub cannot say which issue it is. */
  readonly link: string;
}

async function reportLink(message: Message, io: VoiceIo): Promise<string> {
  const repo = (io.env.GITHUB_REPOSITORY ?? io.env.REPORT_REPO ?? "").trim();
  const token = io.env.GH_TOKEN ?? io.env.GITHUB_TOKEN;
  const found = repo === "" ? null : await findReportUrl(repo, nameOf(message), { ...(token === undefined ? {} : { token }), ...(io.fetch === undefined ? {} : { fetch: io.fetch }) });
  return found ?? message.link;
}

function nameOf(message: Message): string {
  return message.facts.name;
}

async function firewallOf(configPath: string, io: VoiceIo): Promise<ToolFirewall> {
  const config = parseConfig(await readFile(configPath, "utf8"), configPath);
  return new ToolFirewall(config.toolFirewall, { now: io.now });
}

const SAID: Record<"off" | "denied", string> = {
  off: "Telegram is not set up, so the handover was not sent.",
  denied: "The firewall kept the handover back, because it is still the night window.",
};

function say(outcome: SendOutcome, what: string, io: VoiceIo): number {
  if (outcome.status === "sent") io.out(`${what} sent to Telegram.`);
  else if (outcome.status === "failed") io.out(`${what} was not sent: ${outcome.error}`);
  else io.out(SAID[outcome.status]);
  return outcome.status === "failed" ? 1 : 0;
}

/** One tap to the report and, when DASHBOARD_URL is set, to the dashboard. */
function buttonsOf(link: string, env: NodeJS.ProcessEnv): LinkButton[] {
  const dashboard = (env.DASHBOARD_URL ?? "").trim();
  return [{ text: "Report", url: link }, ...(dashboard === "" ? [] : [{ text: "Dashboard", url: dashboard }])];
}

/** Sends the one morning message: the audio note with the written handover as its caption. */
async function send(file: string, message: Message, configPath: string, io: VoiceIo): Promise<number> {
  const link = await reportLink(message, io);
  const outcome = await sendVoiceNote({
    settings: phoneFromEnv(io.env),
    file,
    // The buttons carry the report link, so the caption leaves it out.
    caption: message.scrub(phoneText(message.facts, null, true)),
    title: message.scrub(audioTitle(message.facts)),
    buttons: buttonsOf(link, io.env),
    firewall: await firewallOf(configPath, io),
    ...(io.fetch === undefined ? {} : { fetch: io.fetch }),
    ...(io.sleep === undefined ? {} : { sleep: io.sleep }),
  });
  return say(outcome, "The voice note", io);
}

/** Sends the written handover alone, when there is no audio to carry it. */
async function sendText(message: Message, configPath: string, io: VoiceIo): Promise<number> {
  const link = await reportLink(message, io);
  const outcome = await sendPhoneSummary({
    settings: phoneFromEnv(io.env),
    text: message.scrub(phoneText(message.facts, link)),
    firewall: await firewallOf(configPath, io),
    ...(io.fetch === undefined ? {} : { fetch: io.fetch }),
    ...(io.sleep === undefined ? {} : { sleep: io.sleep }),
  });
  return say(outcome, "The written handover", io);
}

function isEntryPoint(): boolean {
  const entry = process.argv[1];
  return entry !== undefined && realpathSync(entry) === fileURLToPath(import.meta.url);
}

if (isEntryPoint()) {
  process.exitCode = await main(process.argv.slice(2), { out: (line) => { console.log(line); }, env: process.env, now: () => new Date() });
}
