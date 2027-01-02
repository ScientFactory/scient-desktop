import type { MarkdownPersistenceLease } from "../../markdownEditor/persistence/markdownPersistenceRegistry";
import type { VisualProjectSource } from "../latexProjectRanges";
import type { SourceOwner, SourceSessionHistory } from "../sourceSessionHistory";
import type { createInkSession } from "./inkDocument";
import {
  historyWindow,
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

function cost(changes: Change[]) {
  let size = 0;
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
    value.reduce((total, changes) => total + cost(changes), 0) <= maxChars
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

export function savedProjectHistory(session: Session, leases: Iterable<MarkdownPersistenceLease>) {
  // Bind to today's paths. The cache has no authority to identify a document.
  const paths = new Map(
    Array.from(leases, (lease) => [lease.documentId, lease.target.relativePath]),
  );
  return historyWindow(
    session,
    ({ changes }) => {
      if (!changes?.length || changes.length > maxSteps) return;
      const result: Change[] = [];
      for (const { documentId, start, removed, inserted } of changes) {
        const path = paths.get(documentId);
        if (!path) return;
        result.push({ path, start, removed, inserted });
      }
      return result;
    },
    cost,
  );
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
    dirty: !!resume && prior.dirty,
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
