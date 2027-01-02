import type { MarkdownPersistenceLease } from "../../markdownEditor/persistence/markdownPersistenceRegistry";
import { latexOwnedSourcePatch } from "../latexSourceEditPlan";
import type { SourceSessionHistory } from "../sourceSessionHistory";
import type { createInkSession } from "./inkDocument";

type Session = ReturnType<typeof createInkSession>;
type Delta = { start: number; removed: string; inserted: string };
type Steps = { undo: Delta[]; redo: Delta[] };
type Saved = Steps & { source: string; revision: string; savedAt: number };

// A bounded cache of committed history. Recovery has its own storage and
// write path. No authority to write a file or identify a lease is serialized.
export const maxSteps = 100;
export const maxChars = 256 * 1024;
export const maxSource = 1024 * 1024;
const maxDocuments = 12;
const cost = (step: Delta) => step.inserted.length + step.removed.length;

export function validSteps(value: unknown): value is Delta[] {
  return (
    Array.isArray(value) &&
    value.length <= maxSteps &&
    value.every((v: unknown) => {
      if (!v || typeof v !== "object") return false;
      const step = v as Partial<Delta>;
      return (
        typeof step.start === "number" &&
        Number.isSafeInteger(step.start) &&
        step.start >= 0 &&
        typeof step.removed === "string" &&
        typeof step.inserted === "string" &&
        step.removed !== step.inserted
      );
    }) &&
    value.reduce((size: number, step: Delta) => size + cost(step), 0) <= maxChars
  );
}

export function matchingInkHistory(
  record: unknown,
  source: string,
  revision: string,
): Steps | null {
  if (!record || typeof record !== "object" || !revision || source.length > maxSource) return null;
  const row = record as Partial<Saved>;
  if (
    row.revision !== revision ||
    row.source !== source ||
    !validSteps(row.undo) ||
    !validSteps(row.redo)
  )
    return null;
  return { undo: row.undo, redo: row.redo };
}

export function cacheHistory(key: string, value?: Saved | { savedAt: number; project: unknown }) {
  return new Promise<unknown>((resolve, reject) => {
    const open = indexedDB.open("scient-ink-saved-history", 1);
    open.onupgradeneeded = () => {
      open.result.createObjectStore("history").createIndex("time", "savedAt");
    };
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      try {
        const tx = db.transaction("history", value ? "readwrite" : "readonly");
        const store = tx.objectStore("history");
        tx.onabort = () => reject(tx.error);
        if (!value) {
          const read = store.get(key);
          tx.oncomplete = () => resolve(read.result);
          return;
        }
        tx.oncomplete = () => resolve(undefined);
        store.put(value, key);
        const keys = store.index("time").getAllKeys();
        keys.onsuccess = () => {
          for (const old of keys.result.slice(0, -maxDocuments)) store.delete(old);
        };
      } catch (error) {
        reject(error);
      } finally {
        db.close();
      }
    };
  });
}

// A saved window may start inside a burst. Never consume an unrelated
// predecessor, or carry a merge across a change in physical ownership.
export function mergeInkTyping<T extends Delta>(
  previous: T | undefined,
  next: T,
  prefix: string | undefined,
) {
  if (
    prefix === undefined ||
    !previous ||
    next.removed ||
    previous.inserted !== prefix ||
    previous.start + prefix.length !== next.start
  )
    return null;
  return { ...previous, inserted: prefix + next.inserted };
}

export function advanceInkHistory(
  steps: Steps,
  change: ReturnType<Session["historyChange"]>,
  applied: Delta,
  prefix?: string,
) {
  if (change === "reset") {
    steps.undo.length = steps.redo.length = 0;
    return;
  }
  const undoing = change === "undo";
  const delta = undoing
    ? { start: applied.start, removed: applied.inserted, inserted: applied.removed }
    : applied;
  if (change === "edit") steps.redo.length = 0;
  else {
    const stack = steps[change];
    const last = stack.pop();
    // The live stack can reach further back than the stored window.
    if (
      !last ||
      last.start !== delta.start ||
      last.removed !== delta.removed ||
      last.inserted !== delta.inserted
    )
      stack.length = 0;
  }
  const target = undoing ? steps.redo : steps.undo;
  const combined = change === "edit" && mergeInkTyping(target.at(-1), delta, prefix);
  if (combined) target[target.length - 1] = combined;
  else target.push(delta);
  let size = target.reduce((total, item) => total + cost(item), 0);
  while (target.length > maxSteps || size > maxChars) size -= cost(target.shift()!);
}

const live = new WeakMap<
  SourceSessionHistory,
  {
    steps: Steps;
    source: string;
    version: number;
    documentId: string;
    generation: number;
  }
>();

export function trackInkHistory(
  key: string,
  session: Session,
  owner: SourceSessionHistory,
  lease: MarkdownPersistenceLease,
  restored: () => void,
) {
  const initial = session.current();
  const state = lease.getSnapshot();
  const generation = owner.historyState().generation;
  const previous = live.get(owner);
  const resume =
    previous?.documentId === lease.documentId &&
    previous.version === state.editVersion &&
    previous.source === initial.source &&
    previous.generation === generation;
  const record = {
    source: initial.source,
    steps: resume ? previous.steps : { undo: [], redo: [] },
    version: state.editVersion,
    generation,
    documentId: lease.documentId,
  };
  live.set(owner, record);
  let active = true;
  let dirty = false;
  const path = lease.target.relativePath;
  const confirmed = () => {
    const now = lease.getSnapshot();
    if (
      !active ||
      !owner.ownsHistory ||
      generation !== owner.historyState().generation ||
      path !== lease.target.relativePath ||
      now.conflict ||
      now.editingBlocked ||
      now.editVersion !== record.version ||
      now.baselineSource !== record.source ||
      now.draftSource !== record.source ||
      !now.baselineRevision ||
      record.source.length > maxSource ||
      lease.getPendingInput()
    )
      return null;
    return now.baselineRevision;
  };
  const revision = confirmed();
  if (revision && session.valid() && (!previous || resume)) {
    void cacheHistory(key)
      .then((row) => {
        if (!active || initial !== session.current() || confirmed() !== revision) return;
        const saved = matchingInkHistory(row, initial.source, revision);
        if (saved && session.restoreHistory(saved.undo, saved.redo)) {
          record.steps = saved;
          restored();
        }
      })
      .catch(() => {}); // Unavailable browser storage leaves session history intact.
  }
  const save = () => {
    if (!dirty) return;
    const revision = confirmed();
    if (!revision) return;
    dirty = false;
    const { undo, redo } = record.steps;
    void cacheHistory(key, {
      source: record.source,
      revision,
      savedAt: Date.now(),
      undo: undo.slice(),
      redo: redo.slice(),
    }).catch(() => {
      // Retry at the next save. History failure must not block the document.
      dirty = true;
    });
  };
  const unsubscribe = lease.subscribe(save);
  const detach = session.paper.subscribe(() => {
    const next = session.current();
    if (next.source === record.source && session.historyChange() !== "reset") return;
    const old = record.source;
    record.source = next.source;
    const now = lease.getSnapshot();
    record.version = now.editVersion;
    if (
      session.historyChange() === "reset" ||
      !session.valid() ||
      now.draftSource !== next.source ||
      (next.rootSource != null && next.rootSource !== next.source)
    ) {
      dirty = false;
      record.steps = { undo: [], redo: [] };
      return;
    }
    let applied = session.historyDelta();
    if (!applied) {
      const patch = latexOwnedSourcePatch(old, 0, old.length, next.source);
      if (!patch) return;
      applied = {
        start: patch.start,
        removed: old.slice(patch.start, patch.end),
        inserted: patch.replacement,
      };
    }
    advanceInkHistory(record.steps, session.historyChange(), applied, session.mergedTypingPrefix());
    dirty = true;
    save();
  });
  return () => {
    save();
    active = false;
    unsubscribe();
    detach();
  };
}
