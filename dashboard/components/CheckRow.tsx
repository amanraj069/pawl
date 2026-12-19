import type { CheckCell } from "@/lib/site";
import { Glyph, type GlyphKind } from "./Glyph";

const KIND: Record<CheckCell["status"], GlyphKind> = { passed: "accepted", failed: "refused", skipped: "pending", "not run": "pending" };

/** Six small glyphs per batch with mono letters under them. */
export function CheckRow({ checks }: { readonly checks: readonly CheckCell[] }) {
  const words = checks.map((c) => `${c.name} ${c.status}`).join(", ");
  return (
    <span className="checks" role="img" aria-label={words} title={words}>
      {checks.map((c) => (
        <span key={c.letter} className="check">
          <Glyph kind={KIND[c.status]} />
          <span className="mono" aria-hidden="true">{c.letter}</span>
        </span>
      ))}
    </span>
  );
}
