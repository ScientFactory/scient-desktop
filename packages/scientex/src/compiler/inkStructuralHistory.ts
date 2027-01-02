import {
  applyDocumentSourcePatches,
  DocumentSourcePatchError,
} from "@scientfactory/scient-document/patches";
import type { LatexSourceEdit, LatexVisualEditRequest } from "../latexSourceEditPlan";
import type { Step, VisualProjectSource } from "./inkEditContext";
import type { Entry } from "./inkProjection";

export type Delta = { start: number; removed: string; inserted: string };
export type FileDelta = Delta & { path: string };
export type BoundChange = FileDelta & { documentId: string };
export type StructuralStep = {
  // A live transaction always replays the owner's exact inverse, including
  // physical files that disappeared from the assembled view after deletion.
  replay: LatexSourceEdit | Delta | { changes: BoundChange[] };
  // The unchanged suffix after a value survives both its insertion and its removal.
  caretTail?: number;
  // Only adjacent in-memory field steps need the original Entry identities.
  resume?: { first: number; blocks: Entry[] };
};
export type HistoryStep = Step | StructuralStep;

export function structuralTarget(
  project: VisualProjectSource | null | undefined,
  edit: LatexSourceEdit,
): LatexVisualEditRequest["expectedTarget"] {
  if (!project || edit.physical || edit.root || edit.patches.length !== 1) return;
  const patch = edit.patches[0]!;
  const insertion = patch.start === patch.end;
  const before =
    insertion && (patch.insertionAffinity === "before" || patch.start === edit.source.length);
  const from = patch.start - Number(before);
  const to = patch.end + Number(insertion && !before);
  if (from < 0 || to > edit.source.length) return;
  const mapped = project.map({
    snapshotId: project.editorSnapshot.id,
    assembled: { from, to },
  })?.physical;
  if (!mapped?.owner || mapped.occurrence === undefined) return;
  return {
    path: mapped.path,
    documentId: mapped.owner.documentId,
    editVersion: mapped.owner.editVersion,
    revision: mapped.revision,
    occurrence: mapped.occurrence,
    start: mapped.from + (patch.start - from),
    end: mapped.from + (patch.end - from),
  };
}

/** The path is a hint. A move changes that path without changing the lease. */
export function currentFile(
  files: VisualProjectSource["files"],
  { path, documentId }: Pick<BoundChange, "path" | "documentId">,
) {
  if (!files) return;
  const original = files.get(path);
  if (original?.owner?.documentId === documentId) return { path, file: original };
  for (const [name, file] of files)
    if (file.owner?.documentId === documentId) return { path: name, file };
}

export function replayEdit(
  source: string,
  replay: StructuralStep["replay"],
  project?: VisualProjectSource | null,
): LatexSourceEdit | null {
  if ("changes" in replay) {
    const files = project?.files;
    const physical: NonNullable<LatexSourceEdit["physical"]>[number][] = [];
    for (const change of replay.changes) {
      const { documentId, start, removed, inserted } = change;
      const target = currentFile(files, change);
      if (!target) return null;
      const { path, file } = target;
      if (
        file.truncated ||
        !Number.isSafeInteger(start) ||
        start < 0 ||
        start > file.contents.length ||
        !file.contents.startsWith(removed, start)
      )
        return null;
      physical.push({
        path,
        documentId,
        source: file.contents,
        patches: [{ start, end: start + removed.length, expected: removed, replacement: inserted }],
      });
    }
    return { source, patches: [], physical };
  }
  if ("source" in replay) return replay.source === source ? replay : null;
  const { start, removed, inserted } = replay;
  if (
    !Number.isSafeInteger(start) ||
    start < 0 ||
    typeof removed !== "string" ||
    typeof inserted !== "string" ||
    removed === inserted ||
    !source.startsWith(removed, start)
  )
    return null;
  return {
    source,
    patches: [
      {
        start,
        end: start + removed.length,
        expected: removed,
        replacement: inserted,
        ...(removed.length
          ? {}
          : { insertionAffinity: start === 0 ? ("after" as const) : ("before" as const) }),
      },
    ],
  };
}

// Validate both chains before exposing either stack. A stored step has no
// authority to select a path, a document ID, or a historical editVersion.
export function restoredSteps(source: string, changes: readonly Delta[], forward: boolean) {
  const steps: StructuralStep[] = [];
  for (let i = changes.length - 1; i >= 0; i--) {
    const change = changes[i];
    if (!change) return null;
    const replay = {
      start: change.start,
      removed: forward ? change.removed : change.inserted,
      inserted: forward ? change.inserted : change.removed,
    };
    const edit = replayEdit(source, replay);
    if (!edit) return null;
    try {
      source = applyDocumentSourcePatches(source, edit.patches);
    } catch (error) {
      if (error instanceof DocumentSourcePatchError) return null;
      throw error;
    }
    steps.push({ replay });
  }
  return steps.reverse();
}

// Validate every file on both sides before exposing any saved step.
// Keep only deltas in memory and bind them to this session's physical owners.
export function restoredProjectSteps(
  files: NonNullable<VisualProjectSource["files"]>,
  allowed: ReadonlySet<string>,
  groups: readonly (readonly FileDelta[])[],
  forward: boolean,
) {
  const sources = new Map<string, string>();
  const steps: StructuralStep[] = [];
  for (let i = groups.length - 1; i >= 0; i--) {
    const group = groups[i];
    if (!group?.length) return null;
    const changes: BoundChange[] = [];
    const seen = new Set<string>();
    for (const delta of group) {
      const { path, start } = delta;
      const file = files.get(path);
      if (!allowed.has(path) || !file?.owner || file.truncated || seen.has(path)) return null;
      seen.add(path);
      const source = sources.get(path) ?? file.contents;
      const change = {
        path,
        documentId: file.owner.documentId,
        start,
        removed: forward ? delta.removed : delta.inserted,
        inserted: forward ? delta.inserted : delta.removed,
      };
      const edit = replayEdit(source, change);
      if (!edit) return null;
      try {
        sources.set(path, applyDocumentSourcePatches(source, edit.patches));
      } catch (error) {
        if (error instanceof DocumentSourcePatchError) return null;
        throw error;
      }
      changes.push(change);
    }
    steps.push({ replay: { changes } });
  }
  return steps.reverse();
}
