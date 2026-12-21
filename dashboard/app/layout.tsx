import type { Metadata } from "next";
import { IBM_Plex_Mono, IBM_Plex_Sans, IBM_Plex_Sans_Condensed } from "next/font/google";
import { Nav } from "@/components/Nav";
import { dateTime, ZONE_LABEL } from "@/lib/format";
import { loadSite } from "@/lib/site";
import { THEME_SCRIPT } from "@/lib/theme";
import "./globals.css";

const sans = IBM_Plex_Sans({ subsets: ["latin"], weight: ["400", "500", "600"], variable: "--font-sans", display: "swap" });
const condensed = IBM_Plex_Sans_Condensed({ subsets: ["latin"], weight: ["600"], variable: "--font-condensed", display: "swap" });
const mono = IBM_Plex_Mono({ subsets: ["latin"], weight: ["400"], variable: "--font-mono", display: "swap" });

export const metadata: Metadata = {
  title: { default: "Pawl", template: "%s, Pawl" },
  description: "Code quality that only moves forward. The night shift logbook for the crew.",
};

export default function RootLayout({ children }: { readonly children: React.ReactNode }) {
  const { site } = loadSite();
  return (
    <html lang="en" className={`${sans.variable} ${condensed.variable} ${mono.variable}`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body>
        <a className="skip" href="#main">Skip to content</a>
        <div className="shell">
          <Nav builtAt={site === null ? null : `${dateTime(site.builtAt)} ${ZONE_LABEL}`} repoUrl={site === null ? null : `https://github.com/${site.repo}`} />
          <main className="main" id="main">{children}</main>
        </div>
      </body>
    </html>
  );
}
