import type { RuleView } from "@/lib/site";

const NOTCHES = [
  { state: "probation", label: "Probation", x: 40 },
  { state: "promoted", label: "Promoted", x: 240 },
  { state: "enforced", label: "Enforced", x: 440 },
] as const;

const MARKER: Record<RuleView["state"], string> = { probation: "marker-wait", promoted: "marker-pass", enforced: "marker-ink", demoted: "marker-fail" };

function Marker({ state, x, y }: { readonly state: RuleView["state"]; readonly x: number; readonly y: number }) {
  const cls = MARKER[state];
  switch (state) {
    case "probation":
      return <circle className={cls} cx={x} cy={y} r="6" />;
    case "promoted":
      return <path className={cls} d={`M ${String(x)} ${String(y - 7)} L ${String(x + 7)} ${String(y + 6)} L ${String(x - 7)} ${String(y + 6)} Z`} />;
    case "enforced":
      return <rect className={cls} x={x - 6} y={y - 6} width="12" height="12" />;
    case "demoted":
      return <path className={cls} d={`M ${String(x)} ${String(y + 7)} L ${String(x + 7)} ${String(y - 6)} L ${String(x - 7)} ${String(y - 6)} Z`} />;
  }
}

function reviewLine(rule: RuleView): string {
  if (rule.reviewed === 0) return "No fix reviewed yet";
  const reverts = rule.reverted > 0 ? `, ${String(rule.reverted)} reverted` : "";
  return `${String(rule.accepted)} of ${String(rule.reviewed)} fixes accepted${reverts}`;
}

/** Three notches with the rule's marker on its notch. A demoted rule drops below the track. */
export function RatchetTrack({ rule }: { readonly rule: RuleView }) {
  const demoted = rule.state === "demoted";
  const at = NOTCHES.find((n) => n.state === rule.state)?.x ?? NOTCHES[0].x;
  const label = demoted ? "Demoted, below the track" : `On the ${rule.state} notch`;
  return (
    <div className="ratchet stack" style={{ gap: 4 }}>
      <svg viewBox="0 0 480 78" role="img" aria-label={`${rule.rule}: ${label}, ${String(rule.accepted)} of ${String(rule.reviewed)} fixes accepted`}>
        <line className="line" x1="40" x2="440" y1="24" y2="24" strokeWidth="1" />
        {NOTCHES.map((n) => (
          <g key={n.state}>
            <circle className="notch" cx={n.x} cy="24" r="8" strokeWidth="1" />
            <text className="notch-label" x={n.x} y="52" textAnchor="middle">{n.label}</text>
          </g>
        ))}
        {demoted ? <Marker state="demoted" x={NOTCHES[0].x} y={68} /> : <Marker state={rule.state} x={at} y={24} />}
      </svg>
      <span className="quiet">{reviewLine(rule)}</span>
    </div>
  );
}
