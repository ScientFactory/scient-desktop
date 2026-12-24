import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { threadWokeAt } from "@t3tools/client-runtime/state/thread-settled";
import { resolveThreadActivityTimestamp } from "@t3tools/client-runtime/state/thread-sort";

import type { PlacementRow } from "./automaticPlacement";
import { placementEligible } from "./placementEligibility";

/** What automatic placement knows about a thread. */
export function placementRow(
  thread: EnvironmentThreadShell,
  key: string,
  localVisitedAt: string | undefined,
  now: string,
): PlacementRow {
  const activityAt = Math.max(
    ...[
      thread.createdAt,
      thread.unsettledAt,
      threadWokeAt(thread, { now }),
      // `updatedAt` also moves on renames and settings, which are not activity.
      resolveThreadActivityTimestamp({ ...thread, updatedAt: thread.createdAt }),
    ].map((at) => Date.parse(at ?? "") || 0),
  );
  const orderedAt = Date.parse(thread.activeOrderAt ?? "");
  return {
    key,
    eligible: placementEligible(thread, localVisitedAt, now),
    orderKey: thread.activeOrderKey ?? null,
    activityAt,
    // A server too old to stamp drops keeps them.
    arranged: thread.activeOrderKey != null && !(activityAt > orderedAt),
  };
}
