"use client";
import Link from "next/link";
import { useState } from "react";
import type { CheckCell } from "@/lib/site";
import { CheckRow } from "./CheckRow";
import { StateWord } from "./Glyph";

export interface BatchRow {
  readonly batch: string;
  readonly time: string;
  readonly rule: string;
  readonly files: number;
  readonly checks: readonly CheckCell[];
  readonly verdict: "accepted" | "refused";
  readonly cost: string;
}

type Filter = "all" | "accepted" | "refused";
const FILTERS: readonly { value: Filter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "accepted", label: "Accepted" },
  { value: "refused", label: "Refused" },
];

export function BatchTable({ night, rows }: { readonly night: string; readonly rows: readonly BatchRow[] }) {
  const [filter, setFilter] = useState<Filter>("all");
  const shown = rows.filter((r) => filter === "all" || r.verdict === filter);
  return (
    <div className="stack">
      <div className="segmented" role="group" aria-label="Show batches">
        {FILTERS.map((f) => (
          <button key={f.value} type="button" aria-pressed={filter === f.value} onClick={() => { setFilter(f.value); }}>
            {`${f.label} (${String(rows.filter((r) => f.value === "all" || r.verdict === f.value).length)})`}
          </button>
        ))}
      </div>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th scope="col">Time</th>
              <th scope="col">Batch</th>
              <th scope="col">Rule</th>
              <th scope="col" className="right">Files</th>
              <th scope="col">Checks</th>
              <th scope="col">Verdict</th>
              <th scope="col" className="right">Cost</th>
              <th scope="col">Receipt</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <tr key={r.batch}>
                <td className="num">{r.time}</td>
                <td className="mono">{r.batch}</td>
                <td className="mono">{r.rule}</td>
                <td className="right num">{r.files}</td>
                <td><CheckRow checks={r.checks} /></td>
                <td>
                  <StateWord kind={r.verdict === "accepted" ? "accepted" : "refused"}>{r.verdict === "accepted" ? "Accepted" : "Refused"}</StateWord>
                </td>
                <td className="right num">{r.cost}</td>
                <td><Link href={`/receipts/${night}/${r.batch}/`}>Open</Link></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {shown.length === 0 ? <p className="quiet">No batch matches this filter.</p> : null}
    </div>
  );
}
