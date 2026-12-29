import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { recordScientAnalyticsInContext, scientAnalyticsProductContext } from "./client";

type UiSignal = "voice" | "document" | "navigation" | "agent_artifact" | "artifact";
type UiResult =
  | "inserted"
  | "submitted"
  | "edited"
  | "opened"
  | "pinned"
  | "interactive"
  | "saved"
  | "exported"
  | "created"
  | "switched"
  | "failed"
  | "cancelled"
  | "download";

/** A local, short-lived marker. No draft, route, document identity or contents. */
export function beginUiWork(environmentId: EnvironmentId, signal: UiSignal) {
  const context = scientAnalyticsProductContext(environmentId);
  const start = performance.now();
  return (result: UiResult) => {
    const elapsedMs = Math.round(performance.now() - start);
    if (context === undefined || elapsedMs < 0 || elapsedMs > 30 * 60_000) return;
    try {
      recordScientAnalyticsInContext(environmentId, context, {
        name: "work.observed",
        properties: { signal, result, elapsedMs },
      });
    } catch {
      // A disconnected analytics transport must never change a document or send outcome.
    }
  };
}
