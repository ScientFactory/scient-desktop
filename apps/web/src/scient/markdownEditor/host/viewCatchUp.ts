import { minimalSourceEdit } from "~/scient/fileSurfaces/scientFileEditorBindings";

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
 * The changes that bring a view from what it shows (accepted at `shownVersion`) to `target`: the
 * document's own exact patches when its change log still reaches that version and they match
 * the shown text, else one edit between the two texts. Either way, a caret outside what changed
 * stays where it is; the log also keeps one between two separate changes.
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
    span.patches.every(
      (patch) => patch.end <= shown.length && shown.slice(patch.start, patch.end) === patch.removed,
    )
  )
    return span.patches.map(({ start, end, replacement }) => ({ start, end, replacement }));
  const edit = minimalSourceEdit(shown, target.source);
  return [{ start: edit.start, end: edit.end, replacement: edit.text }];
}
