import type { MarkdownPersistenceLease } from "../../markdownEditor/persistence/markdownPersistenceRegistry";
import type { HistoryDelta as Delta, HistoryEntry } from "@scientfactory/scientex";
import type { SourceSessionHistory } from "../sourceSessionHistory";
import type { createInkSession } from "./inkDocument";

type Session = ReturnType<typeof createInkSession>;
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

// Persist only a contiguous window around the live cursor. Never skip a
// large or unbound edit to reach an older one at now meaningless offsets.
export function historyWindow<T>(
  session: Pick<Session, "historyEntries">,
  read: (entry: HistoryEntry) => T | undefined,
  size: (value: T) => number,
) {
  function window(forward: boolean) {
    const values: T[] = [];
    let remaining = maxChars;
    for (const entry of session.historyEntries(forward)) {
      const value = read(entry);
      if (value === undefined) break;
      remaining -= size(value);
      if (remaining < 0) break;
      values.push(value);
      if (values.length === maxSteps) break;
    }
    return values.reverse();
  }
  return { undo: window(false), redo: window(true) };
}

export function savedInkHistory(session: Pick<Session, "historyEntries">) {
  return historyWindow(session, ({ delta }) => delta, cost);
}

const live = new WeakMap<
  SourceSessionHistory,
  {
    dirty: boolean;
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
    dirty: resume && previous.dirty,
    version: state.editVersion,
    generation,
    documentId: lease.documentId,
  };
  live.set(owner, record);
  let active = true;
  const path = lease.target.relativePath;
  const confirmed = () => {
    const now = lease.getSnapshot();
    if (
      !active ||
      !session.valid() ||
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
  if (revision && !record.dirty && (!previous || resume)) {
    void cacheHistory(key)
      .then((row) => {
        if (initial !== session.current() || confirmed() !== revision) return;
        const saved = matchingInkHistory(row, initial.source, revision);
        if (saved && session.restoreHistory(saved.undo, saved.redo)) restored();
      })
      .catch(() => {}); // Unavailable browser storage leaves session history intact.
  }
  const save = () => {
    if (!record.dirty) return;
    const revision = confirmed();
    if (!revision) return;
    record.dirty = false;
    void cacheHistory(key, {
      source: record.source,
      revision,
      savedAt: Date.now(),
      ...savedInkHistory(session),
    }).catch(() => {
      // Retry at the next save. History failure must not block the document.
      record.dirty = true;
    });
  };
  const unsubscribe = lease.subscribe(save);
  const detach = session.paper.subscribe(() => {
    const next = session.current();
    const now = lease.getSnapshot();
    if (next.source === record.source && now.editVersion === record.version) return;
    record.source = next.source;
    record.version = now.editVersion;
    record.dirty =
      session.valid() &&
      now.draftSource === next.source &&
      (next.rootSource == null || next.rootSource === next.source);
    save();
  });
  save();
  return () => {
    save();
    active = false;
    unsubscribe();
    detach();
  };
}
