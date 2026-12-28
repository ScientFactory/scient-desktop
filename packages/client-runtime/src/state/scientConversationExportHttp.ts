import * as Effect from "effect/Effect";

import type { ScientConversationExportRequest } from "@t3tools/contracts/scientConversationExport";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";

import type { PreparedConnection } from "../connection/model.ts";

import { executeScientEnvironmentHttpRequest } from "./scientEnvironmentHttp.ts";

/**
 * Client for Scient conversation export. Mirrors `scientThreadQueueHttp.ts`;
 * Scient-owned end to end. See `docs/internals/scient-conversation-export.md`.
 */

const PREPARE_TIMEOUT_MS = 30_000;
// A long conversation with attachments is read, written, and packaged in one request.
const EXPORT_TIMEOUT_MS = 180_000;

export const prepareEnvironmentConversationExport = Effect.fn(
  "clientRuntime.state.prepareEnvironmentConversationExport",
)(function* (input: { readonly prepared: PreparedConnection; readonly threadId: ThreadId }) {
  return yield* executeScientEnvironmentHttpRequest({
    prepared: input.prepared,
    method: "POST",
    url: (urls) => urls.prepare(),
    timeoutMs: PREPARE_TIMEOUT_MS,
    group: "scientConversationExport",
    request: ({ client, headers }) =>
      client.prepare({ headers, payload: { threadId: input.threadId } }),
  });
});

export const exportEnvironmentConversation = Effect.fn(
  "clientRuntime.state.exportEnvironmentConversation",
)(function* (input: {
  readonly prepared: PreparedConnection;
  readonly request: ScientConversationExportRequest;
}) {
  return yield* executeScientEnvironmentHttpRequest({
    prepared: input.prepared,
    method: "POST",
    url: (urls) => urls.export(),
    timeoutMs: EXPORT_TIMEOUT_MS,
    group: "scientConversationExport",
    request: ({ client, headers }) => client.export({ headers, payload: input.request }),
  });
});

export const prepareEnvironmentConversationWordDiagrams = Effect.fn(
  "clientRuntime.state.prepareEnvironmentConversationWordDiagrams",
)(function* (input: {
  readonly prepared: PreparedConnection;
  readonly request: ScientConversationExportRequest;
}) {
  return yield* executeScientEnvironmentHttpRequest({
    prepared: input.prepared,
    method: "POST",
    url: (urls) => urls.prepareWordDiagrams(),
    timeoutMs: EXPORT_TIMEOUT_MS,
    group: "scientConversationExport",
    request: ({ client, headers }) =>
      client.prepareWordDiagrams({ headers, payload: input.request }),
  });
});
