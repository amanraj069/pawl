import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { CheckRow } from "@/components/CheckRow";
import { Empty, LoadError } from "@/components/Empty";
import { StateWord } from "@/components/Glyph";
import { Receipt } from "@/components/Receipt";
import { staticReceipts } from "@/lib/params";
import { findBatch, loadSite, nightLabel } from "@/lib/site";

export const dynamicParams = false;

type Params = Promise<{ night: string; batch: string }>;

export function generateStaticParams(): { night: string; batch: string }[] {
  return staticReceipts();
}

export async function generateMetadata({ params }: { readonly params: Params }): Promise<Metadata> {
  return { title: `Receipt ${(await params).batch}` };
}

function lineClass(line: string): string | undefined {
  if (line.startsWith("+++") || line.startsWith("---")) return "hunk";
  if (line.startsWith("@@")) return "hunk";
  if (line.startsWith("+")) return "add";
  if (line.startsWith("-")) return "del";
  return undefined;
}

export default async function ReceiptPage({ params }: { readonly params: Params }) {
  const { night: nightName, batch: batchName } = await params;
  const loaded = loadSite();
  if (loaded.site === null) return <LoadError message={loaded.error} />;
  const found = findBatch(loaded.site, nightName, batchName);
  if (found === null) notFound();
  const { night, batch } = found;
  return (
    <>
      <header className="page-head">
        <span className="label"><Link href={`/night/${night.name}/`}>{nightLabel(night)}</Link></span>
        <h1 className="page-title">{`Receipt for ${batch.batch}`}</h1>
      </header>
      <Receipt night={night} batch={batch} />
      <section className="stack narrow" aria-labelledby="checks">
        <h2 className="section-title" id="checks">Checks</h2>
        <CheckRow checks={batch.checks} />
        <ul className="stack" style={{ margin: 0, paddingLeft: 0, listStyle: "none", gap: 8 }}>
          {batch.checks.map((c) => (
            <li key={c.letter}>
              <StateWord kind={c.status === "passed" ? "accepted" : c.status === "failed" ? "refused" : "pending"}>{`${c.letter} ${c.name}, ${c.status}`}</StateWord>
              {c.evidence === null ? null : <p className="quiet" style={{ paddingLeft: 18 }}>{c.evidence}</p>}
            </li>
          ))}
        </ul>
      </section>
      <section className="stack" aria-labelledby="diff">
        <h2 className="section-title" id="diff">Diff</h2>
        {batch.patch === null ? (
          <Empty>No diff was saved for this batch.</Empty>
        ) : (
          <pre className="diff mono" tabIndex={0} aria-label={`Diff for ${batch.batch}`}>
            {batch.patch.split("\n").map((line, i) => (
              <span key={i} className={lineClass(line)}>{`${line}\n`}</span>
            ))}
          </pre>
        )}
      </section>
    </>
  );
}
