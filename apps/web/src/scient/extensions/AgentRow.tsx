import type { ReactNode } from "react";
import { ProviderInstanceIcon } from "../../components/chat/ProviderInstanceIcon";
import type { AccountServiceRoute } from "./accountServices";

/**
 * One agent's row: its logo, its name with the lines under it, and its action. When the name and
 * its lines don't fit beside the action, as on a narrow window, the action moves under them
 * instead of cutting the name off.
 */
export function AgentRow({
  route,
  iconUrl,
  lines,
  action,
}: {
  readonly route: Pick<AccountServiceRoute, "driver" | "label">;
  readonly iconUrl: string | undefined;
  readonly lines?: ReactNode;
  readonly action: ReactNode;
}) {
  return (
    <div className="flex min-h-14 flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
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
      {action ? (
        <span className="ms-auto flex max-w-full shrink-0 flex-col items-end gap-1">{action}</span>
      ) : null}
    </div>
  );
}
