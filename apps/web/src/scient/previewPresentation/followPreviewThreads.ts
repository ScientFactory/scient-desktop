import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { previewThreadRefsAtom } from "../../previewStateStore";
import { appAtomRegistry } from "../../rpc/atomRegistry";

/** A thread can leave the index on its last close, then return with the same key. */
export function followPreviewThreads(
  follow: (key: string, ref: ScopedThreadRef) => () => void,
): () => void {
  const followed = new Map<string, () => void>();
  const stopIndex = appAtomRegistry.subscribe(
    previewThreadRefsAtom,
    (refs) => {
      for (const [key, stop] of followed) {
        if (refs.has(key)) continue;
        followed.delete(key);
        stop();
      }
      for (const [key, ref] of refs) {
        if (!followed.has(key)) followed.set(key, follow(key, ref));
      }
    },
    { immediate: true },
  );
  return () => {
    stopIndex();
    for (const stop of followed.values()) stop();
    followed.clear();
  };
}
