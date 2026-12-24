import { msg } from "gt-react";
import { createIndexedDbConnection } from "~/scient/storage/indexedDbConnection";
import type { Parts } from "./package";

export type Draft = {
  id: string;
  revision: string;
  parts: Parts;
  index: number;
  pending?: ArrayBuffer;
};

const database = createIndexedDbConnection({
  name: "scient-powerpoint-drafts",
  version: 1,
  upgrade: (db) => db.createObjectStore("drafts"),
  blockedMessage: msg("Close other PowerPoint editors to restore local drafts."),
});
const range = (key: string) => IDBKeyRange.bound(key + "/", key + "/\uffff");
const changes = new EventTarget();

// A reader only needs the presence of unsaved work. Never load a presentation
// into memory or wait for IndexedDB before displaying its preview.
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

// Independent records prevent a late save acknowledgement in another panel from
// erasing a newer edit. Wait for the transaction, not just the request.
export function drafts(key: string, update?: { previous?: string; next?: Draft }) {
  return database.transaction(
    "drafts",
    update ? "readwrite" : "readonly",
    (tx) =>
      new Promise<Draft[]>((resolve, reject) => {
        const store = tx.objectStore("drafts");
        if (update?.previous) store.delete(key + "/" + update.previous);
        if (update?.next) store.put(update.next, key + "/" + update.next.id);
        const result = update ? undefined : store.getAll(range(key));
        tx.oncomplete = () => {
          if (update) changes.dispatchEvent(new Event(key));
          resolve(result?.result ?? []);
        };
        tx.onabort = () => reject(tx.error);
      }),
  );
}
