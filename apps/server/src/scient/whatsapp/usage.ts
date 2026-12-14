import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { AnalyticsService } from "../../telemetry/AnalyticsService.ts";

type Action =
  | "link_started"
  | "linked"
  | "link_failed"
  | "connection_failed"
  | "enabled"
  | "request"
  | "reply"
  | "reply_failed"
  | "reply_unconfirmed";

/** Only fixed categories leave the bridge. Never pass a message, a JID or an error to analytics. */
export const chatKind = (address: string) => (address.endsWith("@g.us") ? "group" : "direct");

export const makeWhatsAppUsage = Effect.gen(function* () {
  const service = Option.getOrUndefined(yield* Effect.serviceOption(AnalyticsService));
  return (action: Action, kind?: "direct" | "group", durationMs?: number) =>
    service === undefined
      ? Effect.void
      : service
          .record("feature.used", {
            feature: "whatsapp." + action,
            ...(kind ? { variant: kind } : {}),
            ...(durationMs !== undefined && durationMs >= 0 ? { durationMs } : {}),
          })
          .pipe(Effect.ignoreCause);
});
