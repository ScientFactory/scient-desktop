// This cache is disposable. Recovery and actual file writes have their own storage.
const maxDocuments = 12;

export function cacheHistory(key: string, value?: { savedAt: number; project: unknown }) {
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
