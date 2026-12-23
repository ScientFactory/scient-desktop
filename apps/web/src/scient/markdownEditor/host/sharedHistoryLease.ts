import type { MarkdownPersistenceLease } from "../persistence/markdownPersistenceRegistry";

/**
 * The lease members paired views use: exact edits, the document's one history and its change
 * log. Their types say every lease has them, but a registry kept from older code across a hot
 * reload hands out leases built by that code, which may not. Checked on the lease itself.
 */
const SHARED_HISTORY_MEMBERS = [
  "applyEdit",
  "undo",
  "redo",
  "planUndo",
  "planRedo",
  "closeHistoryGroup",
  "getChangesSince",
  "subscribeChanges",
  "getDraftText",
] as const satisfies ReadonlyArray<keyof MarkdownPersistenceLease>;

/**
 * Whether this lease shares one history and exact edits between views. Without it a document
 * keeps the earlier views: one at a time, switched after a save, edited through `change`.
 */
export function leaseSharesHistory(lease: MarkdownPersistenceLease): boolean {
  const members = lease as unknown as Record<string, unknown>;
  return SHARED_HISTORY_MEMBERS.every((member) => typeof members[member] === "function");
}
