"use client";
import { useState } from "react";
import { Copy } from "@phosphor-icons/react";

/** Copies a ready made message, such as the handover for a Slack or Discord channel. */
export function CopyText({ text, children }: { readonly text: string; readonly children: React.ReactNode }) {
  const [copied, setCopied] = useState(false);

  async function copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => { setCopied(false); }, 2000);
    } catch {
      setCopied(false);
    }
  }

  return (
    <button type="button" className="button" onClick={() => { void copy(); }}>
      <Copy size={16} weight="regular" aria-hidden="true" />
      {copied ? "Copied" : children}
      <span className="visually-hidden" aria-live="polite">{copied ? ", copied to the clipboard" : ""}</span>
    </button>
  );
}
