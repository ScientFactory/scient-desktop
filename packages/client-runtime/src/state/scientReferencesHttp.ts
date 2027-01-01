import * as Effect from "effect/Effect";

import type {
  ScientReferenceCheckRequest,
  ScientReferenceResolveRequest,
} from "@t3tools/contracts/scientReferences";

import type { PreparedConnection } from "../connection/model.ts";

import { executeScientEnvironmentHttpRequest } from "./scientEnvironmentHttp.ts";

const REQUEST_TIMEOUT_MS = 15_000;
// The server stops starting registry lookups after 90 seconds and then reports the rest.
const CHECK_TIMEOUT_MS = 120_000;
const RESOLVE_TIMEOUT_MS = 30_000;

export const listEnvironmentReferenceDocuments = Effect.fn(
  "clientRuntime.state.listEnvironmentReferenceDocuments",
)(function* (input: { readonly prepared: PreparedConnection; readonly root: string }) {
  return yield* executeScientEnvironmentHttpRequest({
    prepared: input.prepared,
    method: "POST",
    url: (urls) => urls.documents(),
    timeoutMs: REQUEST_TIMEOUT_MS,
    group: "scientReferences",
    request: ({ client, headers }) => client.documents({ headers, payload: { root: input.root } }),
  });
});

export const checkEnvironmentReferences = Effect.fn(
  "clientRuntime.state.checkEnvironmentReferences",
)(function* (input: { readonly prepared: PreparedConnection } & ScientReferenceCheckRequest) {
  return yield* executeScientEnvironmentHttpRequest({
    prepared: input.prepared,
    method: "POST",
    url: (urls) => urls.check(),
    timeoutMs: CHECK_TIMEOUT_MS,
    group: "scientReferences",
    request: ({ client, headers }) =>
      client.check({ headers, payload: { root: input.root, target: input.target } }),
  });
});

export const resolveEnvironmentReferences = Effect.fn(
  "clientRuntime.state.resolveEnvironmentReferences",
)(function* (input: { readonly prepared: PreparedConnection } & ScientReferenceResolveRequest) {
  const { prepared, ...payload } = input;
  return yield* executeScientEnvironmentHttpRequest({
    prepared,
    method: "POST",
    url: (urls) => urls.resolve(),
    timeoutMs: RESOLVE_TIMEOUT_MS,
    group: "scientReferences",
    request: ({ client, headers }) => client.resolve({ headers, payload }),
  });
});
