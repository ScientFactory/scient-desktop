import * as Semaphore from "effect/Semaphore";

import type { ConnectorRecord } from "./ConnectorStateStore.ts";

/**
 * Upstream exchanges per connector, held until the response body completes or
 * is cancelled (open SSE streams included). A full connector answers busy
 * instead of queueing.
 */
const MAX_IN_FLIGHT_PER_CONNECTOR = 32;

interface Lifetime {
  lock?: Semaphore.Semaphore;
  permits?: Semaphore.Semaphore;
  controller?: AbortController;
  /** The provider may have cached an empty tool list while the vault was unavailable. */
  rediscoverRevision?: number;
  /** A refused sign-in blocks even discovery until the user fixes it or turns it off. */
  refusal?: { readonly authRevision: number; readonly message: string };
}

/**
 * One entry per connector, shared by requests, sign-ins and changes to the record.
 * Removal must remain visible to late callers after we drop the entry. Conversely, the
 * OAuth cache epoch and rejected key fingerprints can outlive a removal and live elsewhere.
 */
export const makeConnectorLifecycles = () => {
  const current = new Map<string, Lifetime>();
  const removed = new Set<string>();
  const forId = (id: string): Lifetime => {
    let lifetime = current.get(id);
    if (lifetime === undefined) {
      lifetime = {};
      current.set(id, lifetime);
    }
    return lifetime;
  };

  return {
    lifecycle: (id: string) => (forId(id).lock ??= Semaphore.makeUnsafe(1)),
    permitsFor: (id: string) =>
      (forId(id).permits ??= Semaphore.makeUnsafe(MAX_IN_FLIGHT_PER_CONNECTOR)),
    lifetimeOf: (id: string) => (forId(id).controller ??= new AbortController()).signal,
    isLive: (id: string) => !removed.has(id),
    beginRemoval(id: string) {
      removed.add(id);
      current.get(id)?.controller?.abort();
    },
    finishRemoval(id: string) {
      current.delete(id);
    },
    revive(id: string) {
      removed.delete(id);
    },
    cancelRestore(id: string) {
      removed.add(id);
    },
    // Keep the lock while undoing a removal or recovering from a failed write.
    resetSignal(id: string) {
      const lifetime = current.get(id);
      if (lifetime) delete lifetime.controller;
    },

    requestRediscovery(record: ConnectorRecord) {
      forId(record.connectorId).rediscoverRevision = record.authRevision;
    },
    needsRediscovery: (record: ConnectorRecord) =>
      current.get(record.connectorId)?.rediscoverRevision === record.authRevision,
    clearRediscovery(record: ConnectorRecord) {
      const lifetime = current.get(record.connectorId);
      if (lifetime?.rediscoverRevision === record.authRevision) delete lifetime.rediscoverRevision;
    },

    rememberRefusal(record: ConnectorRecord, message: string) {
      forId(record.connectorId).refusal = { authRevision: record.authRevision, message };
    },
    clearRefusal(id: string) {
      const lifetime = current.get(id);
      if (lifetime) delete lifetime.refusal;
    },
    standingRefusal(record: ConnectorRecord): string | undefined {
      const lifetime = current.get(record.connectorId);
      if (lifetime?.refusal === undefined) return undefined;
      if (record.status !== "connected" && lifetime.refusal.authRevision === record.authRevision)
        return lifetime.refusal.message;
      // A new sign-in or credential replaced the refused one.
      delete lifetime.refusal;
      return undefined;
    },
  };
};
