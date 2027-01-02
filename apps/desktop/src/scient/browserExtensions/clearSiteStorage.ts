import type * as Electron from "electron";

/**
 * Clears what sites keep. A running extension keeps its own data and its worker, which would stop
 * for good if its storage went from under it.
 */
export async function clearSiteStorage(session: Electron.Session): Promise<void> {
  const extensions = session.extensions?.getAllExtensions() ?? [];
  if (extensions.length === 0)
    return await session.clearStorageData({
      storages: ["cookies", "localstorage", "indexdb", "serviceworkers", "cachestorage"],
    });
  await session.clearStorageData({ storages: ["cookies"] });
  await session.clearData({
    dataTypes: ["localStorage", "indexedDB", "serviceWorkers", "cache"],
    excludeOrigins: extensions.map(({ id }) => `chrome-extension://${id}`),
  });
}
