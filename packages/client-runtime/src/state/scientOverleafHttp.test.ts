import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { PrimaryConnectionTarget, type PreparedConnection } from "../connection/model.ts";
import { layerRemoteHttpClient } from "../rpc/http.ts";
import { syncEnvironmentOverleaf, undoEnvironmentOverleafSend } from "./scientOverleafHttp.ts";

const TARGET = new PrimaryConnectionTarget({
  environmentId: EnvironmentId.make("environment-1"),
  label: "Test environment",
  httpBaseUrl: "https://environment.example.test",
  wsBaseUrl: "wss://environment.example.test",
});

const PREPARED: PreparedConnection = {
  environmentId: TARGET.environmentId,
  label: TARGET.label,
  httpBaseUrl: TARGET.httpBaseUrl,
  socketUrl: "wss://environment.example.test/ws",
  httpAuthorization: null,
  target: TARGET,
};

/** A server that records each request and answers with `body`. */
function recordingFetch(body: unknown) {
  const requests: Array<{ readonly url: string; readonly body: unknown }> = [];
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    requests.push({ url: request.url, body: await request.json() });
    return Response.json(body);
  }) satisfies typeof fetch;
  return { fetchFn, requests };
}

describe("scientOverleafHttp", () => {
  it.effect(
    "posts a sync with its workspace, link, request ID, choices and the reviewed tree",
    () =>
      Effect.gen(function* () {
        const server = recordingFetch({
          _tag: "unsettled",
          reason: "folder-kept-changing",
          retried: false,
          settled: null,
        });
        const result = yield* syncEnvironmentOverleaf({
          prepared: PREPARED,
          request: {
            workspaceRoot: "/work/project",
            connectionId: "c1",
            requestId: "request-1",
            choices: [{ key: "k", choice: "markers" }],
            reviewedRemote: "a".repeat(40),
          },
        }).pipe(Effect.provide(layerRemoteHttpClient(server.fetchFn)));
        expect(result).toEqual({
          _tag: "unsettled",
          reason: "folder-kept-changing",
          retried: false,
          settled: null,
        });
        expect(server.requests).toEqual([
          {
            url: "https://environment.example.test/api/scient/overleaf/v1/sync",
            body: {
              workspaceRoot: "/work/project",
              connectionId: "c1",
              requestId: "request-1",
              choices: [{ key: "k", choice: "markers" }],
              reviewedRemote: "a".repeat(40),
            },
          },
        ]);
      }),
  );

  it.effect("posts an undo with its send number, and reads what it put back", () =>
    Effect.gen(function* () {
      const server = recordingFetch({
        _tag: "undone",
        restored: ["main.tex"],
        removed: [],
        recreated: [],
        skipped: [{ path: "notes.tex", reason: "changed" }],
        outcome: "replan",
        sync: { _tag: "cancelled", stage: "before-prepare", retried: false, settled: null },
      });
      const result = yield* undoEnvironmentOverleafSend({
        prepared: PREPARED,
        request: {
          workspaceRoot: "/work/project",
          connectionId: "c1",
          requestId: "request-1",
          attemptNumber: 4,
        },
      }).pipe(Effect.provide(layerRemoteHttpClient(server.fetchFn)));
      expect(result).toMatchObject({
        _tag: "undone",
        outcome: "replan",
        sync: { _tag: "cancelled" },
      });
      expect(server.requests).toEqual([
        {
          url: "https://environment.example.test/api/scient/overleaf/v1/undo",
          body: {
            workspaceRoot: "/work/project",
            connectionId: "c1",
            requestId: "request-1",
            attemptNumber: 4,
          },
        },
      ]);
    }),
  );

  it.effect("keeps the server's typed refusal, with its fixed reason", () =>
    Effect.gen(function* () {
      const fetchFn = (async () =>
        Response.json(
          {
            _tag: "ScientOverleafOperationError",
            reason: "access-denied",
            message:
              "Overleaf refused the token, or this account has no Git access to the project.",
          },
          { status: 409 },
        )) satisfies typeof fetch;
      const failure = yield* syncEnvironmentOverleaf({
        prepared: PREPARED,
        request: { workspaceRoot: "/work/project", connectionId: "c1", requestId: "request-1" },
      }).pipe(Effect.provide(layerRemoteHttpClient(fetchFn)), Effect.flip);
      expect(failure._tag).toBe("ScientOverleafOperationError");
      expect(failure).toMatchObject({ reason: "access-denied" });
    }),
  );
});
