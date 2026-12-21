import type { LogEntryView } from "@/lib/site";

const short = (hash: string | null) => (hash === null ? "none" : hash.slice(0, 8));

function Arrow({ broken }: { readonly broken: boolean }) {
  return (
    <svg className={broken ? "chain-link broken" : "chain-link"} width="28" height="12" viewBox="0 0 28 12" aria-hidden="true">
      <path d="M 0 6 H 22 M 18 2 L 24 6 L 18 10" />
    </svg>
  );
}

type Item = { readonly kind: "entry"; readonly entry: LogEntryView; readonly broken: boolean } | { readonly kind: "gap"; readonly count: number };

/** The first three and last two entries, each marked broken if it does not point at the entry before it. */
function items(entries: readonly LogEntryView[]): Item[] {
  const shown = entries.length > 5 ? [0, 1, 2, entries.length - 2, entries.length - 1] : entries.map((_, i) => i);
  const out: Item[] = [];
  shown.forEach((at, k) => {
    const entry = entries[at];
    if (entry === undefined) return;
    const previous = shown[k - 1];
    if (previous !== undefined && at - previous > 1) out.push({ kind: "gap", count: at - previous - 1 });
    const before = entries[at - 1];
    out.push({ kind: "entry", entry, broken: before !== undefined && entry.previousHash !== before.hash });
  });
  return out;
}

/** A night's log as linked blocks: each shows its own hash and the hash it points back to, the way verify-log checks them. */
export function ChainStrip({ entries }: { readonly entries: readonly LogEntryView[] }) {
  if (entries.length === 0) return null;
  return (
    <ol className="chain" aria-label={`The log as a hash chain of ${String(entries.length)} entries, the first three and the last two shown`}>
      {items(entries).map((item, i) => (
        <li key={item.kind === "gap" ? `gap-${String(i)}` : item.entry.index} className="chain-item">
          {i === 0 ? null : <Arrow broken={item.kind === "entry" && item.broken} />}
          {item.kind === "gap" ? (
            <span className="chain-gap label">{`${String(item.count)} more`}</span>
          ) : (
            <div className="chain-block">
              <span className="label">{`Entry ${String(item.entry.index)}`}</span>
              <span className="mono">{item.entry.action}</span>
              <span className="mono quiet">{`hash ${short(item.entry.hash)}`}</span>
              <span className="mono quiet">{`after ${short(item.entry.previousHash)}`}</span>
            </div>
          )}
        </li>
      ))}
    </ol>
  );
}
