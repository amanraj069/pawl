import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config.ts";
import { NOTIFY_TOOL, phoneFromEnv, sendPhoneSummary } from "../src/notify.ts";
import { ToolFirewall } from "../src/workflow.ts";
import { urlOf } from "./fixtures.ts";

const BOT = "123456:bot-token-value";
const SETTINGS = { botToken: BOT, chatId: "42" };
const TEXT = "Pawl, night 2026-12-20: 3 fixes verified, 0 refused\nReport: https://github.com/owner/pawl/issues/2";

function telegram(reply: () => Response): { fetch: typeof fetch; sent: { url: string; body: Record<string, unknown> }[] } {
  const sent: { url: string; body: Record<string, unknown> }[] = [];
  const fetchFn: typeof fetch = (input, init) => {
    sent.push({ url: urlOf(input).toString(), body: JSON.parse(typeof init?.body === "string" ? init.body : "{}") as Record<string, unknown> });
    return Promise.resolve(reply());
  };
  return { fetch: fetchFn, sent };
}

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

describe("phoneFromEnv", () => {
  it("is off until both settings are there", () => {
    expect(phoneFromEnv({})).toBeNull();
    expect(phoneFromEnv({ TELEGRAM_BOT_TOKEN: BOT, TELEGRAM_CHAT_ID: " " })).toBeNull();
    expect(phoneFromEnv({ TELEGRAM_BOT_TOKEN: ` ${BOT} `, TELEGRAM_CHAT_ID: "42" })).toEqual(SETTINGS);
  });
});

describe("sendPhoneSummary", () => {
  it("does nothing when the summary is off", async () => {
    await expect(sendPhoneSummary({ settings: null, text: TEXT })).resolves.toEqual({ status: "off" });
  });

  it("sends the summary as plain text through the gateway", async () => {
    const t = telegram(() => Response.json({ ok: true, result: { message_id: 7 } }));
    const seen: string[] = [];
    const sent = await sendPhoneSummary({
      settings: SETTINGS,
      text: TEXT,
      fetch: t.fetch,
      firewall: firewall("2026-12-20T02:00:00.000Z"),
      recordDecision: (d) => {
        seen.push(`${d.action} ${d.decision}`);
        return Promise.resolve();
      },
    });
    expect(sent).toEqual({ status: "sent", messageId: "7" });
    expect(seen).toEqual([`${NOTIFY_TOOL} allow`]);
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0]?.url).toContain("/sendMessage");
    expect(t.sent[0]?.body).toMatchObject({ chat_id: "42", text: TEXT });
  });

  it("never sends inside the night window", async () => {
    const t = telegram(() => Response.json({ ok: true, result: { message_id: 7 } }));
    const sent = await sendPhoneSummary({ settings: SETTINGS, text: TEXT, fetch: t.fetch, firewall: firewall("2026-12-19T20:30:00.000Z") });
    expect(sent).toEqual({ status: "denied" });
    expect(t.sent).toHaveLength(0);
  });

  it("returns a refusal without the bot token in it", async () => {
    const t = telegram(() => Response.json({ ok: false, error_code: 400, description: `chat not found for bot${BOT}` }, { status: 400 }));
    const sent = await sendPhoneSummary({ settings: SETTINGS, text: TEXT, fetch: t.fetch });
    expect(sent.status).toBe("failed");
    expect(JSON.stringify(sent)).not.toContain(BOT);
  });

  it("returns a transport failure without the bot token in it", async () => {
    const broken: typeof fetch = () => Promise.reject(new Error(`connect failed to https://api.telegram.org/bot${BOT}/sendMessage`));
    const sent = await sendPhoneSummary({ settings: SETTINGS, text: TEXT, fetch: broken, sleep: () => Promise.resolve() });
    expect(sent.status).toBe("failed");
    expect(JSON.stringify(sent)).not.toContain(BOT);
  });
});
