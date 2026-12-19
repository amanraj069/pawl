// Sends the five line morning summary to your phone through Omega's Telegram gateway.
import { createTelegramAdapter, sendWithRetry } from "@future-agi/omega-gateway";
import type { OmegaOperationAuthorization } from "@future-agi/omega-core";
import type { ToolFirewall } from "./workflow.ts";

/** The firewall tool name. It is morning only, so the crew never sends anything inside the night window. */
export const NOTIFY_TOOL = "notify.phone";

export interface PhoneSettings {
  readonly botToken: string;
  readonly chatId: string;
}

/** The Telegram settings from .env, or null when the phone summary is off. */
export function phoneFromEnv(env: Readonly<Record<string, string | undefined>>): PhoneSettings | null {
  const botToken = (env.TELEGRAM_BOT_TOKEN ?? "").trim();
  const chatId = (env.TELEGRAM_CHAT_ID ?? "").trim();
  return botToken === "" || chatId === "" ? null : { botToken, chatId };
}

export interface SendInput {
  readonly settings: PhoneSettings | null;
  readonly text: string;
  readonly firewall?: ToolFirewall;
  readonly recordDecision?: (decision: OmegaOperationAuthorization) => Promise<unknown>;
  readonly fetch?: typeof fetch;
  readonly sleep?: (ms: number) => Promise<void>;
}

export type SendOutcome =
  | { readonly status: "off" }
  | { readonly status: "denied" }
  | { readonly status: "sent"; readonly messageId: string | null }
  | { readonly status: "failed"; readonly error: string };

/** Sends the summary as plain text. A failure is returned, never thrown, so the report still goes out. */
export async function sendPhoneSummary(input: SendInput): Promise<SendOutcome> {
  const { settings } = input;
  if (settings === null) return { status: "off" };
  if (input.firewall !== undefined) {
    const decision = input.firewall.check(NOTIFY_TOOL, { lines: input.text.split("\n").length });
    await input.recordDecision?.(decision);
    if (decision.decision !== "allow") return { status: "denied" };
  }
  const adapter = createTelegramAdapter({ botToken: settings.botToken, format: "plain", ...(input.fetch === undefined ? {} : { fetch: input.fetch }) });
  // The bot token travels in the request URL, so it is cut out of anything that is kept.
  const hide = (text: string): string => text.split(settings.botToken).join("<redacted>");
  try {
    const result = await sendWithRetry(() => adapter.send(settings.chatId, input.text), input.sleep === undefined ? {} : { sleep: input.sleep });
    if (result.success) return { status: "sent", messageId: result.messageId ?? null };
    return { status: "failed", error: hide(result.error ?? "Telegram refused the message") };
  } catch (error) {
    return { status: "failed", error: hide(error instanceof Error ? error.message : String(error)) };
  }
}
