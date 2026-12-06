import * as SecureRandom from "effect/crypto/SecureRandom";
import type { SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  ClaudeSettings,
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Claude from "../Adapters/ClaudeAdapterV2.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import { EventSinkV2 } from "../EventSink.ts";
import { OrchestratorV2 } from "../Orchestrator.ts";
import * as Registry from "../ProviderAdapterRegistry.ts";
import { layerWithRegistry as makeOrchestratorV2ReplayLayerWithRegistry } from "../testkit/ProviderReplayHarness.ts";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import { CLAUDE_MODEL_SELECTION } from "../testkit/fixtures/shared.ts";
import { freezeConversationForkNativeSource } from "./ConversationForkNativeSource.ts";
import { forkConversation } from "../testkit/ConversationForkCommand.ts";

const sourceId = ThreadId.make("claude-root-boundary-source");
const targetId = ThreadId.make("claude-root-boundary-target");
const sourceSession = "00000000-0000-4000-8000-000000000941";
const targetSession = "00000000-0000-4000-8000-000000000942";
const sourceUuid = "00000000-0000-4000-8000-000000000943";
const targetUuid = "00000000-0000-4000-8000-000000000944";
const sdkFrame = (frame: unknown): SDKMessage => frame as SDKMessage;
const settings = Schema.decodeSync(ClaudeSettings)({});
const waitComplete = Effect.fn("ClaudeBoundary.waitComplete")(function* (threadId: ThreadId) {
  const orchestrator = yield* OrchestratorV2;
  const cursor = yield* orchestrator.getThreadEventSequence(threadId);
  const pull = yield* Stream.toPull(
    orchestrator.streamStoredEventsFrom({ threadId, afterSequence: cursor }),
  );
  const initial = yield* orchestrator.getThreadProjection(threadId);
  const result = yield* Stream.concat(
    Stream.succeed(initial),
    Stream.fromPull(Effect.succeed(pull)).pipe(
      Stream.mapEffect(() => orchestrator.getThreadProjection(threadId)),
    ),
  ).pipe(
    Stream.filter((projection) =>
      ["completed", "failed"].includes(projection.runs.at(-1)?.status ?? ""),
    ),
    Stream.runHead,
    Effect.timeout("15 seconds"),
  );
  assert.ok(Option.isSome(result));
  assert.equal(result.value.runs.at(-1)?.status, "completed");
  return result.value;
});

const toolResult = (session: string, uuid: string, toolUseId: string) =>
  sdkFrame({
    type: "user",
    session_id: session,
    uuid,
    parent_tool_use_id: null,
    message: {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: toolUseId, content: "done", is_error: false }],
    },
  });

it.live.each([
  {
    caseTitle:
      "native Claude fork cuts at the streamed reply's SDK uuid through real SQL and first provider offer",
    tool: "none",
  },
  {
    caseTitle: "a Claude turn whose tool ran before its reply forks at that reply",
    tool: "before-reply",
  },
  {
    caseTitle: "a Claude turn that ends on a tool result after its reply hands off context",
    tool: "after-reply",
  },
  {
    caseTitle: "a Claude turn a Stop hook ended after its reply hands off context",
    tool: "stop-hook",
  },
] as const)("$caseTitle", ({ tool }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const cwd = yield* checkpointWorkspace("claude-root-boundary");
      const fileSystem = yield* FileSystem.FileSystem;
      const attachmentsDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "scient-claude-boundary-attachments-",
      });
      const forks: Claude.ClaudeAgentSdkSessionForkInput[] = [];
      const offers: SDKUserMessage[] = [];
      const random = yield* SecureRandom.SecureRandom;
      const path = yield* Path.Path;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const processSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const adapter = Claude.makeClaudeAdapterV2({
        random,
        instanceId: Claude.CLAUDE_DEFAULT_INSTANCE_ID,
        settings,
        environment: {},
        attachmentsDir,
        fileSystem,
        path,
        idAllocator,
        queryRunner: {
          allocateSessionId: Effect.succeed(sourceSession),
          open: (input) =>
            Effect.gen(function* () {
              const messages = yield* Queue.unbounded<SDKMessage>();
              const session =
                typeof input.options.resume === "string"
                  ? input.options.resume
                  : (input.options.sessionId ?? sourceSession);
              const uuid = input.threadId === sourceId ? sourceUuid : targetUuid;
              const text =
                input.threadId === sourceId
                  ? "Root answer at the exact native boundary"
                  : "Native destination answer";
              return {
                renameSession: () => Effect.void,
                stopTask: () => Effect.die("Unexpected workflow task stop in this fixture."),
                backgroundTasks: () => Effect.succeed(false),
                mcpServerStatus: Effect.succeed([]),
                readMcpResource: () => Effect.die("unexpected MCP resource read"),
                mcpAuthenticate: () => Effect.die("unexpected MCP sign-in"),
                mcpSubmitOAuthCallbackUrl: () => Effect.die("unexpected MCP sign-in"),
                reconnectMcpServer: () => Effect.die("unexpected MCP reconnect"),
                callMcpTool: () => Effect.die("unexpected MCP tool call"),
                listPermissionRules: Effect.die("unexpected permission rules read"),
                setPermissionMode: () =>
                  Effect.die("Permission-mode mutation is outside this fixture."),
                messages: Stream.fromQueue(messages),
                offer: (message: SDKUserMessage) =>
                  Effect.gen(function* () {
                    offers.push(message);
                    yield* Queue.offerAll(messages, [
                      sdkFrame({ ...message, session_id: session, parent_tool_use_id: null }),
                      ...(tool === "before-reply" && input.threadId === sourceId
                        ? [
                            sdkFrame({
                              type: "assistant",
                              session_id: session,
                              uuid: "00000000-0000-4000-8000-000000000948",
                              parent_tool_use_id: null,
                              message: {
                                model: "claude-sonnet-4-6",
                                id: "msg_tool_round",
                                type: "message",
                                role: "assistant",
                                content: [
                                  { type: "tool_use", id: "toolu_read", name: "Bash", input: {} },
                                ],
                                stop_reason: null,
                                stop_sequence: null,
                                usage: {
                                  input_tokens: 1,
                                  output_tokens: 1,
                                  cache_creation_input_tokens: 0,
                                  cache_read_input_tokens: 0,
                                },
                              },
                            }),
                            toolResult(
                              session,
                              "00000000-0000-4000-8000-000000000949",
                              "toolu_read",
                            ),
                          ]
                        : []),
                      // The CLI streams the reply under its API message id before the snapshot.
                      ...[
                        { type: "message_start", message: { id: `msg_${uuid}` } },
                        {
                          type: "content_block_start",
                          index: 0,
                          content_block: { type: "text", text: "" },
                        },
                        {
                          type: "content_block_delta",
                          index: 0,
                          delta: { type: "text_delta", text },
                        },
                        { type: "content_block_stop", index: 0 },
                      ].map((event, index) =>
                        sdkFrame({
                          type: "stream_event",
                          event,
                          parent_tool_use_id: null,
                          session_id: session,
                          uuid: `00000000-0000-4000-8001-00000000000${index}`,
                        }),
                      ),
                      sdkFrame({
                        type: "assistant",
                        session_id: session,
                        uuid,
                        parent_tool_use_id: null,
                        message: {
                          model: "claude-sonnet-4-6",
                          id: `msg_${uuid}`,
                          type: "message",
                          role: "assistant",
                          content: [
                            { type: "text", text },
                            ...(tool === "after-reply" && input.threadId === sourceId
                              ? [
                                  {
                                    type: "tool_use",
                                    id: "toolu_finish",
                                    name: "Bash",
                                    input: {},
                                  },
                                ]
                              : []),
                          ],
                          stop_reason: null,
                          stop_sequence: null,
                          usage: {
                            input_tokens: 1,
                            output_tokens: 1,
                            cache_creation_input_tokens: 0,
                            cache_read_input_tokens: 0,
                          },
                        },
                      }),
                      // A tool that ends the turn writes its result after the last reply.
                      ...(tool === "after-reply" && input.threadId === sourceId
                        ? [
                            toolResult(
                              session,
                              "00000000-0000-4000-8000-000000000947",
                              "toolu_finish",
                            ),
                          ]
                        : []),
                      sdkFrame({
                        type: "result",
                        subtype: "success",
                        session_id: session,
                        uuid:
                          input.threadId === sourceId
                            ? "00000000-0000-4000-8000-000000000945"
                            : "00000000-0000-4000-8000-000000000946",
                        duration_ms: 10,
                        duration_api_ms: 10,
                        is_error: false,
                        num_turns: 1,
                        result: text,
                        stop_reason: "end_turn",
                        // A Stop hook's reason is saved after the reply without a user frame.
                        terminal_reason:
                          tool === "stop-hook" && input.threadId === sourceId
                            ? "stop_hook_prevented"
                            : "completed",
                        total_cost_usd: 0,
                        usage: {
                          input_tokens: 1,
                          output_tokens: 1,
                          cache_creation_input_tokens: 0,
                          cache_read_input_tokens: 0,
                        },
                        modelUsage: {},
                        permission_denials: [],
                      }),
                    ]);
                  }),
                setModel: () => Effect.void,
                applyFlagSettings: () => Effect.void,
                interrupt: Effect.void,
                close: Queue.shutdown(messages),
              };
            }),
          forkSession: (input) =>
            Effect.sync(() => {
              forks.push(input);
              return { sessionId: targetSession };
            }),
          subagentLaunchToolUseId: () => Effect.succeed(null),
          subagentModel: () => Effect.succeed(null),
          assertComplete: Effect.void,
        },
      }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, processSpawner));
      yield* Effect.gen(function* () {
        const orchestrator = yield* OrchestratorV2;
        const sink = yield* EventSinkV2;
        const now = yield* DateTime.now;
        const projectId = ProjectId.make("claude-root-boundary-project");
        yield* sink.commitProjectCommand({
          commandId: CommandId.make("claude-boundary-project-create"),
          commandType: "project.create",
          projectId,
          acceptedAt: now,
          event: {
            eventId: EventId.make("claude-boundary-project-created"),
            type: "project.created",
            aggregateKind: "project",
            aggregateId: projectId,
            occurredAt: DateTime.formatIso(now),
            commandId: null,
            causationEventId: null,
            correlationId: null,
            metadata: {},
            payload: {
              projectId,
              title: "Claude boundary",
              workspaceRoot: cwd,
              scripts: [],
              defaultModelSelection: CLAUDE_MODEL_SELECTION,
              createdAt: DateTime.formatIso(now),
              updatedAt: DateTime.formatIso(now),
            },
          },
        });
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make("claude-boundary-source-create"),
          threadId: sourceId,
          projectId,
          title: "Claude source",
          modelSelection: CLAUDE_MODEL_SELECTION,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          createdBy: "user",
          creationSource: "web",
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("claude-boundary-source-turn"),
          threadId: sourceId,
          messageId: MessageId.make("claude-boundary-source-message"),
          text: "Source question",
          attachments: [],
          modelSelection: CLAUDE_MODEL_SELECTION,
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        });
        const source = yield* waitComplete(sourceId);
        const answer = source.turnItems.find(
          (item) =>
            item.type === "assistant_message" &&
            item.nativeItemRef?.nativeId === `msg_${sourceUuid}:text:0`,
        );
        assert.ok(answer?.type === "assistant_message");
        assert.equal(source.providerTurns[0]?.nativeTurnRef?.strength, "weak");
        assert.equal(source.providerTurns[0]?.nativeTurnRef?.nativeId, sourceUuid);
        const nativeDecision = freezeConversationForkNativeSource({
          projection: source,
          retainedSourceItems: source.visibleTurnItems
            .toSorted((a, b) => a.position - b.position)
            .map(({ item }) => item),
          boundaryRunId: source.runs.at(-1)?.id ?? null,
          sourceKind: "assistant-response",
        });
        if (tool === "after-reply" || tool === "stop-hook") {
          assert.deepStrictEqual(nativeDecision, {
            strategy: "portable_context",
            reason: "The frozen Claude turn is not known to end at its last reply.",
          });
          return;
        }
        assert.equal(
          nativeDecision.strategy,
          "native_fork",
          nativeDecision.strategy === "portable_context" ? nativeDecision.reason : undefined,
        );
        yield* forkConversation({
          type: "thread.fork",
          commandId: CommandId.make("claude-boundary-fork"),
          originThreadId: sourceId,
          newThreadId: targetId,
          sourceAssistantMessageId: answer.messageId,
          workspaceMode: "local",
        });
        yield* orchestrator.dispatch({
          type: "thread.delete",
          commandId: CommandId.make("claude-boundary-delete-source"),
          threadId: sourceId,
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("claude-boundary-target-turn"),
          threadId: targetId,
          messageId: MessageId.make("claude-boundary-target-message"),
          text: "Target question",
          attachments: [],
          modelSelection: CLAUDE_MODEL_SELECTION,
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        });
        const target = yield* waitComplete(targetId);
        assert.lengthOf(
          forks,
          1,
          "A scoped weak Claude UUID must qualify for exact native cloning",
        );
        assert.equal(forks[0]?.sessionId, sourceSession);
        assert.equal(forks[0]?.options.upToMessageId, sourceUuid);
        assert.equal(forks[0]?.threadId, targetId);
        assert.equal(target.contextTransfers[0]?.resolution?.strategy, "native_fork");
        assert.equal(target.providerThreads[0]?.nativeThreadRef?.nativeId, targetSession);
        assert.lengthOf(offers, 2);
        assert.equal(
          offers[1]?.message.content,
          "Target question",
          "Native cloning must not also deliver the inherited portable prefix",
        );
      }).pipe(
        Effect.provide(
          makeOrchestratorV2ReplayLayerWithRegistry(
            { name: "claude-root-boundary", runtimePolicyOverride: { cwd } },
            Registry.layerFromAdaptersEffect(adapter.pipe(Effect.map((created) => [created]))),
            { configureMcp: false },
          ),
        ),
      );
    }).pipe(
      Effect.provide(Layer.mergeAll(IdAllocator.layer, NodeServices.layer, NodeCrypto.layer)),
    ),
  ),
);
