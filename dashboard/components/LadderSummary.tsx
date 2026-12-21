import type { RuleView } from "@/lib/site";

const NOTCHES = [
  { state: "probation", label: "Probation", x: 60 },
  { state: "promoted", label: "Promoted", x: 360 },
  { state: "enforced", label: "Enforced", x: 660 },
] as const;

/** The whole ladder on one track: how many rules sit on each notch, and how many dropped below it. */
export function LadderSummary({ rules }: { readonly rules: readonly RuleView[] }) {
  const count = (state: RuleView["state"]) => rules.filter((r) => r.state === state).length;
  const demoted = count("demoted");
  const words = NOTCHES.map((n) => `${String(count(n.state))} ${n.label.toLowerCase()}`).join(", ");
  return (
    <figure className="ratchet ladder stack" style={{ margin: 0, gap: 4 }}>
      <svg viewBox="0 0 720 74" role="img" aria-label={`Rules on the ladder: ${words}, ${String(demoted)} demoted`}>
        <line className="line" x1="60" x2="660" y1="30" y2="30" strokeWidth="1" />
        {NOTCHES.map((n) => {
          const k = count(n.state);
          return (
            <g key={n.state}>
              <circle className={k > 0 ? `notch-filled ${n.state}` : "notch"} cx={n.x} cy="30" r="14" strokeWidth="1" />
              <text className="notch-count" x={n.x} y="35" textAnchor="middle">{k}</text>
              <text className="notch-label" x={n.x} y="64" textAnchor="middle">{n.label}</text>
            </g>
          );
        })}
      </svg>
      <figcaption className={demoted === 0 ? "label" : "label state-fail"}>{demoted === 0 ? "No rule demoted" : `${String(demoted)} demoted, below the track`}</figcaption>
    </figure>
  );
}
