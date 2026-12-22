// The voice note: the morning handover read aloud by Piper, a local open source speech engine,
// encoded to Opus and sent to Telegram after the phone message. No cloud speech service is used.
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { OmegaOperationAuthorization } from "@future-agi/omega-core";
import { NOTIFY_TOOL, type PhoneSettings, type SendOutcome } from "./notify.ts";
import type { ToolFirewall } from "./workflow.ts";

/** Telegram cuts a caption at 1024 characters. */
export const CAPTION_LIMIT = 1024;

/** Runs a program with text on its standard input. Resolves when it exits with code 0. */
export type Run = (file: string, args: readonly string[], input?: string) => Promise<void>;

export const run: Run = (file, args, input) =>
  new Promise((resolve, reject) => {
    const child = execFile(file, [...args], { maxBuffer: 16 * 1024 * 1024 }, (error, _stdout, stderr) => {
      if (error === null) resolve();
      else reject(new Error(`${file} failed: ${(stderr || error.message).trim().split("\n").slice(-3).join(" ")}`));
    });
    child.stdin?.end(input ?? "");
  });

export interface VoiceTools {
  /** The piper program, from pip install piper-tts. */
  readonly piper: string;
  /** The voice model, an .onnx file with its .onnx.json beside it. */
  readonly model: string;
  readonly ffmpeg: string;
  readonly run?: Run;
}

/** The voice tools from the environment, or null when no voice model is set. */
export function voiceFromEnv(env: Readonly<Record<string, string | undefined>>): VoiceTools | null {
  const model = (env.PIPER_VOICE ?? "").trim();
  if (model === "") return null;
  return { piper: env.PIPER_BIN?.trim() || "piper", model, ffmpeg: env.FFMPEG_BIN?.trim() || "ffmpeg" };
}

/** Reads the script aloud into an Ogg Opus file, the format Telegram plays as a voice note. Returns its size. */
export async function makeVoiceNote(script: string, out: string, tools: VoiceTools): Promise<number> {
  const exec = tools.run ?? run;
  const dir = await mkdtemp(join(tmpdir(), "pawl-voice-"));
  try {
    const wav = join(dir, "voice.wav");
    await exec(tools.piper, ["--model", tools.model, "--output-file", wav, "--sentence-silence", "0.25"], script);
    // Mono speech at 32 kbit/s keeps half a minute near 120 KB and still sounds clear.
    await exec(tools.ffmpeg, ["-loglevel", "error", "-y", "-i", wav, "-c:a", "libopus", "-b:a", "32k", "-ac", "1", "-ar", "48000", "-application", "voip", out]);
    return (await stat(out)).size;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** The caption under the voice note: the handover text, cut at a line so it fits. */
export function captionOf(text: string): string {
  if (text.length <= CAPTION_LIMIT) return text;
  const lines = text.split("\n");
  const last = lines.at(-1) ?? "";
  const kept: string[] = [];
  for (const line of lines.slice(0, -1)) {
    if ([...kept, line, last].join("\n").length > CAPTION_LIMIT) break;
    kept.push(line);
  }
  return [...kept, last].join("\n").slice(0, CAPTION_LIMIT);
}

export interface SendVoiceInput {
  readonly settings: PhoneSettings | null;
  readonly file: string;
  readonly caption: string;
  readonly firewall?: ToolFirewall;
  readonly recordDecision?: (decision: OmegaOperationAuthorization) => Promise<unknown>;
  readonly fetch?: typeof fetch;
  readonly sleep?: (ms: number) => Promise<void>;
}

/** Text from a server on one plain line, so it cannot forge lines in a log. */
function oneLine(text: string): string {
  return text.replace(/\p{Cc}+/gu, " ").slice(0, 300);
}

type Attempt = { readonly sent: SendOutcome } | { readonly error: string; readonly retry: boolean };

/** One sendVoice request. A busy server or a lost connection is worth one more try, a refusal is not. */
async function postVoice(doFetch: typeof fetch, settings: PhoneSettings, audio: Blob, caption: string): Promise<Attempt> {
  const form = new FormData();
  form.set("chat_id", settings.chatId);
  form.set("caption", captionOf(caption));
  form.set("voice", audio, "pawl-handover.ogg");
  try {
    const response = await doFetch(`https://api.telegram.org/bot${settings.botToken}/sendVoice`, { method: "POST", body: form });
    const body = (await response.json().catch(() => ({}))) as { ok?: boolean; description?: string; result?: { message_id?: number } };
    if (response.ok && body.ok === true) {
      // Only a whole number is kept, so nothing a server sends back can write into a log line.
      const id = body.result?.message_id;
      return { sent: { status: "sent", messageId: Number.isSafeInteger(id) ? String(id) : null } };
    }
    return { error: `Telegram answered ${response.status}: ${oneLine(body.description ?? "no description")}`, retry: response.status === 429 || response.status >= 500 };
  } catch (error) {
    return { error: oneLine(error instanceof Error ? error.message : String(error)), retry: true };
  }
}

/** Sends the voice note with Telegram's sendVoice. A failure is returned, never thrown. Retries once on a busy server. */
export async function sendVoiceNote(input: SendVoiceInput): Promise<SendOutcome> {
  const { settings } = input;
  if (settings === null) return { status: "off" };
  if (input.firewall !== undefined) {
    const decision = input.firewall.check(NOTIFY_TOOL, { kind: "voice" });
    await input.recordDecision?.(decision);
    if (decision.decision !== "allow") return { status: "denied" };
  }
  const doFetch = input.fetch ?? fetch;
  const sleep = input.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const audio = new Blob([await readFile(input.file)], { type: "audio/ogg" });
  let attempt = await postVoice(doFetch, settings, audio, input.caption);
  if (!("sent" in attempt) && attempt.retry) {
    await sleep(3000);
    attempt = await postVoice(doFetch, settings, audio, input.caption);
  }
  if ("sent" in attempt) return attempt.sent;
  // The bot token travels in the request URL, so it is cut out of anything that is kept.
  return { status: "failed", error: attempt.error.split(settings.botToken).join("<redacted>") };
}
