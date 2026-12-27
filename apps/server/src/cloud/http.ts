import {
  AuthRelayReadScope,
  AuthRelayConfigureScope,
  AuthRelayWriteScope,
} from "@t3tools/contracts/auth";
import {
  EnvironmentCloudEndpointUnavailableError,
  EnvironmentHttpApi,
} from "@t3tools/contracts/environmentHttp";
import {
  EnvironmentHttpBadRequestError,
  EnvironmentHttpConflictError,
  EnvironmentHttpForbiddenError,
  EnvironmentHttpInternalServerError,
  EnvironmentHttpUnauthorizedError,
} from "@t3tools/contracts/environmentConnectHttp";
import { SCIENT_DESKTOP_IDENTITY } from "@t3tools/shared/scientDesktopIdentity";
import * as Stream from "effect/Stream";
import * as Effect from "effect/Effect";
// SCIENT-FORK:START — scient/connect
import * as Option from "effect/Option";
// SCIENT-FORK:END
import * as HttpEffect from "effect/http/HttpEffect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import { requireEnvironmentScope } from "../auth/http.ts";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ManagedLimits from "../policy/managedLimits.ts";
// SCIENT-FORK:START — leaving Connect turns Cloud copy off.
import { ServerSettingsService } from "../serverSettings.ts";
// SCIENT-FORK:END
import * as CloudLink from "./CloudLink.ts";
import * as ConnectReachability from "./ConnectReachability.ts";
import type { RelayRequestError } from "./relayResponse.ts";
import { traceRelayRequest } from "./traceRelayRequest.ts";
// SCIENT-FORK:START — a computer turned off in Scient Connect takes no late links.
import { ScientConnectHost } from "../scient/connect/ScientConnectHost.ts";
// SCIENT-FORK:END

// SCIENT-FORK:START — cloud routes follow Scient Connect's identity switch or an explicit opt-in.
export const isScientCloudIntegrationDisabled = (
  env: Readonly<Record<string, string | undefined>> = process.env,
) => {
  const explicitCloudOptIn =
    env.SCIENT_NEXT_CLOUD_ENABLED === "true" ||
    (env.NODE_ENV === "test" && env.SCIENT_NEXT_CLOUD_ROUTE_TEST === "true");
  return (
    SCIENT_DESKTOP_IDENTITY.safetyEnvelopeEnabled &&
    !SCIENT_DESKTOP_IDENTITY.cloudEnabled &&
    !explicitCloudOptIn
  );
};

const cloudIntegrationDisabled = () =>
  Effect.fail(
    new EnvironmentHttpInternalServerError({
      message: "Cloud integration is disabled by the current Scient safety policy.",
    }),
  );

// SCIENT-FORK:END

const CLOUD_CREDENTIAL_RESPONSE_HEADERS = {
  "cache-control": "no-store",
  pragma: "no-cache",
} as const;

const appendCloudCredentialResponseHeaders = HttpEffect.appendPreResponseHandler(
  (_request, response) =>
    Effect.succeed(HttpServerResponse.setHeaders(response, CLOUD_CREDENTIAL_RESPONSE_HEADERS)),
);

const internalServerError = (error: { readonly message: string }, cause: unknown) =>
  Effect.logError(error.message, { cause }).pipe(
    Effect.andThen(Effect.fail(new EnvironmentHttpInternalServerError({ message: error.message }))),
  );

const relayFailure = (error: RelayRequestError) => {
  const message = error.message;
  switch (error.rejection) {
    case "unauthorized":
      return Effect.fail(new EnvironmentHttpUnauthorizedError({ message }));
    case "forbidden":
      return Effect.fail(new EnvironmentHttpForbiddenError({ message }));
    case "rejected":
      return Effect.fail(new EnvironmentHttpBadRequestError({ message }));
    case "unavailable":
      return Effect.fail(new EnvironmentHttpInternalServerError({ message }));
  }
};

const badRequest = (error: { readonly message: string }) =>
  Effect.fail(new EnvironmentHttpBadRequestError({ message: error.message }));
const unauthorized = (error: { readonly message: string }) =>
  Effect.fail(new EnvironmentHttpUnauthorizedError({ message: error.message }));
const conflict = (error: { readonly message: string }) =>
  Effect.fail(new EnvironmentHttpConflictError({ message: error.message }));

const connectErrorCases = {
  CloudLinkRelayConfigInvalidError: badRequest,
  CloudLinkOriginInvalidError: badRequest,
  CloudLinkNotLinkedError: badRequest,
  CloudLinkAccountMismatchError: conflict,
  CloudLinkAuthorizationMissingError: unauthorized,
  CloudLinkProofRejectedError: unauthorized,
  CloudLinkProofReplayedError: conflict,
  // Not a 401: the proof may be valid under a key this host has not discovered yet.
  CloudLinkProofUnavailableError: (error: CloudLink.CloudLinkProofUnavailableError) =>
    Effect.fail(new EnvironmentHttpInternalServerError({ message: error.message })),
  CloudLinkTunnelSupersededError: conflict,
  ManagedPolicyRefusedError: (error: ManagedLimits.ManagedPolicyRefusedError) =>
    Effect.fail(new EnvironmentHttpForbiddenError({ message: error.message })),
  CloudLinkInternalError: (error: CloudLink.CloudLinkInternalError) =>
    internalServerError(error, error.cause),
  RelayRequestError: relayFailure,
} as const;

type ConnectFailure =
  | Exclude<CloudLink.CloudLinkError, CloudLink.CloudLinkEndpointUnavailableError>
  | EnvironmentAuth.ServerAuthInternalError
  | ManagedLimits.ManagedPolicyRefusedError
  | RelayRequestError;

const toHttpError = <A, R>(effect: Effect.Effect<A, ConnectFailure, R>) =>
  effect.pipe(
    Effect.catchTags(connectErrorCases),
    Effect.catchIf(EnvironmentAuth.isServerAuthInternalError, (error) =>
      internalServerError(error, error),
    ),
  );

const toHttpErrorOrUnavailable = <A, R>(
  effect: Effect.Effect<A, ConnectFailure | CloudLink.CloudLinkEndpointUnavailableError, R>,
) =>
  effect.pipe(
    Effect.catchTags({
      ...connectErrorCases,
      CloudLinkEndpointUnavailableError: (error) =>
        Effect.fail(
          new EnvironmentCloudEndpointUnavailableError({
            message: error.message,
            endpointRuntimeStatus: error.endpointRuntimeStatus,
          }),
        ),
    }),
    Effect.catchIf(EnvironmentAuth.isServerAuthInternalError, (error) =>
      internalServerError(error, error),
    ),
  );

export const layer = HttpApiBuilder.group(
  EnvironmentHttpApi,
  "connect",
  Effect.fnUntraced(function* (handlers) {
    // SCIENT-FORK:START — new upstream routes must not bypass the dormant cloud guard.
    if (isScientCloudIntegrationDisabled()) {
      return handlers
        .handle("linkProof", () => cloudIntegrationDisabled())
        .handle("relayConfig", () => cloudIntegrationDisabled())
        .handle("linkState", () => cloudIntegrationDisabled())
        .handle("checkReachability", () => cloudIntegrationDisabled())
        .handle("disconnectHost", () => cloudIntegrationDisabled())
        .handle("unlink", () => cloudIntegrationDisabled())
        .handle("dropRevokedLink", () => cloudIntegrationDisabled())
        .handle("preferences", () => cloudIntegrationDisabled())
        .handle("liveActivityPreference", () => cloudIntegrationDisabled())
        .handle("health", () => cloudIntegrationDisabled())
        .handle("t3MintCredential", () => cloudIntegrationDisabled());
    }

    // SCIENT-FORK:END

    const cloudLink = yield* CloudLink.CloudLink;
    const reachability = yield* ConnectReachability.ConnectReachability;
    // SCIENT-FORK:START — a computer turned off in Scient Connect takes no late links.
    // The journal rechecks admission at reservation and installation.
    const connectHost = yield* Effect.serviceOption(ScientConnectHost);
    const applyWhileOn = <A, E, R>(apply: Effect.Effect<A, E, R>) =>
      connectHost._tag === "None"
        ? apply
        : connectHost.value.whileOn(apply).pipe(
            Effect.flatMap(
              Option.match({
                onSome: (result) => Effect.succeed(result),
                onNone: () =>
                  Effect.fail(
                    new EnvironmentHttpConflictError({
                      message:
                        "Scient Connect is turned off on this computer. Turn it on in Settings > Sharing & access.",
                    }),
                  ),
              }),
            ),
          );
    // SCIENT-FORK:END
    // SCIENT-FORK:START — the computer left the account, so it stops copying to it; copies stay.
    const settings = yield* Effect.serviceOption(ServerSettingsService);
    const stopCloudCopy =
      settings._tag === "Some"
        ? settings.value.updateSettings({ scientCloudSyncEnabled: false }).pipe(Effect.ignore)
        : Effect.void;
    // SCIENT-FORK:END
    return (
      handlers
        .handle("linkProof", ({ payload }) =>
          Effect.gen(function* () {
            yield* requireEnvironmentScope(AuthRelayConfigureScope);
            // SCIENT-FORK:START — an Off computer signs no proof, so the relay never provisions for it.
            const proof = yield* applyWhileOn(toHttpError(cloudLink.linkProof(payload)));
            // SCIENT-FORK:END
            yield* appendCloudCredentialResponseHeaders;
            return proof;
          }),
        )
        .handle("relayConfig", ({ payload }) =>
          Effect.gen(function* () {
            yield* requireEnvironmentScope(AuthRelayConfigureScope);
            // SCIENT-FORK:START — a computer turned off in Scient Connect takes no late links.
            return yield* applyWhileOn(
              toHttpErrorOrUnavailable(cloudLink.applyRelayConfig(payload)),
            );
            // SCIENT-FORK:END
          }),
        )
        .handle("linkState", () =>
          Effect.gen(function* () {
            const principal = yield* requireEnvironmentScope(AuthRelayReadScope);
            const state = yield* toHttpError(cloudLink.linkState());
            // Linking also writes relay preferences, so configure alone cannot finish it.
            // SCIENT-FORK:START — a computer turned off in Scient Connect is turned on only here.
            const onHere =
              connectHost._tag === "None" ||
              Option.isSome(yield* connectHost.value.whileOn(Effect.void));
            // SCIENT-FORK:END
            const linkableHere =
              onHere &&
              principal.scopes.has(AuthRelayConfigureScope) &&
              principal.scopes.has(AuthRelayWriteScope);
            return { ...state, linkableHere };
          }),
        )
        .handle("checkReachability", () =>
          requireEnvironmentScope(AuthRelayReadScope).pipe(Effect.andThen(reachability.check)),
        )
        .handle("disconnectHost", () =>
          Effect.gen(function* () {
            const caller = yield* requireEnvironmentScope(AuthRelayWriteScope);
            if (caller.subject !== "cli")
              return yield* new EnvironmentHttpConflictError({
                message: "Use the local Scient CLI to disconnect this host.",
              });
            if (Option.isSome(connectHost)) {
              const status = yield* connectHost.value
                .turnOff({})
                .pipe(
                  Effect.mapError((e) => new EnvironmentHttpConflictError({ message: e.message })),
                );
              if (status.managed)
                return {
                  ok: true,
                  hostReporting: true,
                  endpointRuntimeStatus: {
                    status: status.shutdown === "stopped" ? "disabled" : "stopping",
                  },
                };
            }
            return yield* toHttpError(cloudLink.unlink()).pipe(Effect.tap(() => stopCloudCopy));
          }),
        )
        .handle("unlink", () =>
          requireEnvironmentScope(AuthRelayWriteScope).pipe(
            Effect.andThen(
              Effect.gen(function* () {
                if (Option.isSome(connectHost)) {
                  const status = yield* connectHost.value.status.pipe(Stream.runHead);
                  if (Option.isSome(status) && status.value.managed)
                    return yield* new EnvironmentHttpConflictError({
                      message: "Update Scient or turn off Scient Connect on the computer.",
                    });
                }
                return yield* toHttpError(cloudLink.unlink());
              }),
            ),
            // SCIENT-FORK:START
            Effect.tap(() => stopCloudCopy),
            // SCIENT-FORK:END
          ),
        )
        // SCIENT-FORK:START — Scient Accounts: the CLI's drop of a revoked link, in the relay's turn.
        .handle("dropRevokedLink", () =>
          requireEnvironmentScope(AuthRelayWriteScope).pipe(
            Effect.andThen(toHttpError(cloudLink.dropRevokedLink())),
            Effect.map((dropped) => ({ dropped })),
          ),
        )
        // SCIENT-FORK:END
        .handle("preferences", ({ payload }) =>
          requireEnvironmentScope(AuthRelayWriteScope).pipe(
            Effect.andThen(
              Effect.gen(function* () {
                if (!payload.field && Option.isSome(connectHost)) {
                  const current = yield* connectHost.value.status.pipe(Stream.runHead);
                  if (Option.isSome(current) && current.value.managed)
                    return yield* new EnvironmentHttpConflictError({
                      message:
                        "Update Scient before changing Agent activity or webhook settings on this computer.",
                    });
                }
                return yield* toHttpError(cloudLink.updatePreferences(payload));
              }),
            ),
          ),
        )
        .handle("liveActivityPreference", ({ payload }) =>
          requireEnvironmentScope(AuthRelayWriteScope).pipe(
            Effect.andThen(
              toHttpError(cloudLink.updateLiveActivityPreference(payload.liveActivitiesEnabled)),
            ),
          ),
        )
        .handle("health", ({ payload }) =>
          toHttpError(cloudLink.answerHealthRequest(payload)).pipe(
            Effect.tap(() => appendCloudCredentialResponseHeaders),
          ),
        )
        .handle("t3MintCredential", ({ payload }) =>
          traceRelayRequest(
            toHttpError(cloudLink.mintCredential(payload)).pipe(
              Effect.tap(() => appendCloudCredentialResponseHeaders),
            ),
          ),
        )
    );
  }),
);
