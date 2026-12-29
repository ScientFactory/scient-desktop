import type { ProviderSignInKey } from "./providerSignInRequests";
import { recordScientAnalyticsInContext, scientAnalyticsProductContext } from "../analytics/client";

export function beginSignInMeasurement(
  key: ProviderSignInKey,
  operationId: string,
  stage: "browser" | "recovery",
) {
  const context = scientAnalyticsProductContext(key.environmentId);
  const start = Date.now();
  return (outcome: "opened" | "failed" | "blocked" | "unavailable" | "recovered") => {
    if (context === undefined || !globalThis.crypto?.subtle) return;
    // Same one-way reference as the server. Never send the id, a URL, a profile or an error.
    const input = new TextEncoder().encode("scient-analytics-sign-in:" + operationId);
    void crypto.subtle
      .digest("SHA-256", input)
      .then((digest) => {
        const attemptRef = Array.from(new Uint8Array(digest, 0, 8), (byte) =>
          byte.toString(16).padStart(2, "0"),
        ).join("");
        recordScientAnalyticsInContext(key.environmentId, context, {
          name: "provider.sign_in.progress",
          properties: {
            provider: "antigravity",
            attemptRef,
            stage,
            stageMs: Date.now() - start,
            outcome,
          },
        });
      })
      .catch(() => {});
  };
}
