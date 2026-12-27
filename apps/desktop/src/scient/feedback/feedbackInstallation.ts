import {
  DESKTOP_UPDATE_FACTS_HTTP_PATH,
  DesktopUpdateFactsHttpResponse,
} from "@t3tools/contracts/resourceTelemetry";
import { FeedbackInstallationId } from "@t3tools/contracts/scient/feedback";
import { feedbackInstallationId } from "@t3tools/shared/scientFeedbackInstallation";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as DesktopBackendPool from "../../backend/DesktopBackendPool.ts";
import * as DesktopLocalEnvironmentAuth from "../../backend/DesktopLocalEnvironmentAuth.ts";

const isInstallationId = Schema.is(FeedbackInstallationId);

export const makeFeedbackInstallationReader = Effect.fn("DesktopFeedback.installationReader")(
  function* (
    environment: { readonly platform: NodeJS.Platform; readonly stateDir: string },
    enabled: boolean,
  ) {
    if (!enabled) return Effect.undefined;
    const local = Effect.sync(() => feedbackInstallationId(environment.stateDir, true));
    if (environment.platform !== "win32") return local;

    const primary = yield* (yield* DesktopBackendPool.DesktopBackendPool).primary;
    const auth = yield* DesktopLocalEnvironmentAuth.DesktopLocalEnvironmentAuth;
    const http = yield* HttpClient.HttpClient;
    return Effect.gen(function* () {
      // A WSL-only primary has its own outbox. Never fall back to a stale Windows installation.
      const config = yield* primary.currentConfig;
      if (Option.isNone(config)) return undefined;
      if (config.value.bootstrap.desktopTelemetryControlFd !== undefined) return yield* local;
      if (!(yield* primary.snapshot).ready) return undefined;
      const token = yield* auth.getBearerToken;
      const response = yield* http.execute(
        HttpClientRequest.post(
          new URL(DESKTOP_UPDATE_FACTS_HTTP_PATH, config.value.httpBaseUrl),
        ).pipe(
          HttpClientRequest.bearerToken(token),
          HttpClientRequest.bodyJsonUnsafe({ facts: [], includeInstallationId: true }),
        ),
      );
      if (response.status === 401) yield* auth.forgetBearerToken(token);
      if (response.status !== 200) return undefined;
      const { installationId } = yield* HttpClientResponse.schemaBodyJson(
        DesktopUpdateFactsHttpResponse,
      )(response);
      return isInstallationId(installationId) ? installationId : undefined;
    }).pipe(
      Effect.timeout("1 second"),
      Effect.orElseSucceed(() => undefined),
    );
  },
);
