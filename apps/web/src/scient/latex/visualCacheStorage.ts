// Best-effort, profile-local caches. Each namespace gets its own bounded
// eviction list so a layout hint cannot evict an assembled document.
const storeName = "snapshots";
const limit = 4;

type RecordData = {
  id: string;
  written: number;
  key: CryptoKey;
  iv: Uint8Array<ArrayBuffer>;
  data: ArrayBuffer;
};

function openDatabase(database: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(database, 1);
    let blocked = false;
    request.onupgradeneeded = () => {
      request.result
        .createObjectStore(storeName, { keyPath: "id" })
        .createIndex("written", "written");
    };
    request.onblocked = () => {
      blocked = true;
      reject(new Error("Blocked snapshot database"));
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      if (blocked) request.result.close();
      else resolve(request.result);
    };
  });
}

async function access(
  database: string,
  id: string,
  update?: RecordData,
): Promise<RecordData | undefined> {
  const db = await openDatabase(database);
  try {
    return await new Promise<RecordData | undefined>((resolve, reject) => {
      const tx = db.transaction(storeName, update ? "readwrite" : "readonly");
      const store = tx.objectStore(storeName);
      tx.onabort = () => reject(tx.error);
      if (!update) {
        const request = store.get(id);
        tx.oncomplete = () => resolve(request.result);
        return;
      }
      // Evict in the same transaction, without loading the other payloads.
      store.put(update);
      const keys = store.index("written").getAllKeys();
      keys.onsuccess = () => {
        for (const key of keys.result.slice(0, Math.max(0, keys.result.length - limit)))
          store.delete(key);
      };
      tx.oncomplete = () => resolve(undefined);
    });
  } finally {
    db.close();
  }
}

export async function saveVisualCache(
  database: string,
  id: string,
  bytes: Uint8Array<ArrayBuffer>,
) {
  const additionalData = new TextEncoder().encode(id);
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
    "encrypt",
    "decrypt",
  ]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData }, key, bytes);
  await access(database, id, { id, key, iv, data, written: Date.now() });
}

export async function readVisualCache(
  database: string,
  id: string,
  limitBytes: number,
  deadline: number,
) {
  const entry = await access(database, id);
  if (
    !entry ||
    entry.id !== id ||
    !(entry.data instanceof ArrayBuffer) ||
    entry.data.byteLength > limitBytes + 16 ||
    performance.now() > deadline
  )
    return null;
  const additionalData = new TextEncoder().encode(id);
  const data = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: entry.iv, additionalData },
    entry.key,
    entry.data,
  );
  return performance.now() > deadline ? null : new Uint8Array(data);
}
