import type { EnvironmentServerConfig } from "@t3tools/client-runtime/connection";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { filterVisibleThreadListThreads } from "@t3tools/client-runtime/state/thread-list";
import { effectiveSnoozed } from "@t3tools/client-runtime/state/thread-settled";
import { sortActiveThreadsByOrderKey } from "@t3tools/client-runtime/state/thread-sort";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

export function automaticPlacementThreads(
  threads: readonly EnvironmentThreadShell[],
  serverConfigs: ReadonlyMap<EnvironmentId, EnvironmentServerConfig>,
  now: string,
  delegatedUnderParent: ReadonlySet<string>,
) {
  const visible = filterVisibleThreadListThreads(threads, { delegatedUnderParent });
  return sortActiveThreadsByOrderKey(
    visible.filter((thread) => {
      const capabilities = serverConfigs.get(thread.environmentId)?.environment.capabilities;
      return (
        thread.pinnedAt == null &&
        !(capabilities?.threadSettlement && thread.settledOverride === "settled") &&
        !(capabilities?.threadSnooze && effectiveSnoozed(thread, { now }))
      );
    }),
    undefined,
    // A group's settled or snoozed first member still holds its place.
    visible,
  );
}
