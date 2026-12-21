"use client";
import { useId, useState } from "react";
import type { LogEntryView } from "@/lib/site";

export interface LogNight {
  readonly name: string;
  readonly label: string;
  readonly entries: readonly (LogEntryView & { readonly time: string })[];
}

/** The raw entries of one night, searched on the page. */
export function LogSearch({ nights }: { readonly nights: readonly LogNight[] }) {
  const [night, setNight] = useState(nights[0]?.name ?? "");
  const [query, setQuery] = useState("");
  const id = useId();
  const current = nights.find((n) => n.name === night) ?? nights[0];
  const q = query.trim().toLowerCase();
  const shown = (current?.entries ?? []).filter((e) => q === "" || `${e.action} ${e.decision} ${e.details}`.toLowerCase().includes(q));
  return (
    <div className="stack">
      <div className="row">
        <label htmlFor={`${id}-night`} className="label">Night</label>
        <select id={`${id}-night`} value={current?.name ?? ""} onChange={(e) => { setNight(e.target.value); }}>
          {nights.map((n) => <option key={n.name} value={n.name}>{n.label}</option>)}
        </select>
        <label htmlFor={`${id}-q`} className="label">Search</label>
        <input id={`${id}-q`} type="search" value={query} placeholder="action, batch or reason" onChange={(e) => { setQuery(e.target.value); }} />
        <span className="quiet num" aria-live="polite">{`${String(shown.length)} of ${String(current?.entries.length ?? 0)} entries`}</span>
      </div>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th scope="col" className="right">#</th>
              <th scope="col">Time</th>
              <th scope="col">Action</th>
              <th scope="col">Decision</th>
              <th scope="col">Details</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((e) => (
              <tr key={e.index}>
                <td className="right num">{e.index}</td>
                <td className="num">{e.time}</td>
                <td className="mono">{e.action}</td>
                <td className={e.decision === "deny" ? "state-fail" : undefined}>{e.decision}</td>
                <td className="quiet">{e.details}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
