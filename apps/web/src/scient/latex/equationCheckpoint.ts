import type { MarkdownPersistenceLease } from "../markdownEditor/persistence/markdownPersistenceRegistry";

export type HeldKey = {
  key: string;
  id: string;
  sequence: number;
  text: string;
  accepted?: { path: string; source: string };
};

const running = new Map<string, Set<Promise<unknown>>>();

// Reuse the recovery read's connection while any Visual editor is mounted.
// Each write still has its own strict transaction and completion receipt.
let users = 0;
let connection: IDBDatabase | undefined;

export function retainEquationDatabase() {
  users++;
  return () => {
    if (--users === 0) {
      connection?.close();
      connection = undefined;
    }
  };
}

// The primary key names a single gesture, never a replaceable document-wide
// slot. All updates compare the last committed sequence inside the transaction.
function transaction<T>(
  mode: IDBTransactionMode,
  work: (store: IDBObjectStore, done: (value: T) => void) => void,
) {
  return new Promise<T>((resolve, reject) => {
    const start = (db: IDBDatabase) => {
      try {
        const tx = db.transaction("keys", mode, { durability: "strict" });
        let result: T;
        tx.onabort = () => reject(tx.error ?? new Error("Interrupted equation checkpoint"));
        tx.oncomplete = () => resolve(result);
        work(tx.objectStore("keys"), (value) => {
          result = value;
        });
      } catch (error) {
        reject(error);
      } finally {
        if (db !== connection) db.close();
      }
    };
    if (connection) return start(connection);
    const open = indexedDB.open("scient-latex-held-keys", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("keys", { keyPath: ["key", "id"] });
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      if (users && !connection) {
        connection = db;
        db.onversionchange = db.onclose = () => {
          if (connection === db) connection = undefined;
          db.close();
        };
      }
      start(db);
    };
  });
}

function replace(row: HeldKey, previous: number, remove = false) {
  return transaction<boolean>("readwrite", (store, done) => {
    if (!previous && !remove) {
      // Atomic insert rejects an existing gesture. Submit the first key without
      // waiting for a read callback on a busy renderer.
      store.add(row);
      done(true);
      store.transaction.commit?.();
      return;
    }
    const read = store.get([row.key, row.id]);
    read.onsuccess = () => {
      const existing: HeldKey | undefined = read.result;
      if (
        (existing ? existing.sequence !== previous : previous !== 0) ||
        (remove && existing?.text !== row.text)
      ) {
        done(false);
        return;
      }
      if (remove) store.delete([row.key, row.id]);
      else store.put(row);
      done(true);
      store.transaction.commit?.();
    };
  });
}

export async function heldKeys(key: string) {
  await Promise.all(running.get(key) ?? []);
  return transaction<HeldKey[]>("readonly", (store, done) => {
    const request = store.getAll(IDBKeyRange.bound([key], [key, []]));
    request.onsuccess = () => {
      const rows: HeldKey[] = request.result;
      if (
        !rows.every(
          (row) =>
            row.key === key &&
            typeof row.text === "string" &&
            row.text &&
            typeof row.id === "string" &&
            Number.isSafeInteger(row.sequence) &&
            row.sequence > 0,
        )
      )
        store.transaction.abort();
      else done(rows);
    };
  });
}

export function retireHeldKey(row: HeldKey) {
  return replace(row, row.sequence, true);
}

export type EquationReceiver = {
  record: (text: string) => void;
  hold: () => void;
  delivered: (status?: "reverted") => void;
};

// Leases for the same open file share a coordinator. A second mount must
// not start a competing sequence of writes for an already tracked gesture.
const following = new WeakMap<MarkdownPersistenceLease["getSnapshot"], Set<string>>();

export function recordGesture(
  key: string,
  gesture: string | HeldKey,
  storageFailure: (failed: boolean) => void,
  onDetached?: (row: HeldKey) => void,
) {
  let failed = false;
  const id = typeof gesture === "string" ? gesture : gesture.id;
  let latest = typeof gesture === "string" ? undefined : gesture;
  let sequence = latest?.sequence ?? 0;
  let confirmed = sequence;
  let tail: Promise<boolean> | undefined;
  const queue = (row: HeldKey, remove = false) => {
    const write = async () => {
      if (remove && !confirmed) return true;
      if (!(await replace(row, confirmed, remove))) throw new Error("Stale equation checkpoint");
      confirmed = remove ? 0 : row.sequence;
      return true;
    };
    const task = (tail ? tail.then(write) : write()).then(
      () => {
        if (failed) storageFailure(false);
        failed = false;
        return true;
      },
      () => {
        if (!failed) storageFailure(true);
        failed = true;
        return false;
      },
    );
    const pending = running.get(key) ?? new Set();
    running.set(key, pending);
    pending.add(task);
    void task.then(() => {
      pending.delete(task);
      if (!pending.size) running.delete(key);
    });
    tail = task;
    return task;
  };
  return {
    record(text: string) {
      if (!text) {
        if (latest) void queue(latest, true);
        latest = undefined;
        return;
      }
      latest = { key, id, text, sequence: ++sequence };
      void queue(latest);
    },
    settled: () => tail ?? Promise.resolve(true),
    current: () => latest,
    // Only the field which consumed this gesture can initiate transfer.
    // A real lease retains the unplaced text until exact disk confirmation.
    accepted(lease?: MarkdownPersistenceLease, source?: string) {
      if (!latest) return;
      if (!lease) return queue(latest, true);
      if (source === undefined || lease.getSnapshot().draftSource !== source) return;
      const path = lease.target.relativePath;
      const tracked = following.get(lease.getSnapshot) ?? new Set<string>();
      if (tracked.has(id)) return Promise.resolve(true);
      tracked.add(id);
      following.set(lease.getSnapshot, tracked);
      const resume = latest.accepted?.path === path && latest.accepted.source === source;
      let row = { ...latest, sequence: resume ? sequence : ++sequence, accepted: { path, source } };
      latest = row;
      const receipt = resume ? Promise.resolve(true) : queue(row);
      let prior = lease.getSnapshot();
      const check = () => {
        const state = lease.getSnapshot();
        if (lease.target.relativePath !== path) {
          unsubscribe();
          onDetached?.(row);
          return;
        }
        // Follow adjacent local working versions only. An unrelated read,
        // rename or missed revision cannot acknowledge a gesture. Undo can
        // reach the exact verified baseline without sending a write.
        if (state.editVersion !== prior.editVersion) {
          if (
            state.editVersion !== prior.editVersion + 1 ||
            // Adopting disk advances both versions even if the file reverted
            // to the same baseline. A local edit (including Undo) advances one.
            state.confirmedEditVersion === state.editVersion ||
            state.baselineRevision !== prior.baselineRevision ||
            prior.draftSource !== row.accepted.source
          ) {
            unsubscribe();
            onDetached?.(row);
            return;
          }
          row = { ...row, sequence: ++sequence, accepted: { path, source: state.draftSource } };
          latest = row;
          void queue(row);
        }
        prior = state;
        // A conflict or a missing file can still resolve to this draft.
        // Keep tracking edits, but wait for an unambiguous disk confirmation.
        if (
          !state.conflict &&
          !state.currentMissing &&
          !state.pending &&
          !state.error &&
          state.baselineSource === row.accepted.source &&
          state.draftSource === state.baselineSource
        ) {
          unsubscribe();
          void queue(row, true);
        }
      };
      const stop = lease.subscribe(check);
      const unsubscribe = () => {
        tracked.delete(id);
        stop();
      };
      check();
      return receipt;
    },
  };
}
