import { useStableCallback } from "~/hooks/useStableCallback";
import type { DocumentSourcePatch } from "@scientfactory/scient-document";
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import { markdownViewIsActive, type MarkdownViewBinding } from "../host/MarkdownPairedViews";
import { carrySourcePatches, sourceEditHistoryOptions } from "../host/sourceLineEndings";
import type { MarkdownPersistenceLease } from "./markdownPersistenceRegistry";

/**
 * Plain-Markdown save policy surface. The retained lease owns every keystroke;
 * the editor's displayed source is the lease's draft projection, and a stale
 * projection is rejected instead of silently overwriting a newer edit version.
 * The inherited file panel only composes these bindings with its editor.
 */
export function useMarkdownSourcePersistence(
  persistence: MarkdownPersistenceLease,
  viewBinding?: MarkdownViewBinding,
) {
  const snapshot = useSyncExternalStore(persistence.subscribe, persistence.getSnapshot);
  const pendingInput = useSyncExternalStore(persistence.subscribe, persistence.getPendingInput);
  const appliedVersion = useRef<number | null>(null);
  const active = useRef(false);
  const [, rejectStaleProjection] = useState(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks mounted state in the active ref so stale projections are rejected after unmount
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  // Only the active view of a paired document originates edits.
  const mayEdit = () =>
    active.current &&
    appliedVersion.current !== null &&
    markdownViewIsActive(viewBinding) &&
    persistence.getPendingInput() === null;
  const onProjectionApplied = (source: string) => {
    const current = persistence.getSnapshot();
    if (active.current)
      appliedVersion.current = source === current.draftSource ? current.editVersion : null;
  };
  /**
   * Exact edits from the source editor, planned against the source it shows. Returns the new
   * accepted source, or null when refused; the editor then reloads the accepted source.
   * `heldAt` is the source it shows when it held newer ones back during a composition: text
   * composed there is taken only when the newer source differs from it in line endings alone.
   */
  const onSourcePatches = (
    planned: ReadonlyArray<DocumentSourcePatch>,
    heldAt?: string,
  ): string | null => {
    if (!mayEdit()) return null;
    const { draftSource, editVersion } = persistence.getSnapshot();
    const patches =
      heldAt === undefined ? planned : carrySourcePatches(planned, heldAt, draftSource);
    const outcome =
      patches &&
      persistence.applyEdit({
        basedOnVersion: heldAt === undefined ? appliedVersion.current! : editVersion,
        patches,
        ...sourceEditHistoryOptions(patches),
      });
    if (!outcome?.accepted) {
      rejectStaleProjection((version) => version + 1);
      return null;
    }
    const current = persistence.getSnapshot();
    appliedVersion.current = current.editVersion;
    return current.draftSource;
  };
  const onExternalVersionApplied = useStableCallback((version: number) => {
    appliedVersion.current = version;
  });
  const readAppliedVersion = useStableCallback(() => appliedVersion.current);
  return {
    contents: snapshot.draftSource,
    revision: snapshot.baselineRevision,
    onSourcePatches,
    onProjectionApplied,
    externalPersistence: persistence,
    onExternalVersionApplied,
    readAppliedVersion,
    editingBlocked: snapshot.editingBlocked || pendingInput !== null,
    ...(viewBinding ? { viewBinding } : {}),
  };
}
