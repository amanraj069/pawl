"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ListChecks, MoonStars, Plug, Scroll, ShieldCheck, SunHorizon } from "@phosphor-icons/react";
import { Logo } from "./Logo";
import { ThemeSwitch } from "./ThemeSwitch";

const LINKS = [
  { href: "/", label: "Morning", Icon: SunHorizon, match: (p: string) => p === "/" },
  { href: "/night/", label: "Night", Icon: MoonStars, match: (p: string) => p.startsWith("/night") || p.startsWith("/receipts") },
  { href: "/rules/", label: "Rules", Icon: ListChecks, match: (p: string) => p.startsWith("/rules") },
  { href: "/plug-test/", label: "Plug test", Icon: Plug, match: (p: string) => p.startsWith("/plug-test") },
  { href: "/log/", label: "Log", Icon: Scroll, match: (p: string) => p.startsWith("/log") },
  { href: "/settings/", label: "Settings", Icon: ShieldCheck, match: (p: string) => p.startsWith("/settings") },
];

export function Nav() {
  const path = usePathname();
  return (
    <nav className="nav" aria-label="Main">
      <Link href="/" className="logo">
        <Logo />
        Pawl
      </Link>
      <ul>
        {LINKS.map(({ href, label, Icon, match }) => (
          <li key={href}>
            <Link href={href} className="nav-link" aria-current={match(path) ? "page" : undefined}>
              <Icon size={16} weight="regular" aria-hidden="true" />
              {label}
            </Link>
          </li>
        ))}
      </ul>
      <div className="nav-foot">
        <ThemeSwitch />
      </div>
    </nav>
  );
}
