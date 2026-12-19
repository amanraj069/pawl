import { midCut } from "@/lib/format";

/** A long id cut in the middle, with the full value on hover. */
export function MidCut({ value, keep = 10 }: { readonly value: string; readonly keep?: number }) {
  const cut = midCut(value, keep);
  return cut === value ? <span className="mono">{value}</span> : <span className="mono" title={value} aria-label={value}>{cut}</span>;
}
