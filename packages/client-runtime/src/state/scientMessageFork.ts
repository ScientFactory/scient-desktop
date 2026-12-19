import type { ThreadStructureThread, ThreadStructureVisibleTurnItem } from "./models.ts";
import type { ThreadHistoryMeta } from "./threadHistoryMerge.ts";

/**
 * Scient forks from a message, so the latest completed reply forks even without a run when it is
 * frozen history: an imported conversation, or a Scient fork, before its first native turn. The
 * run-based fork target rejects these replies; a reply still behind a history gap waits for that
 * target to load it.
 */
export function canForkFrozenLatestReply(input: {
  readonly thread: Pick<ThreadStructureThread, "historyOrigin"> | null | undefined;
  readonly visibleTurnItems: ReadonlyArray<ThreadStructureVisibleTurnItem>;
  readonly history: Pick<ThreadHistoryMeta, "gaps">;
}): boolean {
  // Histories Scient writes as frozen items, without runs.
  const origin = input.thread?.historyOrigin;
  if (origin !== "conversation_import" && origin !== "scient_fork") return false;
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
