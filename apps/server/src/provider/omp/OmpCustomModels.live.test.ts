// oxlint-disable effecttsgo/node-builtin-import -- reason not recorded before the move to Oxlint
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ServerSettings } from "@t3tools/contracts/settings";
import { createModelSelection } from "@t3tools/shared/model";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import type { ResolvedModelConnection } from "../../customModels.ts";
import { nativeOmpSession } from "../testUtils/nativeOmpSession.ts";
import type { ProviderAdapterEvent } from "@t3tools/provider-core/server/ProviderAdapter";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import { OMP_ISOLATED_ARGS } from "./OmpRpcProcess.ts";
import * as OmpExecutableGate from "./OmpExecutableGate.ts";
import { makeOmpCustomModelsClientFactory } from "./OmpCustomModels.ts";
import { watchRpcTextTurn } from "./OmpCustomModels.testFixtures.ts";
import {
  ompLiveInstance,
  ompQualifyBinary,
  ompQualifyLogsDir,
  ompQualifyModel,
  ompQualifyTarget,
} from "./OmpLive.testFixtures.ts";

const binary = ompQualifyBinary ?? "";

const toJson = Schema.encodeUnknownSync(Schema.fromJsonString(Schema.Unknown));

/** Every file under `root` whose text contains `needle`, relative to `root`. */
const filesContaining = (root: string, needle: string): ReadonlyArray<string> =>
  NodeFS.readdirSync(root, { recursive: true, withFileTypes: true }).flatMap((entry) => {
    if (!entry.isFile()) return [];
    const file = NodePath.join(entry.parentPath, entry.name);
    return NodeFS.readFileSync(file, "utf8").includes(needle)
      ? [NodePath.relative(root, file)]
      : [];
  });

/** The production environment builder over a hermetic base, egress blocked. */
const liveInstance = (root: string) =>
  ompLiveInstance(root, { blockEgress: true, baseEnv: { PATH: process.env.PATH ?? "" } });

describe.runIf(ompQualifyBinary)("real Oh My Pi custom model qualification", () => {
  it.live(
    "loads a Scient custom model through an isolated OMP extension",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const root = NodePath.join(NodeOS.tmpdir(), `scient-omp-custom-model-${process.pid}`);
          NodeFS.rmSync(root, { recursive: true, force: true });
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => NodeFS.rmSync(root, { recursive: true, force: true })),
          );
          NodeFS.mkdirSync(root, { recursive: true });
          // Ollama's OpenAI endpoint takes the model ID without the provider prefix.
          const modelId = ompQualifyModel.replace(/^ollama\//u, "");
          const connection: ResolvedModelConnection = {
            id: "local-test",
            name: "Local test",
            protocol: "openai-completions",
            baseUrl: "http://127.0.0.1:11434/v1",
            credentialId: "qualification-key",
            models: [
              {
                id: "qualification-model",
                modelId,
                name: "Qualification model",
                configurationMode: "manual",
                contextWindow: 262144,
                maxOutputTokens: 32768,
                images: true,
                reasoning: true,
                reasoningOverride: {
                  supported: true,
                  levels: ["low", "medium", "high"],
                },
                instanceIds: [ProviderInstanceId.make("omp-custom-model-live")],
              },
            ],
            apiKey: Redacted.make("synthetic-local-key"),
          };
          let currentConnections: ReadonlyArray<ResolvedModelConnection> = [connection];
          const settingsChanges = yield* Queue.unbounded<ServerSettings>();
          const resolutionEvents = yield* Queue.unbounded<void>();
          const drainResolutionEvents = Effect.gen(function* () {
            while (true) {
              const next = yield* Queue.poll(resolutionEvents);
              if (Option.isNone(next)) return;
            }
          });
          const notifySettingsChange = Effect.gen(function* () {
            yield* drainResolutionEvents;
            yield* Queue.offer(settingsChanges, {} as ServerSettings);
            yield* Queue.take(resolutionEvents);
          });
          const instanceId = ProviderInstanceId.make("omp-custom-model-live");
          const factory = yield* makeOmpCustomModelsClientFactory(
            ompQualifyTarget,
            {
              resolveCustomModels: () =>
                Effect.gen(function* () {
                  yield* Queue.offer(resolutionEvents, undefined);
                  return currentConnections;
                }),
              subscribeChanges: Effect.succeed(Stream.fromQueue(settingsChanges)),
            },
            instanceId,
            NodePath.join(root, "state"),
          );
          let client = yield* factory({
            target: ompQualifyTarget,
            command: binary,
            cwd: root,
            env: liveInstance(root).environment,
            extraArgs: [...OMP_ISOLATED_ARGS],
            sessionDir: NodePath.join(root, "session"),
          });
          const models = yield* client.getModels();
          expect(models.models).toContainEqual(
            expect.objectContaining({ provider: "scient_local-test", id: modelId }),
          );
          expect(client.assessModelConnections?.(models.models)).toContainEqual(
            expect.objectContaining({
              connectionId: "local-test",
              modelId: "qualification-model",
              state: "available",
              contextWindow: 262144,
              maxOutputTokens: 32768,
            }),
          );
          const commands = yield* client.getCommands();
          expect(commands.commands).toContainEqual(
            expect.objectContaining({ name: "scient-models-refresh" }),
          );
          const secondModel = {
            ...connection.models[0]!,
            id: "qualification-model-2",
            modelId: `${modelId}-secondary`,
            name: "Second qualification model",
          };
          currentConnections = [{ ...connection, models: [...connection.models, secondModel] }];
          yield* notifySettingsChange;
          expect((yield* client.getModels()).models).toContainEqual(
            expect.objectContaining({
              provider: "scient_local-test",
              id: secondModel.modelId,
            }),
          );
          currentConnections = [connection];
          yield* notifySettingsChange;
          expect(yield* client.getModels().pipe(Effect.result)).toMatchObject({ _tag: "Failure" });
          yield* client.close();
          client = yield* factory({
            target: ompQualifyTarget,
            command: binary,
            cwd: root,
            env: liveInstance(root).environment,
            extraArgs: [...OMP_ISOLATED_ARGS],
            sessionDir: NodePath.join(root, "session"),
          });
          expect((yield* client.getModels()).models).toContainEqual(
            expect.objectContaining({ provider: "scient_local-test", id: modelId }),
          );
          yield* client.setModel("scient_local-test", modelId);
          expect((yield* client.getState()).model).toMatchObject({
            provider: "scient_local-test",
            id: modelId,
          });
          yield* client.setThinkingLevel("off");
          const completed = yield* watchRpcTextTurn(client.events);
          yield* client.prompt({
            message:
              "Reply with only this literal text, no punctuation, formatting, or emoji: CUSTOM_MODEL_OK",
          });
          expect((yield* completed.pipe(Effect.timeout("60 seconds"))).trim()).toBe(
            "CUSTOM_MODEL_OK",
          );
          yield* client.shutdown;
          yield* client.close();
        }),
      ).pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.mergeAll(NodeServices.layer, NodeCrypto.layer),
            OmpExecutableGate.layer,
          ),
        ),
      ),
    120_000,
  );

  it.effect(
    "keeps a custom-model key an endpoint echoes out of adapter events and the native log",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const root = NodePath.join(NodeOS.tmpdir(), `scient-omp-custom-echo-${process.pid}`);
          NodeFS.rmSync(root, { recursive: true, force: true });
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => NodeFS.rmSync(root, { recursive: true, force: true })),
          );
          NodeFS.mkdirSync(root, { recursive: true });
          // Not key-shaped, so only the process's exact secret list can catch it.
          const key = "customlivekey-0123456789abcdef";
          // An OpenAI-compatible endpoint that rejects the key and echoes it.
          const server = NodeHttp.createServer((request, response) => {
            request.resume();
            request.on("end", () => {
              response.writeHead(401, { "content-type": "application/json" }).end(
                toJson({
                  error: {
                    message: `Incorrect API key provided: ${key}`,
                    type: "invalid_request_error",
                    code: "invalid_api_key",
                  },
                }),
              );
            });
          });
          const port = yield* Effect.acquireRelease(
            Effect.callback<number>((resume) => {
              server.listen(0, "127.0.0.1", () => {
                const address = server.address();
                resume(Effect.succeed(typeof address === "object" && address ? address.port : 0));
              });
            }),
            () =>
              Effect.callback<void>((resume) => {
                server.close(() => resume(Effect.void));
              }),
          );
          const instanceId = ProviderInstanceId.make("omp-custom-echo-live");
          const connection: ResolvedModelConnection = {
            id: "echo",
            name: "Echoing endpoint",
            protocol: "openai-completions",
            baseUrl: `http://127.0.0.1:${port}/v1`,
            credentialId: "echo-key",
            apiKey: Redacted.make(key),
            models: [
              {
                id: "echo-model",
                modelId: "echo-model",
                name: "Echo model",
                configurationMode: "manual",
                contextWindow: 32_000,
                maxOutputTokens: 2_048,
                images: false,
                reasoning: false,
                instanceIds: [instanceId],
              },
            ],
          };
          const stateDir = NodePath.join(root, "state");
          const factory = yield* makeOmpCustomModelsClientFactory(
            ompQualifyTarget,
            {
              resolveCustomModels: () => Effect.succeed([connection]),
              subscribeChanges: Effect.succeed(Stream.never),
            },
            instanceId,
            stateDir,
          );
          const logged: Array<unknown> = [];
          const { environment, homePath } = liveInstance(root);
          const threadId = ThreadId.make("omp-custom-echo-thread");
          const session = yield* nativeOmpSession({
            root,
            target: ompQualifyTarget,
            binaryPath: binary,
            instanceId,
            threadId,
            modelSelection: createModelSelection(instanceId, "scient_echo/echo-model"),
            stateDir,
            attachmentsDir: NodePath.join(root, "attachments"),
            environment,
            homePath,
            makeProcess: factory,
            nativeEventLogger: {
              filePath: "/dev/null",
              write: (event) =>
                Effect.sync(() => {
                  logged.push(event);
                }),
              close: () => Effect.void,
            },
          });
          const events: Array<ProviderAdapterEvent> = [];
          const terminal = yield* Deferred.make<void>();
          yield* session.events.pipe(
            Stream.runForEach((event) =>
              Effect.sync(() => events.push(event)).pipe(
                Effect.andThen(
                  event.type === "turn.terminal"
                    ? Deferred.succeed(terminal, undefined)
                    : Effect.void,
                ),
              ),
            ),
            Effect.forkScoped,
          );
          yield* session.start({ text: "Say hello." });
          yield* Deferred.await(terminal).pipe(Effect.timeout("60 seconds"));
          const snapshot = {
            session: session.runtime.providerSession,
            thread: session.latestProviderThread(),
          };
          yield* session.close;

          const completed = events.find((event) => event.type === "turn.terminal");
          expect(completed).toMatchObject({ status: "failed" });
          expect(toJson(completed)).toContain("Incorrect API key provided: [REDACTED]");
          expect(logged.length).toBeGreaterThan(0);
          expect(toJson(events)).not.toContain(key);
          expect(toJson(logged)).not.toContain(key);
          expect(toJson(snapshot)).not.toContain(key);
          // Oh My Pi 18.3.1 itself writes the provider's error, key included,
          // to its log under HOME and to the session transcript. Scient cannot
          // redact those (docs/user/providers-omp.md); no other file holds it,
          // including a leftover bootstrap.
          expect(
            filesContaining(root, key).filter(
              (file) =>
                !file.startsWith(ompQualifyLogsDir) &&
                !(
                  (file.startsWith(
                    NodePath.join("state", `${ompQualifyTarget.stateNamespace}-sessions`),
                  ) ||
                    // The same transcripts, through the stats dashboard's link.
                    file.startsWith(NodePath.join("home", "agent", "sessions"))) &&
                  file.endsWith(".jsonl")
                ),
            ),
          ).toEqual([]);
        }),
      ).pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.mergeAll(NodeServices.layer, NodeCrypto.layer),
            OmpExecutableGate.layer,
            McpProviderSessions.layer,
          ),
        ),
      ),
    120_000,
  );
});
