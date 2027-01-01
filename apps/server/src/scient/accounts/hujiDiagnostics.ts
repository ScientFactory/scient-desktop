import type { AccountsError, HujiTrialStop } from "@t3tools/contracts/scient/accounts";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import type { AnalyticsService } from "../../telemetry/AnalyticsService.ts";

/** One request, including preparation and persistence. Never attach the setup or a page. */
interface Trial {
  stage:
    | "prepare"
    | "sample_required"
    | "sample_mismatch"
    | "preflight"
    | HujiTrialStop
    | "dispatch"
    | "checking"
    | "open_timeout"
    | "conflict"
    | "timeout"
    | "refused"
    | "form_returned"
    | "unconfirmed"
    | "saving"
    | "saved";
  retry?: boolean;
  browser?: "desktop" | "managed";
  browserState?: "ready" | "installed" | "downloading" | "unpacking" | "unsupported" | "failed";
  reached?: "prepare" | "open" | "navigation" | "form" | "submit";
  purpose?: "first" | "replacement";
  timing: "unknown" | "explicit" | "sample" | "default";
  interval: 30 | 60 | "unknown";
  response: "none" | "form" | "challenge" | "refusal" | "other";
  refusalBefore: boolean;
  navigation: "unknown" | "same" | "changed";
}

export const HujiTrial = Context.Reference<Trial | undefined>("scient/accounts/HujiTrial", {
  defaultValue: () => undefined,
});

export function observeHujiTrial<A, E extends AccountsError, R>(
  analytics: AnalyticsService["Service"] | undefined,
  route: "guided" | "import",
  effect: Effect.Effect<A, E, R>,
) {
  return Effect.suspend(() => {
    const started = performance.now();
    const trial: Trial = {
      stage: "prepare",
      timing: "unknown",
      interval: "unknown",
      response: "none",
      refusalBefore: false,
      navigation: "unknown",
    };
    return effect.pipe(
      Effect.provideService(HujiTrial, trial),
      Effect.onExit((exit) => {
        if (Exit.isFailure(exit) && (trial.stage === "prepare" || trial.stage === "preflight")) {
          const failure = Cause.findErrorOption(exit.cause);
          if (Option.isSome(failure) && failure.value.reason === "conflict")
            trial.stage = "conflict";
        }
        const outcome = Exit.isSuccess(exit)
          ? trial.stage === "saved"
            ? "ok"
            : "error"
          : Cause.hasInterruptsOnly(exit.cause)
            ? "cancelled"
            : "error";
        const { stage, timing, interval, response, refusalBefore, navigation } = trial;
        return Effect.annotateCurrentSpan({
          "huji.route": route,
          "huji.stage": stage,
          "huji.outcome": outcome,
          "huji.timingSource": timing,
          "huji.interval": interval,
          "huji.response": response,
          "huji.refusalBefore": refusalBefore,
          "huji.navigation": navigation,
        }).pipe(
          Effect.andThen(
            () =>
              analytics?.record("feature.used", {
                feature: "accounts.huji_trial",
                ...(trial.retry !== undefined ? { retry: trial.retry } : {}),
                durationMs: Math.round(performance.now() - started),
                ...(trial.browser
                  ? { browser: trial.browser, purpose: trial.purpose, reached: trial.reached }
                  : {}),
                ...(trial.browserState ? { browserState: trial.browserState } : {}),
                variant: route,
                outcome,
                stage,
                timing,
                interval,
                response,
                refusalBefore,
                navigation,
              }) ?? Effect.void,
          ),
          Effect.ignoreCause(),
        );
      }),
      Effect.withSpan("Accounts.hujiTrial"),
    );
  });
}
