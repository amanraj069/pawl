// The voice note: the morning handover read aloud by Piper, a local open source speech engine, encoded
// to MP3 and sent to Telegram as one audio message with the written handover as its caption.
// No cloud speech service is used.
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

/** Reads the script aloud into an MP3 file, which Telegram plays inline and browsers play everywhere. Returns its size. */
export async function makeVoiceNote(script: string, out: string, tools: VoiceTools): Promise<number> {
  const exec = tools.run ?? run;
  const dir = await mkdtemp(join(tmpdir(), "pawl-voice-"));
  try {
    const wav = join(dir, "voice.wav");
    await exec(tools.piper, ["--model", tools.model, "--output-file", wav, "--sentence-silence", "0.25"], script);
    // An .ogg file is Opus, which Telegram plays as a voice message. Anything else is MP3, which every browser plays.
    const codec = isVoiceFile(out) ? ["-c:a", "libopus", "-b:a", "32k", "-ac", "1", "-ar", "48000", "-application", "voip"] : ["-c:a", "libmp3lame", "-b:a", "48k", "-ac", "1", "-ar", "22050"];
    await exec(tools.ffmpeg, ["-loglevel", "error", "-y", "-i", wav, ...codec, out]);
    return (await stat(out)).size;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** An Ogg Opus file goes out as a voice message, with a waveform and playback speed. */
function isVoiceFile(file: string): boolean {
  return file.toLowerCase().endsWith(".ogg");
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

export interface LinkButton {
  readonly text: string;
  readonly url: string;
}

export interface SendVoiceInput {
  readonly settings: PhoneSettings | null;
  readonly file: string;
  /** The written handover in Telegram HTML. */
  readonly caption: string;
  /** The track title. Telegram sizes the message to it, so a full line gives the caption room. */
  readonly title: string;
  /** Links shown as buttons under the message, such as the report and the dashboard. */
  readonly buttons?: readonly LinkButton[];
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
async function postVoice(doFetch: typeof fetch, settings: PhoneSettings, audio: Blob, input: SendVoiceInput): Promise<Attempt> {
  const form = new FormData();
  form.set("chat_id", settings.chatId);
  form.set("caption", captionOf(input.caption));
  form.set("parse_mode", "HTML");
  const buttons = (input.buttons ?? []).filter((b) => b.url.startsWith("https://"));
  if (buttons.length > 0) form.set("reply_markup", JSON.stringify({ inline_keyboard: [buttons.map((b) => ({ text: b.text, url: b.url }))] }));
  // Ogg Opus is a voice message. An MP3 is an audio file with a title, which Telegram Desktop draws wider.
  const voice = isVoiceFile(input.file);
  if (voice) form.set("voice", audio, "pawl-handover.ogg");
  else {
    form.set("title", input.title);
    form.set("performer", "Pawl");
    form.set("audio", audio, "pawl-handover.mp3");
  }
  try {
    const response = await doFetch(`https://api.telegram.org/bot${settings.botToken}/${voice ? "sendVoice" : "sendAudio"}`, { method: "POST", body: form });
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

/** Sends the voice note with Telegram's sendVoice, or sendAudio for an MP3. A failure is returned, never thrown. Retries once on a busy server. */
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
  const audio = new Blob([await readFile(input.file)], { type: isVoiceFile(input.file) ? "audio/ogg" : "audio/mpeg" });
  let attempt = await postVoice(doFetch, settings, audio, input);
  if (!("sent" in attempt) && attempt.retry) {
    await sleep(3000);
    attempt = await postVoice(doFetch, settings, audio, input);
  }
  if ("sent" in attempt) return attempt.sent;
  // The bot token travels in the request URL, so it is cut out of anything that is kept.
  return { status: "failed", error: attempt.error.split(settings.botToken).join("<redacted>") };
}

/**
 * The exact link of a night's report issue, found by its title, such as
 * "Pawl morning report 2026-12-23: 9 fixes verified, 1 refused". Null when GitHub cannot be asked.
 */
export async function findReportUrl(repo: string, night: string, options: { readonly token?: string; readonly fetch?: typeof fetch } = {}): Promise<string | null> {
  const doFetch = options.fetch ?? fetch;
  const headers: Record<string, string> = { accept: "application/vnd.github+json", "user-agent": "pawl" };
  if (options.token !== undefined && options.token !== "") headers.authorization = `Bearer ${options.token}`;
  try {
    const response = await doFetch(`https://api.github.com/repos/${repo}/issues?state=all&per_page=50`, { headers });
    if (!response.ok) return null;
    const issues = (await response.json()) as { title?: string; html_url?: string; pull_request?: unknown }[];
    const issue = issues.find((i) => i.pull_request === undefined && i.title?.startsWith(`Pawl morning report ${night}:`) === true);
    const url = issue?.html_url;
    return url !== undefined && url.startsWith(`https://github.com/${repo}/issues/`) ? url : null;
  } catch {
    return null;
  }
}
