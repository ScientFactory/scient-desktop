import * as Effect from "effect/Effect";

import type { ThreadId } from "@t3tools/contracts/baseSchemas";

import type { PreparedConnection } from "../connection/model.ts";

import { executeScientEnvironmentHttpRequest } from "./scientEnvironmentHttp.ts";

/**
 * Client for the Scient thread queue HTTP surface. Mirrors
 * `scientSourcesHttp.ts`; Scient-owned end to end. See
 * `docs/internals/scient-thread-queue.md`.
 */

const REQUEST_TIMEOUT_MS = 15_000;

export const listEnvironmentScientThreadQueue = Effect.fn(
  "clientRuntime.state.listEnvironmentScientThreadQueue",
)(function* (input: {
  readonly prepared: PreparedConnection;
  readonly threadId: ThreadId;
  readonly knownRevision?: number;
}) {
  return yield* executeScientEnvironmentHttpRequest({
    prepared: input.prepared,
    method: "POST",
    url: (urls) => urls.list(),
    timeoutMs: REQUEST_TIMEOUT_MS,
    group: "scientThreadQueue",
    request: ({ client, headers }) =>
      client.list({
        headers,
        payload: {
          threadId: input.threadId,
          ...(input.knownRevision !== undefined ? { knownRevision: input.knownRevision } : {}),
        },
      }),
  });
});
