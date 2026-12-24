import { listEnvironmentScientThreadQueue } from "./scientThreadQueueHttp.ts";
import { uploadEnvironmentMarkdownImage } from "./scientMarkdownHttp.ts";
import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  ORCHESTRATION_PROTOCOL_HEADER,
  ORCHESTRATION_PROTOCOL_VERSION_TEXT,
} from "@t3tools/contracts/environment";
import {
  OrchestrationV2ShellSnapshotJson,
  OrchestrationV2ThreadDetailSnapshot,
} from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import type * as HttpClient from "effect/http/HttpClient";

import * as RemoteEnvironmentAuthorization from "../authorization/service.ts";
import { RelayConnectionTarget, type PreparedConnection } from "../connection/model.ts";
import * as ManagedRelay from "../relay/managedRelay.ts";
import { ManagedRelayDpopSigner } from "../relay/managedRelay.ts";
import { type RemoteEnvironmentRequestError } from "../rpc/http.ts";
import * as RpcHttp from "../rpc/http.ts";
import * as PullRequestDiffLoader from "./pullRequestDiffHttp.ts";
import { fetchEnvironmentShellSnapshot } from "./shellSnapshotHttp.ts";
import { v2Projection } from "./orchestrationV2TestFixtures.ts";
import { v2ShellSnapshot } from "./orchestrationV2TestFixtures.ts";

const encodeShellSnapshot = Schema.encodeEffect(OrchestrationV2ShellSnapshotJson);

const TARGET = new RelayConnectionTarget({
  environmentId: EnvironmentId.make("environment-1"),
  label: "Remote environment",
});
const PREPARED: PreparedConnection = {
  environmentId: TARGET.environmentId,
  label: TARGET.label,
  httpBaseUrl: "https://previous.example.test",
  socketUrl: "wss://previous.example.test/ws",
  httpAuthorization: { _tag: "Dpop", accessToken: "expired-token", expiresAtEpochMs: 0 },
  target: TARGET,
};
const CURRENT_ORIGIN = "https://current.example.test";
const RENEWED_ORIGIN = "https://renewed.example.test";
const THREAD = {
  snapshotSequence: 2,
  projection: v2Projection,
} satisfies OrchestrationV2ThreadDetailSnapshot;

const THREAD_QUEUE = {
  threadId: THREAD.projection.thread.id,
  revision: 1,
  items: [],
};
const MARKDOWN_IMAGE = {
  relativePath: "assets/figure.png",
  markdownSource: "assets/figure.png",
  mediaType: "image/png",
  byteLength: 3,
  revision: "image-revision",
};

function credentialRejectedResponse(reason = "invalid_credential") {
  return Response.json(
    {
      _tag: "EnvironmentAuthInvalidError",
      code: "auth_invalid",
      reason,
      traceId: "trace-rejected",
    },
    { status: 401 },
  );
}

function makeHarness(reply: (requestNumber: number) => Response | Promise<Response>) {
  const calls: Array<{ readonly url: string; readonly init: RequestInit }> = [];
  const authorizations: Array<
    Parameters<
      RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization["Service"]["authorizeDpopHttp"]
    >[0]
  > = [];
  const proofs: Array<ManagedRelay.ManagedRelayDpopProofInput> = [];
  const remoteAuthorization = RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization.of({
    authorizeBearer: () => Effect.die("Unexpected bearer connection preparation."),
    authorizeDpop: () => Effect.die("HTTP requests must not prepare a WebSocket connection."),
    authorizeDirectDpop: () => Effect.die("HTTP requests must not prepare a WebSocket connection."),
    authorizeDirectDpopHttp: () => Effect.die("Unexpected direct DPoP authorization."),
    authorizeDpopHttp: (input) =>
      Effect.sync(() => {
        authorizations.push(input);
        const rejected = input.rejectedAccessToken !== undefined;
        return {
          environmentId: TARGET.environmentId,
          label: TARGET.label,
          httpBaseUrl: rejected ? RENEWED_ORIGIN : CURRENT_ORIGIN,
          httpAuthorization: {
            _tag: "Dpop" as const,
            accessToken: rejected ? "renewed-token" : "current-token",
            expiresAtEpochMs: 3_600_000,
          },
        };
      }),
    rememberCheckedDescriptor: () => Effect.void,
    renewDpopBeforeExpiry: () => Effect.die("HTTP requests must not renew a socket's token."),
  });
  const signer = ManagedRelay.ManagedRelayDpopSigner.of({
    thumbprint: Effect.succeed("test-thumbprint"),
    createProof: (input) =>
      Effect.sync(() => {
        proofs.push(input);
        return `proof-${proofs.length}`;
      }),
  });
  const fetchFn: typeof fetch = async (request, init) => {
    calls.push({ url: String(request), init: init ?? {} });
    return reply(calls.length);
  };
  return {
    calls,
    authorizations,
    proofs,
    remoteAuthorization,
    input: {
      prepared: PREPARED,
      signer: Option.some(signer),
      remoteAuthorization: Option.some(remoteAuthorization),
    },
    httpLayer: RpcHttp.layerRemoteHttpClient(fetchFn),
  };
}

type HttpInput = ReturnType<typeof makeHarness>["input"];
const SCIENT_LOADERS: ReadonlyArray<{
  readonly name: string;
  readonly method: string;
  readonly path: string;
  readonly response: unknown;
  readonly expected: unknown;
  readonly load: (
    input: HttpInput,
  ) => Effect.Effect<
    unknown,
    RemoteEnvironmentRequestError | PullRequestDiffLoader.PullRequestDiffCredentialRejectedError,
    HttpClient.HttpClient
  >;
}> = [
  {
    name: "Scient thread queue",
    method: "POST",
    path: "/api/scient/thread-queue/v2/list",
    response: THREAD_QUEUE,
    expected: THREAD_QUEUE,
    load: (input: HttpInput) =>
      listEnvironmentScientThreadQueue({
        prepared: input.prepared,
        threadId: THREAD.projection.thread.id,
      }).pipe(
        Effect.provideService(ManagedRelayDpopSigner, Option.getOrThrow(input.signer)),
        Effect.provideService(
          RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization,
          Option.getOrThrow(input.remoteAuthorization),
        ),
      ),
  },
  {
    name: "Scient Markdown image upload",
    method: "POST",
    path: "/api/scient/markdown/images/upload",
    response: MARKDOWN_IMAGE,
    expected: MARKDOWN_IMAGE,
    load: (input: HttpInput) =>
      uploadEnvironmentMarkdownImage({
        prepared: input.prepared,
        cwd: "/workspace",
        documentRelativePath: "notes.md",
        file: new Blob(["png"], { type: "image/png" }),
        fileName: "figure.png",
      }).pipe(
        Effect.provideService(ManagedRelayDpopSigner, Option.getOrThrow(input.signer)),
        Effect.provideService(
          RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization,
          Option.getOrThrow(input.remoteAuthorization),
        ),
      ),
  },
];

describe("authenticated Scient environment HTTP requests", () => {
  it.effect.each(SCIENT_LOADERS)(
    "uses current relay authorization and endpoint for $name",
    (loader) =>
      Effect.gen(function* () {
        const harness = makeHarness(() => Response.json(loader.response));
        const result = yield* loader.load(harness.input).pipe(Effect.provide(harness.httpLayer));

        expect(result).toEqual(loader.expected);
        expect(harness.calls).toHaveLength(1);
        const call = harness.calls[0]!;
        const url = new URL(call.url);
        expect(url.origin).toBe(CURRENT_ORIGIN);
        expect(url.pathname).toBe(loader.path);
        expect(call.init.method).toBe(loader.method);
        expect(new Headers(call.init.headers).get("authorization")).toBe("DPoP current-token");
        expect(new Headers(call.init.headers).get("dpop")).toBe("proof-1");
        expect(call.init.credentials).toBeUndefined();
        if (loader.path.startsWith("/api/orchestration/")) {
          expect(new Headers(call.init.headers).get(ORCHESTRATION_PROTOCOL_HEADER)).toBe(
            ORCHESTRATION_PROTOCOL_VERSION_TEXT,
          );
        }
        expect(harness.authorizations).toEqual([{ expectedEnvironmentId: TARGET.environmentId }]);
        // The proof signs exactly the URL sent; signers drop the query for `htu`.
        expect(harness.proofs).toEqual([
          { method: loader.method, url: call.url, accessToken: "current-token" },
        ]);
        if (loader.name === "older thread history") {
          expect(url.searchParams.get("cursor")).toBe("older-page");
        }
        expect(PREPARED.httpAuthorization).toMatchObject({ accessToken: "expired-token" });
      }),
  );

  // MCP-created thread ids contain ":", which the request path percent-encodes.
  // The DPoP proof must sign the URL that is actually sent, or the environment
  // rejects it as a URL mismatch.

  it.effect(
    "recovers shell authorization before deferring unreadable PR badges independently of rows",
    () =>
      Effect.gen(function* () {
        const shell = yield* encodeShellSnapshot(v2ShellSnapshot);
        const link = {
          host: "github.com",
          repository: "ScientFactory/scient-desktop",
          number: 472,
          url: "https://github.com/ScientFactory/scient-desktop/pull/472",
          source: "agent",
          linkedAt: "2026-10-08T00:00:00.000Z",
          snapshot: null,
          stack: null,
        };
        const harness = makeHarness((attempt) =>
          attempt === 1
            ? credentialRejectedResponse()
            : Response.json({
                ...shell,
                threads: [
                  {
                    ...shell.threads[0]!,
                    title: "Unreadable badge",
                    pullRequests: [{ invalid: true }],
                  },
                  {
                    ...shell.threads[0]!,
                    id: "other-thread",
                    title: "Valid badge",
                    pullRequests: [link],
                  },
                ],
              }),
        );
        const answer = yield* fetchEnvironmentShellSnapshot(harness.input).pipe(
          Effect.provide(harness.httpLayer),
        );
        // A request without `resumeFrom` always answers a full snapshot.
        if ("resumable" in answer) throw new Error("expected a full shell snapshot");
        const rows = answer;
        expect(rows.threads.map((thread) => thread.title)).toEqual([
          "Unreadable badge",
          "Valid badge",
        ]);
        expect(rows.threads.every((thread) => thread.pullRequests === undefined)).toBe(true);
        expect(harness.calls).toHaveLength(2);
        expect(harness.authorizations[1]).toEqual({
          expectedEnvironmentId: TARGET.environmentId,
          rejectedAccessToken: "current-token",
        });
        expect(new Headers(harness.calls[1]!.init.headers).get("authorization")).toBe(
          "DPoP renewed-token",
        );
        const fill = yield* rows.loadPullRequests!.pipe(Effect.forkChild);
        yield* TestClock.adjust("1 millis");
        const links = yield* Fiber.join(fill);
        expect(links.get(rows.threads[0]!.id)).toBeUndefined();
        expect(links.get(rows.threads[1]!.id)).toEqual([link]);
      }),
  );

  it.effect.each(SCIENT_LOADERS)(
    "retries $name once after credential rejection without losing the payload",
    (loader) =>
      Effect.gen(function* () {
        const harness = makeHarness((attempt) =>
          attempt === 1 ? credentialRejectedResponse() : Response.json(loader.response),
        );
        const result = yield* loader.load(harness.input).pipe(Effect.provide(harness.httpLayer));
        expect(result).toEqual(loader.response);
        expect(harness.calls.map((call) => call.url)).toEqual([
          CURRENT_ORIGIN + loader.path,
          RENEWED_ORIGIN + loader.path,
        ]);
        expect(harness.authorizations).toEqual([
          { expectedEnvironmentId: TARGET.environmentId },
          { expectedEnvironmentId: TARGET.environmentId, rejectedAccessToken: "current-token" },
        ]);
        for (const call of harness.calls) {
          if (loader.name === "Scient thread queue") {
            expect(yield* Effect.promise(() => new Response(call.init.body).json())).toEqual({
              threadId: THREAD.projection.thread.id,
            });
          } else {
            const form = call.init.body as FormData;
            expect(form.get("cwd")).toBe("/workspace");
            expect(form.get("documentRelativePath")).toBe("notes.md");
            expect(form.get("file")).toBeInstanceOf(Blob);
            expect(yield* Effect.promise(() => (form.get("file") as Blob).text())).toBe("png");
          }
        }
      }),
  );
});
