// The morning handover: what got done, the one thing that needs you, what went wrong and how the shift went.
// Every line is written by src/handover.ts from the receipts and the log, the same words as the phone message.
import { existsSync } from "node:fs";
import { join } from "node:path";
import Link from "next/link";
import { CopyText } from "@/components/CopyText";
import { GitHubButton } from "@/components/GitHubButton";
import { Glyph, type GlyphKind } from "@/components/Glyph";
import { Logo } from "@/components/Logo";
import { clock, num, ZONE_LABEL } from "@/lib/format";
import { nightLabel, type NightView } from "@/lib/site";

function Line({ glyph, label, tone, children }: { readonly glyph: GlyphKind; readonly label: string; readonly tone?: "needs"; readonly children: React.ReactNode }) {
  return (
    <div className={tone === "needs" ? "handover-line handover-needs" : "handover-line"}>
      <dt>
        <Glyph kind={glyph} />
        {label}
      </dt>
      <dd>{children}</dd>
    </div>
  );
}

/** Up to `shown` problems, biggest first, then a link to the rest. */
function WentWrong({ night, shown, more }: { readonly night: NightView; readonly shown: number; readonly more: string }) {
  const { problems } = night.handover;
  if (problems.length === 0) return <>Nothing. Every batch passed or was turned down with a reason.</>;
  const rest = problems.length - shown;
  return (
    <>
      <ul className="handover-problems">
        {problems.slice(0, shown).map((p) => (
          <li key={p.text}>{p.text}</li>
        ))}
      </ul>
      {rest > 0 ? <Link href={more}>{`And ${String(rest)} more`}</Link> : null}
    </>
  );
}

/** The voice note the deploy made for this night, if there is one. Built at build time, so the check is a file. */
function voiceOf(name: string): string | null {
  const file = join(process.cwd(), "public", "voice", `${name}.mp3`);
  return existsSync(file) ? `${process.env.PAGES_BASE_PATH ?? ""}/voice/${name}.mp3` : null;
}

function Voice({ src, transcript }: { readonly src: string; readonly transcript: string }) {
  return (
    <div className="handover-voice">
      <span className="label">Hear the handover</span>
      {/* The transcript below stands in for captions. */}
      <audio controls preload="none" src={src} aria-label="The handover read aloud" />
      <details>
        <summary>Transcript</summary>
        <p>{transcript}</p>
      </details>
      <span className="label quiet">Read aloud on the runner by Piper with the Joe voice, CC0</span>
    </div>
  );
}

/** How the handover looked on the phone, when a screenshot of it is kept in public/handover. */
function phoneShotOf(name: string): string | null {
  const file = join(process.cwd(), "public", "handover", `${name}-telegram.png`);
  return existsSync(file) ? `${process.env.PAGES_BASE_PATH ?? ""}/handover/${name}-telegram.png` : null;
}

/** The handover as the phone showed it. A screenshot of the real message, never a mock up. */
export function PhoneShot({ night }: { readonly night: NightView }) {
  const src = phoneShotOf(night.name);
  if (src === null) return null;
  return (
    <figure className="phone-shot">
      {/* A static export has no image optimiser, so this is a plain img. */}
      <img src={src} width={398} height={413} loading="lazy" alt={`The Telegram message of ${nightLabel(night)}: a voice note, the written handover and Report and Dashboard buttons`} />
      <figcaption className="quiet">On the phone. One Telegram message carries the voice note, the written handover and two buttons. This copy was sent again at 12:08 after a layout fix. The card counts only the fixes still waiting today, so its review time is shorter.</figcaption>
    </figure>
  );
}

export function Handover({ night, compact = false, more }: { readonly night: NightView; readonly compact?: boolean; readonly more?: string }) {
  const h = night.handover;
  const morning = more ?? (compact ? "/morning/" : "#refusals");
  const voice = voiceOf(night.name);
  return (
    <section className="handover" aria-labelledby="handover-title">
      <div className="handover-head">
        <span className="handover-brand">
          <Logo />
          <span id="handover-title">Morning handover</span>
        </span>
        <span className="handover-when num">{`${nightLabel(night)}, closed ${clock(night.closedAt)} ${ZONE_LABEL}`}</span>
      </div>
      <div className="handover-body">
        <p className="handover-greeting">{h.greeting}</p>
        <dl className="handover-lines">
          <Line glyph={night.numbers.accepted > 0 ? "accepted" : "pending"} label="Done">{h.done}</Line>
          <Line glyph="probation" label="Needs you" tone="needs">{h.needsYou}</Line>
          <Line glyph={h.problems.length > 0 ? "refused" : "accepted"} label="Went wrong">
            <WentWrong night={night} shown={compact ? 2 : 4} more={morning} />
          </Line>
          {h.ladder.length === 0 ? null : (
            <Line glyph={h.ladder.some((m) => m.to === "demoted") ? "demoted" : "promoted"} label="Ladder">
              {h.ladder.map((m) => `${m.rule} ${m.to}`).join(", ")}
            </Line>
          )}
          <Line glyph="enforced" label="Shift">
            {h.shift}.{" "}
            <Link href="/log/">{night.chain.ok ? `Log chain verified, ${num(night.chain.entries)} entries` : "Log chain broken, see the log"}</Link>
          </Line>
        </dl>
      </div>
      {voice === null ? null : <Voice src={voice} transcript={h.voice} />}
      <div className="handover-foot">
        <GitHubButton href={night.reportUrl} primary>Open the morning report</GitHubButton>
        <CopyText text={h.phone}>Copy for Slack or Discord</CopyText>
        {compact ? <Link className="button" href="/morning/">See every fix</Link> : null}
      </div>
    </section>
  );
}
