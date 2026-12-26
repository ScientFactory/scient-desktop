import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentServerConfig } from "@t3tools/client-runtime/connection";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { useStableCallback } from "../../hooks/useStableCallback";
import { useDelegatedUnderParent } from "../../state/entities";
import { useUiStateStore } from "../../uiStateStore";
import { frozenPlacementEnvironmentsKeyAtom } from "../sections/loadedEnvironments";
import { sortByPlacement } from "../sections/automaticPlacement";
import { placementRow } from "../sections/placementRow";
import { useAutomaticPlacement } from "../sections/useAutomaticPlacement";
import { automaticPlacementThreads } from "../sections/placementThreads";
import { statusPlacementKey } from "./statusAutomaticPlacement";

const GROUP_ID = "__status__";

export function useStatusAutomaticPlacement(input: {
  readonly threads: readonly EnvironmentThreadShell[];
  readonly activeThreads: readonly EnvironmentThreadShell[];
  readonly serverConfigs: ReadonlyMap<EnvironmentId, EnvironmentServerConfig>;
  readonly openKey: string | null;
  readonly now: string;
  readonly visible: boolean;
  readonly workingShelfEnabled: boolean;
  readonly interacting: boolean;
  readonly optimisticOrder: readonly string[] | null;
}) {
  const frozenKey = useAtomValue(frozenPlacementEnvironmentsKeyAtom);
  const visits = useUiStateStore((state) => state.threadLastVisitedAtById);
  const delegatedUnderParent = useDelegatedUnderParent();
  const completeThreads = automaticPlacementThreads(
    input.threads,
    input.serverConfigs,
    input.now,
    delegatedUnderParent,
  );
  const rowFor = (thread: EnvironmentThreadShell) => {
    const key = statusPlacementKey(thread);
    return placementRow(thread, key, visits[key], input.now);
  };
  const active = input.visible && !input.workingShelfEnabled;
  const placement = useAutomaticPlacement({
    scope: "status",
    groups: [{ id: GROUP_ID, rows: completeThreads.map(rowFor) }],
    openKey: input.openKey,
    ready: active && frozenKey !== null,
    paused: input.interacting,
    frozenEnvironmentIds: frozenKey ? frozenKey.split("\n") : [],
    knownKeys: input.threads.filter((thread) => thread.archivedAt === null).map(statusPlacementKey),
  });
  const enabled = placement.enabled && active;
  const order = placement.orders.get(GROUP_ID);
  const activeThreads =
    enabled && input.optimisticOrder === null && order !== undefined
      ? sortByPlacement(input.activeThreads, statusPlacementKey, order)
      : input.activeThreads;
  const onManualPlacements = useStableCallback(
    (
      drops: ReadonlyArray<{ readonly key: string; readonly order: readonly string[] }>,
      orderKeys: ReadonlyMap<string, string>,
    ) => {
      if (!enabled) return;
      placement.onManualPlacements(
        drops.map(({ key, order }) => {
          const moved = input.threads.find((thread) => statusPlacementKey(thread) === key);
          return {
            groupId: GROUP_ID,
            order,
            key,
            movedRow: moved === undefined ? undefined : rowFor(moved),
          };
        }),
        orderKeys,
      );
    },
  );
  return {
    activeThreads,
    /** Every unpinned inbox thread in saved order, and as placed; undefined while off. */
    canonicalActiveThreads: enabled ? completeThreads : undefined,
    placementOrder: order,
    reorderableKeys: enabled
      ? new Set(
          input.threads
            .filter(
              (thread) =>
                input.serverConfigs.get(thread.environmentId)?.environment.capabilities
                  .threadActiveReorder === true,
            )
            .map(statusPlacementKey),
        )
      : undefined,
    onManualPlacements,
    onInteractionChange: placement.onInteractionChange,
  };
}
