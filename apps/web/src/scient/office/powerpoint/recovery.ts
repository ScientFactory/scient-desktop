import { msg } from "gt-react";
import { createIndexedDbConnection } from "~/scient/storage/indexedDbConnection";
import { randomUUID } from "~/lib/utils";
import { officeRevision } from "../saveOfficeFile";
import type { Parts } from "./package";

export type Draft = {
  id: string;
  revision: string;
  parts: Parts;
  index: number;
  updated?: number;
  pending?: ArrayBuffer;
  pendingId?: string;
};
type Stored = Omit<Draft, "parts" | "pending"> & {
  slot: string;
  names: string[];
  hasPending: boolean;
};
type Update = { previous?: string; from?: Draft; next?: Draft };

const database = createIndexedDbConnection({
  name: "scient-powerpoint-drafts",
  version: 2,
  upgrade: (db) => {
    // Leave v1 drafts readable until their owner edits or discards them.
    if (!db.objectStoreNames.contains("drafts")) db.createObjectStore("drafts");
    db.createObjectStore("parts");
  },
  blockedMessage: msg("Close other PowerPoint editors to restore local drafts."),
});
const range = (key: string) => IDBKeyRange.bound(key + "/", key + "/\uffff");
const changes = new EventTarget();

export function watchDraft(key: string, show: (present: boolean) => void) {
  let active = true;
  function check() {
    void database
      .transaction("drafts", "readonly", (tx) => {
        const count = tx.objectStore("drafts").count(range(key));
        count.onsuccess = () => {
          if (active) show(count.result > 0);
        };
      })
      .catch(() => {});
  }
  changes.addEventListener(key, check);
  check();
  return () => {
    active = false;
    changes.removeEventListener(key, check);
  };
}

// A session carries the exact previous immutable point. If another window has
// already replaced it, fork to fresh storage instead of touching its new work.
function storeChange(tx: IDBTransaction, key: string, update: Update) {
  const records = tx.objectStore("drafts"),
    parts = tx.objectStore("parts");
  const { from, next } = update;
  const prior = update.previous ?? from?.id ?? next?.id;
  const lookup = records.get(key + "/" + prior);
  lookup.onsuccess = () => {
    const old: Stored | Draft | undefined = lookup.result;
    const slot = old && "slot" in old ? old.slot : randomUUID();
    if (old && prior !== next?.id) records.delete(key + "/" + prior);
    if (!next) {
      if (old) parts.delete(range(slot));
      return;
    }
    const reuse = old && "slot" in old && from?.id === old.id ? from : undefined;
    if (!reuse && old) parts.delete(range(slot));
    if (reuse) {
      for (const name of reuse.parts.keys())
        if (!next.parts.has(name)) parts.delete(slot + "/" + name);
    }
    for (const [name, data] of next.parts) {
      if (reuse?.parts.get(name) !== data) parts.put(data, slot + "/" + name);
    }
    // The empty part name is reserved for the exact, unconfirmed upload.
    if (next.pending !== reuse?.pending) {
      if (next.pending) parts.put(next.pending, slot + "/");
      else parts.delete(slot + "/");
    }
    const { parts: entries, pending, ...metadata } = next;
    const record: Stored = {
      ...metadata,
      updated: next.updated ?? Date.now(),
      names: [...entries.keys()],
      slot,
      hasPending: !!pending,
    };
    records.put(record, key + "/" + next.id);
  };
}
function restore(tx: IDBTransaction, key: string, output: Draft[]) {
  const request = tx.objectStore("drafts").getAll(range(key));
  const parts = tx.objectStore("parts");
  request.onsuccess = () => {
    for (const record of request.result as (Stored | Draft)[]) {
      if ("parts" in record) {
        output.push(record);
        continue;
      }
      const { slot, names, hasPending, ...metadata } = record;
      const entries = new Map<string, Uint8Array>();
      const draft: Draft = { ...metadata, parts: entries };
      output.push(draft);
      for (const name of names) {
        const entry = parts.get(slot + "/" + name);
        entry.onsuccess = () => {
          if (!entry.result) tx.abort();
          else entries.set(name, entry.result);
        };
      }
      if (hasPending) {
        const pending = parts.get(slot + "/");
        pending.onsuccess = () => {
          if (!pending.result) tx.abort();
          else draft.pending = pending.result;
        };
      }
    }
  };
}
export function drafts(key: string, update?: Update) {
  return database.transaction(
    ["drafts", "parts"],
    update ? "readwrite" : "readonly",
    (tx) =>
      new Promise<Draft[]>((resolve, reject) => {
        const result: Draft[] = [];
        tx.oncomplete = () => {
          if (update) changes.dispatchEvent(new Event(key));
          resolve(result);
        };
        tx.onabort = () => reject(tx.error ?? new Error("Draft transaction failed"));
        if (update) storeChange(tx, key, update);
        else restore(tx, key, result);
      }),
  );
}

export function withoutPending(draft: Draft, revision: string): Draft {
  const { pending: _bytes, pendingId: _id, ...rest } = draft;
  return { ...rest, revision };
}

// A receipt can be lost after publication. A byte-for-byte match is enough
// to retire that attempt, never enough to retire a subsequent keystroke.
export async function reconcileDrafts(key: string, revision: string) {
  const result: Draft[] = [];
  for (const d of await drafts(key)) {
    if (d.pending && (await officeRevision(new Uint8Array(d.pending))) === revision) {
      if ((d.pendingId ?? d.id) === d.id) {
        await drafts(key, { previous: d.id });
        continue;
      }
      result.push(withoutPending(d, revision));
    } else result.push(d);
  }
  return result.toSorted(
    (a, b) =>
      Number(b.revision === revision) - Number(a.revision === revision) ||
      (b.updated ?? 0) - (a.updated ?? 0) ||
      a.id.localeCompare(b.id),
  );
}
