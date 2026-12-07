// @effect-diagnostics nodeBuiltinImport:off
import * as NodePlatformCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  DEFAULT_SERVER_SETTINGS,
  type CustomModelsSettings,
  ProjectId,
  type ProviderAuthState,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSetupError,
  type ServerProvider,
  type ServerLifecycleStreamEvent,
  ThreadId,
  UsageLimitSourceId,
  WS_METHODS,
} from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import { assertTrue } from "@effect/vitest/utils";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { type ChildProcess, ChildProcessSpawner } from "effect/process";
import { HttpBody, HttpClient } from "effect/http";
import { type ProviderAuthController } from "./provider/ProviderAuthService.ts";
import { AntigravityInstallationError } from "./provider/AntigravityInstallation.ts";
import { type ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as HostResources from "./resourceTelemetry/HostResources.ts";
import * as NativeTelemetryClient from "./resourceTelemetry/NativeTelemetryClient.ts";
import * as ServerConfig from "./config.ts";
import {
  NodeHttpServerTest,
  appendSessionCookieToWsUrl,
  assertBrowserApiCorsResponseHeaders,
  buildAppUnderTest,
  crossOriginClientOrigin,
  defaultDesktopBootstrapToken,
  exchangeAccessToken,
  fetchEffect,
  getAuthenticatedSessionCookieHeader,
  getHttpServerUrl,
  getWsServerUrl,
  jsonRequestBody,
  providerSetupAuthState,
  providerSetupDriver,
  providerSetupInstallState,
  providerSetupInstance,
  providerSetupInstanceId,
  readAuthAccessSnapshot,
  responseJsonEffect,
  testEnvironmentDescriptor,
  withWsRpcClient,
} from "./server.testkit.ts";

const isVmStat = (command: ChildProcess.Command) =>
  command._tag === "StandardCommand" && command.command === "/usr/bin/vm_stat";

it.layer(Layer.mergeAll(NodeServices.layer, NodePlatformCrypto.layer))(
  "server router seam: rpc",
  (it) => {
    it.effect.each([
      {
        caseTitle: "rejects browser OTLP exports from an undeclared origin by default",
        trustedDevOrigin: false,
      },
      {
        caseTitle: "proxies browser OTLP trace exports through the server",
        trustedDevOrigin: true,
      },
    ])("$caseTitle", ({ trustedDevOrigin }) =>
      Effect.gen(function* () {
        const clientOrigin = "http://localhost:5733";
        const upstreamRequests: Array<{
          readonly body: string;
          readonly contentType: string | null;
        }> = [];
        const localTraceRecords: Array<unknown> = [];
        const payload = {
          resourceSpans: [
            {
              resource: {
                attributes: [
                  {
                    key: "service.name",
                    value: { stringValue: "t3code-web" },
                  },
                ],
              },
              scopeSpans: [
                {
                  scope: {
                    name: "effect",
                    version: "4.0.0-beta.43",
                  },
                  spans: [
                    {
                      traceId: "11111111111111111111111111111111",
                      spanId: "2222222222222222",
                      parentSpanId: "3333333333333333",
                      name: "RpcClient.server.getSettings",
                      kind: 3,
                      startTimeUnixNano: "1000000",
                      endTimeUnixNano: "2000000",
                      attributes: [
                        {
                          key: "rpc.method",
                          value: { stringValue: "server.getSettings" },
                        },
                      ],
                      events: [
                        {
                          name: "http.request",
                          timeUnixNano: "1500000",
                          attributes: [
                            {
                              key: "http.status_code",
                              value: { intValue: "200" },
                            },
                          ],
                        },
                      ],
                      links: [],
                      status: {
                        code: "STATUS_CODE_OK",
                      },
                      flags: 1,
                    },
                  ],
                },
              ],
            },
          ],
        };

        const collector = yield* Effect.acquireRelease(
          Effect.promise(async () => {
            const NodeHttp = await import("node:http");

            return await new Promise<{
              readonly close: () => Promise<void>;
              readonly url: string;
            }>((resolve, reject) => {
              const server = NodeHttp.createServer((request, response) => {
                const chunks: Buffer[] = [];
                request.on("data", (chunk) => {
                  chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
                });
                request.on("end", () => {
                  upstreamRequests.push({
                    body: Buffer.concat(chunks).toString("utf8"),
                    contentType: request.headers["content-type"] ?? null,
                  });
                  response.statusCode = 204;
                  response.end();
                });
              });

              server.on("error", reject);
              server.listen(0, "127.0.0.1", () => {
                const address = server.address();
                if (!address || typeof address === "string") {
                  reject(new Error("Expected TCP collector address"));
                  return;
                }

                resolve({
                  url: `http://127.0.0.1:${address.port}/v1/traces`,
                  close: () =>
                    new Promise<void>((resolveClose, rejectClose) => {
                      server.close((error) => {
                        if (error) {
                          rejectClose(error);
                          return;
                        }
                        resolveClose();
                      });
                    }),
                });
              });
            });
          }),
          ({ close }) => Effect.promise(close),
        );

        yield* buildAppUnderTest({
          config: {
            otlpTracesUrl: collector.url,
            ...(trustedDevOrigin ? { devUrl: new URL(clientOrigin) } : {}),
          },
          layers: {
            browserTraceCollector: {
              record: (records) =>
                Effect.sync(() => {
                  localTraceRecords.push(...records);
                }),
            },
          },
        });

        const cookie = yield* getAuthenticatedSessionCookieHeader();
        const rejected = yield* HttpClient.post("/api/observability/v1/traces", {
          headers: {
            cookie,
            "content-type": "application/json",
            origin: trustedDevOrigin ? "http://localhost:5734" : clientOrigin,
          },
          body: HttpBody.text(JSON.stringify(payload), "application/json"),
        });
        assert.equal(rejected.status, 401);
        assert.propertyVal(yield* rejected.json, "reason", "invalid_credential");
        assert.deepEqual(localTraceRecords, []);
        assert.deepEqual(upstreamRequests, []);
        if (!trustedDevOrigin) return;

        const response = yield* HttpClient.post("/api/observability/v1/traces", {
          headers: {
            cookie,
            "content-type": "application/json",
            origin: clientOrigin,
          },
          body: HttpBody.text(JSON.stringify(payload), "application/json"),
        });

        assert.equal(response.status, 204, yield* response.text);
        assert.equal(response.headers["access-control-allow-origin"], clientOrigin);
        assert.equal(response.headers["access-control-allow-credentials"], "true");
        assert.deepEqual(localTraceRecords, [
          {
            type: "otlp-span",
            name: "RpcClient.server.getSettings",
            traceId: "11111111111111111111111111111111",
            spanId: "2222222222222222",
            parentSpanId: "3333333333333333",
            sampled: true,
            kind: "client",
            startTimeUnixNano: "1000000",
            endTimeUnixNano: "2000000",
            durationMs: 1,
            attributes: {
              "rpc.method": "server.getSettings",
            },
            resourceAttributes: {
              "service.name": "t3code-web",
            },
            scope: {
              name: "effect",
              version: "4.0.0-beta.43",
              attributes: {},
            },
            events: [
              {
                name: "http.request",
                timeUnixNano: "1500000",
                attributes: {
                  "http.status_code": "200",
                },
              },
            ],
            links: [],
            status: {
              code: "STATUS_CODE_OK",
            },
          },
        ]);
        assert.deepEqual(upstreamRequests, [
          {
            body: jsonRequestBody(payload),
            contentType: "application/json",
          },
        ]);
      }).pipe(Effect.provide(NodeHttpServerTest)),
    );

    it.effect.each(
      [false, true].map((missingCapacity) => ({
        caseTitle: missingCapacity
          ? "delegates an explicit automatic-model test to Droid without requiring Scient limits"
          : "reports a missing custom model key before starting a paid test",
        missingCapacity,
      })),
    )("$caseTitle", ({ missingCapacity }) =>
      Effect.gen(function* () {
        const driver = missingCapacity ? "droid" : "pi";
        let generated = 0;
        const id = ProviderInstanceId.make(driver);
        const catalog: CustomModelsSettings = {
          revision: 1,
          connections: [
            {
              id: "broken",
              name: "Broken",
              baseUrl: "https://example.test/v1",
              protocol: "openai-completions",
              credentialId: "missing",
              models: [
                {
                  id: "one",
                  modelId: "one",
                  name: "One",
                  ...(missingCapacity ? { configurationMode: "automatic" as const } : {}),
                  contextWindow: 32000,
                  maxOutputTokens: 128,
                  images: false,
                  reasoning: false,
                  instanceIds: [id],
                },
              ],
            },
          ],
        };
        const message = "Re-enter the API key for Broken in Custom models.";
        const instance: ProviderInstance = {
          instanceId: id,
          driverKind: ProviderDriverKind.make(driver),
          enabled: true,
          displayName: "Pi",
          continuationIdentity: {
            driverKind: ProviderDriverKind.make(driver),
            continuationKey: id,
          },
          get orchestrationAdapter(): never {
            throw new Error("This fixture must not start a V2 chat session");
          },
          get snapshot(): never {
            throw new Error("Must not probe");
          },
          get textGeneration() {
            if (!missingCapacity) throw new Error("Must not make a paid request");
            return {
              generateThreadTitle: () =>
                Effect.sync(() => {
                  generated += 1;
                  return { title: "Synthetic test" };
                }),
              generateBranchName: (): never => {
                throw new Error("Unexpected generation");
              },
              generateCommitMessage: (): never => {
                throw new Error("Unexpected generation");
              },
              generateReviewGuide: (): never => {
                throw new Error("Unexpected review guide generation");
              },
              generateTranscriptionPostProcessing: (): never => {
                throw new Error("Unexpected transcript cleanup");
              },
              generatePrContent: (): never => {
                throw new Error("Unexpected generation");
              },
            };
          },
        };
        yield* buildAppUnderTest({
          layers: {
            serverSettings: {
              getSettings: Effect.succeed({ ...DEFAULT_SERVER_SETTINGS, customModels: catalog }),
            },
            scientServerSettings: {
              resolveCustomModels: () =>
                Effect.succeed([
                  missingCapacity
                    ? { ...catalog.connections[0]!, apiKey: Redacted.make("synthetic-key") }
                    : { ...catalog.connections[0]!, credentialError: message },
                ]),
            },
            providerInstanceRegistry: { getInstance: () => Effect.succeed(instance) },
          },
        });
        const wsUrl = yield* getWsServerUrl("/ws");
        const result = yield* Effect.scoped(
          withWsRpcClient(wsUrl, (client) =>
            client[WS_METHODS.serverTestCustomModel]({
              revision: 1,
              connectionId: "broken",
              modelId: "one",
              instanceId: id,
            }).pipe(Effect.result),
          ),
        );
        if (missingCapacity) {
          assert.equal(result._tag, "Success");
          assert.equal(generated, 1);
          return;
        }
        if (result._tag !== "Failure" || result.failure._tag !== "CustomModelError")
          assert.fail("Expected a credential setup error");
        assert.equal(result.failure.message, message);
      }).pipe(Effect.provide(NodeHttpServerTest)),
    );

    it.effect("uploads image bytes through a signed URL issued by websocket rpc", () =>
      Effect.gen(function* () {
        const config = yield* buildAppUnderTest();
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const wsUrl = yield* getWsServerUrl("/ws");

        yield* Effect.scoped(
          withWsRpcClient(wsUrl, (client) =>
            Effect.gen(function* () {
              const issued = yield* client[WS_METHODS.attachmentsCreateUploadUrl]({
                name: "screenshot.png",
                mimeType: "image/png",
                sizeBytes: 6,
              });
              const rejected = yield* HttpClient.post(issued.relativeUrl, {
                body: HttpBody.uint8Array(new Uint8Array([1, 2, 3]), "image/png"),
              });
              assert.equal(rejected.status, 400);

              const response = yield* HttpClient.post(issued.relativeUrl, {
                headers: { origin: crossOriginClientOrigin },
                body: HttpBody.uint8Array(new Uint8Array([1, 2, 3, 4, 5, 6]), "image/png"),
              });
              assert.equal(response.status, 204);
              assertBrowserApiCorsResponseHeaders(response.headers);

              const attachmentPath = path.join(config.attachmentsDir, `${issued.attachmentId}.png`);
              assert.isTrue(yield* fileSystem.exists(attachmentPath));

              yield* client[WS_METHODS.attachmentsDelete]({ attachmentId: issued.attachmentId });
              assert.isFalse(yield* fileSystem.exists(attachmentPath));

              const streamed = yield* client[WS_METHODS.attachmentsCreateUploadUrl]({
                name: "streamed.png",
                mimeType: "image/png",
                sizeBytes: 6,
              });
              const streamedResponse = yield* HttpClient.post(streamed.relativeUrl, {
                body: HttpBody.stream(Stream.make(new Uint8Array([1, 2, 3, 4, 5, 6])), "image/png"),
              });
              assert.equal(streamedResponse.status, 204);
              yield* client[WS_METHODS.attachmentsDelete]({ attachmentId: streamed.attachmentId });

              const uploadedFile = yield* client[WS_METHODS.attachmentsCreateUploadUrl]({
                type: "file",
                name: "report.pdf",
                mimeType: "application/pdf",
                sizeBytes: 6,
              });
              const fileResponse = yield* HttpClient.post(uploadedFile.relativeUrl, {
                body: HttpBody.stream(
                  Stream.make(new Uint8Array([1, 2, 3]), new Uint8Array([4, 5, 6])),
                  "application/pdf",
                ),
              });
              assert.equal(fileResponse.status, 204);
              const uploadedFilePath = path.join(
                config.attachmentsDir,
                `${uploadedFile.attachmentId}.pdf`,
              );
              assert.isTrue(yield* fileSystem.exists(uploadedFilePath));

              // A mint that carries the attachment's display name and mime
              // serves a real download filename and Content-Type.
              const download = yield* client[WS_METHODS.assetsCreateUrl]({
                resource: {
                  _tag: "attachment",
                  attachmentId: uploadedFile.attachmentId,
                  fileName: "report.pdf",
                  mimeType: "application/pdf",
                },
              });
              const downloadResponse = yield* HttpClient.get(download.relativeUrl);
              assert.equal(downloadResponse.status, 200);
              assert.equal(
                downloadResponse.headers["content-disposition"],
                'attachment; filename="report.pdf"',
              );
              assert.equal(downloadResponse.headers["content-type"], "application/pdf");

              // Old clients mint without name or mime and still get a download.
              const bareDownload = yield* client[WS_METHODS.assetsCreateUrl]({
                resource: { _tag: "attachment", attachmentId: uploadedFile.attachmentId },
              });
              const bareResponse = yield* HttpClient.get(bareDownload.relativeUrl);
              assert.equal(bareResponse.status, 200);
              assert.equal(bareResponse.headers["content-disposition"], "attachment");
              assert.equal(bareResponse.headers["content-type"], "application/octet-stream");

              yield* client[WS_METHODS.attachmentsDelete]({
                attachmentId: uploadedFile.attachmentId,
              });
              assert.isFalse(yield* fileSystem.exists(uploadedFilePath));
            }),
          ),
        );
      }).pipe(Effect.provide(NodeHttpServerTest)),
    );

    it.effect("rejects websocket rpc handshake when session authentication is missing", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const workspaceDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-ws-auth-required-" });
        yield* fs.writeFileString(
          path.join(workspaceDir, "needle-file.ts"),
          "export const needle = 1;",
        );

        yield* buildAppUnderTest();

        const wsUrl = yield* getWsServerUrl("/ws", { authenticated: false });
        const result = yield* Effect.scoped(
          withWsRpcClient(wsUrl, (client) =>
            client[WS_METHODS.projectsSearchEntries]({
              cwd: workspaceDir,
              query: "needle",
              limit: 10,
            }),
          ).pipe(Effect.result),
        );

        assertTrue(result._tag === "Failure");
        const failureMessage = String(result.failure);
        assertTrue(
          failureMessage.includes("SocketOpenError") || failureMessage.includes("SocketCloseError"),
        );
        assertTrue(
          failureMessage.includes("Unauthorized") ||
            failureMessage.includes("An error occurred during Open"),
        );
      }).pipe(Effect.provide(NodeHttpServerTest)),
    );

    it.effect("provider setup binds private sign-in to the authenticated websocket session", () =>
      Effect.gen(function* () {
        const flowId = "private-sign-in-flow";
        const callbackUrl = "http://127.0.0.1:51234/?state=test-state&code=test-code";
        const waiting: ProviderAuthState = {
          ...providerSetupAuthState,
          phase: "waiting",
          flowId,
          authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth?state=test-state",
          expiresAt: "2026-09-02T00:05:00.000Z",
        };
        const calls: Array<{
          readonly operation: string;
          readonly instanceId: ProviderInstanceId;
          readonly ownerSessionId: string;
        }> = [];
        const forwardedCallbacks: string[] = [];
        const logoutInstances: ProviderInstanceId[] = [];
        let flowOwner = "";
        const controller: ProviderAuthController = {
          start: (ownerSessionId) =>
            Effect.sync(() => {
              flowOwner = ownerSessionId;
              calls.push({
                operation: "start",
                instanceId: providerSetupInstanceId,
                ownerSessionId,
              });
              return waiting;
            }),
          subscribe: (ownerSessionId) =>
            Stream.fromEffect(
              Effect.sync(() => {
                calls.push({
                  operation: "subscribe",
                  instanceId: providerSetupInstanceId,
                  ownerSessionId,
                });
                return ownerSessionId === flowOwner
                  ? waiting
                  : { ...waiting, flowId: null, authorizationUrl: null, expiresAt: null };
              }),
            ),
          complete: (ownerSessionId, input) =>
            Effect.gen(function* () {
              calls.push({
                operation: "complete",
                instanceId: providerSetupInstanceId,
                ownerSessionId,
              });
              if (ownerSessionId !== flowOwner)
                return yield* new ProviderSetupError({
                  instanceId: providerSetupInstanceId,
                  operation: "complete",
                  detail: "This sign-in belongs to another client.",
                });
              assert.equal(input.flowId, flowId);
              forwardedCallbacks.push(input.callbackUrl);
              return { ...waiting, phase: "verifying" as const, authorizationUrl: null };
            }),
          cancel: (ownerSessionId, cancelledFlowId) =>
            Effect.sync(() => {
              assert.equal(cancelledFlowId, flowId);
              calls.push({
                operation: "cancel",
                instanceId: providerSetupInstanceId,
                ownerSessionId,
              });
              return { ...providerSetupAuthState, phase: "cancelled" as const, flowId };
            }),
          logout: (stopSessions) =>
            stopSessions.pipe(
              Effect.andThen(
                Effect.sync(() => {
                  logoutInstances.push(providerSetupInstanceId);
                  return providerSetupAuthState;
                }),
              ),
            ),
        };
        const instance: ProviderInstance = {
          instanceId: providerSetupInstanceId,
          driverKind: providerSetupDriver,
          enabled: true,
          displayName: providerSetupInstance.displayName,
          continuationIdentity: providerSetupInstance.continuationIdentity,
          auth: controller,
          get orchestrationAdapter(): never {
            throw new Error("Sign-in must not open native sessions");
          },
          get snapshot(): never {
            throw new Error("Sign-in must not probe snapshots");
          },
          get textGeneration(): never {
            throw new Error("Sign-in must not generate text");
          },
        };
        const changes = yield* PubSub.unbounded<void>();
        yield* buildAppUnderTest({
          layers: {
            providerInstanceRegistry: {
              getInstance: (instanceId) =>
                Effect.succeed(instanceId === instance.instanceId ? instance : undefined),
              listInstances: Effect.succeed([instance]),
              subscribeChanges: PubSub.subscribe(changes),
            },
          },
        });
        const firstCookie = yield* getAuthenticatedSessionCookieHeader();
        const secondCookie = yield* getAuthenticatedSessionCookieHeader();
        const { clientSessions: firstClients } = yield* readAuthAccessSnapshot({
          cookie: firstCookie,
        });
        const { clientSessions: secondClients } = yield* readAuthAccessSnapshot({
          cookie: secondCookie,
        });
        const firstOwner = firstClients.find((session) => session.current)?.sessionId;
        const secondOwner = secondClients.find((session) => session.current)?.sessionId;
        assertTrue(firstOwner !== undefined && secondOwner !== undefined);
        assert.notEqual(firstOwner, secondOwner);
        const baseWsUrl = yield* getWsServerUrl("/ws", { authenticated: false });
        const target = {
          instanceId: providerSetupInstanceId,
          ownerSessionId: "client-supplied-owner",
        };
        yield* Effect.scoped(
          withWsRpcClient(appendSessionCookieToWsUrl(baseWsUrl, firstCookie), (client) =>
            Effect.gen(function* () {
              const started = yield* client[WS_METHODS.providerAuthStart](target);
              assert.equal(started.flowId, flowId);
              const ownState = yield* client[WS_METHODS.providerAuthSubscribe](target).pipe(
                Stream.runHead,
                Effect.map(Option.getOrThrow),
              );
              assert.equal(ownState.authorizationUrl, waiting.authorizationUrl);
              yield* Effect.scoped(
                withWsRpcClient(
                  appendSessionCookieToWsUrl(baseWsUrl, secondCookie),
                  (otherClient) =>
                    Effect.gen(function* () {
                      const otherState = yield* otherClient[WS_METHODS.providerAuthSubscribe](
                        target,
                      ).pipe(Stream.runHead, Effect.map(Option.getOrThrow));
                      assert.isNull(otherState.authorizationUrl);
                      assert.isNull(otherState.flowId);
                      const forged = { ...target, ownerSessionId: firstOwner, flowId, callbackUrl };
                      const denied = yield* otherClient[WS_METHODS.providerAuthComplete](
                        forged,
                      ).pipe(Effect.flip);
                      assert.equal(denied._tag, "ProviderSetupError");
                      assert.deepEqual(forwardedCallbacks, []);
                    }),
                ),
              );
              const completed = yield* client[WS_METHODS.providerAuthComplete]({
                ...target,
                flowId,
                callbackUrl,
              });
              assert.equal(completed.phase, "verifying");
              const cancelled = yield* client[WS_METHODS.providerAuthCancel]({ ...target, flowId });
              assert.equal(cancelled.phase, "cancelled");
              const signedOut = yield* client[WS_METHODS.providerAuthLogout](target);
              assert.equal(signedOut.phase, "idle");
            }),
          ),
        );
        assert.deepEqual(forwardedCallbacks, [callbackUrl]);
        assert.deepEqual(logoutInstances, [providerSetupInstanceId]);
        assert.isTrue(calls.every((call) => call.instanceId === providerSetupInstanceId));
        assert.deepEqual(
          calls.map((call) => call.ownerSessionId),
          [firstOwner, firstOwner, secondOwner, secondOwner, firstOwner, firstOwner],
        );
      }).pipe(Effect.provide(NodeHttpServerTest)),
    );

    it.effect(
      "provider setup routes installation operations and returns only safe typed errors",
      () =>
        Effect.gen(function* () {
          const calls: string[] = [];
          let state = providerSetupInstallState;
          yield* buildAppUnderTest({
            layers: {
              providerInstanceRegistry: {
                getInstance: (instanceId) =>
                  Effect.succeed(
                    instanceId === providerSetupInstanceId ? providerSetupInstance : undefined,
                  ),
              },
              antigravityInstallation: {
                start: Effect.sync(() => {
                  calls.push("start");
                  return state;
                }),
                cancel: (operationId) =>
                  Effect.gen(function* () {
                    calls.push(`cancel:${operationId}`);
                    if (operationId !== state.operationId) {
                      return yield* new AntigravityInstallationError({
                        operation: "cancel",
                        detail: "This installation is no longer running.",
                        cause: new Error("Private download diagnostics."),
                      });
                    }
                    state = { ...state, phase: "cancelled" };
                    return state;
                  }),
                // An installed managed runtime keeps its own installs instead of Google's script.
                state: Effect.sync(() => ({ ...state, canRemove: true })),
                changes: Stream.fromEffect(Effect.sync(() => state)),
              },
            },
          });
          const wsUrl = yield* getWsServerUrl("/ws");
          yield* Effect.scoped(
            withWsRpcClient(wsUrl, (client) =>
              Effect.gen(function* () {
                const unknownInstance = yield* client[WS_METHODS.providerInstallStart]({
                  instanceId: ProviderInstanceId.make("unknown-instance"),
                }).pipe(Effect.flip);
                assert.equal(unknownInstance._tag, "ProviderSetupError");
                assert.deepEqual(calls, []);
                const started = yield* client[WS_METHODS.providerInstallStart]({
                  instanceId: providerSetupInstanceId,
                });
                assert.deepEqual(started, providerSetupInstallState);
                const stale = yield* client[WS_METHODS.providerInstallCancel]({
                  instanceId: providerSetupInstanceId,
                  operationId: "old-operation",
                }).pipe(Effect.flip);
                assert.equal(stale._tag, "ProviderSetupError");
                if (stale._tag === "ProviderSetupError") {
                  assert.equal(stale.instanceId, providerSetupInstanceId);
                  assert.equal(stale.operation, "cancel");
                  assert.equal(stale.detail, "This installation is no longer running.");
                  assert.notProperty(stale, "cause");
                }
                const cancelled = yield* client[WS_METHODS.providerInstallCancel]({
                  instanceId: providerSetupInstanceId,
                  operationId: "install-operation",
                });
                assert.equal(cancelled.phase, "cancelled");
                const observed = yield* client[WS_METHODS.providerInstallSubscribe]({
                  instanceId: providerSetupInstanceId,
                }).pipe(Stream.runHead, Effect.map(Option.getOrThrow));
                assert.deepEqual(observed, cancelled);
              }),
            ),
          );
          assert.deepEqual(calls, ["start", "cancel:old-operation", "cancel:install-operation"]);
        }).pipe(Effect.provide(NodeHttpServerTest)),
    );

    it.effect("counts macOS reclaimable memory once and shares concurrent samples", () =>
      Effect.gen(function* () {
        const commandCalls = yield* Ref.make(0);
        const hostResources = yield* HostResources.make().pipe(
          Effect.provideService(HostProcess.Platform, "darwin"),
          Effect.provide(
            Layer.mergeAll(
              Layer.mock(ChildProcessSpawner.ChildProcessSpawner)({
                // Disk discovery also lists mounts; only vm_stat samples memory.
                string: (command) =>
                  isVmStat(command)
                    ? Ref.update(commandCalls, (count) => count + 1).pipe(
                        Effect.as(
                          "Mach Virtual Memory Statistics: (page size of 16384 bytes)\n" +
                            "Pages free: 10.\nPages inactive: 20.\nPages speculative: 5.\n" +
                            "Pages purgeable: 999.\n",
                        ),
                      )
                    : Effect.succeed(""),
              }),
              // Pressure reads the sidecar; disk space reads the server's folders.
              NativeTelemetryClient.layerTest(),
              ServerConfig.layerTest(process.cwd(), { prefix: "host-resources-" }),
            ),
          ),
        );
        const [first, second] = yield* Effect.all([hostResources.read, hostResources.read], {
          concurrency: "unbounded",
        });
        assert.equal(first.availableMemoryBytes, 35 * 16384);
        assert.deepEqual(first, second);
        assert.deepEqual(yield* hostResources.read, first);
        assert.equal(yield* Ref.get(commandCalls), 1);
      }).pipe(TestClock.withLive),
    );

    it.effect("retries host sampling immediately after its caller is interrupted", () =>
      Effect.gen(function* () {
        const started = yield* Deferred.make<void>();
        const commandCalls = yield* Ref.make(0);
        const hostResources = yield* HostResources.make().pipe(
          Effect.provideService(HostProcess.Platform, "darwin"),
          Effect.provide(
            Layer.mergeAll(
              Layer.mock(ChildProcessSpawner.ChildProcessSpawner)({
                string: (command) =>
                  Effect.gen(function* () {
                    if (!isVmStat(command)) return "";
                    const call = yield* Ref.updateAndGet(commandCalls, (count) => count + 1);
                    if (call === 1) {
                      yield* Deferred.succeed(started, undefined);
                      return yield* Effect.never;
                    }
                    return (
                      "Mach Virtual Memory Statistics: (page size of 4096 bytes)\n" +
                      "Pages free: 10.\nPages inactive: 20.\nPages speculative: 5.\n"
                    );
                  }),
              }),
              NativeTelemetryClient.layerTest(),
              ServerConfig.layerTest(process.cwd(), { prefix: "host-resources-" }),
            ),
          ),
        );
        const firstRead = yield* hostResources.read.pipe(Effect.forkChild);
        yield* Deferred.await(started);
        yield* Fiber.interrupt(firstRead);
        const recovered = yield* hostResources.read;
        assert.equal(recovered.availableMemoryBytes, 35 * 4096);
        assert.equal(yield* Ref.get(commandCalls), 2);
      }).pipe(TestClock.withLive),
    );

    // An already-shipped client decodes this stream against an event union
    // without environmentThemesUpdated, so an ungated emit would kill its whole
    // config subscription. Opting in is the only way to receive them.
    it.effect("subscribeServerConfig sends published themes to an opt-in subscriber", () =>
      Effect.gen(function* () {
        const themes = [
          {
            id: "nightfall",
            name: "Nightfall",
            appearance: "dark" as const,
            canvas: "#1a1b26",
            accent: "#7aa2f7",
          },
        ] as const;

        yield* buildAppUnderTest({
          layers: {
            environmentTheme: {
              current: Effect.succeed(themes),
              streamChanges: Stream.succeed(themes),
            },
          },
        });

        const wsUrl = yield* getWsServerUrl("/ws");
        const events = yield* Effect.scoped(
          withWsRpcClient(wsUrl, (client) =>
            client[WS_METHODS.subscribeServerConfig]({ environmentThemes: true }).pipe(
              Stream.take(2),
              Stream.runCollect,
            ),
          ),
        );

        const [first, second] = Array.from(events);
        assert.equal(first?.type, "snapshot");
        // Not in the snapshot as well, or every opt-in client receives the same
        // array twice on every connect.
        if (first?.type === "snapshot") assert.equal(first.config.environmentThemes, undefined);
        assert.equal(second?.type, "environmentThemesUpdated");
      }).pipe(Effect.provide(NodeHttpServerTest)),
    );

    it.effect(
      "routes websocket rpc subscribeServerConfig keeps the limits command from clients that do not ask for it",
      () =>
        Effect.gen(function* () {
          const codex = {
            instanceId: ProviderInstanceId.make("codex"),
            driver: ProviderDriverKind.make("codex"),
            enabled: true,
            installed: true,
            version: "1.0.0",
            status: "ready" as const,
            auth: { status: "authenticated" as const },
            checkedAt: "2026-04-11T00:00:00.000Z",
            models: [],
            slashCommands: [],
            skills: [],
            usageLimits: {
              checkedAt: "2026-04-11T00:00:00.000Z",
              windows: [
                { id: "weekly", kind: "weekly" as const, label: "Weekly", usedPercent: 25 },
              ],
            },
          };
          yield* buildAppUnderTest({
            layers: {
              keybindings: {
                loadConfigState: Effect.succeed({ keybindings: [], issues: [] }),
                streamChanges: Stream.empty,
              },
              providerRegistry: {
                getProviders: Effect.succeed([codex]),
                streamChanges: Stream.succeed([{ ...codex, version: "1.0.1" }]),
              },
            },
          });

          const wsUrl = yield* getWsServerUrl("/ws");
          const events = yield* Effect.scoped(
            withWsRpcClient(wsUrl, (client) =>
              client[WS_METHODS.subscribeServerConfig]({}).pipe(Stream.take(2), Stream.runCollect),
            ),
          );

          const [first, second] = Array.from(events);
          assert.equal(first?.type, "snapshot");
          if (first?.type === "snapshot") {
            assert.deepEqual(first.config.providers, [codex]);
          }
          assert.deepEqual(second, {
            version: 1,
            type: "providerStatuses",
            payload: { providers: [{ ...codex, version: "1.0.1" }] },
          });
        }).pipe(Effect.provide(NodeHttpServerTest)),
    );

    it.effect(
      "routes websocket rpc subscribeServerConfig republishes commands when only a limits source changes",
      () =>
        Effect.gen(function* () {
          const codex = {
            instanceId: ProviderInstanceId.make("codex"),
            driver: ProviderDriverKind.make("codex"),
            enabled: true,
            installed: true,
            version: "1.0.0",
            status: "ready" as const,
            auth: { status: "authenticated" as const },
            checkedAt: "2026-04-11T00:00:00.000Z",
            models: [],
            slashCommands: [],
            skills: [],
          };
          const hub = {
            id: UsageLimitSourceId.make("hub"),
            kind: "cliproxy" as const,
            label: "Accounts",
            checkedAt: "2026-04-11T00:00:00.000Z",
            accounts: [
              {
                id: "work",
                driver: ProviderDriverKind.make("codex"),
                usageLimits: {
                  checkedAt: "2026-04-11T00:00:00.000Z",
                  windows: [
                    { id: "weekly", kind: "weekly" as const, label: "Weekly", usedPercent: 25 },
                  ],
                },
              },
            ],
          };

          yield* buildAppUnderTest({
            layers: {
              keybindings: {
                loadConfigState: Effect.succeed({ keybindings: [], issues: [] }),
                streamChanges: Stream.empty,
              },
              // The registry emits no change: only the source refresh can carry it.
              providerRegistry: {
                getProviders: Effect.succeed([codex]),
                streamChanges: Stream.empty,
              },
              usageLimitSources: {
                current: Effect.succeed([]),
                // Replay the empty snapshot, then a later refresh, as the live stream does.
                streamChanges: Stream.concat(Stream.make([]), Stream.make([hub])),
              },
            },
          });

          const wsUrl = yield* getWsServerUrl("/ws");
          const events = yield* Effect.scoped(
            withWsRpcClient(wsUrl, (client) =>
              client[WS_METHODS.subscribeServerConfig]({ usageLimitsCommand: true }).pipe(
                Stream.take(2),
                Stream.runCollect,
              ),
            ),
          );

          const [first, second] = Array.from(events);
          assert.equal(first?.type, "snapshot");
          if (first?.type === "snapshot") {
            assert.deepEqual(first.config.providers, [codex]);
          }
          assert.deepEqual(second, {
            version: 1,
            type: "providerStatuses",
            payload: {
              providers: [
                {
                  ...codex,
                  slashCommands: [
                    { name: "usage-limits", description: "Show this provider's usage limits" },
                  ],
                },
              ],
            },
          });
        }).pipe(Effect.provide(NodeHttpServerTest)),
    );

    it.effect("redacts provider authorization material from read-only clients", () =>
      Effect.gen(function* () {
        const providers = [
          {
            instanceId: ProviderInstanceId.make("grok"),
            driver: ProviderDriverKind.make("grok"),
            enabled: true,
            installed: true,
            version: "1.0.5",
            status: "warning" as const,
            auth: { status: "unauthenticated" as const },
            checkedAt: "2026-08-23T00:00:00.000Z",
            models: [],
            slashCommands: [],
            skills: [],
            connection: {
              methods: ["grok_account" as const, "grok_device_code" as const],
              canDisconnect: false,
              operation: {
                operationId: "grok-operation",
                method: "grok_device_code" as const,
                status: "waiting_for_device_code" as const,
                startedAt: "2026-08-23T00:00:00.000Z",
                finishedAt: null,
                message: "Finish signing in.",
                authorizationUrl: "https://accounts.x.ai/device?user_code=GROK-1234",
                authorizationUrlKind: "manual_fallback" as const,
                acceptsAuthorizationCode: true,
                userCode: "GROK-1234",
                instructions: "Enter code: GROK-1234",
              },
              accountOperation: {
                operationId: "account-operation",
                method: "scient_agent_account" as const,
                status: "waiting_for_device_code" as const,
                startedAt: "2026-08-23T00:00:00.000Z",
                finishedAt: null,
                message: "Finish signing in.",
                account: "openai-codex",
                authorizationUrl: "https://auth.example.com/device",
                authorizationUrlKind: "primary" as const,
                userCode: "ACCT-1234",
                instructions: "Enter code: ACCT-1234",
              },
            },
          },
        ] as const;

        yield* buildAppUnderTest({
          layers: {
            keybindings: {
              loadConfigState: Effect.succeed({ keybindings: [], issues: [] }),
              streamChanges: Stream.empty,
            },
            providerRegistry: {
              getProviders: Effect.succeed(providers),
              streamChanges: Stream.succeed(
                providers.map((provider) => ({
                  ...provider,
                  checkedAt: "2026-08-23T00:00:01.000Z",
                })),
              ),
            },
          },
        });

        const { body: tokenBody } = yield* exchangeAccessToken(defaultDesktopBootstrapToken, {
          scope: "orchestration:read",
        });
        assert.isDefined(tokenBody.access_token);
        const wsTicketUrl = yield* getHttpServerUrl("/api/auth/websocket-ticket");
        const wsTicketResponse = yield* fetchEffect(wsTicketUrl, {
          method: "POST",
          headers: {
            authorization: `Bearer ${tokenBody.access_token ?? ""}`,
          },
        });
        const wsTicketBody = yield* responseJsonEffect<{ readonly ticket: string }>(
          wsTicketResponse,
        );
        const readOnlyWsUrl = `${yield* getWsServerUrl("/ws", {
          authenticated: false,
        })}&wsTicket=${encodeURIComponent(wsTicketBody.ticket)}`;
        const readOnlyResult = yield* Effect.scoped(
          withWsRpcClient(readOnlyWsUrl, (client) =>
            Effect.gen(function* () {
              const config = yield* client[WS_METHODS.serverGetConfig]({});
              const events = yield* client[WS_METHODS.subscribeServerConfig]({}).pipe(
                Stream.filter((event) => event.type === "providerStatuses"),
                Stream.take(1),
                Stream.runCollect,
              );
              return { config, events };
            }),
          ),
        );

        const assertAuthorizationMaterialRedacted = (provider: ServerProvider | undefined) => {
          assert.isDefined(provider);
          assert.equal(provider?.connection?.operation?.status, "waiting_for_device_code");
          assert.equal(provider?.connection?.operation?.acceptsAuthorizationCode, true);
          assert.isUndefined(provider?.connection?.operation?.authorizationUrl);
          assert.isUndefined(provider?.connection?.operation?.authorizationUrlKind);
          assert.isUndefined(provider?.connection?.operation?.userCode);
          assert.isUndefined(provider?.connection?.operation?.instructions);
          const accountOperation = provider?.connection?.accountOperation;
          assert.equal(accountOperation?.account, "openai-codex");
          assert.isUndefined(accountOperation?.authorizationUrl);
          assert.isUndefined(accountOperation?.authorizationUrlKind);
          assert.isUndefined(accountOperation?.userCode);
          assert.isUndefined(accountOperation?.instructions);
        };

        assertAuthorizationMaterialRedacted(readOnlyResult.config.providers[0]);
        const providerUpdate = Array.from(readOnlyResult.events).find(
          (event) => event.type === "providerStatuses",
        );
        assert.equal(providerUpdate?.type, "providerStatuses");
        if (providerUpdate?.type === "providerStatuses") {
          assertAuthorizationMaterialRedacted(providerUpdate.payload.providers[0]);
        }

        const operatorWsUrl = yield* getWsServerUrl("/ws");
        const operatorResult = yield* Effect.scoped(
          withWsRpcClient(operatorWsUrl, (client) =>
            Effect.gen(function* () {
              const config = yield* client[WS_METHODS.serverGetConfig]({});
              const update = yield* client[WS_METHODS.subscribeServerConfig]({}).pipe(
                Stream.filter((event) => event.type === "providerStatuses"),
                Stream.runHead,
                Effect.map(Option.getOrThrow),
              );
              return { config, update };
            }),
          ),
        );
        const operatorConfig = operatorResult.config;
        assert.equal(operatorResult.update.type, "providerStatuses");
        if (operatorResult.update.type === "providerStatuses") {
          assert.equal(
            operatorResult.update.payload.providers[0]?.connection?.operation?.authorizationUrl,
            "https://accounts.x.ai/device?user_code=GROK-1234",
          );
          assert.equal(
            operatorResult.update.payload.providers[0]?.connection?.operation?.userCode,
            "GROK-1234",
          );
        }
        assert.equal(
          operatorConfig.providers[0]?.connection?.operation?.authorizationUrl,
          "https://accounts.x.ai/device?user_code=GROK-1234",
        );
        assert.equal(operatorConfig.providers[0]?.connection?.operation?.userCode, "GROK-1234");
      }).pipe(Effect.provide(NodeHttpServerTest)),
    );

    it.effect("subscribeServerLifecycle buffers updates published during snapshot capture", () =>
      Effect.gen(function* () {
        const pubsub = yield* PubSub.unbounded<ServerLifecycleStreamEvent>();
        const streamSubscribed = yield* Deferred.make<void>();
        const snapshotPublished = yield* Deferred.make<void>();
        const bootstrapProjectId = ProjectId.make("project-bootstrap");
        const bootstrapThreadId = ThreadId.make("thread-bootstrap");
        const snapshotEvent = {
          version: 1 as const,
          sequence: 1,
          type: "welcome" as const,
          payload: {
            environment: testEnvironmentDescriptor,
            cwd: "/tmp/project",
            projectName: "project",
            bootstrapStatus: "pending" as const,
          },
        };
        const gapEvent = {
          version: 1 as const,
          sequence: 2,
          type: "welcome" as const,
          payload: {
            environment: testEnvironmentDescriptor,
            cwd: "/tmp/project",
            projectName: "project",
            bootstrapStatus: "complete" as const,
            bootstrapProjectId,
            bootstrapThreadId,
            bootstrapProjectCreated: true,
            bootstrapThreadCreated: true,
          },
        };
        const sentinelEvent = {
          version: 1 as const,
          sequence: 3,
          type: "ready" as const,
          payload: { at: "2026-01-01T00:00:01.000Z", environment: testEnvironmentDescriptor },
        };
        const liveStream = Stream.unwrap(
          Effect.gen(function* () {
            const subscription = yield* PubSub.subscribe(pubsub);
            yield* Deferred.succeed(streamSubscribed, undefined);
            return Stream.fromSubscription(subscription);
          }),
        );

        yield* buildAppUnderTest({
          layers: {
            serverLifecycleEvents: {
              snapshot: PubSub.publish(pubsub, gapEvent).pipe(
                Effect.andThen(Deferred.succeed(snapshotPublished, undefined)),
                Effect.as({ sequence: 1, events: [snapshotEvent] }),
              ),
              stream: liveStream,
            },
          },
        });

        yield* Effect.gen(function* () {
          yield* Deferred.await(snapshotPublished);
          yield* Deferred.await(streamSubscribed);
          yield* PubSub.publish(pubsub, sentinelEvent);
        }).pipe(Effect.forkScoped);

        const wsUrl = yield* getWsServerUrl("/ws");
        const events = yield* Effect.scoped(
          withWsRpcClient(wsUrl, (client) =>
            client[WS_METHODS.subscribeServerLifecycle]({}).pipe(Stream.take(2), Stream.runCollect),
          ),
        );

        const [first, second] = Array.from(events);
        assert.equal(first?.type, "welcome");
        assert.equal(first?.sequence, 1);
        if (first?.type !== "welcome") {
          assert.fail("expected the pending bootstrap event");
        }
        assert.equal(first.payload.bootstrapStatus, "pending");
        assert.equal(second?.type, "welcome");
        assert.equal(second?.sequence, 2);
        if (second?.type !== "welcome") {
          assert.fail("expected the bootstrap completion event");
        }
        assert.equal(second.payload.bootstrapStatus, "complete");
        assert.equal(second.payload.bootstrapProjectId, bootstrapProjectId);
        assert.equal(second.payload.bootstrapThreadId, bootstrapThreadId);
        assert.equal(second.payload.bootstrapProjectCreated, true);
        assert.equal(second.payload.bootstrapThreadCreated, true);
      }).pipe(Effect.provide(NodeHttpServerTest)),
    );
  },
);
