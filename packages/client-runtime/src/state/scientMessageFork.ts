import type { ThreadStructureThread, ThreadStructureVisibleTurnItem } from "./models.ts";
import type { ThreadHistoryMeta } from "./threadHistoryMerge.ts";

/**
 * Scient forks from a message: a run-less completed reply forks when it is frozen history (imported,
 * migrated or Scient-forked) and no history gap hides it, before the thread's first native turn.
 */
export function canForkFrozenLatestReply(input: {
  readonly thread: Pick<ThreadStructureThread, "historyOrigin"> | null | undefined;
  readonly visibleTurnItems: ReadonlyArray<ThreadStructureVisibleTurnItem>;
  readonly history: Pick<ThreadHistoryMeta, "gaps">;
}): boolean {
  // Histories Scient writes as frozen items, without runs.
  const origin = input.thread?.historyOrigin;
  if (origin !== "conversation_import" && origin !== "v1_import" && origin !== "scient_fork") {
    return false;
  }
  const latest = input.visibleTurnItems.findLast(
    ({ item }) => item.type === "assistant_message" && item.status === "completed",
  );
  const gap = input.history.gaps?.at(-1);
  return (
    latest !== undefined &&
    latest.item.runId === null &&
    (gap === undefined || latest.item.ordinal >= gap.ordinal)
  );
}
