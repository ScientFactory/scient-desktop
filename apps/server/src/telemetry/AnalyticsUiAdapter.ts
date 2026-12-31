import type {
  ScientAnalyticsStatus,
  ScientAnalyticsUiEvent,
} from "@t3tools/contracts/scientAnalytics";
import * as Effect from "effect/Effect";
import * as SecureRandom from "effect/crypto/SecureRandom";
import type { AnalyticsService } from "./AnalyticsService.ts";
import type { AnalyticsAvailability } from "./ScientAnalytics.ts";

// The server records these operations itself; a UI copy would count them twice.
const SERVER_OBSERVED_OPERATIONS: ReadonlySet<string> = new Set([
  "compute-run",
  "compute-artifact",
  "latex-build",
  "source-import",
]);

// Accounts' browser observations (apps/web/src/scient/analytics/accountBrowserAnalytics.ts) often
// end long after they began, such as a sign-in window or a copied Google sign-in's lifetime.
const FENCED_FEATURES: ReadonlySet<string> = new Set([
  "accounts.google_signin.blocked",
  "accounts.browser_window",
  "accounts.huji_setup",
  "accounts.browser_import",
  "accounts.google_copy.checked",
  "accounts.google_copy.ended",
]);
// A person's answer to a prompt to repair a sign-in, recorded once the action settles.
// What an Office editor's session came to, which can end hours after it began.
const OFFICE_UI_EVENTS: ReadonlyArray<string> = [
  "office.opened",
  "office.session.started",
  "office.session.ended",
  "office.problem",
  "office.gave_up",
];
const FENCED_EVENTS: ReadonlySet<string> = new Set(["credential.repair", ...OFFICE_UI_EVENTS]);

/** Fence delayed UI outcomes across server restarts.
 * The random context never reaches the event contract, queue or gateway.
 */
export function makeAnalyticsUiAdapter(
  analytics: AnalyticsService["Service"],
  availability: AnalyticsAvailability,
) {
  let context: string | undefined;
  const status: Effect.Effect<ScientAnalyticsStatus, never, SecureRandom.SecureRandom> = Effect.gen(
    function* () {
      // Older clients still read a consent level; analytics is always on at the full level.
      if (!availability.available) return { available: false, consent: "off" };
      const current = { available: true, consent: "diagnostic" } as const;
      if (context === undefined) {
        const random = yield* SecureRandom.SecureRandom;
        context = yield* random.uuidV4().pipe(Effect.orElseSucceed(() => undefined));
      }
      return context === undefined
        ? current
        : { ...current, collectionContext: context, voiceLifecycleVersion: 2 as const };
    },
  );

  const record = Effect.fn("AnalyticsUiAdapter.record")(function* (event: ScientAnalyticsUiEvent) {
    // Run, child and recovery observations are exclusively server-side.
    if (
      event.name === "work.observed" &&
      ![
        "dictation",
        "experience",
        "voice",
        "navigation",
        "document",
        "attention",
        "agent_artifact",
        "artifact",
      ].includes(String(event.properties.signal))
    )
      return { accepted: false } as const;
    // Only the server can confirm a setup trial or save.
    if (
      event.name === "feature.used" &&
      (event.properties.feature === "accounts.huji_trial" ||
        event.properties.feature === "accounts.huji_profile")
    )
      return { accepted: false } as const;
    // The server alone says how the Office switches stand (OfficeSwitchAnalytics).
    if (event.name.startsWith("office.") && !OFFICE_UI_EVENTS.includes(event.name))
      return { accepted: false } as const;
    if (
      event.name.startsWith("voice.") ||
      event.name === "work.observed" ||
      event.name === "panel.viewed" ||
      event.name === "settings.viewed" ||
      event.name === "usage.viewed" ||
      event.name === "feature.viewed" ||
      event.name === "latex.visual.opened" ||
      event.name === "latex.visual.source-fallback" ||
      event.name === "usage.availability" ||
      event.name === "browser.site.viewed" ||
      FENCED_EVENTS.has(event.name) ||
      (event.name === "feature.used" && FENCED_FEATURES.has(String(event.properties.feature)))
    ) {
      const current = yield* status;
      if (
        event.collectionContext === undefined ||
        event.collectionContext !== current.collectionContext
      )
        return { accepted: false } as const;
    }
    if (event.name.startsWith("scient.operation.")) {
      const current = yield* status;
      if (
        event.collectionContext === undefined ||
        event.collectionContext !== current.collectionContext ||
        SERVER_OBSERVED_OPERATIONS.has(String(event.properties.operationKind))
      )
        return { accepted: false } as const;
    }
    yield* analytics.record(event.name, event.properties);
    return { accepted: true } as const;
  });

  return { status, record };
}
