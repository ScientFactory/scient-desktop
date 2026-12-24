import * as Effect from "effect/Effect";

import type { PreparedConnection } from "../connection/model.ts";

import { executeScientEnvironmentHttpRequest } from "./scientEnvironmentHttp.ts";

const DEFAULT_SCIENT_PROJECT_REQUEST_TIMEOUT_MS = 10_000;

export const inspectEnvironmentScientProject = Effect.fn(
  "clientRuntime.state.inspectEnvironmentScientProject",
)(function* (input: {
  readonly prepared: PreparedConnection;
  readonly root: string;
  readonly timeoutMs?: number;
}) {
  return yield* executeScientEnvironmentHttpRequest({
    prepared: input.prepared,
    method: "POST",
    url: (urls) => urls.inspect(),
    timeoutMs: input.timeoutMs ?? DEFAULT_SCIENT_PROJECT_REQUEST_TIMEOUT_MS,
    group: "scientProject",
    request: ({ client, headers }) => client.inspect({ headers, payload: { root: input.root } }),
  });
});

export const initializeEnvironmentScientProject = Effect.fn(
  "clientRuntime.state.initializeEnvironmentScientProject",
)(function* (input: {
  readonly prepared: PreparedConnection;
  readonly root: string;
  readonly title?: string;
  readonly timeoutMs?: number;
}) {
  return yield* executeScientEnvironmentHttpRequest({
    prepared: input.prepared,
    method: "POST",
    url: (urls) => urls.initialize(),
    timeoutMs: input.timeoutMs ?? DEFAULT_SCIENT_PROJECT_REQUEST_TIMEOUT_MS,
    group: "scientProject",
    request: ({ client, headers }) =>
      client.initialize({
        headers,
        payload: {
          root: input.root,
          ...(input.title === undefined ? {} : { title: input.title }),
        },
      }),
  });
});

export const saveEnvironmentOfficeFile = Effect.fn("clientRuntime.state.saveEnvironmentOfficeFile")(
  function* (input: {
    readonly prepared: PreparedConnection;
    readonly cwd: string;
    readonly relativePath: string;
    readonly expectedRevision: string;
    readonly mutationId: string;
    readonly bytes: Uint8Array;
  }) {
    const payload = new FormData();
    payload.append("cwd", input.cwd);
    payload.append("relativePath", input.relativePath);
    payload.append("expectedRevision", input.expectedRevision);
    payload.append("mutationId", input.mutationId);
    payload.append("file", new Blob([new Uint8Array(input.bytes)]), "document.zip");
    return yield* executeScientEnvironmentHttpRequest({
      prepared: input.prepared,
      method: "POST",
      url: (urls) => urls.saveOffice(),
      timeoutMs: 120_000,
      group: "scientProject",
      request: ({ client, headers }) => client.saveOffice({ headers, payload }),
    });
  },
);
