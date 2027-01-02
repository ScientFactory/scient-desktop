import type { MarkdownPersistenceLease } from "../../markdownEditor/persistence/markdownPersistenceRegistry";
import type { VisualProjectSource } from "../latexProjectRanges";
import type { SourceOwner, SourceSessionHistory } from "../sourceSessionHistory";
import type { createInkSession } from "./inkDocument";
import type { HistoryFileChange as Change } from "@scientfactory/scientex";
import { cacheHistory } from "./inkSavedHistory";

const maxSteps = 100;
const maxChars = 256 * 1024;
const maxSource = 1024 * 1024;
type Session = ReturnType<typeof createInkSession>;
type Steps = { undo: Change[][]; redo: Change[][] };
type FileState = { path: string; source: string; revision: string };
type SavedProject = Steps & { files: FileState[] };

function cost(changes: Change[]) {
  let size = 0;
  for (const change of changes)
    size += change.path.length + change.removed.length + change.inserted.length;
  return size;
}

function validStack(value: unknown, paths: Set<string>): value is Change[][] {
  if (!Array.isArray(value) || value.length > maxSteps) return false;
  let remaining = maxChars;
  for (const group of value) {
    if (
      !Array.isArray(group) ||
      !group.length ||
      group.length > paths.size ||
      group.length > maxSteps
    )
      return false;
    for (const item of group) {
      if (
        !paths.has(item?.path) ||
        !Number.isSafeInteger(item.start) ||
        item.start < 0 ||
        typeof item.removed !== "string" ||
        typeof item.inserted !== "string" ||
        item.removed === item.inserted
      )
        return false;
    }
    remaining -= cost(group);
    if (remaining < 0) return false;
  }
  return true;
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

export function savedProjectHistory(
  session: Pick<Session, "historyEntries">,
  leases: Iterable<MarkdownPersistenceLease>,
) {
  const paths = new Map<string, string>();
  for (const lease of leases) {
    // Duplicate ownership makes the saved path ambiguous.
    if (paths.has(lease.documentId)) return { undo: [], redo: [] };
    paths.set(lease.documentId, lease.target.relativePath);
  }
  // Never skip a gap to reach an older step at now meaningless offsets.
  function window(forward: boolean) {
    const steps: Change[][] = [];
    let remaining = maxChars;
    for (const group of session.historyEntries(forward, paths)) {
      remaining -= cost(group);
      if (remaining < 0 || group.length > maxSteps) break;
      steps.push(group);
      if (steps.length === maxSteps) break;
    }
    return steps.reverse();
  }
  return { undo: window(false), redo: window(true) };
}

const live = new WeakMap<
  SourceSessionHistory,
  {
    current: VisualProjectSource;
    generation: number;
    dirty: boolean;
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
  if (!members.length || members.length !== initial.document.paths.length) return;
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
    // Adding or removing an include replaces the subscription after the
    // edit. Save that step even if the user closes without typing again.
    dirty: resume ? prior.dirty : !!(session.paper.canUndo || session.paper.canRedo),
  };
  live.set(owner, record);
  let active = true;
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
    if (!record.dirty) return;
    const files = confirmed();
    if (!files) return;
    record.dirty = false;
    const project = { files, ...savedProjectHistory(session, bound.values()) };
    void cacheHistory(key, { project, savedAt: Date.now() }).catch(() => {
      record.dirty = true;
    });
  }
  if (!record.dirty && (!prior || resume) && confirmed()) {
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
        if (session.restoreProjectHistory(identity, undo, redo)) restored();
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
    record.current = next;
    record.dirty = true;
    save();
  });
  save();
  return () => {
    save();
    active = false;
    detach();
    for (const stop of stops) stop();
  };
}
