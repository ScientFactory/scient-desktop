/** Refused child threads cannot route, reserve positions, flush held text or add work
 * that root finalization could later write outside the provider ingestion path. */
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ProviderAdapterEvent } from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";

import type { ProjectionStoreV2Error } from "../ProjectionStore.ts";

/** Use the same app-thread targets as the provider-frame normalizer. */
function targetsUnavailableChild(
  event: ProviderAdapterEvent,
  unavailable: ReadonlySet<ThreadId>,
): boolean {
  if (unavailable.size === 0) return false;
  const matches = (threadId: ThreadId | null | undefined) =>
    threadId != null && unavailable.has(threadId);
  switch (event.type) {
    case "provider_thread.updated":
      return matches(event.providerThread.appThreadId);
    case "node.updated":
      return matches(event.node.threadId);
    case "subagent.updated":
      return matches(event.subagent.threadId);
    case "message.updated":
      return matches(event.message.threadId);
    case "turn_item.updated":
      return matches(event.turnItem.threadId);
    case "plan.updated":
      return matches(event.plan.threadId);
    default:
      return "threadId" in event && matches(event.threadId);
  }
}

interface RefusedChildThreads {
  /** Whether `event` targets a child thread whose creation was refused. */
  readonly targets: (event: ProviderAdapterEvent) => boolean;
  /** Whether to drop `event` because it targets a refused child. Records a subagent child
   * created under a refused parent as refused too, so call it once per event. */
  readonly recordAndBlock: (event: ProviderAdapterEvent) => boolean;
  /** Synchronous check for whether child creation requires a live-thread verification. */
  readonly needsLiveCheck: (
    event: ProviderAdapterEvent,
  ) => event is Extract<ProviderAdapterEvent, { readonly type: "app_thread.created" }>;
  /** Creation can be an idempotent no-op for a live child; otherwise mark it refused. */
  readonly recordChildCreation: (
    childId: ThreadId,
    storedEventCount: number,
  ) => Effect.Effect<void, ProjectionStoreV2Error>;
}

/** Track child threads whose creation was refused during one root run's ingestion. */
export function makeRefusedChildThreads(input: {
  readonly rootThreadId: ThreadId;
  readonly isLiveThread?:
    | ((threadId: ThreadId) => Effect.Effect<boolean, ProjectionStoreV2Error>)
    | undefined;
}): RefusedChildThreads {
  const unavailable = new Set<ThreadId>();
  const targets = (event: ProviderAdapterEvent): boolean =>
    targetsUnavailableChild(event, unavailable);
  return {
    targets,
    recordAndBlock: (event: ProviderAdapterEvent): boolean => {
      if (event.type === "app_thread.created") {
        const { id, lineage } = event.appThread;
        if (
          lineage.relationshipToParent === "subagent" &&
          lineage.parentThreadId !== null &&
          unavailable.has(lineage.parentThreadId)
        ) {
          unavailable.add(id);
          return true;
        }
        return false;
      }
      return targets(event);
    },
    needsLiveCheck: (
      event: ProviderAdapterEvent,
    ): event is Extract<ProviderAdapterEvent, { readonly type: "app_thread.created" }> =>
      event.type === "app_thread.created" &&
      event.appThread.id !== input.rootThreadId &&
      input.isLiveThread !== undefined,
    recordChildCreation: (childId: ThreadId, storedEventCount: number) => {
      const isLiveThread = input.isLiveThread;
      if (isLiveThread === undefined) return Effect.void;
      return Effect.gen(function* () {
        if (storedEventCount > 0 || (yield* isLiveThread(childId))) {
          unavailable.delete(childId);
        } else {
          unavailable.add(childId);
        }
      });
    },
  };
}
