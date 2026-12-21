import type { RuleView } from "@/lib/site";

const C = 110;
const TIP = 94;
const ROOT = 80;
const HUB = 50;

const ORDER: Record<RuleView["state"], number> = { enforced: 0, promoted: 1, probation: 2, demoted: 3 };

function at(angle: number, radius: number): string {
  return `${(C + radius * Math.cos(angle)).toFixed(2)} ${(C + radius * Math.sin(angle)).toFixed(2)}`;
}

/**
 * A ratchet wheel. Each coloured tooth is a rule on the ladder in its state colour, the rest are plain.
 * The pawl rests in the notch at the top: the wheel only turns forward, like the rules.
 */
export function RatchetWheel({ rules }: { readonly rules: readonly RuleView[] }) {
  const sorted = [...rules].sort((a, b) => ORDER[a.state] - ORDER[b.state] || a.rule.localeCompare(b.rule));
  const teeth = Math.max(sorted.length, 24);
  const step = (2 * Math.PI) / teeth;
  const start = -Math.PI / 2;
  const enforced = rules.filter((r) => r.state === "enforced").length;
  const count = (s: RuleView["state"]) => rules.filter((r) => r.state === s).length;
  const summary = `A ratchet wheel with a coloured tooth for each rule: ${String(count("enforced"))} enforced, ${String(count("promoted"))} promoted, ${String(count("probation"))} on probation, ${String(count("demoted"))} demoted`;
  return (
    <figure className="wheel" style={{ margin: 0 }}>
      <svg viewBox="0 0 220 220" role="img" aria-label={summary}>
        {Array.from({ length: teeth }, (_, i) => {
          const a = start + i * step;
          const rule = sorted[i];
          const tone = rule === undefined ? "tooth-empty" : `tooth-${rule.state}`;
          return <path key={i} className={`tooth ${tone}`} d={`M ${at(a, ROOT)} L ${at(a + step * 0.86, TIP)} L ${at(a + step, ROOT)} A ${String(ROOT)} ${String(ROOT)} 0 0 0 ${at(a, ROOT)} Z`} />;
        })}
        <circle className="wheel-body" cx={C} cy={C} r={ROOT - 0.5} />
        <circle className="wheel-hub" cx={C} cy={C} r={HUB} />
        <text className="wheel-count" x={C} y={C + 4} textAnchor="middle">{`${String(enforced)} of ${String(rules.length)}`}</text>
        <text className="wheel-label" x={C} y={C + 22} textAnchor="middle">switched on</text>
        <path className="wheel-pawl" d={`M 186 10 L ${at(start, ROOT + 2)}`} />
        <circle className="wheel-pivot" cx="186" cy="10" r="6" />
        <circle className="wheel-pivot-dot" cx="186" cy="10" r="2" />
      </svg>
    </figure>
  );
}
