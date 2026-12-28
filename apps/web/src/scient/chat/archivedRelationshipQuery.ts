import type { ThreadOutline } from "@t3tools/client-runtime/state/models";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2GetArchivedShellSnapshotInput } from "@t3tools/contracts/orchestrationV2";

export type RelationshipLinks = {
  readonly subagents: ReadonlyArray<Pick<ThreadOutline["subagents"][number], "childThreadId">>;
  readonly contextTransfers: ReadonlyArray<
    Pick<ThreadOutline["contextTransfers"][number], "sourceThreadId" | "targetThreadId">
  >;
};

/** The archive read for a thread's relationships, or null until the host's support is known. */
export function archivedRelationshipQuery(
  threadId: ThreadId,
  projection: RelationshipLinks | null,
  supported: boolean | null,
): OrchestrationV2GetArchivedShellSnapshotInput | null {
  // A pending config isn't evidence of a legacy server. Only an older host needs a full read.
  if (supported === null) return null;
  if (!supported) return {};
  // Lineage alone cannot discover a transfer or an agent delegated to an existing thread.
  const ids = new Set<ThreadId>();
  for (const agent of projection?.subagents ?? []) {
    if (agent.childThreadId !== null) ids.add(agent.childThreadId);
  }
  for (const transfer of projection?.contextTransfers ?? []) {
    if (transfer.sourceThreadId === threadId) ids.add(transfer.targetThreadId);
    if (transfer.targetThreadId === threadId) ids.add(transfer.sourceThreadId);
  }
  ids.delete(threadId);
  return { relationships: { threadId, linkedThreadIds: [...ids].sort() } };
}
