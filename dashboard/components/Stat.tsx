import Link from "next/link";

/** Big number, a label under it and a small link to where the number came from. No box. */
export function Stat({ value, label, source, href, children }: { readonly value: string; readonly label: string; readonly source: string; readonly href: string; readonly children?: React.ReactNode }) {
  return (
    <div className="stat">
      <span className="row" style={{ alignItems: "flex-end", gap: 16 }}>
        <span className="big">{value}</span>
        {children}
      </span>
      <span className="label">{label}</span>
      {href.startsWith("/") ? <Link className="source" href={href}>{source}</Link> : <a className="source" href={href}>{source}</a>}
    </div>
  );
}
