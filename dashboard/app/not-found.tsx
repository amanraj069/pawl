import Link from "next/link";

export default function NotFound() {
  return (
    <div className="stack">
      <h1 className="page-title">Nothing is recorded here</h1>
      <p className="quiet">This night or receipt is not in runs/. <Link href="/">Back to the morning</Link></p>
    </div>
  );
}
