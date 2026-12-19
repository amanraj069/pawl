/** One sentence on what will appear and when. No illustration. */
export function Empty({ children }: { readonly children: React.ReactNode }) {
  return <p className="quiet">{children}</p>;
}

/** Says what went wrong while building the data, so nothing is skipped quietly. */
export function Problems({ problems }: { readonly problems: readonly string[] }) {
  if (problems.length === 0) return null;
  return (
    <section className="stack" aria-label="Data problems">
      <h2 className="section-title error-line">Some files could not be read</h2>
      <ul className="stack mono" style={{ margin: 0, paddingLeft: 16, gap: 4 }}>
        {problems.map((p) => <li key={p}>{p}</li>)}
      </ul>
    </section>
  );
}

/** Skeleton rows shaped like the table they stand in for. */
export function SkeletonRows({ rows = 6, columns = [30, 18, 12, 10, 14] }: { readonly rows?: number; readonly columns?: readonly number[] }) {
  return (
    <div role="status" aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }, (_, r) => (
        <div key={r} className="skeleton-row">
          {columns.map((w, c) => <span key={c} className="skeleton" style={{ width: `${w}%` }} />)}
        </div>
      ))}
    </div>
  );
}

/** The error state when the data file itself is missing or broken. */
export function LoadError({ message }: { readonly message: string }) {
  return (
    <div className="stack">
      <h1 className="page-title">The dashboard has no data</h1>
      <p className="error-line">{message}</p>
    </div>
  );
}
