// Small hand built charts in the state colours. Each has a text label for screen readers.

/** One bar per value, oldest first, the newest in ink. */
export function Bars({ values, label }: { readonly values: readonly number[]; readonly label: string }) {
  const max = Math.max(1, ...values);
  const w = 8;
  const gap = 4;
  const h = 28;
  const width = values.length * (w + gap) - gap;
  return (
    <svg className="bars" width={Math.max(width, 1)} height={h} viewBox={`0 0 ${String(Math.max(width, 1))} ${String(h)}`} role="img" aria-label={label}>
      {values.map((v, i) => {
        const bh = Math.max(2, (v / max) * h);
        return <rect key={i} className={i === values.length - 1 ? "bar-now" : "bar"} x={i * (w + gap)} y={h - bh} width={w} height={bh} rx="1" />;
      })}
    </svg>
  );
}

/** Proved against refused, as one bar with the two parts. */
export function SplitBar({ pass, fail }: { readonly pass: number; readonly fail: number }) {
  const total = Math.max(1, pass + fail);
  const width = 96;
  const p = (pass / total) * width;
  return (
    <svg className="split-bar" width={width} height="8" viewBox={`0 0 ${String(width)} 8`} role="img" aria-label={`${String(pass)} proved, ${String(fail)} refused`}>
      <rect className="split-track" x="0" y="0" width={width} height="8" rx="1" />
      <rect className="split-pass" x="0" y="0" width={p} height="8" rx="1" />
      {fail === 0 ? null : <rect className="split-fail" x={p + (pass === 0 ? 0 : 1)} y="0" width={Math.max(0, width - p - (pass === 0 ? 0 : 1))} height="8" rx="1" />}
    </svg>
  );
}

/** A score from 0 to 1 on a track, with the threshold it must clear marked. */
export function ScoreMeter({ score, threshold }: { readonly score: number; readonly threshold: number | null }) {
  const width = 160;
  const ok = threshold === null || score >= threshold;
  const label = threshold === null ? `Score ${score.toFixed(2)} of 1` : `Score ${score.toFixed(2)} of 1, threshold ${String(threshold)}, ${ok ? "clears it" : "below it"}`;
  return (
    <svg className="meter" width={width} height="14" viewBox={`0 0 ${String(width)} 14`} role="img" aria-label={label}>
      <rect className="meter-track" x="0" y="4" width={width} height="6" rx="1" />
      <rect className={ok ? "meter-pass" : "meter-fail"} x="0" y="4" width={Math.min(1, Math.max(0, score)) * width} height="6" rx="1" />
      {threshold === null ? null : <rect className="meter-mark" x={threshold * width - 1} y="0" width="2" height="14" />}
    </svg>
  );
}
