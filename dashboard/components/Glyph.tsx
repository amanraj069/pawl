// The 12px state glyphs from the design file. Every glyph sits next to its word.
export type GlyphKind = "probation" | "promoted" | "demoted" | "enforced" | "accepted" | "refused" | "pending";

const TONE: Record<GlyphKind, string> = {
  probation: "state-wait",
  promoted: "state-pass",
  demoted: "state-fail",
  enforced: "state-ink",
  accepted: "state-pass",
  refused: "state-fail",
  pending: "state-quiet",
};

export function toneOf(kind: GlyphKind): string {
  return TONE[kind];
}

function Shape({ kind }: { readonly kind: GlyphKind }) {
  switch (kind) {
    case "probation":
      return <circle cx="6" cy="6" r="4.25" fill="none" stroke="currentColor" strokeWidth="1.5" />;
    case "promoted":
      return <path d="M6 1.5 L10.5 10 L1.5 10 Z" fill="currentColor" />;
    case "demoted":
      return <path d="M6 10.5 L10.5 2 L1.5 2 Z" fill="currentColor" />;
    case "enforced":
      return <rect x="2" y="2" width="8" height="8" fill="currentColor" />;
    case "accepted":
      return <path d="M2 6.5 L4.75 9.25 L10 3" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />;
    case "refused":
      return <path d="M2.75 2.75 L9.25 9.25 M9.25 2.75 L2.75 9.25" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />;
    case "pending":
      return <rect x="2.25" y="2.25" width="7.5" height="7.5" fill="none" stroke="currentColor" strokeWidth="1.5" />;
  }
}

export function Glyph({ kind, className = "" }: { readonly kind: GlyphKind; readonly className?: string }) {
  return (
    <svg className={`glyph ${TONE[kind]} ${className}`} width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" focusable="false">
      <Shape kind={kind} />
    </svg>
  );
}

/** Glyph plus word in the state colour on its soft background. */
export function StateTag({ kind, children }: { readonly kind: GlyphKind; readonly children: React.ReactNode }) {
  return (
    <span className={`tag ${TONE[kind]}`}>
      <Glyph kind={kind} />
      {children}
    </span>
  );
}

/** Glyph plus word without the tag background, for dense rows. */
export function StateWord({ kind, children }: { readonly kind: GlyphKind; readonly children: React.ReactNode }) {
  return (
    <span className={`word ${TONE[kind]}`}>
      <Glyph kind={kind} />
      {children}
    </span>
  );
}
