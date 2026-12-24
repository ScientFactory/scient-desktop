import type { ProviderAuthState, ProviderSetupError } from "@t3tools/contracts/providerSetup";
import type { ProviderConnectionFailureReason } from "@t3tools/contracts/providerLifecycle";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import type { ProviderAuthController } from "@t3tools/provider-core/server/auth";
import type { ProviderConnectionActions } from "../../provider/ScientProviderInstanceSeams.ts";
import { ProviderConnectionActionError } from "./ProviderConnectionActions.ts";

const failure = (message: string, reason?: ProviderConnectionFailureReason) =>
  new ProviderConnectionActionError({
    message,
    ...(reason === undefined ? {} : { failureReason: reason }),
  });
const mapSetupError = (cause: ProviderSetupError, reason?: ProviderConnectionFailureReason) =>
  new ProviderConnectionActionError({
    message: cause.detail,
    cause,
    ...(reason === undefined ? {} : { failureReason: reason }),
  });
const terminal = (state: ProviderAuthState) =>
  state.phase === "succeeded" || state.phase === "failed" || state.phase === "cancelled";

/** Scient's lifecycle surface uses the instance's SDK auth and credential ownership. */
export const makeCursorSdkConnectionActions = Effect.fn("makeCursorSdkConnectionActions")(
  function* (controller: ProviderAuthController) {
    const random = yield* SecureRandom.SecureRandom;
    return {
      methods: ["cursor_browser"],
      start: Effect.fnUntraced(function* (method) {
        if (method !== "cursor_browser")
          return yield* failure("Grok Build does not support this sign-in method.", "start_failed");
        const owner = `scient-cursor-${yield* random.uuidV4()}`;
        const started = yield* Effect.acquireRelease(
          controller
            .start(owner)
            .pipe(Effect.mapError((cause) => mapSetupError(cause, "start_failed"))),
          (state) =>
            state.flowId ? controller.cancel(owner, state.flowId).pipe(Effect.ignore) : Effect.void,
        );
        const flowId = started.flowId;
        if (!flowId)
          return yield* failure("Grok Build did not start a sign-in flow.", "start_failed");

        const readState = (ready: (state: ProviderAuthState) => boolean) =>
          controller.subscribe(owner).pipe(
            Stream.mapEffect((state) =>
              state.flowId === flowId
                ? Effect.succeed(state)
                : Effect.fail(
                    failure("This Grok Build sign-in flow is no longer active.", "flow_stopped"),
                  ),
            ),
            Stream.filter(ready),
            Stream.runHead,
            Effect.flatMap(
              Option.match({
                onNone: () =>
                  Effect.fail(failure("The Grok Build sign-in flow stopped.", "flow_stopped")),
                onSome: Effect.succeed,
              }),
            ),
          );
        const ensureSuccess = (state: ProviderAuthState) =>
          state.phase === "succeeded"
            ? Effect.void
            : Effect.fail(
                failure(
                  state.message ?? "Grok Build sign-in did not finish.",
                  state.phase === "failed"
                    ? (state.failureReason ?? "provider_failed")
                    : "flow_stopped",
                ),
              );
        const first = yield* readState(
          (state) =>
            (state.phase === "waiting" && state.authorizationUrl !== null) ||
            state.phase === "verifying" ||
            terminal(state),
        ).pipe(
          Effect.timeoutOrElse({
            duration: "30 seconds",
            orElse: () =>
              Effect.fail(
                failure("Grok Build did not provide a sign-in page. Try again.", "no_signin_page"),
              ),
          }),
        );
        if (terminal(first)) yield* ensureSuccess(first);
        return {
          initialStatus: first.authorizationUrl ? "waiting_for_browser" : "verifying",
          ...(first.authorizationUrl
            ? {
                authorizationUrl: first.authorizationUrl,
                authorizationUrlKind: "primary" as const,
              }
            : {}),
          waitForCompletion: readState(terminal).pipe(Effect.flatMap(ensureSuccess)),
          cancel: controller
            .cancel(owner, flowId)
            .pipe(Effect.asVoid, Effect.mapError(mapSetupError)),
        };
      }),
      disconnect: controller
        .logout(Effect.void)
        .pipe(Effect.asVoid, Effect.mapError(mapSetupError)),
    } satisfies ProviderConnectionActions;
  },
);
