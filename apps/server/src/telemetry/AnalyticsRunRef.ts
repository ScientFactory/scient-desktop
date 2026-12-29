// oxlint-disable effecttsgo/node-builtin-import -- a synchronous hash inside a pure event mapper.
import * as NodeCrypto from "node:crypto";

/**
 * Joins one run's analytics events (its outcome, its request totals) without sending its id: a
 * one-way hash of a random local id, so the reports cannot be traced back to a thread.
 */
export function analyticsRunRef(runId: string): string {
  return NodeCrypto.createHash("sha256")
    .update(`scient-analytics-run:${runId}`)
    .digest("hex")
    .slice(0, 16);
}

/** Pairs a sign-in's start with its outcome the same way, from its local operation id. */
export function analyticsSignInRef(operationId: string): string {
  return NodeCrypto.createHash("sha256")
    .update(`scient-analytics-sign-in:${operationId}`)
    .digest("hex")
    .slice(0, 16);
}

/** A per-task reference for app-owned child deduplication, separate from the run namespace. */
export function analyticsTaskRef(id: string): string {
  return NodeCrypto.createHash("sha256")
    .update("scient-analytics-task:" + id)
    .digest("hex")
    .slice(0, 16);
}
