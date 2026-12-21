import { ArrowSquareOut, GithubLogo } from "@phosphor-icons/react/dist/ssr";

/** A link that leaves the dashboard for GitHub, and says so. */
export function GitHubButton({ href, children, primary = false }: { readonly href: string; readonly children: React.ReactNode; readonly primary?: boolean }) {
  return (
    <a className={primary ? "button primary" : "button"} href={href} target="_blank" rel="noopener noreferrer">
      <GithubLogo size={16} weight="regular" aria-hidden="true" />
      {children}
      <ArrowSquareOut size={14} weight="regular" aria-hidden="true" />
      <span className="visually-hidden">, opens in a new tab</span>
    </a>
  );
}
