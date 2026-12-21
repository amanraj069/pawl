"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ChartLine, ListChecks, MoonStars, Plug, Scroll, ShieldCheck, SunHorizon } from "@phosphor-icons/react";
import { Logo } from "./Logo";
import { ThemeSwitch } from "./ThemeSwitch";

const WORK = [
  { href: "/", label: "Overview", Icon: ChartLine, match: (p: string) => p === "/" },
  { href: "/morning/", label: "Morning", Icon: SunHorizon, match: (p: string) => p.startsWith("/morning") },
  { href: "/night/", label: "Night", Icon: MoonStars, match: (p: string) => p.startsWith("/night") || p.startsWith("/receipts") },
  { href: "/rules/", label: "Rules", Icon: ListChecks, match: (p: string) => p.startsWith("/rules") },
];

const PROOF = [
  { href: "/plug-test/", label: "Plug test", Icon: Plug, match: (p: string) => p.startsWith("/plug-test") },
  { href: "/log/", label: "Log", Icon: Scroll, match: (p: string) => p.startsWith("/log") },
  { href: "/settings/", label: "Safety file", Icon: ShieldCheck, match: (p: string) => p.startsWith("/settings") },
];

function Links({ links, path }: { readonly links: typeof WORK; readonly path: string }) {
  return (
    <ul>
      {links.map(({ href, label, Icon, match }) => (
        <li key={href}>
          <Link href={href} className="nav-link" aria-current={match(path) ? "page" : undefined}>
            <Icon size={16} weight="regular" aria-hidden="true" />
            {label}
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** Left navigation: the work in one group, the proof in another, and the theme switch. */
export function Nav() {
  const path = usePathname();
  return (
    <nav className="nav" aria-label="Main">
      <Link href="/" className="logo">
        <Logo />
        Pawl
      </Link>
      <div className="nav-group">
        <Links links={WORK} path={path} />
      </div>
      <div className="nav-group">
        <span className="label nav-heading">Proof</span>
        <Links links={PROOF} path={path} />
      </div>
      <div className="nav-foot">
        <ThemeSwitch />
      </div>
    </nav>
  );
}
