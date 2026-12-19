import type { NightView } from "@/lib/site";
import { clock, ZONE_LABEL } from "@/lib/format";

const W = 1000;
const H = 72;
const TRACK_Y = 22;
const TRACK_H = 28;
const MINUTE = 60_000;

function stepFor(spanMs: number): number {
  if (spanMs <= 90 * MINUTE) return 10 * MINUTE;
  if (spanMs <= 4 * 60 * MINUTE) return 30 * MINUTE;
  return 60 * MINUTE;
}

/** A track across the night window with a thin tick per batch and a full height line per crash. */
export function Timeline({ night }: { readonly night: NightView }) {
  const start = Date.parse(night.openedAt);
  const end = Math.max(Date.parse(night.closesAt), Date.parse(night.closedAt), start + MINUTE);
  const span = end - start;
  const x = (iso: string) => ((Date.parse(iso) - start) / span) * W;
  const step = stepFor(span);
  const ticks: number[] = [];
  for (let t = Math.ceil(start / step) * step; t <= end; t += step) ticks.push(t);
  const accepted = night.batches.filter((b) => b.verdict === "accepted").length;
  const refused = night.batches.length - accepted;
  const summary = `Window from ${clock(night.openedAt)} to ${clock(new Date(end).toISOString())} ${ZONE_LABEL}, ${String(accepted)} accepted and ${String(refused)} refused batches, ${String(night.crashes.length)} crashes`;
  return (
    <figure className="timeline stack" style={{ margin: 0, gap: 8 }}>
      <svg viewBox={`0 0 ${String(W)} ${String(H)}`} role="img" aria-label={summary}>
        <rect className="track" x="0" y={TRACK_Y} width={W} height={TRACK_H} rx="2" />
        {ticks.map((t) => {
          const tx = ((t - start) / span) * W;
          return (
            <g key={t}>
              <line className="tick-hour" x1={tx} x2={tx} y1={TRACK_Y + TRACK_H} y2={TRACK_Y + TRACK_H + 6} />
              <text className="hour" x={tx} y={H - 2} textAnchor="middle">{clock(new Date(t).toISOString())}</text>
            </g>
          );
        })}
        {night.batches.map((b) => (
          <line key={b.batch} className={b.verdict === "accepted" ? "mark-pass" : "mark-fail"} x1={x(b.at)} x2={x(b.at)} y1={TRACK_Y + 4} y2={TRACK_Y + TRACK_H - 4} strokeWidth="2" />
        ))}
        {night.crashes.map((c) => (
          <g key={c.stoppedAt}>
            <line className="mark-fail" x1={x(c.stoppedAt)} x2={x(c.stoppedAt)} y1="10" y2={TRACK_Y + TRACK_H} strokeWidth="2" />
            <text className="crash-label" x={x(c.stoppedAt) + 4} y="10">{`killed ${clock(c.stoppedAt)}, resumed ${clock(c.resumedAt)}`}</text>
          </g>
        ))}
      </svg>
      <figcaption className="row label">
        <span className="word state-pass"><svg width="12" height="12" aria-hidden="true"><rect x="5" y="1" width="2" height="10" fill="currentColor" /></svg>Accepted</span>
        <span className="word state-fail"><svg width="12" height="12" aria-hidden="true"><rect x="5" y="1" width="2" height="10" fill="currentColor" /></svg>Refused or crash</span>
        <span>Times in {ZONE_LABEL}</span>
      </figcaption>
    </figure>
  );
}
