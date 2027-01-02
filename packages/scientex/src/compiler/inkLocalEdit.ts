import type { Entry } from "./inkProjection";
import type { Step, VisualProjectSource } from "./inkEditContext";
import type {
  LatexEditorSourceSnapshot,
  LatexOwnedSourcePatch,
  LatexSourceEdit,
  LatexVisualEditRequest,
} from "../latexSourceEditPlan";
import { structuralTarget } from "./inkStructuralHistory";

// A freshly created empty paragraph can sit on an include boundary. Only
// the accepted physical edit tells us which file the user was editing.
const blanks = new WeakMap<Entry, { path: string; documentId: string }>();

export function rememberBlank(entry: Entry | undefined, inverse: LatexSourceEdit) {
  if (entry?.source !== "" || inverse.physical?.length !== 1) return;
  const { path, documentId } = inverse.physical[0]!;
  blanks.set(entry, { path, documentId });
}

function writeBlank(
  project: VisualProjectSource,
  patch: LatexOwnedSourcePatch,
  owner: { path: string; documentId: string },
): LatexVisualEditRequest | null {
  const snapshot = project.editorSnapshot;
  const file = project.files?.get(owner.path);
  if (file?.truncated || file?.owner?.documentId !== owner.documentId) return null;
  if (!file.contents) {
    // No adjacent byte exists. The prior unique owner and the exact empty
    // file are both checked again by the physical edit planner.
    const insert = { start: 0, end: 0, expected: "", replacement: patch.replacement };
    const physical = [{ ...owner, source: "", patches: [insert] }];
    return { snapshot, edit: { source: snapshot.source, patches: [], physical } };
  }
  for (const insertionAffinity of ["before", "after"] as const) {
    const edit = { source: snapshot.source, patches: [{ ...patch, insertionAffinity }] };
    const target = structuralTarget(project, edit);
    if (target?.path === owner.path && target.documentId === owner.documentId)
      return { snapshot, edit, expectedTarget: target };
  }
  return null;
}

/** Bind a local edit to its physical owner before handing it to the host. */
export function localRequest(
  project: VisualProjectSource | null | undefined,
  snapshot: LatexEditorSourceSnapshot,
  step: Step,
  forward: boolean,
  at: number,
  length: number,
  patch: LatexOwnedSourcePatch,
): LatexVisualEditRequest | null {
  const before = forward ? step.before : step.after;
  const after = forward ? step.after : step.before;
  if (!forward && step.restore?.length)
    return { snapshot, edit: { source: snapshot.source, patches: [], physical: step.restore } };
  const blank = !length && before.items[0] && blanks.get(before.items[0]);
  if (blank && project?.files) return writeBlank(project, patch, blank);
  let expectedTarget: LatexVisualEditRequest["expectedTarget"];
  if (project) {
    // An empty paragraph has no bytes to prove ownership. Bind both
    // neighbors in one appearance and let the writer check insertion seams.
    let assembled = length
      ? { from: at, to: at + length }
      : { from: Math.max(0, at - 1), to: Math.min(snapshot.source.length, at + 1) };
    let physical = project.map({ snapshotId: snapshot.id, assembled })?.physical;
    // An environment can wrap an included file. Bind a verified field edit
    // to its own source, never a structural change spanning several owners.
    if (!physical && step.fieldRange) {
      const { from, beforeEnd, afterEnd } = step.fieldRange;
      const to = forward ? beforeEnd : afterEnd;
      if (from >= to || patch.start < at + from || patch.end > at + to) return null;
      // Indentation may come from the parent file. Only the bytes being
      // changed (or the adjacent character establishing insertion affinity)
      // need to belong to the same physical file.
      const insertion = patch.start === patch.end;
      const before = insertion && patch.insertionAffinity === "before";
      assembled = {
        from: patch.start - Number(before),
        to: patch.end + Number(insertion && !before),
      };
      if (assembled.from < at + from || assembled.to > at + to) return null;
      physical = project.map({ snapshotId: snapshot.id, assembled })?.physical;
    }
    if (!physical?.owner || physical.occurrence === undefined) return null;
    const delta = physical.from - assembled.from;
    expectedTarget = {
      path: physical.path,
      documentId: physical.owner.documentId,
      editVersion: physical.owner.editVersion,
      revision: physical.revision,
      occurrence: physical.occurrence,
      start: patch.start + delta,
      end: patch.end + delta,
    };
  }
  // Hint only when the entire patch belongs to a literal prose field
  // before and after the edit. A selection across markup needs reassembly.
  const withinProse = (entry: Entry, end: number) =>
    entry.block.node.type === "paragraph" &&
    !entry.view.generatedInvocation &&
    entry.view.fields.some((field, index) => {
      const offset = entry.ranges[index]!;
      return (
        !field.math &&
        !field.cell &&
        offset <= patch.start - at &&
        end <= offset + field.text.length &&
        entry.source.startsWith(field.text, offset)
      );
    });
  return {
    snapshot,
    edit: { source: snapshot.source, patches: [patch] },
    ...(expectedTarget ? { expectedTarget } : {}),
    // Hint only. The project writer still checks the exact patch, active
    // owner, unique span, setup and paragraph boundaries.
    ...(expectedTarget &&
    before.items.length === 1 &&
    after.items.length === 1 &&
    withinProse(before.items[0]!, patch.end - at) &&
    withinProse(after.items[0]!, patch.start - at + patch.replacement.length)
      ? { paragraph: { from: at, to: at + length } }
      : {}),
  };
}

export function samePatchedSource(
  next: string,
  old: string,
  at: number,
  removed: number,
  inserted: string,
): boolean {
  if (next.length !== old.length - removed + inserted.length) return false;
  if (next.slice(at, at + inserted.length) !== inserted) return false;
  if (at > 0 && next.slice(0, at) !== old.slice(0, at)) return false;
  const oldTail = at + removed;
  const nextTail = at + inserted.length;
  return oldTail === old.length || next.slice(nextTail) === old.slice(oldTail);
}

// TeX ends an unterminated input line at EOF. An edit which adds or
// removes a final newline changes this synthetic separator too. Preserve
// the empty paragraph and caret only if the full surrounding source agrees.
export function reconcileGap(
  old: string,
  next: string,
  at: number,
  removed: number,
  inserted: string,
  before: Entry | undefined,
  after: Entry | undefined,
) {
  if (!before || !after || before === after) return false;
  if (old[at + removed] === "\n" && samePatchedSource(next, old, at, removed + 1, inserted)) {
    after.gap = before.gap.slice(1);
    return true;
  }
  if (samePatchedSource(next, old, at, removed, inserted + "\n")) {
    after.gap = "\n" + before.gap;
    return true;
  }
  return false;
}
