// Where the plug test kills the crew along one batch's life, from the kill points it saved.

const STAGES = ["Tirion fixes", "Fresh analysis", "Checks pass", "Draft PR"] as const;
const W = 720;
const STAGE_W = 150;
const GAP = (W - STAGES.length * STAGE_W) / (STAGES.length - 1);
const x = (i: number) => i * (STAGE_W + GAP);

/** Horizontal position of each named kill point on the track. */
const AT: Readonly<Record<string, number>> = {
  "mid Tirion run": x(0) + STAGE_W / 2,
  "analysis pending": x(1) + STAGE_W / 2,
  "between verify and PR": x(2) + STAGE_W + GAP / 2,
  "PR creation": x(3) + STAGE_W / 2,
};

export function KillPoints({ points }: { readonly points: readonly string[] }) {
  const named = points.filter((p) => AT[p] !== undefined).sort((a, b) => (AT[a] ?? 0) - (AT[b] ?? 0));
  const random = points.includes("random");
  return (
    <figure className="kills" style={{ margin: 0 }}>
      <svg viewBox={`0 0 ${String(W)} 112`} role="img" aria-label={`A batch goes ${STAGES.join(", then ")}. The crew is killed ${named.join(", ")}${random ? " and at one random point" : ""}`}>
        {STAGES.map((s, i) => (
          <g key={s}>
            <rect className="kill-stage" x={x(i) + 0.5} y="30.5" width={STAGE_W - 1} height="34" rx="4" />
            <text className="kill-stage-text" x={x(i) + 12} y="52">{s}</text>
            {i === STAGES.length - 1 ? null : <path className="kill-arrow" d={`M ${String(x(i) + STAGE_W + 4)} 47.5 H ${String(x(i + 1) - 6)} M ${String(x(i + 1) - 10)} 43.5 L ${String(x(i + 1) - 6)} 47.5 L ${String(x(i + 1) - 10)} 51.5`} />}
          </g>
        ))}
        {random ? <path className="kill-random" d={`M 0.5 76.5 H ${String(W - 0.5)}`} /> : null}
        {named.map((p, i) => {
          const cx = AT[p] ?? 0;
          const top = i % 2 === 0;
          const left = cx > W * 0.72;
          return (
            <g key={p}>
              <path className="kill-mark" d={`M ${String(cx - 5)} ${String(top ? 9 : 95)} l 10 10 m 0 -10 l -10 10`} />
              <path className="kill-tick" d={top ? `M ${String(cx)} 21 V 30` : `M ${String(cx)} 65 V 93`} />
              <text className="kill-text" x={left ? cx - 10 : cx + 10} y={top ? 18 : 104} textAnchor={left ? "end" : "start"}>{p}</text>
            </g>
          );
        })}
      </svg>
      <figcaption className="label">{random ? "Crosses mark the named kill points. The random kill can land anywhere on the dashed line." : "Crosses mark the named kill points."}</figcaption>
    </figure>
  );
}
