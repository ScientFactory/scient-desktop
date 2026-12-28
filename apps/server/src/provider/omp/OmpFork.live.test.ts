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
import { createModelSelection } from "@t3tools/shared/model";
import * as Effect from "effect/Effect";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import type { ResolvedModelConnection } from "../../customModels.ts";
import { nativeOmpSession, watchNativeOmpTextTurn } from "../testUtils/nativeOmpSession.ts";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import { makeOmpCustomModelsClientFactory } from "./OmpCustomModels.ts";
import * as OmpExecutableGate from "./OmpExecutableGate.ts";
import { ompLiveInstance, ompQualifyBinary, ompQualifyTarget } from "./OmpLive.testFixtures.ts";

class NativeForkFixtureError extends Schema.TaggedError<NativeForkFixtureError>()(
  "NativeForkFixtureError",
  { message: Schema.String },
) {}

/** Real RPC and native tools; only the model is a loopback stub. */
describe.runIf(ompQualifyBinary)("real Oh My Pi fork history", () => {
  it.effect(
    "delivers every byte of a history over one RPC frame, with an image",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-omp-fork-live-"));
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => NodeFS.rmSync(root, { recursive: true, force: true })),
          );
          const { environment, homePath } = ompLiveInstance(root, {
            blockEgress: true,
            baseEnv: { PATH: (yield* HostProcess.Environment).PATH ?? "" },
          });
          // One long JSON line, like an actual fork handoff. Reading a preview of
          // this line is insufficient: the stub requests every byte range in order.
          const prompt =
            "SCIENT_FORK_CONTEXT_JSON\n" +
            JSON.stringify({
              messages: Array.from({ length: 7000 }, (_, i) => ({
                role: "user",
                text: `entry-${i}:` + "retained history ".repeat(9),
              })),
            }) +
            "\n\nContinue using the complete history and attached image.";
          expect(Buffer.byteLength(prompt)).toBeGreaterThan(1_048_576);
          const chunkSize = 16_384;
          const chunks = Array.from({ length: Math.ceil(prompt.length / chunkSize) }, (_, i) =>
            prompt.slice(i * chunkSize, (i + 1) * chunkSize),
          );
          let delivered = 0;
          let contextPath: string | undefined;
          let sawImage = false;
          let failure: string | undefined;
          const server = NodeHttp.createServer((request, response) => {
            // Local provider discovery probes the endpoint before sending a chat request.
            if (request.method === "GET") {
              response.writeHead(404).end();
              return;
            }
            let raw = "";
            request.on("data", (chunk) => {
              raw += chunk;
            });
            request.on("end", () => {
              try {
                const body = JSON.parse(raw) as {
                  messages: Array<{
                    role: string;
                    content: string | Array<{ type: string; text?: string }>;
                  }>;
                };
                const messageText = (message: (typeof body.messages)[number]) =>
                  typeof message.content === "string"
                    ? [message.content]
                    : message.content.flatMap((part) => part.text ?? []);
                // Compaction asks for a handoff with the previous tool result still in history.
                // Only the next normal turn should consume that result.
                const lastMessage = body.messages.at(-1);
                const handoff =
                  lastMessage?.role === "user" &&
                  messageText(lastMessage).some((text) =>
                    text.includes("Write a handoff document"),
                  );
                sawImage ||= body.messages.some(
                  (message) =>
                    Array.isArray(message.content) &&
                    message.content.some((part) => part.type === "image_url"),
                );
                if (contextPath === undefined) {
                  const encodedPath = body.messages
                    .flatMap(messageText)
                    .flatMap((text) =>
                      [
                        ...text.matchAll(/"(?:[^"\\]|\\.)*scient-prompt-(?:[^"\\]|\\.)*\.txt"/gu),
                      ].map((match) => match[0]),
                    )
                    .find((path) => path.length > 0);
                  if (!encodedPath)
                    throw new NativeForkFixtureError({
                      message: "Missing context file in native model input",
                    });
                  contextPath = JSON.parse(encodedPath) as string;
                } else if (!handoff) {
                  const last = body.messages.filter((message) => message.role === "tool").at(-1);
                  const output =
                    typeof last?.content === "string"
                      ? last.content
                      : (last?.content.map((part) => part.text ?? "").join("\n") ?? "");
                  const encoded = output
                    .split("\n")
                    .filter((line) => /^[A-Za-z0-9+/=]+$/u.test(line))
                    .join("");
                  if (Buffer.from(encoded, "base64").toString("utf8") !== chunks[delivered])
                    throw new NativeForkFixtureError({
                      message: `Native tool did not deliver complete chunk ${delivered}: ${output.length} bytes: ${output.slice(0, 400)} ... ${output.slice(-200)}`,
                    });
                  delivered += 1;
                }
                response.writeHead(200, { "content-type": "text/event-stream" });
                const delta = (delta: unknown, finish_reason: string | null = null) =>
                  response.write(
                    `data: ${JSON.stringify({ id: "fork-stub", object: "chat.completion.chunk", created: 1, model: "context", choices: [{ index: 0, delta, finish_reason }] })}\n\n`,
                  );
                delta({ role: "assistant", content: "" });
                if (handoff) {
                  delta({
                    content: `Continue reading ${contextPath} at chunk ${delivered} (${chunkSize} bytes per chunk).`,
                  });
                  delta({}, "stop");
                } else if (delivered < chunks.length) {
                  const escaped = contextPath.replaceAll("'", "'\\''");
                  delta({
                    tool_calls: [
                      {
                        index: 0,
                        id: `read_context_${delivered}`,
                        type: "function",
                        function: {
                          name: "bash",
                          arguments: JSON.stringify({
                            command: `dd if='${escaped}' bs=${chunkSize} skip=${delivered} count=1 2>/dev/null | base64 | fold -w 256`,
                            timeout: 10,
                          }),
                        },
                      },
                    ],
                  });
                  delta({}, "tool_calls");
                } else {
                  delta({ content: "All retained history and the image were received." });
                  delta({}, "stop");
                }
                response.end("data: [DONE]\n\n");
              } catch (error) {
                failure = String(error);
                response.writeHead(400, { "content-type": "application/json" });
                response.end(
                  JSON.stringify({ error: { message: failure, type: "invalid_request_error" } }),
                );
              }
            });
          });
          yield* Effect.addFinalizer(() =>
            Effect.promise(
              () =>
                new Promise<void>((resolve) => {
                  server.closeAllConnections();
                  server.close(() => resolve());
                }),
            ),
          );
          yield* Effect.promise(
            () => new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve)),
          );
          const address = server.address();
          if (!address || typeof address === "string")
            throw new NativeForkFixtureError({ message: "Stub did not listen" });
          const instanceId = ProviderInstanceId.make("omp-fork-live");
          const connection: ResolvedModelConnection = {
            id: "stub",
            name: "Stub",
            protocol: "openai-completions",
            baseUrl: `http://127.0.0.1:${address.port}/v1`,
            credentialId: null,
            apiKey: null,
            models: [
              {
                id: "context",
                modelId: "context",
                name: "Context",
                configurationMode: "manual",
                contextWindow: 1_000_000,
                maxOutputTokens: 4096,
                images: true,
                imageInput: "enabled",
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
          const attachmentsDir = NodePath.join(root, "attachments");
          NodeFS.mkdirSync(attachmentsDir);
          const image = Buffer.from(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8n8AAAAASUVORK5CYII=",
            "base64",
          );
          NodeFS.writeFileSync(NodePath.join(attachmentsDir, "fork-image.png"), image);
          const threadId = ThreadId.make("omp-fork-live-thread");
          const modelSelection = createModelSelection(instanceId, "scient_stub/context");
          const options = {
            root,
            target: ompQualifyTarget,
            binaryPath: ompQualifyBinary!,
            instanceId,
            threadId,
            modelSelection,
            stateDir,
            attachmentsDir,
            environment,
            homePath,
            makeProcess: factory,
          };
          const session = yield* nativeOmpSession(options);
          const capacity = session.runtime.getModelContextWindow;
          if (!capacity) return yield* Effect.die("Missing native model capacity getter");
          expect(capacity(modelSelection)).toBe(1_000_000);
          const completed = yield* watchNativeOmpTextTurn(session.events);
          yield* session.start({
            text: prompt,
            attachments: [
              {
                type: "image",
                id: "fork-image",
                name: "fork-image.png",
                mimeType: "image/png",
                sizeBytes: image.length,
              },
            ],
          });
          const answer = yield* completed.pipe(Effect.timeout("120 seconds"));
          expect(failure).toBeUndefined();
          expect(answer).toBe("All retained history and the image were received.");
          expect(delivered).toBe(chunks.length);
          expect(sawImage).toBe(true);
          const prior = session.latestProviderThread();
          expect(prior.nativeMetadata?.resumeCursor).toBeDefined();
          yield* session.close;
          expect(contextPath).toBeDefined();
          expect(NodeFS.existsSync(contextPath!)).toBe(false);
          const resumed = yield* nativeOmpSession({ ...options, resumeProviderThread: prior });
          expect(resumed.runtime.providerSession.status).toBe("ready");
          expect(resumed.providerThread.nativeThreadRef?.nativeId).toBe(
            prior.nativeThreadRef?.nativeId,
          );
          yield* resumed.close;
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
    180_000,
  );
});
