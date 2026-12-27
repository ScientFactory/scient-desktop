import type { ScientAnalyticsUiEvent } from "@t3tools/contracts/scientAnalytics";
import * as Effect from "effect/Effect";

import type { PreparedConnection } from "../connection/model.ts";

import { executeScientEnvironmentHttpRequest } from "./scientEnvironmentHttp.ts";

const REQUEST_TIMEOUT_MS = 5_000;

export const getEnvironmentScientAnalyticsStatus = Effect.fn(
  "clientRuntime.state.getEnvironmentScientAnalyticsStatus",
)(function* (prepared: PreparedConnection) {
  return yield* executeScientEnvironmentHttpRequest({
    prepared: prepared,
    method: "GET",
    url: (urls) => urls.status(),
    timeoutMs: REQUEST_TIMEOUT_MS,
    group: "scientAnalytics",
    request: ({ client, headers }) => client.status({ headers }),
  });
});

export const recordEnvironmentScientAnalyticsEvent = Effect.fn(
  "clientRuntime.state.recordEnvironmentScientAnalyticsEvent",
)(function* (input: {
  readonly prepared: PreparedConnection;
  readonly event: ScientAnalyticsUiEvent;
}) {
  return yield* executeScientEnvironmentHttpRequest({
    prepared: input.prepared,
    method: "POST",
    url: (urls) => urls.record(),
    timeoutMs: REQUEST_TIMEOUT_MS,
    group: "scientAnalytics",
    request: ({ client, headers }) => client.record({ headers, payload: input.event }),
  });
});
