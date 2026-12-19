// A ratchet wheel with eight angled teeth and a pawl resting in one tooth.
const TEETH = 8;
const INNER = 6.2;
const OUTER = 9;
const C = 11;

function point(radius: number, turn: number): string {
  const angle = turn * 2 * Math.PI - Math.PI / 2;
  return `${(C + radius * Math.cos(angle)).toFixed(2)} ${(C + radius * Math.sin(angle)).toFixed(2)}`;
}

function wheel(): string {
  const parts = [`M ${point(INNER, 0)}`];
  for (let i = 1; i <= TEETH; i += 1) {
    // Each tooth rises slowly and drops straight back, so the wheel turns one way only.
    parts.push(`L ${point(OUTER, i / TEETH)}`, `L ${point(INNER, i / TEETH)}`);
  }
  return `${parts.join(" ")} Z`;
}

export function Logo() {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d={wheel()} fill="currentColor" />
      <circle cx={C} cy={C} r="2.2" fill="var(--bg)" />
      <path d="M 21.5 3.2 L 13.6 4.9" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      <circle cx="21.5" cy="3.2" r="1.4" fill="currentColor" />
    </svg>
  );
}
