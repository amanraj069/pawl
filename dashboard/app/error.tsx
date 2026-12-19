"use client";

export default function ErrorState({ error, reset }: { readonly error: Error; readonly reset: () => void }) {
  return (
    <div className="stack">
      <h1 className="page-title">This screen could not be shown</h1>
      <p className="error-line">{error.message}</p>
      <div>
        <button type="button" className="button" onClick={reset}>Try again</button>
      </div>
    </div>
  );
}
