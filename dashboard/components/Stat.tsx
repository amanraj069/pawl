import Link from "next/link";

/** Big number, a label under it and a small link to where the number came from. No box. */
export function Stat({ value, label, source, href }: { readonly value: string; readonly label: string; readonly source: string; readonly href: string }) {
  return (
    <div className="stat">
      <span className="big">{value}</span>
      <span className="label">{label}</span>
      {href.startsWith("/") ? <Link className="source" href={href}>{source}</Link> : <a className="source" href={href}>{source}</a>}
    </div>
  );
}
