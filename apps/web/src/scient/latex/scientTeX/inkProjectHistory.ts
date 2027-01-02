import type { MarkdownPersistenceLease } from "../../markdownEditor/persistence/markdownPersistenceRegistry";
import { mapVisualProjectRange, type VisualProjectSource } from "../latexProjectRanges";
import { latexOwnedSourcePatch } from "../latexSourceEditPlan";
import type { SourceOwner, SourceSessionHistory } from "../sourceSessionHistory";
import type { createInkSession } from "./inkDocument";
import {
  mergeInkTyping,
  cacheHistory,
  maxChars,
  maxSource,
  maxSteps,
  validSteps,
} from "./inkSavedHistory";

type Session = ReturnType<typeof createInkSession>;
type Change = { path: string; start: number; removed: string; inserted: string };
type Steps = { undo: Change[][]; redo: Change[][] };
type FileState = { path: string; source: string; revision: string };
type SavedProject = Steps & { files: FileState[] };

function cost(stack: Change[][]) {
  let size = 0;
  for (const changes of stack)
    for (const change of changes)
      size += change.path.length + change.removed.length + change.inserted.length;
  return size;
}

function validStack(value: unknown, paths: Set<string>): value is Change[][] {
  return (
    Array.isArray(value) &&
    value.length <= maxSteps &&
    value.every(
      (group: unknown) =>
        Array.isArray(group) &&
        group.length > 0 &&
        group.length <= paths.size &&
        group.every((item: Change) => paths.has(item?.path)) &&
        validSteps(group),
    ) &&
    cost(value) <= maxChars
  );
}

function matches(saved: unknown, files: FileState[]): saved is SavedProject {
  if (!saved || typeof saved !== "object") return false;
  const row = saved as Partial<SavedProject>;
  const paths = new Set(files.map((f) => f.path));
  return (
    Array.isArray(row.files) &&
    row.files.length === files.length &&
    files.every((file, i) => {
      const prev = row.files?.[i];
      return (
        prev?.path === file.path && prev.source === file.source && prev.revision === file.revision
      );
    }) &&
    validStack(row.undo, paths) &&
    validStack(row.redo, paths)
  );
}

// The old and new assembled offsets can be unrelated after a change to an
// include. Resolve the common typing case directly, then diff only changed files.
function changesBetween(before: VisualProjectSource, after: VisualProjectSource, session: Session) {
  const changes: Change[] = [];
  const delta = session.historyDelta();
  for (const path of before.document.paths) {
    const file = before.files.get(path);
    const next = after.files.get(path);
    if (!file?.owner || file.owner.documentId !== next?.owner?.documentId || next.truncated)
      return null;
    const source = file.contents;
    if (source === next.contents) continue;
    if (delta) {
      const range = mapVisualProjectRange(before, {
        snapshotId: before.editorSnapshot.id,
        assembled: { from: delta.start, to: delta.start + delta.removed.length },
      })?.physical;
      if (
        range?.path === path &&
        source.slice(range.from, range.to) === delta.removed &&
        source.slice(0, range.from) + delta.inserted + source.slice(range.to) === next.contents
      ) {
        changes.push({ ...delta, path, start: range.from });
        continue;
      }
    }
    const patch = latexOwnedSourcePatch(source, 0, source.length, next.contents);
    if (!patch) return null;
    changes.push({
      path,
      start: patch.start,
      removed: source.slice(patch.start, patch.end),
      inserted: patch.replacement,
    });
  }
  return changes;
}

export function advanceProjectHistory(
  steps: Steps,
  action: ReturnType<Session["historyChange"]>,
  changes: Change[],
  prefix?: string,
) {
  if (action === "reset") {
    steps.undo.length = steps.redo.length = 0;
    return;
  }
  const target = action === "undo" ? steps.redo : steps.undo;
  if (action === "edit") steps.redo.length = 0;
  else steps[action].pop();
  const prior = target.at(-1);
  const combined =
    action === "edit" &&
    prior?.length === 1 &&
    changes.length === 1 &&
    prior[0]!.path === changes[0]!.path &&
    mergeInkTyping(prior[0], changes[0]!, prefix);
  if (combined) target[target.length - 1] = [combined];
  else
    target.push(
      action === "undo"
        ? changes.map(({ path, start, inserted, removed }) => ({
            path,
            start,
            removed: inserted,
            inserted: removed,
          }))
        : changes,
    );
  if (target.length > maxSteps) target.shift();
  if (cost(target) > maxChars) {
    let size = 0;
    for (let i = target.length - 1; i >= 0; i--) {
      size += cost([target[i]!]);
      if (size > maxChars) {
        target.splice(0, i + 1);
        break;
      }
    }
  }
}

const live = new WeakMap<
  SourceSessionHistory,
  {
    current: VisualProjectSource;
    generation: number;
    steps: Steps;
  }
>();

export function trackProjectHistory(
  key: string,
  session: Session,
  owner: SourceSessionHistory,
  identity: SourceOwner,
  leases: readonly MarkdownPersistenceLease[],
  read: () => VisualProjectSource | null,
  restored: () => void,
) {
  const initial = read();
  if (!initial || initial.editorSnapshot !== session.current() || !identity.files) return;
  const members = [...identity.files].sort((a, b) =>
    a.path < b.path ? -1 : a.path === b.path ? 0 : 1,
  );
  if (members.length < 2 || members.length !== initial.document.paths.length) return;
  const bound = new Map<string, MarkdownPersistenceLease>();
  for (const file of members) {
    const lease = leases.find(
      (item) => item.documentId === file.documentId && item.target.relativePath === file.path,
    );
    if (!lease || bound.has(file.path)) return;
    bound.set(file.path, lease);
  }
  const generation = owner.historyState().generation;
  const prior = live.get(owner);
  const resume =
    prior &&
    prior.generation === generation &&
    prior.current.document.paths.length === members.length &&
    members.every((file) => {
      const old = prior.current.files.get(file.path);
      return (
        old?.owner?.documentId === file.documentId &&
        old.owner.editVersion === file.editVersion &&
        old.contents === file.contents
      );
    });
  const record = {
    current: initial,
    generation,
    steps: resume ? prior.steps : { undo: [], redo: [] },
  };
  live.set(owner, record);
  let active = true;
  let dirty = false;
  function confirmed() {
    if (
      !active ||
      !owner.ownsHistory ||
      owner.historyState().generation !== generation ||
      !session.valid() ||
      session.current() !== record.current.editorSnapshot
    )
      return null;
    const files: FileState[] = [];
    let size = 0;
    for (const [path, lease] of bound) {
      const file = record.current.files.get(path);
      const now = lease.getSnapshot();
      if (
        !file?.owner ||
        file.truncated ||
        lease.target.relativePath !== path ||
        lease.documentId !== file.owner.documentId ||
        now.editVersion !== file.owner.editVersion ||
        now.draftSource !== file.contents ||
        now.baselineSource !== file.contents ||
        !now.baselineRevision ||
        now.conflict ||
        now.editingBlocked ||
        lease.getPendingInput()
      )
        return null;
      size += file.contents.length;
      if (size > maxSource) return null;
      files.push({ path, source: file.contents, revision: now.baselineRevision });
    }
    return files;
  }
  function save() {
    if (!dirty) return;
    const files = confirmed();
    if (!files) return;
    dirty = false;
    const project = { files, undo: record.steps.undo.slice(), redo: record.steps.redo.slice() };
    void cacheHistory(key, { project, savedAt: Date.now() }).catch(() => {
      dirty = true;
    });
  }
  if ((!prior || resume) && confirmed()) {
    void cacheHistory(key)
      .then((row) => {
        if (
          !active ||
          initial !== record.current ||
          !row ||
          typeof row !== "object" ||
          !("project" in row)
        )
          return;
        const files = confirmed();
        if (!files || !matches(row.project, files)) return;
        const { undo, redo } = row.project;
        if (session.restoreProjectHistory(identity, undo, redo)) {
          record.steps = { undo, redo };
          restored();
        }
      })
      .catch(() => {}); // Optional storage must never interrupt live editing.
  }
  const stops = [...bound.values()].map((lease) => lease.subscribe(save));
  const detach = session.paper.subscribe(() => {
    const next = read();
    if (record.current.editorSnapshot === session.current()) return;
    if (
      !next ||
      next.editorSnapshot !== session.current() ||
      !session.valid() ||
      next.document.paths.length !== bound.size ||
      next.document.paths.some((path) => !bound.has(path))
    ) {
      active = false;
      return;
    }
    const changes = changesBetween(record.current, next, session);
    record.current = next;
    if (!changes?.length) {
      dirty = false;
      record.steps = { undo: [], redo: [] };
      return;
    }
    advanceProjectHistory(
      record.steps,
      session.historyChange(),
      changes,
      session.mergedTypingPrefix(),
    );
    dirty = true;
    save();
  });
  return () => {
    save();
    active = false;
    detach();
    for (const stop of stops) stop();
  };
}
