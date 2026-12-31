import type { WordKept, WordShelf } from "@scientfactory/scient-office/session";

/**
 * Keeps what windows left in one document, in this browser. A window holds a lock on its place
 * for as long as it is open, so nobody takes what it is still writing.
 */
export function wordShelf(document: string): WordShelf {
  const prefix = `scient:word-left:${document}:`;
  // A page that is not served securely has no locks.
  const locks: LockManager | undefined = navigator.locks;
  return {
    hold(window) {
      let letGo = () => {};
      const open = new Promise<void>((resolve) => (letGo = resolve));
      void locks?.request(prefix + window, () => open);
      return letGo;
    },
    keep(window, kept) {
      try {
        if (kept === null) localStorage.removeItem(prefix + window);
        else localStorage.setItem(prefix + window, JSON.stringify(kept));
        return true;
      } catch {
        // There is no room. What was kept before is there still.
        return false;
      }
    },
    async left() {
      const take = (key: string): WordKept | null => {
        const text = localStorage.getItem(key);
        if (text === null) return null;
        try {
          return JSON.parse(text) as WordKept;
        } catch {
          localStorage.removeItem(key);
          return null;
        }
      };
      const found = await Promise.all(
        Object.keys(localStorage)
          .filter((key) => key.startsWith(prefix))
          .map(async (key) => {
            const window = key.slice(prefix.length);
            if (locks === undefined) return { window, kept: take(key), letGo: () => {} };
            return new Promise<{ window: string; kept: WordKept | null; letGo: () => void }>(
              (resolve) =>
                void locks.request(key, { ifAvailable: true }, (lock) => {
                  const kept = lock === null ? null : take(key);
                  if (kept === null) return resolve({ window, kept, letGo: () => {} });
                  // It is held until the window that takes it keeps it itself.
                  return new Promise<void>((letGo) => resolve({ window, kept, letGo }));
                }),
            );
          }),
      );
      return found.flatMap(({ window, kept, letGo }) =>
        kept === null ? [] : [{ window, kept, letGo }],
      );
    },
  };
}
