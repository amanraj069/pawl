import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { LoadError } from "@/components/Empty";
import { NightScreen } from "@/components/NightScreen";
import { findNight, loadSite } from "@/lib/site";
import { staticNights } from "@/lib/params";

export const dynamicParams = false;

export function generateStaticParams(): { name: string }[] {
  return staticNights();
}

export async function generateMetadata({ params }: { readonly params: Promise<{ name: string }> }): Promise<Metadata> {
  return { title: `Night ${(await params).name}` };
}

export default async function NightPage({ params }: { readonly params: Promise<{ name: string }> }) {
  const { name } = await params;
  const loaded = loadSite();
  if (loaded.site === null) return <LoadError message={loaded.error} />;
  const night = findNight(loaded.site, name);
  if (night === null) notFound();
  return <NightScreen site={loaded.site} night={night} />;
}
