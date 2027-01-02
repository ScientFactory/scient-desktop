import {
  applyDocumentSourcePatches,
  DocumentSourcePatchError,
} from "@scientfactory/scient-document/patches";
import { type LatexSourceEdit, latexOwnedSourcePatch } from "../latexSourceEditPlan";
import type { Step, VisualProjectSource } from "./inkEditContext";

export type Delta = { start: number; removed: string; inserted: string };
export type FileDelta = Delta & { path: string };
export type BoundChange = FileDelta & { documentId: string };
export type HistoryEntry = {
  delta: Delta | undefined;
  changes: readonly BoundChange[] | undefined;
};
type HistoryStep = {
  // A live transaction always replays the owner's exact inverse, including
  // physical files that disappeared from the assembled view after deletion.
  replay: LatexSourceEdit | Delta | { changes: BoundChange[] };
  // The unchanged suffix after a value survives both its insertion and its removal.
  caretTail?: number;
  // Optional local projection. A recompile discards the optimization, never the inverse.
  local?: Step;
  // The exact assembled inverse when replay targets a physical file or a batch.
  delta?: Delta;
};

export function inverseDelta(delta: Delta): Delta {
  return { start: delta.start, removed: delta.inserted, inserted: delta.removed };
}

export function assembledDelta(step: HistoryStep) {
  return "start" in step.replay ? step.replay : step.delta;
}

type FileEdit = NonNullable<LatexSourceEdit["physical"]>[number];

function fileChange({ path, documentId, source, patches }: FileEdit): BoundChange | undefined {
  // The saved format has one delta per file. Only a compound edit needs
  // folding. Work from the owner's receipt, never from the assembled view.
  const patch =
    patches.length === 1
      ? patches[0]
      : latexOwnedSourcePatch(
          source,
          0,
          source.length,
          applyDocumentSourcePatches(source, patches),
        );
  if (!patch) return;
  return {
    path,
    documentId,
    start: patch.start,
    removed: source.slice(patch.start, patch.end),
    inserted: patch.replacement,
  };
}

// Keep a local write as one exact replacement, without retaining the whole file.
export function localInverse(inverse: LatexSourceEdit): BoundChange | undefined {
  if (inverse.root || inverse.patches.length || inverse.physical?.length !== 1) return;
  const file = inverse.physical[0]!;
  return file.patches.length === 1 ? fileChange(file) : undefined;
}

function fileChanges(replay: HistoryStep["replay"]) {
  if ("changes" in replay) return replay.changes;
  if (!("physical" in replay) || replay.root || replay.patches.length || !replay.physical?.length)
    return;
  const changes: BoundChange[] = [];
  try {
    for (const file of replay.physical) {
      const change = fileChange(file);
      if (!change) return;
      changes.push(change);
    }
    return changes;
  } catch (error) {
    // A compound inverse without safe boundaries ends the saved window.
    if (!(error instanceof DocumentSourcePatchError)) throw error;
    return;
  }
}

// A burst may start by replacing a selection. Only subsequent literal
// insertions in the same field and the same physical owner may extend it.
function combine(previous: HistoryStep, next: HistoryStep): HistoryStep | undefined {
  const a = assembledDelta(previous);
  const b = assembledDelta(next);
  if (!a || !b || b.inserted || a.start + a.removed.length !== b.start) return;
  const left = previous.local,
    right = next.local;
  if (left || right) {
    if (
      !left ||
      !right ||
      left.at !== right.at ||
      left.after.items.length !== right.before.items.length ||
      !left.after.items.every((item, i) => item === right.before.items[i]) ||
      left.after.point.field !== right.before.point.field ||
      left.after.point.caret !== right.before.point.caret
    )
      return;
  }
  const delta = { ...a, removed: a.removed + b.removed };
  let replay: HistoryStep["replay"] = delta;
  if ("changes" in previous.replay && "changes" in next.replay) {
    const [p] = previous.replay.changes,
      [q] = next.replay.changes;
    if (
      !p ||
      !q ||
      previous.replay.changes.length !== 1 ||
      next.replay.changes.length !== 1 ||
      p.path !== q.path ||
      p.documentId !== q.documentId ||
      q.inserted ||
      p.start + p.removed.length !== q.start
    )
      return;
    replay = { changes: [{ ...p, removed: p.removed + q.removed }] };
  } else if (!("start" in previous.replay && "start" in next.replay)) return;
  return {
    replay,
    ...("changes" in replay && { delta }),
    ...(left && right ? { local: { ...left, after: right.after } } : {}),
  };
}

export type HistoryAction = "edit" | "undo" | "redo";

const historyLimit = 500;
export type HistoryState = {
  readonly undo: readonly HistoryStep[];
  readonly redo: readonly HistoryStep[];
};

export function createHistory(previous?: HistoryState) {
  const undo = previous?.undo.slice() ?? [];
  const redo = previous?.redo.slice() ?? [];
  let burst: { group: object; step: HistoryStep } | undefined;
  // Advance both stacks only after the owner accepts a write.
  function accept(
    action: HistoryAction,
    inverse: LatexSourceEdit | Delta,
    delta: Delta | undefined,
    {
      local,
      group,
      caretTail,
    }: { local?: Step; group?: object | undefined; caretTail?: number | undefined } = {},
  ) {
    const file = "source" in inverse && localInverse(inverse);
    const next: HistoryStep = {
      replay: file ? { changes: [file] } : inverse,
      ...(delta && "source" in inverse && { delta: inverseDelta(delta) }),
      ...(caretTail !== undefined && { caretTail }),
      ...(local && { local }),
    };
    if (action === "edit") {
      redo.length = 0;
      if (group && burst?.group === group && undo.at(-1) === burst.step) {
        const joined = combine(burst.step, next);
        if (joined) {
          undo[undo.length - 1] = joined;
          burst = { group, step: joined };
          return;
        }
      }
    } else (action === "undo" ? undo : redo).pop();
    burst = action === "edit" && group ? { group, step: next } : undefined;
    const into = action === "undo" ? redo : undo;
    if (into.length >= historyLimit) into.shift();
    into.push(next);
  }

  function restore<T>(
    back: readonly T[],
    ahead: readonly T[],
    bind: (changes: readonly T[], forward: boolean) => HistoryStep[] | null,
  ) {
    const count = back.length + ahead.length;
    if (undo.length || redo.length || !count || count > historyLimit) return false;
    const priorUndo = bind(back, false);
    const priorRedo = bind(ahead, true);
    if (!priorUndo || !priorRedo) return false;
    undo.push(...priorUndo);
    redo.push(...priorRedo);
    return true;
  }

  // After a full compile, the same IDs can refer to entirely different blocks.
  // An insertion in particular has no previous entry to check by identity.
  function rebuilt(action: HistoryAction, before: string, after: string) {
    for (const stack of [undo, redo]) {
      for (const [i, step] of stack.entries()) {
        if (!step.local) continue;
        const { local: _, ...receipt } = step;
        stack[i] = receipt;
      }
    }
    burst = undefined;
    if (action === "edit") return;
    const stack = action === "undo" ? undo : redo;
    const replay = stack.at(-1)?.replay;
    if (!replay || "changes" in replay) return;
    const edit = replayEdit(before, replay);
    if (!edit || edit.root || edit.physical) return;
    const expected = applyDocumentSourcePatches(before, edit.patches);
    if (after === expected) return;

    // A host can return a normalized document. An insertion inverse has
    // no expected text, so checking its bytes alone would allow a stale
    // offset. Retain only the chain proved to lie in the unchanged prefix.
    let end = 0;
    while (end < after.length && after[end] === expected[end]) end++;
    for (let i = stack.length - 2; i >= 0; i--) {
      const delta = assembledDelta(stack[i]!);
      if (!delta || delta.start + delta.removed.length >= end) {
        stack.splice(0, i + 1);
        break;
      }
      end += delta.inserted.length - delta.removed.length;
    }
  }

  return {
    accept,
    reset() {
      undo.length = redo.length = 0;
      burst = undefined;
    },
    rebuilt,
    peek: (forward: boolean) => (forward ? redo : undo).at(-1),
    state: (): HistoryState => ({ undo, redo }),
    restore(source: string, back: readonly Delta[], ahead: readonly Delta[]) {
      return restore(back, ahead, (steps, forward) => restoredSteps(source, steps, forward));
    },
    restoreProject(
      files: NonNullable<VisualProjectSource["files"]>,
      allowed: ReadonlySet<string>,
      back: readonly (readonly FileDelta[])[],
      ahead: readonly (readonly FileDelta[])[],
    ) {
      return restore(back, ahead, (steps, forward) =>
        restoredProjectSteps(files, allowed, steps, forward),
      );
    },
    // Nearest edit first so a saved window can stop at its first gap.
    // Both sides of the saved cursor describe the original forward edits.
    *entries(forward: boolean): IterableIterator<HistoryEntry> {
      const stack = forward ? redo : undo;
      const orient = (delta: Delta) => (forward ? { ...delta } : inverseDelta(delta));
      for (let i = stack.length - 1; i >= 0; i--) {
        const step = stack[i]!;
        const delta = assembledDelta(step);
        yield {
          delta: delta && orient(delta),
          changes: fileChanges(step.replay)?.map(({ path, documentId, ...change }) => ({
            path,
            documentId,
            ...orient(change),
          })),
        };
      }
    },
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
  replay: HistoryStep["replay"],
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
  if ("source" in replay)
    return replay.source === source ? { ...replay, preserveLineEndings: true } : null;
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
    preserveLineEndings: true,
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
function restoredSteps(source: string, changes: readonly Delta[], forward: boolean) {
  const steps: HistoryStep[] = [];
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
function restoredProjectSteps(
  files: NonNullable<VisualProjectSource["files"]>,
  allowed: ReadonlySet<string>,
  groups: readonly (readonly FileDelta[])[],
  forward: boolean,
) {
  const sources = new Map<string, string>();
  const steps: HistoryStep[] = [];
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
