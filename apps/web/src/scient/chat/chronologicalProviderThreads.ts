import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";

type ProviderThread = OrchestrationV2ThreadProjection["providerThreads"][number];

/**
 * Provider threads oldest first, ties by id, as the server shell's provider history
 * orders them, so a direct link's shell-less fallback lists the same history.
 */
export const chronologicalProviderThreads = (
  providerThreads: ReadonlyArray<ProviderThread>,
): ReadonlyArray<ProviderThread> =>
  providerThreads.toSorted(
    (left, right) =>
      DateTime.toEpochMillis(left.createdAt) - DateTime.toEpochMillis(right.createdAt) ||
      left.id.localeCompare(right.id),
  );
