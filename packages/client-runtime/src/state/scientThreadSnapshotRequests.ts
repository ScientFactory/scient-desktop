import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { threadKey } from "./entities.ts";

const requested = new Set<string>();

/**
 * Makes the thread's next subscription load a fresh snapshot. A resume replays only what follows
 * its cursor, so an update the cursor already passed can come back no other way.
 */
export function requestThreadSnapshot(ref: ScopedThreadRef): void {
  requested.add(threadKey(ref));
}

/** Whether a snapshot was requested for the thread; answering clears the request. */
export function takeThreadSnapshotRequest(ref: ScopedThreadRef): boolean {
  return requested.delete(threadKey(ref));
}
