// oxlint-disable effecttsgo/node-builtin-import -- a synchronous hash inside a pure event mapper.
import * as NodeCrypto from "node:crypto";

/** Correlate one run's events and, when included by the sender, its error report. */
export function analyticsRunRef(runId: string): string {
  return NodeCrypto.createHash("sha256")
    .update(`scient-analytics-run:${runId}`)
    .digest("hex")
    .slice(0, 16);
}
