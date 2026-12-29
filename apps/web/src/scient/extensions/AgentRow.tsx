import type { ReactNode } from "react";
import { ProviderInstanceIcon } from "../../components/chat/ProviderInstanceIcon";
import type { AccountServiceRoute } from "./accountServices";

/**
 * One agent's row: its logo and name, and its action with a short caption under it, such as the
 * account it uses. When the name doesn't fit beside the action, as on a narrow window, the action
 * moves under it instead of cutting the name off. `lines` is for a sentence the row needs.
 */
export function AgentRow({
  route,
  iconUrl,
  lines,
  action,
  caption,
}: {
  readonly route: Pick<AccountServiceRoute, "driver" | "label">;
  readonly iconUrl: string | undefined;
  readonly lines?: ReactNode;
  readonly action: ReactNode;
  readonly caption?: string | undefined;
}) {
  return (
    <div className="flex min-h-15 flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2">
      <span className="flex min-w-0 flex-[1_1_9rem] items-center gap-3">
        <ProviderInstanceIcon
          driverKind={route.driver}
          displayName={route.label}
          acpRegistryIconUrl={iconUrl}
          iconClassName="size-6"
          indicatorBackground="var(--card)"
        />
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium [overflow-wrap:anywhere]">{route.label}</span>
          {lines}
        </span>
      </span>
      {action || caption ? (
        // A ghost button's text lines up with the caption and the statuses of the other rows.
        <span className="ms-auto flex max-w-full shrink-0 flex-col items-end [&>a]:-me-2.5 [&>button]:-me-2.5">
          {action}
          {caption ? (
            <span className="max-w-50 text-end text-xs text-muted-foreground [overflow-wrap:anywhere] @md:max-w-full">
              {caption}
            </span>
          ) : null}
        </span>
      ) : null}
    </div>
  );
}
