import { GitPullRequest, LockSimple, MagnifyingGlass, SealCheck, UserCheck, Wrench } from "@phosphor-icons/react/dist/ssr";

const ICONS = { plan: MagnifyingGlass, fix: Wrench, prove: SealCheck, pr: GitPullRequest, decide: UserCheck, lock: LockSimple } as const;

export type StepIconName = keyof typeof ICONS;

/** A step's icon on a small sunk tile, the one place icons sit outside the navigation. */
export function StepIcon({ name }: { readonly name: StepIconName }) {
  const Icon = ICONS[name];
  return (
    <span className="icon-tile" aria-hidden="true">
      <Icon size={18} weight="regular" />
    </span>
  );
}
