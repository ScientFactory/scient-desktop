// oxlint-disable effecttsgo/node-builtin-import -- a synchronous hash inside a pure event mapper.
import * as NodeCrypto from "node:crypto";

export { analyticsRunRef } from "@t3tools/shared/scientAnalyticsRunRef";

/** Local digest only. The outbox worker keys it separately for each analytics installation. */
export function conversationDigest(threadId: string): string {
  return NodeCrypto.createHash("sha256")
    .update(`scient-analytics-conversation:${threadId}`)
    .digest("hex")
    .slice(0, 32);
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
