import type { Metadata } from "next";
import { Empty, LoadError } from "@/components/Empty";
import { NightScreen } from "@/components/NightScreen";
import { latestNight, loadSite } from "@/lib/site";

export const metadata: Metadata = { title: "Night" };

export default function LatestNight() {
  const loaded = loadSite();
  if (loaded.site === null) return <LoadError message={loaded.error} />;
  const night = latestNight(loaded.site);
  if (night === null) {
    return (
      <div className="stack">
        <h1 className="page-title">No night has run yet</h1>
        <Empty>Each batch of the night appears here once its morning report is written at 07:00 IST.</Empty>
      </div>
    );
  }
  return <NightScreen site={loaded.site} night={night} />;
}
