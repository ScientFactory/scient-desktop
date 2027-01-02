import type { MarkdownPersistenceLease } from "../../markdownEditor/persistence/markdownPersistenceRegistry";
import type { VisualProjectSource } from "../latexProjectRanges";
import type { SourceOwner, SourceSessionHistory } from "../sourceSessionHistory";
import type { createInkSession } from "./inkDocument";
import type { HistoryFileChange as Change } from "@scientfactory/scientex";
import { cacheHistory } from "./inkSavedHistory";

const maxSteps = 100;
const maxChars = 256 * 1024;
const maxSource = 1024 * 1024;
const maxUnsaved = 12;
type Session = ReturnType<typeof createInkSession>;
type Steps = { undo: Change[][]; redo: Change[][] };
type FileState = { path: string; source: string; revision: string };
type SavedProject = Steps & { files: FileState[] };
/** One file's exact edit, and the lease whose snapshot can report it saved. */
type Member = {
  path: string;
  lease: MarkdownPersistenceLease;
  contents: string;
  editVersion: number;
};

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

function unchanged({ path, lease, contents, editVersion }: Member) {
  const now = lease.getSnapshot();
  return (
    lease.target.relativePath === path &&
    now.editVersion === editVersion &&
    now.draftSource === contents
  );
}

/** The project on disk, only once every file's save has been acknowledged. */
function savedFiles(members: readonly Member[]): FileState[] | null {
  const files: FileState[] = [];
  for (const member of members) {
    const { path, lease, contents: source } = member;
    const now = lease.getSnapshot();
    if (
      !unchanged(member) ||
      now.baselineSource !== source ||
      !now.baselineRevision ||
      now.conflict ||
      now.editingBlocked ||
      lease.getPendingInput()
    )
      return null;
    files.push({ path, source, revision: now.baselineRevision });
  }
  return files;
}

// Undo from editors that closed before their last save was acknowledged. Each
// entry is one frozen edit. It holds no session, and never outlives a newer edit.
const unsaved = new Map<string, Steps & { members: readonly Member[]; drop: () => void }>();

function keepUntilSaved(key: string, members: readonly Member[], { undo, redo }: Steps) {
  unsaved.get(key)?.drop();
  const stops: (() => void)[] = [];
  const entry = {
    undo,
    redo,
    members,
    drop() {
      if (unsaved.get(key) === entry) unsaved.delete(key);
      for (const stop of stops) stop();
    },
  };
  function check() {
    if (unsaved.get(key) !== entry) return;
    if (!members.every(unchanged)) {
      entry.drop();
      return;
    }
    const files = savedFiles(members);
    if (!files) return;
    entry.drop();
    void cacheHistory(key, { project: { files, undo, redo }, savedAt: Date.now() }).catch(() => {});
  }
  unsaved.set(key, entry);
  for (const oldest of unsaved.values()) {
    if (unsaved.size <= maxUnsaved) break;
    oldest.drop();
  }
  for (const { lease } of members) stops.push(lease.subscribe(check));
  for (const { lease } of members) {
    const now = lease.getSnapshot();
    // The registry can retire a released file on its final acknowledgement,
    // before later subscribers hear it. Only a flush requested while the lease
    // is active still settles then. Never restart a failed or paused save.
    if (now.pending && !now.error && !now.retrying && !now.savePaused)
      void lease.flushNow().then(check, () => {});
  }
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
    // A remounted editor starts without steps and has nothing to save yet.
    dirty: !!(session.paper.canUndo || session.paper.canRedo) && (!resume || prior.dirty),
  };
  live.set(owner, record);
  if (record.dirty) unsaved.get(key)?.drop();
  let active = true;
  /** The files behind the session's current history, whether or not they are saved. */
  function state(): Member[] | null {
    if (
      !active ||
      !owner.ownsHistory ||
      owner.historyState().generation !== generation ||
      !session.valid() ||
      session.current() !== record.current.editorSnapshot
    )
      return null;
    const files: Member[] = [];
    let size = 0;
    for (const [path, lease] of bound) {
      const file = record.current.files.get(path);
      if (!file?.owner || file.truncated || lease.documentId !== file.owner.documentId) return null;
      size += file.contents.length;
      if (size > maxSource) return null;
      files.push({ path, lease, contents: file.contents, editVersion: file.owner.editVersion });
    }
    return files;
  }
  function confirmed() {
    const files = state();
    return files && savedFiles(files);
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
  const waiting = unsaved.get(key);
  const opened = state();
  if (record.dirty || (prior && !resume)) {
    // This session has its own steps, or the project moved on since it last mounted.
  } else if (
    waiting &&
    opened?.length === waiting.members.length &&
    opened.every((file, index) => {
      const old = waiting.members[index]!;
      return (
        old.path === file.path &&
        old.lease.documentId === file.lease.documentId &&
        old.contents === file.contents &&
        old.editVersion === file.editVersion &&
        unchanged(old) &&
        unchanged(file)
      );
    })
  ) {
    // Reopened while the last save is still running. Hand the steps back in
    // memory, after the caller has mounted, and let this session save them.
    queueMicrotask(() => {
      if (!active || initial !== record.current || !waiting.members.every(unchanged)) return;
      if (!session.restoreProjectHistory(identity, waiting.undo, waiting.redo)) return;
      waiting.drop();
      record.dirty = true;
      save();
      restored();
    });
  } else if (opened && savedFiles(opened)) {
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
    unsaved.get(key)?.drop();
    save();
  });
  save();
  return () => {
    save();
    const files = record.dirty && state();
    if (files && files.every(unchanged))
      keepUntilSaved(key, files, savedProjectHistory(session, bound.values()));
    active = false;
    detach();
    for (const stop of stops) stop();
  };
}
