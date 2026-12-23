import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config.ts";
import { CAPTION_LIMIT, captionOf, findReportUrl, makeVoiceNote, run, sendVoiceNote, voiceFromEnv, type Run } from "../src/voice.ts";
import { ToolFirewall } from "../src/workflow.ts";
import { urlOf } from "./fixtures.ts";

const BOT = "123456:bot-token-value";
const SETTINGS = { botToken: BOT, chatId: "42" };

const firewall = (at: string): ToolFirewall =>
  new ToolFirewall(
    parseConfig(`
allowedPaths: ["src/**"]
maxPrsPerNight: 1
maxLinesPerPr: 200
budget: { maxRunUsdPerNight: 8, maxRunUsdPerRule: 2 }
toolFirewall: { default: deny, allow: [sonar.read], morningOnly: [notify.phone] }
pauseLabel: pawl-pause
`).toolFirewall,
    { now: () => new Date(at) },
  );

/** A fake Piper and ffmpeg: each call is recorded, and ffmpeg writes its last argument, the output file. */
function fakeTools(fail?: string): { run: Run; calls: { file: string; args: readonly string[]; input: string | undefined }[] } {
  const calls: { file: string; args: readonly string[]; input: string | undefined }[] = [];
  const fake: Run = async (file, args, input) => {
    calls.push({ file, args, input });
    if (file === fail) throw new Error(`${file} failed`);
    if (file === "ffmpeg") await writeFile(args.at(-1) ?? "", "OggS voice");
  };
  return { run: fake, calls };
}

/** The work folder a run used, from the WAV path it gave Piper. */
function workDir(calls: readonly { args: readonly string[] }[]): string {
  const wav = calls[0]?.args[calls[0].args.indexOf("--output-file") + 1] ?? "";
  return dirname(wav);
}

describe("voiceFromEnv", () => {
  it("is off until a voice model is set, and finds the programs on the path by default", () => {
    expect(voiceFromEnv({})).toBeNull();
    expect(voiceFromEnv({ PIPER_VOICE: " " })).toBeNull();
    expect(voiceFromEnv({ PIPER_VOICE: " /v/joe.onnx " })).toEqual({ piper: "piper", model: "/v/joe.onnx", ffmpeg: "ffmpeg" });
    expect(voiceFromEnv({ PIPER_VOICE: "a.onnx", PIPER_BIN: "/venv/bin/piper", FFMPEG_BIN: "/usr/bin/ffmpeg" })).toEqual({ piper: "/venv/bin/piper", model: "a.onnx", ffmpeg: "/usr/bin/ffmpeg" });
  });
});

describe("makeVoiceNote", () => {
  it("reads the script to Piper, encodes Opus for a voice message or MP3 for a browser, and cleans up after itself", async () => {
    const tools = fakeTools();
    const out = join(tmpdir(), `pawl-test-${String(Date.now())}.ogg`);
    const size = await makeVoiceNote("Good morning.", out, { piper: "piper", model: "joe.onnx", ffmpeg: "ffmpeg", run: tools.run });
    expect(size).toBe("OggS voice".length);
    const [piper, ffmpeg] = tools.calls;
    expect(piper?.input).toBe("Good morning.");
    expect(piper?.args.slice(0, 2)).toEqual(["--model", "joe.onnx"]);
    expect(ffmpeg?.args).toContain("libopus");
    const mp3 = fakeTools();
    await makeVoiceNote("Good morning.", out.replace(".ogg", ".mp3"), { piper: "piper", model: "joe.onnx", ffmpeg: "ffmpeg", run: mp3.run });
    expect(mp3.calls.find((c) => c.file === "ffmpeg")?.args).toContain("libmp3lame");
    expect(ffmpeg?.args.at(-1)).toBe(out);
    expect(existsSync(workDir(tools.calls))).toBe(false);
  });

  it("passes a failure on and still cleans up", async () => {
    const tools = fakeTools("piper");
    await expect(makeVoiceNote("x", join(tmpdir(), "never.ogg"), { piper: "piper", model: "m", ffmpeg: "ffmpeg", run: tools.run })).rejects.toThrow("piper failed");
    expect(workDir(tools.calls)).toMatch(/pawl-voice-/);
    expect(existsSync(workDir(tools.calls))).toBe(false);
  });
});

describe("run", () => {
  it("feeds standard input and reports the last lines of a failure", async () => {
    await expect(run(process.execPath, ["-e", "process.stdin.resume(); process.stdin.on('end', () => process.exit(0))"], "text")).resolves.toBeUndefined();
    await expect(run(process.execPath, ["-e", "console.error('no voice model'); process.exit(3)"])).rejects.toThrow(/failed: no voice model/);
  });
});

describe("captionOf", () => {
  it("keeps a short handover whole and cuts a long one at a line, keeping the report link", () => {
    expect(captionOf("a\nb")).toBe("a\nb");
    const long = ["Pawl handover", "x".repeat(600), "y".repeat(600), "Report: https://example.test/1"].join("\n");
    const caption = captionOf(long);
    expect(caption.length).toBeLessThanOrEqual(CAPTION_LIMIT);
    expect(caption).toBe(["Pawl handover", "x".repeat(600), "Report: https://example.test/1"].join("\n"));
    expect(captionOf("z".repeat(2000))).toHaveLength(CAPTION_LIMIT);
  });
});

describe("sendVoiceNote", () => {
  async function voiceFile(): Promise<string> {
    const file = join(tmpdir(), `pawl-send-${String(Date.now())}.ogg`);
    await writeFile(file, "OggS");
    return file;
  }

  it("does nothing when Telegram is off, and never sends inside the night window", async () => {
    const file = await voiceFile();
    await expect(sendVoiceNote({ settings: null, file, caption: "c", title: "T" })).resolves.toEqual({ status: "off" });
    const seen: string[] = [];
    const denied = await sendVoiceNote({
      settings: SETTINGS,
      file,
      caption: "c", title: "T",
      firewall: firewall("2026-12-20T20:00:00.000Z"),
      recordDecision: (d) => {
        seen.push(`${d.action} ${d.decision}`);
        return Promise.resolve();
      },
      fetch: () => Promise.reject(new Error("must not be called")),
    });
    expect(denied).toEqual({ status: "denied" });
    expect(seen).toEqual(["notify.phone deny"]);
  });

  it("sends one voice message with the handover as its HTML caption, retrying once on a busy server", async () => {
    const file = await voiceFile();
    const sent: { url: string; form: FormData }[] = [];
    const replies = [new Response("busy", { status: 502 }), Response.json({ ok: true, result: { message_id: 9 } })];
    const waits: number[] = [];
    const outcome = await sendVoiceNote({
      settings: SETTINGS,
      file,
      caption: "Pawl handover\nReport: link",
      title: "Handover, Night 2026-12-20: 3 fixes proved, 0 refused",
      firewall: firewall("2026-12-20T03:00:00.000Z"),
      fetch: (input, init) => {
        sent.push({ url: urlOf(input).toString(), form: init?.body as FormData });
        return Promise.resolve(replies.shift() ?? new Response("", { status: 500 }));
      },
      sleep: (ms) => {
        waits.push(ms);
        return Promise.resolve();
      },
    });
    expect(outcome).toEqual({ status: "sent", messageId: "9" });
    expect(waits).toEqual([3000]);
    expect(sent).toHaveLength(2);
    expect(sent[0]?.url).toBe(`https://api.telegram.org/bot${BOT}/sendVoice`);
    const form = sent[1]?.form;
    expect(form?.get("chat_id")).toBe("42");
    expect(form?.get("caption")).toBe("Pawl handover\nReport: link");
    expect(form?.get("parse_mode")).toBe("HTML");
    expect(form?.has("title")).toBe(false);
    expect(form?.has("reply_markup")).toBe(false);
    const voice = form?.get("voice") as File;
    expect(voice.name).toBe("pawl-handover.ogg");
    expect(voice.type).toBe("audio/ogg");
    expect(await voice.text()).toBe("OggS");
    const noId = await sendVoiceNote({ settings: SETTINGS, file, caption: "c", title: "T", fetch: () => Promise.resolve(Response.json({ ok: true })) });
    expect(noId).toEqual({ status: "sent", messageId: null });
    // An MP3 goes out as an audio file with its title.
    const mp3 = file.replace(".ogg", ".mp3");
    await writeFile(mp3, "ID3");
    const audioForms: FormData[] = [];
    const asAudio: typeof fetch = (url, init) => {
      audioForms.push(init?.body as FormData);
      expect(urlOf(url).pathname.endsWith("/sendAudio")).toBe(true);
      return Promise.resolve(Response.json({ ok: true, result: { message_id: 8 } }));
    };
    expect((await sendVoiceNote({ settings: SETTINGS, file: mp3, caption: "c", title: "Handover", fetch: asAudio })).status).toBe("sent");
    expect(audioForms[0]?.get("title")).toBe("Handover");
    expect((audioForms[0]?.get("audio") as File).type).toBe("audio/mpeg");
  });

  it("gives up at once on a refusal, and never lets the bot token out", async () => {
    const file = await voiceFile();
    let calls = 0;
    const refused = await sendVoiceNote({
      settings: SETTINGS,
      file,
      caption: "c", title: "T",
      fetch: () => {
        calls += 1;
        return Promise.resolve(Response.json({ ok: false, description: "Bad Request: chat not found" }, { status: 400 }));
      },
    });
    expect(refused).toEqual({ status: "failed", error: "Telegram answered 400: Bad Request: chat not found" });
    expect(calls).toBe(1);
    const thrown = await sendVoiceNote({ settings: SETTINGS, file, caption: "c", title: "T", fetch: () => Promise.reject(new Error(`connect failed for bot${BOT}`)), sleep: () => Promise.resolve() });
    expect(thrown).toEqual({ status: "failed", error: "connect failed for bot<redacted>" });
    const forged = await sendVoiceNote({ settings: SETTINGS, file, caption: "c", title: "T", fetch: () => Promise.resolve(Response.json({ ok: false, description: "bad\nINFO fake line" }, { status: 400 })) });
    expect(forged).toEqual({ status: "failed", error: "Telegram answered 400: bad INFO fake line" });
    const oddId = await sendVoiceNote({ settings: SETTINGS, file, caption: "c", title: "T", fetch: () => Promise.resolve(Response.json({ ok: true, result: { message_id: "9\nfake" } })) });
    expect(oddId).toEqual({ status: "sent", messageId: null });
    const garbled = await sendVoiceNote({ settings: SETTINGS, file, caption: "c", title: "T", fetch: () => Promise.resolve(new Response("not json", { status: 403 })) });
    expect(garbled).toEqual({ status: "failed", error: "Telegram answered 403: no description" });
    const real = await sendVoiceNote({ settings: SETTINGS, file: join(tmpdir(), "missing-voice.ogg"), caption: "c", title: "T" }).catch((e: unknown) => e);
    expect(real).toBeInstanceOf(Error);
  });
});

describe("findReportUrl", () => {
  const issues = [
    { title: "Pawl morning report 2026-12-23: 9 fixes verified, 1 refused", html_url: "https://github.com/owner/pawl/pull/64", pull_request: {} },
    { title: "Pawl morning report 2026-12-22: 0 fixes verified", html_url: "https://github.com/owner/pawl/issues/50" },
    { title: "Pawl morning report 2026-12-23: 9 fixes verified, 1 refused", html_url: "https://github.com/owner/pawl/issues/63" },
  ];

  it("finds the night's report issue by its title, never a PR, and sends the token when there is one", async () => {
    const seen: { url: string; auth: string | undefined }[] = [];
    const fetchFn: typeof fetch = (input, init) => {
      seen.push({ url: urlOf(input).toString(), auth: (init?.headers as Record<string, string> | undefined)?.authorization });
      return Promise.resolve(Response.json(issues));
    };
    expect(await findReportUrl("owner/pawl", "2026-12-23", { token: "t", fetch: fetchFn })).toBe("https://github.com/owner/pawl/issues/63");
    expect(seen[0]).toEqual({ url: "https://api.github.com/repos/owner/pawl/issues?state=all&per_page=50", auth: "Bearer t" });
    expect(await findReportUrl("owner/pawl", "2026-12-22", { fetch: fetchFn })).toBe("https://github.com/owner/pawl/issues/50");
    expect(seen[1]?.auth).toBeUndefined();
  });

  it("gives null when the issue is missing, GitHub refuses, or a link points elsewhere", async () => {
    const reply = (body: unknown, status = 200): typeof fetch => () => Promise.resolve(Response.json(body, { status }));
    expect(await findReportUrl("owner/pawl", "2026-12-01", { fetch: reply(issues) })).toBeNull();
    expect(await findReportUrl("owner/pawl", "2026-12-23", { fetch: reply({ message: "rate limited" }, 403) })).toBeNull();
    expect(await findReportUrl("owner/pawl", "2026-12-23", { fetch: reply([{ title: "Pawl morning report 2026-12-23: x", html_url: "https://evil.test/1" }]) })).toBeNull();
    expect(await findReportUrl("owner/pawl", "2026-12-23", { fetch: () => Promise.reject(new Error("offline")) })).toBeNull();
  });
});
