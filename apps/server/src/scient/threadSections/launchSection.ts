import {
  isListedThreadLineage,
  type OrchestrationV2AppThread,
  type OrchestrationV2ThreadReference,
} from "@t3tools/contracts/orchestrationV2";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";

/**
 * The section a thread an agent launches starts in: the one its launcher is listed in, as a fork
 * keeps its source's. A subagent or side chat shows inside its parent, so the parent's counts.
 * Sections belong to one machine, so a launcher on another names none here.
 */
export const launchedThreadSection = Effect.fn("threadSections.launchedThreadSection")(function* <
  E,
  R,
>(
  launchedFrom: OrchestrationV2ThreadReference | undefined,
  findThread: (threadId: ThreadId) => Effect.Effect<OrchestrationV2AppThread | null, E, R>,
) {
  if (launchedFrom === undefined || launchedFrom.environmentId !== undefined) return null;
  let thread = yield* findThread(launchedFrom.threadId);
  const seen = new Set<ThreadId>();
  while (thread !== null && !isListedThreadLineage(thread.lineage) && !seen.has(thread.id)) {
    seen.add(thread.id);
    const parentId = thread.lineage.parentThreadId;
    thread = parentId === null ? null : yield* findThread(parentId);
  }
  return thread?.sectionId ?? null;
});
