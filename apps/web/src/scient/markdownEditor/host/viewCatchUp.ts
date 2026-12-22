import { sourcePatchesReach, sourceStringChange } from "@scientfactory/scient-document";

import type { MarkdownPersistenceLease } from "../persistence/markdownPersistenceRegistry";
import { leaseSharesHistory } from "./sharedHistoryLease";
import type { MarkdownViewTarget } from "./markdownViewSwitch";

/** One exact change to the source a view shows. */
export interface ViewCatchUpPatch {
  readonly start: number;
  readonly end: number;
  readonly replacement: string;
}

/**
 * The changes from what a view shows (accepted at `shownVersion`, though it may have drifted) to
 * `target`: the log's exact patches when they take the shown text to exactly `target.source`,
 * else one smallest edit. A caret outside what changed stays put; the log also keeps one
 * between two separate changes.
 */
export function viewCatchUpPatches(
  persistence: MarkdownPersistenceLease,
  shown: string,
  shownVersion: number | null,
  target: MarkdownViewTarget,
): ViewCatchUpPatch[] {
  const span =
    shownVersion !== null && leaseSharesHistory(persistence)
      ? persistence.getChangesSince(shownVersion)
      : null;
  if (
    span !== null &&
    span.toVersion === target.editVersion &&
    sourcePatchesReach(shown, span.patches, target.source)
  )
    return span.patches.map(({ start, end, replacement }) => ({ start, end, replacement }));
  const { start, end, afterEnd } = sourceStringChange(shown, target.source);
  return [{ start, end, replacement: target.source.slice(start, afterEnd) }];
}
