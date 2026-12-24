import {
  getEnvironmentOverleafDiff,
  cancelEnvironmentOverleafSync,
  connectEnvironmentOverleaf,
  disconnectEnvironmentOverleaf,
  getEnvironmentOverleafRemoteState,
  getEnvironmentOverleafStatus,
  getEnvironmentOverleafTokenStatus,
  listEnvironmentOverleafConnections,
  listEnvironmentOverleafKeptCopies,
  previewEnvironmentOverleaf,
  removeEnvironmentOverleafToken,
  restoreEnvironmentOverleafKeptCopy,
  saveEnvironmentOverleafToken,
  setAsideEnvironmentOverleafUnreadable,
  syncEnvironmentOverleaf,
  undoEnvironmentOverleafSend,
  listEnvironmentOverleafUndoableSends,
} from "@t3tools/client-runtime/state/scient-overleaf";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type * as Effect from "effect/Effect";
import type * as ManagedRuntime from "effect/ManagedRuntime";

import { runtime } from "../../lib/runtime";
import { randomUUID } from "../../lib/utils";
import { readPreparedConnection } from "../../state/session";

/**
 * The web side of Overleaf sync: one promise per server operation. Tests mock
 * this module; everything above it is plain React.
 */

function prepared(environmentId: EnvironmentId) {
  const connection = readPreparedConnection(environmentId);
  if (connection === null) throw new Error("This environment is not connected.");
  return connection;
}

/** A fresh request ID: the server answers a repeated one with its first result. */
export function overleafRequestId(): string {
  return randomUUID().toLowerCase();
}

// Async so a disconnected environment rejects the promise instead of throwing
// synchronously past the caller's rejection handler.
export async function readOverleafToken(environmentId: EnvironmentId) {
  return runtime.runPromise(
    getEnvironmentOverleafTokenStatus({ prepared: prepared(environmentId) }),
  );
}

export async function saveOverleafToken(environmentId: EnvironmentId, token: string) {
  return runtime.runPromise(
    saveEnvironmentOverleafToken({ prepared: prepared(environmentId), token }),
  );
}

export async function removeOverleafToken(environmentId: EnvironmentId) {
  return runtime.runPromise(removeEnvironmentOverleafToken({ prepared: prepared(environmentId) }));
}

export async function listOverleafConnections(environmentId: EnvironmentId, workspaceRoot: string) {
  return runtime.runPromise(
    listEnvironmentOverleafConnections({
      prepared: prepared(environmentId),
      request: { workspaceRoot },
    }),
  );
}

/** One server operation that takes a request, run on the web runtime. */
const withRequest =
  <Q, A, E>(
    operation: (input: {
      readonly prepared: ReturnType<typeof prepared>;
      readonly request: Q;
    }) => Effect.Effect<A, E, ManagedRuntime.ManagedRuntime.Services<typeof runtime>>,
  ) =>
  async (environmentId: EnvironmentId, request: Q): Promise<A> =>
    runtime.runPromise(operation({ prepared: prepared(environmentId), request }));

export const setAsideUnreadableOverleafRecord = withRequest(setAsideEnvironmentOverleafUnreadable);
export const connectOverleaf = withRequest(connectEnvironmentOverleaf);
export const readOverleafStatus = withRequest(getEnvironmentOverleafStatus);
export const readOverleafRemoteState = withRequest(getEnvironmentOverleafRemoteState);
export const previewOverleaf = withRequest(previewEnvironmentOverleaf);
export const syncOverleaf = withRequest(syncEnvironmentOverleaf);
export const listOverleafKeptCopies = withRequest(listEnvironmentOverleafKeptCopies);
export const restoreOverleafKeptCopy = withRequest(restoreEnvironmentOverleafKeptCopy);

/** The sends Undo can put back, newest first, with what each changed on Overleaf. */
export const listOverleafUndoableSends = withRequest(listEnvironmentOverleafUndoableSends);

/** Puts back what Overleaf had before one send, then syncs. */
export const undoOverleafSend = withRequest(undoEnvironmentOverleafSend);
export const disconnectOverleaf = withRequest(disconnectEnvironmentOverleaf);

/** Asks a running sync to stop at its next stage boundary; never inside an apply or a send. */
export const cancelOverleafSync = withRequest(cancelEnvironmentOverleafSync);
export const readOverleafDiff = withRequest(getEnvironmentOverleafDiff);
