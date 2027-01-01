import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  isLegacyMcpStartupNotice,
  MCP_SIGN_IN_REQUEST_NATIVE_PREFIX,
} from "@t3tools/contracts/threadMcpStatus";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { assert, describe, it } from "@effect/vitest";
import type { ElicitationRequest } from "@anthropic-ai/claude-agent-sdk";
import type { McpCapability } from "../../mcp/McpInvocationContext.ts";
import {
  buildScientAwareness,
  buildScientBrowserAwareness,
} from "../../provider/ScientAwareness.ts";
import { SCIENT_DEVICE_TOOL_INSTRUCTIONS_WITH_TOOL_SEARCH } from "../../provider/ScientProviderInstructions.ts";
import { CLAUDE_SCIENT_TOOL_PROJECTION } from "../../provider/ScientToolProjection.ts";
import type { McpProviderSessionConfig } from "@t3tools/provider-core/server/mcpSession";
import { ProviderAdapterRuntimePolicy } from "@t3tools/provider-core/server/ProviderAdapter";
import * as ClaudeAdapter from "./ClaudeAdapter.ts";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderSessionId, RunAttemptId } from "@t3tools/contracts/baseSchemas";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import { type ProviderAdapterEvent } from "@t3tools/provider-core/server/ProviderAdapter";
import type { ProviderContinuationRequest } from "@t3tools/provider-core/server/ProviderContinuationRequests";
import { makeProviderFailure } from "@t3tools/provider-core/server/failure";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import {
  CLAUDE_TEST_MODEL_SELECTION,
  CLAUDE_TEST_RUNTIME_POLICY,
  DEFAULT_CLAUDE_SETTINGS,
  makeClaudeTestTurnInput,
} from "./ClaudeAdapter.fixture.ts";
import * as ThreadMcpStatusRegistry from "../../mcpApps/ThreadMcpStatusRegistry.ts";
import {
  awaitUntil,
  claudeSdkFrame,
  makeAssistantErrorFrame,
  makeAssistantTextFrame,
  makeResultFrame,
  makeWakeHarness,
  makeWakeHarnessWithOptions,
  turnOneResult,
  WAKE_NATIVE_SESSION,
  WAKE_TASK_ID,
  wakeNotification,
  wakeResult,
  wakeTaskStarted,
} from "./ClaudeAdapter.wake.testkit.ts";

import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";
import {
  STALE_TASK_NOTIFICATION_RESULT_TEXT,
  staleTaskNotificationResult,
  wakeAssistant,
} from "./ClaudeAdapter.wake.testkit.ts";

import { ChatAttachmentId, ChatImageAttachment } from "@t3tools/contracts/chatAttachment";
import { RunId } from "@t3tools/contracts/baseSchemas";
import { type ProviderAdapterTurnInput } from "@t3tools/provider-core/server/ProviderAdapter";

import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { ChatFileAttachment } from "@t3tools/contracts/chatAttachment";
import { MessageId } from "@t3tools/contracts/baseSchemas";
import { attachmentRelativePath } from "../../attachmentStore.ts";
import {
  makeSubagentAssistantFrames,
  makeSubagentNotificationFrame,
  makeSubagentTaskStartedFrame,
  makeSubagentToolResultFrame,
  subagentRouting,
  WAKE_TASK_DESCRIPTION,
} from "./ClaudeAdapter.wake.testkit.ts";

import * as HostProcess from "@t3tools/shared/HostProcess";
import { formatClaudeResumeCompactionQuestion } from "@t3tools/shared/claudeCompaction";
import * as ServerConfig from "../../config.ts";

import * as Cause from "effect/Cause";
import * as TestClock from "effect/testing/TestClock";
import { isStopInterruptError, isStopQueryRunnerError } from "./ClaudeAdapter.fixture.ts";
import { makeCapturedStopHarness } from "./ClaudeAdapter.stop.testkit.ts";
import { providerThreadRosterEvents } from "./ClaudeAdapter.wake.testkit.ts";
// Scient's ClaudeAdapter cases: native Stop fencing, workflows, account auth, MCP connectors
// and awareness, attachments. Upstream's own cases live in ClaudeAdapter.test.ts.
import type { McpServerStatus } from "@anthropic-ai/claude-agent-sdk";
import * as Clock from "effect/Clock";
import type { ProviderNativeInventory } from "../../provider/ScientProviderInstanceSeams.ts";
import * as ProviderInstallationGate from "../../provider/ProviderInstallationGate.ts";

// Fresh per case: Effect.provide builds the layer again on every call.
const adapterServices = Layer.mergeAll(
  IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layerSecureRandom)),
  NodeServices.layer,
  NodeCrypto.layer,
  McpProviderSessions.layer,
);

describe("ClaudeAdapter background wake turns (Admission)", () => {
  it.effect(
    "retains uncertain admission when an offered native prompt fails before acknowledgment",
    () =>
      Effect.gen(function* () {
        const h = yield* makeWakeHarness;
        yield* h.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: h.threadId,
            providerThread: h.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("uncertain-native-offer"),
            text: "Do not repeat an uncertain offer",
            attachments: [],
          }),
        );
        yield* Queue.offer(
          h.sdkMessages,
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000799",
            result: "",
            subtype: "error_during_execution",
            isError: true,
            errors: ["Native response lost before acknowledgement"],
            terminalReason: "api_error",
          }),
        );
        assert.equal((yield* Queue.take(h.terminalReceipts)).status, "failed");
        const turns = h.events
          .filter((event) => event.type === "provider_turn.updated")
          .map((event) => event.providerTurn);
        assert.equal(turns[0]?.nativeAcceptance, "pending");
        assert.equal(turns.at(-1)?.nativeAcceptance, "unknown");
        assert.isTrue(turns.every((turn) => turn.acceptedAt === undefined));
        assert.lengthOf(h.offeredMessages, 1);
      }).pipe(Effect.provide(adapterServices)),
  );

  it.effect.each([
    "foreign-session",
    "child-replay",
    "synthetic-model",
    "synthetic-id",
    "api-error",
    "owned-root",
  ] as const)("keeps Claude's inclusive fork cursor owned by the root query: %s", (kind) =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* makeWakeHarness;
        const now = yield* DateTime.now;
        yield* h.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: h.threadId,
            providerThread: h.providerThread,
            now,
            attemptId: RunAttemptId.make(`attempt-cursor-${kind}`),
            text: "Answer with native root ownership.",
            attachments: [],
            providerTurnOrdinal: 1,
          }),
        );
        const rootUuid = "00000000-0000-4000-8000-000000009001";
        const nextUuid = "00000000-0000-4000-8000-000000009002";
        yield* h.offerAndWait(makeAssistantTextFrame({ uuid: rootUuid, text: "Root answer." }));
        if (kind === "foreign-session") {
          for (const event of [
            { type: "message_start", message: { id: "foreign-thinking" } },
            {
              type: "content_block_start",
              index: 0,
              content_block: { type: "thinking", thinking: "Foreign thought." },
            },
            { type: "content_block_stop", index: 0 },
          ]) {
            yield* h.offerAndWait(
              claudeSdkFrame({
                type: "stream_event",
                event,
                parent_tool_use_id: null,
                session_id: "foreign-native-session",
                uuid: nextUuid,
              }),
            );
          }
        }
        const candidate = makeAssistantTextFrame({
          uuid: kind === "synthetic-id" ? "turn:synthetic-message" : nextUuid,
          text: "Candidate answer.",
        });
        if (candidate.type !== "assistant") assert.fail("Expected native assistant fixture.");
        yield* h.offerAndWait(
          claudeSdkFrame({
            ...candidate,
            session_id: kind === "foreign-session" ? "foreign-native-session" : WAKE_NATIVE_SESSION,
            parent_tool_use_id: kind === "child-replay" ? "cursor-child-tool" : null,
            message: {
              ...candidate.message,
              model: kind === "synthetic-model" ? "<synthetic>" : candidate.message.model,
            },
            ...(kind === "api-error" ? { error: "server_error" } : {}),
          }),
        );
        if (kind === "child-replay") {
          // Registration releases the held child frame through the real replay
          // route after the root answer. It must never move the root cursor.
          yield* h.offerAndWait(
            claudeSdkFrame({
              type: "system",
              subtype: "task_started",
              task_id: "cursor-child-task",
              tool_use_id: "cursor-child-tool",
              description: "Child answer",
              subagent_type: "general-purpose",
              is_backgrounded: true,
              task_type: "local_agent",
              prompt: "Inspect independently.",
              uuid: "00000000-0000-4000-8000-000000009003",
              session_id: WAKE_NATIVE_SESSION,
            }),
          );
        }
        yield* h.offerAndWait(
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000009004",
            result: "Done.",
          }),
        );
        yield* Queue.take(h.terminalReceipts);
        const terminalTurn = h.events.findLast(
          (event) =>
            event.type === "provider_turn.updated" && event.providerTurn.status === "completed",
        );
        if (terminalTurn?.type !== "provider_turn.updated")
          assert.fail("Missing persisted native turn artifact.");
        assert.equal(
          terminalTurn.providerTurn.nativeTurnRef?.nativeId,
          kind === "owned-root" ? nextUuid : rootUuid,
        );
        assert.equal(terminalTurn.providerTurn.nativeTurnRef?.strength, "weak");
        const rootItems = h.events.flatMap((event) =>
          event.type === "turn_item.updated" && event.turnItem.threadId === h.threadId
            ? [event.turnItem]
            : [],
        );
        assert.ok(rootItems.some((item) => item.nativeItemRef?.nativeId === rootUuid));
        if (kind === "foreign-session") {
          assert.equal(
            rootItems.some((item) => item.type === "reasoning"),
            false,
          );
        }
        if (kind === "foreign-session" || kind === "child-replay") {
          assert.equal(
            rootItems.some((item) => item.nativeItemRef?.nativeId === nextUuid),
            false,
          );
          assert.equal(
            h.events.some(
              (event) =>
                event.type === "message.updated" &&
                event.message.threadId === h.threadId &&
                event.message.text === "Candidate answer.",
            ),
            false,
          );
        }
        if (kind === "child-replay") {
          yield* awaitUntil(
            () =>
              h.events.some(
                (event) =>
                  event.type === "message.updated" &&
                  event.message.threadId !== h.threadId &&
                  event.message.text === "Candidate answer.",
              ),
            "owned child replay projection",
          );
        }
      }).pipe(Effect.provide(adapterServices)),
    ),
  );
});

describe("ClaudeAdapter Auto-accept edits (Approvals)", () => {
  it.effect.each(
    [false, true].map((granted) => ({
      caseTitle: `asks before a command and delivers actual session awareness with grants ${granted}`,
      granted,
    })),
  )("$caseTitle", ({ granted }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const attachmentsDir = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-claude-accept-edits-",
        });
        let openedOptions: ClaudeAdapter.ClaudeAgentSdkQueryOptions | undefined;
        const adapter = yield* ClaudeAdapter.makeClaudeAdapter({
          random: yield* SecureRandom.SecureRandom,
          instanceId: ClaudeAdapter.CLAUDE_DEFAULT_INSTANCE_ID,
          settings: DEFAULT_CLAUDE_SETTINGS,
          environment: {},
          attachmentsDir,
          fileSystem,
          path: yield* Path.Path,
          idAllocator,
          queryRunner: {
            allocateSessionId: Effect.succeed("native-thread-claude-accept-edits"),
            open: (input) =>
              Effect.sync(() => {
                openedOptions = input.options;
                return {
                  renameSession: () => Effect.void,
                  stopTask: () => Effect.die("Unexpected workflow task stop in this fixture."),
                  backgroundTasks: () => Effect.succeed(false),
                  hasListeningServer: Effect.succeed(false),
                  mcpServerStatus: Effect.succeed([]),
                  readMcpResource: () => Effect.die("unexpected MCP resource read"),
                  mcpAuthenticate: () => Effect.die("unexpected MCP sign-in"),
                  mcpSubmitOAuthCallbackUrl: () => Effect.die("unexpected MCP sign-in"),
                  reconnectMcpServer: () => Effect.die("unexpected MCP reconnect"),
                  callMcpTool: () => Effect.die("unexpected MCP tool call"),
                  listPermissionRules: Effect.die("unexpected permission rules read"),
                  setPermissionMode: () =>
                    Effect.die("Permission-mode mutation is outside this fixture."),
                  messages: Stream.never,
                  offer: () => Effect.void,
                  setModel: () => Effect.void,
                  applyFlagSettings: () => Effect.void,
                  interrupt: Effect.void,
                  close: Effect.void,
                };
              }),
            forkSession: () => Effect.die("unused"),
            subagentLaunchToolUseId: () => Effect.succeed(null),
            subagentModel: () => Effect.succeed(null),
            assertComplete: Effect.void,
          },
        });
        const runtimePolicy = ProviderAdapterRuntimePolicy.make({
          runtimeMode: "auto-accept-edits",
          interactionMode: "default",
          cwd: "/workspace",
        });
        const threadId = ThreadId.make("thread-claude-accept-edits");
        const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
        const capabilities = new Set(["documents:build", "compute", "skills:read"] as const);
        if (granted) {
          yield* mcpSessions.set({
            environmentId: EnvironmentId.make("claude-native-awareness"),
            threadId,
            providerSessionId: "claude-native-awareness",
            providerInstanceId: CLAUDE_TEST_MODEL_SELECTION.instanceId,
            endpoint: "http://127.0.0.1:43123/mcp",
            authorizationHeader: "Bearer synthetic-claude",
            capabilities,
            connectors: [],
          });
          yield* Effect.addFinalizer(() => mcpSessions.clear(threadId));
        }
        const runtime = yield* adapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make("provider-session-claude-accept-edits"),
          modelSelection: CLAUDE_TEST_MODEL_SELECTION,
          runtimePolicy,
        });
        const providerThread = yield* runtime.ensureThread({
          threadId,
          modelSelection: CLAUDE_TEST_MODEL_SELECTION,
          runtimePolicy,
        });
        const now = yield* DateTime.now;
        yield* runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId,
            providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-accept-edits"),
            text: "Run node.",
            attachments: [],
            runtimePolicy,
          }),
        );
        assert.equal(openedOptions?.permissionMode, "acceptEdits");
        const systemPrompt = openedOptions?.systemPrompt;
        if (
          typeof systemPrompt !== "object" ||
          systemPrompt === null ||
          !("type" in systemPrompt) ||
          systemPrompt.type !== "preset"
        )
          return yield* Effect.die("Missing native Claude system prompt");
        assert.include(
          systemPrompt.append ?? "",
          buildScientAwareness(granted ? capabilities : undefined, CLAUDE_SCIENT_TOOL_PROJECTION),
        );
        assert.equal(
          (systemPrompt.append ?? "").includes("mcp__scient__scient_pdf_build"),
          granted,
        );
        assert.equal(
          (systemPrompt.append ?? "").includes("mcp__scient__scient_skill_load"),
          granted,
        );
        assert.notInclude(systemPrompt.append ?? "", "preview_status");
        const canUseTool = openedOptions?.canUseTool;
        assert.isFunction(canUseTool);

        const requestEvent = yield* runtime.events.pipe(
          Stream.filter((event) => event.type === "runtime_request.updated"),
          Stream.runHead,
          Effect.forkScoped,
        );
        const command = { command: "node -e 'console.log(42)'" };
        const decision = yield* Effect.promise(() =>
          canUseTool!("Bash", command, {
            signal: new AbortController().signal,
            toolUseID: "tool-bash-accept-edits",
            requestId: "request-bash-accept-edits",
          }),
        ).pipe(Effect.forkScoped);
        // Without a callback that asks, the command is allowed before any
        // request is raised.
        const first = yield* Effect.raceFirst(
          Fiber.join(requestEvent).pipe(
            Effect.map((event) => ({ type: "request", event }) as const),
          ),
          Fiber.join(decision).pipe(
            Effect.map((result) => ({ type: "decision", result }) as const),
          ),
        );
        assert.equal(first.type, "request", "the command ran without asking");
        if (first.type !== "request") return;
        const event = first.event;
        if (Option.isNone(event) || event.value.type !== "runtime_request.updated") return;
        assert.equal(event.value.runtimeRequest.kind, "command");

        yield* runtime.respondToRuntimeRequest({
          requestId: event.value.runtimeRequest.id,
          decision: "accept",
        });
        assert.equal((yield* Fiber.join(decision))?.behavior, "allow");
      }).pipe(Effect.provide(adapterServices)),
    ),
  );
});

describe("ClaudeAdapter attachments (Attachments)", () => {
  it.effect("forwards images and references generic files on sends and steering", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const path = yield* Path.Path;
        const attachmentsDir = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-claude-v2-attachments-",
        });
        const offeredMessages: Array<SDKUserMessage> = [];
        const adapter = yield* ClaudeAdapter.makeClaudeAdapter({
          random: yield* SecureRandom.SecureRandom,
          instanceId: ClaudeAdapter.CLAUDE_DEFAULT_INSTANCE_ID,
          settings: DEFAULT_CLAUDE_SETTINGS,
          environment: {},
          attachmentsDir,
          fileSystem,
          path: yield* Path.Path,
          idAllocator,
          queryRunner: {
            allocateSessionId: Effect.succeed("native-thread-claude-attachments"),
            open: () =>
              Effect.succeed({
                renameSession: () => Effect.void,
                stopTask: () => Effect.die("Unexpected workflow task stop in this fixture."),
                backgroundTasks: () => Effect.succeed(false),
                hasListeningServer: Effect.succeed(false),
                mcpServerStatus: Effect.succeed([]),
                readMcpResource: () => Effect.die("unexpected MCP resource read"),
                mcpAuthenticate: () => Effect.die("unexpected MCP sign-in"),
                mcpSubmitOAuthCallbackUrl: () => Effect.die("unexpected MCP sign-in"),
                reconnectMcpServer: () => Effect.die("unexpected MCP reconnect"),
                callMcpTool: () => Effect.die("unexpected MCP tool call"),
                listPermissionRules: Effect.die("unexpected permission rules read"),
                setPermissionMode: () =>
                  Effect.die("Permission-mode mutation is outside this fixture."),
                messages: Stream.never,
                offer: (message) =>
                  Effect.sync(() => {
                    offeredMessages.push(message);
                  }),
                setModel: () => Effect.void,
                applyFlagSettings: () => Effect.void,
                interrupt: Effect.void,
                close: Effect.void,
              }),
            forkSession: () => Effect.die("unused forkSession"),
            subagentLaunchToolUseId: () => Effect.succeed(null),
            subagentModel: () => Effect.succeed(null),
            assertComplete: Effect.void,
          },
        });
        const threadId = ThreadId.make("thread-claude-attachments");
        const providerSessionId = ProviderSessionId.make("provider-session-claude-attachments");
        const runtime = yield* adapter.openSession({
          threadId,
          providerSessionId,
          modelSelection: CLAUDE_TEST_MODEL_SELECTION,
          runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
        });
        const providerThread = yield* runtime.ensureThread({
          threadId,
          modelSelection: CLAUDE_TEST_MODEL_SELECTION,
          runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
        });
        const attachment = ChatImageAttachment.make({
          type: "image",
          id: ChatAttachmentId.make(
            "thread-claude-attachments-12345678-1234-1234-1234-123456789abc",
          ),
          name: "diagram.png",
          mimeType: "image/png",
          sizeBytes: 4,
        });
        const document = ChatFileAttachment.make({
          type: "file",
          id: ChatAttachmentId.make(
            "thread-claude-attachments-abcdefab-1234-1234-1234-123456789abc",
          ),
          name: "requirements.pdf",
          mimeType: "application/pdf",
          sizeBytes: 4,
        });
        yield* fileSystem.writeFile(
          path.join(attachmentsDir, attachmentRelativePath(attachment)!),
          Uint8Array.from([1, 2, 3, 4]),
        );
        yield* fileSystem.writeFile(
          path.join(attachmentsDir, attachmentRelativePath(document)!),
          Uint8Array.from([5, 6, 7, 8]),
        );
        const attemptId = RunAttemptId.make("attempt-claude-attachments");
        const now = yield* DateTime.now;

        yield* runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId,
            providerThread,
            now,
            attemptId,
            text: "What's in this image?",
            attachments: [attachment, document],
          }),
        );

        const expectedImageBlock = {
          type: "image",
          source: {
            type: "base64",
            media_type: "image/png",
            data: "AQIDBA==",
          },
        } as const;
        const expectedAttachmentPath = path.join(
          attachmentsDir,
          attachmentRelativePath(attachment)!,
        );
        const expectedDocumentPath = path.join(attachmentsDir, attachmentRelativePath(document)!);
        assert.deepEqual(offeredMessages[0]?.message.content, [
          expectedImageBlock,
          {
            type: "text",
            text: `Ultrathink:\nWhat's in this image?\n\n[Attached image "diagram.png" is saved at: ${expectedAttachmentPath}]\n\n[Attached file "requirements.pdf" is saved at: ${expectedDocumentPath}]`,
          },
        ]);

        const providerTurnId = idAllocator.derive.providerTurn({
          driver: ClaudeAdapter.CLAUDE_PROVIDER,
          nativeTurnId: `turn:${attemptId}`,
        });
        yield* runtime.steerTurn({
          threadId,
          runId: RunId.make("run-claude-attachments"),
          providerThread,
          providerTurnId,
          message: {
            createdBy: "user",
            creationSource: "web",
            messageId: MessageId.make("message-claude-attachments-steer"),
            text: "Focus on the diagram labels.",
            attachments: [attachment, document],
          },
        });

        assert.equal(offeredMessages[1]?.priority, "next");
        assert.deepEqual(offeredMessages[1]?.message.content, [
          expectedImageBlock,
          {
            type: "text",
            text: `Ultrathink:\nFocus on the diagram labels.\n\n[Attached image "diagram.png" is saved at: ${expectedAttachmentPath}]\n\n[Attached file "requirements.pdf" is saved at: ${expectedDocumentPath}]`,
          },
        ]);
      }).pipe(Effect.provide(adapterServices)),
    ),
  );
});

describe("ClaudeAdapter background wake turns (Errors)", () => {
  it.effect.each([
    "OAuth access token has been revoked",
    "OAuth session expired and could not be refreshed",
    "Failed to authenticate. API Error: 401 OAuth access token has been revoked.",
  ])("retires the exact native query after authoritative auth failure: %s", (error) =>
    Effect.gen(function* () {
      const closed = yield* Deferred.make<void>();
      let closeCount = 0;
      const harness = yield* makeWakeHarnessWithOptions({
        close: () =>
          Effect.sync(() => {
            closeCount += 1;
          }).pipe(Effect.andThen(Deferred.succeed(closed, undefined))),
      });
      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now: yield* DateTime.now,
          attemptId: RunAttemptId.make("auth-revoked"),
          text: "Continue",
          attachments: [],
        }),
      );
      yield* Queue.offer(
        harness.sdkMessages,
        makeResultFrame({
          uuid: "00000000-0000-4000-8000-000000000608",
          result: "",
          subtype: "error_during_execution",
          isError: true,
          errors: [error],
          terminalReason: "api_error",
        }),
      );
      const terminal = yield* Queue.take(harness.terminalReceipts);
      assert.equal(terminal.status, "failed");
      if (terminal.status === "failed")
        assert.equal(
          terminal.failure.authFailure,
          error.includes("revoked") ? "revoked" : "expired",
        );
      yield* Deferred.await(closed);
      yield* awaitUntil(
        () =>
          harness.events.some(
            (event) =>
              event.type === "provider_session.updated" &&
              event.providerSession.status === "stopped",
          ),
        "retired native session",
      );
      const controls = harness.events.filter(
        (event) => event.type === "authentication.invalidated",
      );
      assert.equal(controls.length, 1);
      assert.equal(harness.terminalEvents().length, 1);
      const terminalIndex = harness.events.indexOf(terminal);
      assert.isBelow(
        terminalIndex,
        harness.events.findIndex((event) => event.type === "authentication.invalidated"),
      );
      assert.isBelow(
        harness.events.findIndex((event) => event.type === "authentication.invalidated"),
        harness.events.findIndex(
          (event) =>
            event.type === "provider_session.updated" && event.providerSession.status === "stopped",
        ),
      );
      assert.equal(closeCount, 1);
    }).pipe(Effect.provide(adapterServices)),
  );

  it.effect.each([
    { subtype: "error_during_execution", error: "HTTP 401 Unauthorized" },
    { subtype: "success", error: "OAuth access token has been revoked" },
  ])(
    "does not invalidate account state for non-authoritative result $subtype/$error",
    ({ subtype, error }) =>
      Effect.gen(function* () {
        let closeCount = 0;
        const harness = yield* makeWakeHarnessWithOptions({
          close: () =>
            Effect.sync(() => {
              closeCount += 1;
            }),
        });
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("auth-nonauthoritative"),
            text: "Continue",
            attachments: [],
          }),
        );
        const submittedUuid = harness.offeredMessages.at(-1)?.uuid;
        if (submittedUuid === undefined) return yield* Effect.die("Missing native prompt identity");
        yield* harness.offerAndWait(
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000609",
            result: error,
            subtype,
            isError: subtype !== "success",
            errors: [error],
            userMessageUuid: submittedUuid,
          }),
        );
        yield* Queue.take(harness.terminalReceipts);
        assert.equal(harness.terminalEvents().length, 1);
        assert.isFalse(harness.events.some((event) => event.type === "authentication.invalidated"));
        assert.equal(closeCount, 0);
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("auth-nonauthoritative-recovery"),
            providerTurnOrdinal: 2,
            text: "Continue after the unrelated failure",
            attachments: [],
          }),
        );
        const recoveryUuid = harness.offeredMessages.at(-1)?.uuid;
        assert.notEqual(recoveryUuid, submittedUuid);
        if (recoveryUuid === undefined)
          return yield* Effect.die("Missing recovery prompt identity");
        yield* harness.offerAndWait(
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000610",
            result: "Recovered on the same query.",
            userMessageUuid: recoveryUuid,
          }),
        );
        assert.equal((yield* Queue.take(harness.terminalReceipts)).status, "completed");
        assert.equal(harness.terminalEvents().length, 2);
        assert.equal(closeCount, 0);
        assert.isFalse(harness.events.some((event) => event.type === "authentication.invalidated"));
      }).pipe(Effect.provide(adapterServices)),
  );
});

const makeMcpSession = (threadId: ThreadId): McpProviderSessionConfig => ({
  environmentId: EnvironmentId.make(`environment-${threadId}`),
  threadId,
  providerSessionId: `mcp-session-${threadId}`,
  providerInstanceId: ProviderInstanceId.make("claudeAgent"),
  endpoint: "http://127.0.0.1:43123/mcp",
  authorizationHeader: "Bearer secret-claude-token",
  capabilities: new Set(["preview"]),
  connectors: [],
});

describe("ClaudeAdapter MCP query overrides (Mcp)", () => {
  const T3_MCP_SERVERS = {
    scient: {
      type: "http",
      url: "http://127.0.0.1:43123/mcp",
      headers: {
        Authorization: "Bearer secret-claude-token",
      },
      timeout: ClaudeAdapter.CLAUDE_T3_MCP_TOOL_TIMEOUT_MS,
    },
  } as const;

  it("adds one http server per connector without pre-approving connector tools", () => {
    const threadId = ThreadId.make("thread-claude-mcp-connectors");
    const mcpSession: McpProviderSessionConfig = {
      ...makeMcpSession(threadId),
      connectors: [
        {
          connectorId: "con_linear0001",
          serverName: "linear",
          displayName: "Linear",
          url: "http://127.0.0.1:43123/mcp/connectors/con_linear0001",
        },
        {
          connectorId: "con_notion0001",
          serverName: "notion",
          displayName: "Notion",
          url: "http://127.0.0.1:43123/mcp/connectors/con_notion0001",
        },
      ],
    };
    for (const readOnlySandbox of [false, true]) {
      const overrides = ClaudeAdapter.claudeMcpQueryOverrides({
        mcpSession,
        readOnlySandbox,
        allowedTools: ["Read"],
      });

      assert.deepEqual(overrides.mcpServers, {
        ...T3_MCP_SERVERS,
        linear: {
          type: "http",
          url: "http://127.0.0.1:43123/mcp/connectors/con_linear0001",
          headers: { Authorization: "Bearer secret-claude-token" },
        },
        notion: {
          type: "http",
          url: "http://127.0.0.1:43123/mcp/connectors/con_notion0001",
          headers: { Authorization: "Bearer secret-claude-token" },
        },
      });
      const allowed = overrides.allowedTools ?? [];
      assert.include(allowed, "Read");
      for (const tool of allowed) {
        assert.isFalse(tool.startsWith("mcp__linear"), tool);
        assert.isFalse(tool.startsWith("mcp__notion"), tool);
      }
      assert.deepEqual(
        overrides.allowedTools,
        ClaudeAdapter.claudeMcpQueryOverrides({
          mcpSession: makeMcpSession(threadId),
          readOnlySandbox,
          allowedTools: ["Read"],
        }).allowedTools,
      );
    }
  });

  it("puts the device and browser blocks the session was granted in the system prompt once", () => {
    const append = (capabilities: ReadonlyArray<McpCapability>) =>
      (
        ClaudeAdapter.makeClaudeQueryOptions({
          modelSelection: {
            instanceId: ClaudeAdapter.CLAUDE_DEFAULT_INSTANCE_ID,
            model: "claude-opus-5-5",
          },
          nativeThreadId: "native-thread-claude-devices",
          resume: false,
          cwd: "/workspace",
          mcpServers: { scient: { type: "http" as const, url: "http://127.0.0.1/mcp" } },
          deviceToolsAvailable: capabilities.includes("device"),
          browserToolsAvailable: capabilities.includes("preview"),
          scientAwareness: buildScientAwareness(
            new Set(capabilities),
            CLAUDE_SCIENT_TOOL_PROJECTION,
          ),
          agentFeedback: "off",
          environment: {},
        }).systemPrompt as { readonly append?: string }
      ).append ?? "";
    const devices = append(["device"]);
    assert.include(devices, SCIENT_DEVICE_TOOL_INSTRUCTIONS_WITH_TOOL_SEARCH);
    assert.equal(devices.split("## Scient devices").length, 2);
    assert.include(devices, "Use `delegate_task`");
    const browser = append(["preview"]);
    assert.include(browser, buildScientBrowserAwareness(CLAUDE_SCIENT_TOOL_PROJECTION));
    assert.equal(browser.split("## Scient browser").length, 2);
  });

  it("answers only a safe sign-in link and a form with a schema without asking", () => {
    assert.deepEqual(
      ClaudeAdapter.claudeMcpElicitationAcceptance({
        serverName: "deploys",
        message: "Sign in",
        mode: "url",
        url: "https://example.com/auth",
      }),
      { action: "accept" },
    );
    for (const request of [
      { serverName: "deploys", message: "Sign in", mode: "url", url: "http://example.com" },
      { serverName: "deploys", message: "Sign in", mode: "url", url: "javascript:alert(1)" },
      { serverName: "deploys", message: "Deploy web?", mode: "form" },
    ] satisfies ReadonlyArray<ElicitationRequest>) {
      assert.isUndefined(ClaudeAdapter.claudeMcpElicitationAcceptance(request));
    }
  });

  // The toolkit-annotation match itself is upstream's case in ClaudeAdapter.test.ts.
  it("never pre-approves Scient thread inspection in a read-only session", () => {
    assert.isFalse(
      ClaudeAdapter.CLAUDE_READ_ONLY_T3_MCP_ALLOWED_TOOLS.includes(
        "mcp__scient__scient_thread_inspect",
      ),
    );
  });
});

describe("ClaudeAdapter provider-native inventory (NativeInventory)", () => {
  it.effect("only offers to disable configured servers after MCP registration times out", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const sessions = yield* McpProviderSessions.McpProviderSessions;
        const harness = yield* makeWakeHarnessWithOptions({
          registeredMcpServerNames: new Set(["scient"]),
          unavailableMcpServers: ["docs", "linear", "plugin-files"],
        });
        yield* sessions.set({
          ...makeMcpSession(harness.threadId),
          providerInstanceId: ClaudeAdapter.CLAUDE_DEFAULT_INSTANCE_ID,
          tools: {
            servers: [
              {
                name: "docs",
                transport: { type: "stdio", command: "docs-mcp", args: [], env: [] },
              },
            ],
            disabledSkills: [],
            fingerprint: "docs",
          },
          connectors: [
            {
              connectorId: "connector-linear",
              serverName: "linear",
              displayName: "Linear",
              url: "http://127.0.0.1:43123/mcp/connectors/connector-linear",
            },
          ],
          pluginKeyStdioServers: [
            { serverName: "plugin-files", command: "files-mcp", args: [], env: {} },
          ],
        });
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("attempt-claude-registration-timeout"),
            text: "Check the documentation.",
            attachments: [],
          }),
        );
        assert.sameMembers(Object.keys(harness.getOpenedOptions()?.mcpServers ?? {}), [
          "scient",
          "docs",
          "linear",
          "plugin-files",
        ]);
        assert.deepStrictEqual(
          (yield* sessions.startupFailures).map(({ name, definedBy, canDisable }) => [
            name,
            definedBy,
            canDisable,
          ]),
          [["docs", "settings", true]],
        );
      }),
    ).pipe(Effect.provide(adapterServices)),
  );

  it.effect("updates MCP status at turn end and never reports servers Scient set", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const reports: Array<ProviderNativeInventory> = [];
        const turnEndStatus: ReadonlyArray<McpServerStatus> = [
          { name: "github", status: "connected", scope: "user", tools: [{ name: "issues" }] },
          { name: "sentry", status: "failed", scope: "project", error: "spawn ENOENT" },
          // Scient's own endpoint and a delivered connector, as Claude reports them.
          { name: "scient", status: "connected", source: "dynamic" },
          { name: "linear", status: "connected", source: "dynamic" },
        ];
        const harness = yield* makeWakeHarnessWithOptions({
          onNativeInventory: (inventory) => Effect.sync(() => void reports.push(inventory)),
          mcpServerStatus: Effect.succeed(turnEndStatus),
        });
        yield* (yield* McpProviderSessions.McpProviderSessions).set({
          environmentId: EnvironmentId.make("environment-claude-native-inventory"),
          threadId: harness.threadId,
          providerSessionId: "mcp-session-claude-native-inventory",
          providerInstanceId: ClaudeAdapter.CLAUDE_DEFAULT_INSTANCE_ID,
          endpoint: "http://127.0.0.1:43123/mcp",
          authorizationHeader: "Bearer native-inventory-token",
          capabilities: new Set(),
          connectors: [
            {
              connectorId: "connector-linear",
              serverName: "linear",
              displayName: "Linear",
              url: "http://127.0.0.1:43123/mcp/connectors/connector-linear",
            },
          ],
        });

        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("attempt-claude-native-inventory"),
            text: "List my issues.",
            attachments: [],
          }),
        );
        assert.includeMembers(Object.keys(harness.getOpenedOptions()?.mcpServers ?? {}), [
          "scient",
          "linear",
        ]);

        yield* harness.offerAndWait(
          claudeSdkFrame({
            type: "system",
            subtype: "init",
            uuid: "00000000-0000-4000-8000-000000009001",
            session_id: WAKE_NATIVE_SESSION,
            plugins: [{ name: "review-tools", path: "/plugins/review-tools" }],
            mcp_servers: [
              { name: "github", status: "pending", source: "user" },
              { name: "sentry", status: "pending", source: "project" },
              { name: "scient", status: "connected", source: "dynamic" },
              { name: "linear", status: "pending", source: "dynamic" },
            ],
          }),
        );
        assert.deepStrictEqual(reports[0]?.mcpServers, [
          { name: "github", status: "pending", scope: "user" },
          { name: "sentry", status: "pending", scope: "project" },
        ]);

        yield* harness.offerAndWait(
          makeResultFrame({ uuid: "00000000-0000-4000-8000-000000009002", result: "Done." }),
        );
        yield* awaitUntil(() => reports.length === 2, "the turn-end MCP status sample");
        assert.deepStrictEqual(reports[1], {
          mcpServers: [
            { name: "github", status: "connected", scope: "user", toolCount: 1 },
            { name: "sentry", status: "failed", scope: "project", error: "spawn ENOENT" },
          ],
        });
      }),
    ).pipe(Effect.provide(adapterServices)),
  );

  it.effect(
    "keeps a native server named like a withheld connector, for the next query in its folder",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const reports: Array<ProviderNativeInventory> = [];
          const harness = yield* makeWakeHarnessWithOptions({
            onNativeInventory: (inventory) => Effect.sync(() => void reports.push(inventory)),
            // The runner withheld the github connector: the workspace has its own github.
            registeredMcpServerNames: new Set(["scient"]),
          });
          const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
          const startWithGithub = Effect.fnUntraced(function* (
            threadId: ThreadId,
            runtime: typeof harness.runtime,
            providerThread: typeof harness.providerThread,
          ) {
            yield* mcpSessions.set({
              environmentId: EnvironmentId.make("environment-claude-native-collision"),
              threadId,
              providerSessionId: `mcp-session-${threadId}`,
              providerInstanceId: ClaudeAdapter.CLAUDE_DEFAULT_INSTANCE_ID,
              endpoint: "http://127.0.0.1:43123/mcp",
              authorizationHeader: "Bearer native-collision-token",
              capabilities: new Set(),
              connectors: [
                {
                  connectorId: "connector-github",
                  serverName: "github",
                  displayName: "GitHub",
                  url: "http://127.0.0.1:43123/mcp/connectors/connector-github",
                },
              ],
            });
            yield* runtime.startTurn(
              makeClaudeTestTurnInput({
                threadId,
                providerThread,
                now: yield* DateTime.now,
                attemptId: RunAttemptId.make(`attempt-${threadId}`),
                text: "List my issues.",
                attachments: [],
              }),
            );
          });

          yield* startWithGithub(harness.threadId, harness.runtime, harness.providerThread);
          // An older CLI omits `source`, so only the registered names mark Scient's servers.
          yield* harness.offerAndWait(
            claudeSdkFrame({
              type: "system",
              subtype: "init",
              uuid: "00000000-0000-4000-8000-000000009301",
              session_id: WAKE_NATIVE_SESSION,
              mcp_servers: [
                { name: "github", status: "connected" },
                { name: "scient", status: "connected" },
              ],
            }),
          );
          assert.deepStrictEqual(reports[0]?.mcpServers, [{ name: "github", status: "connected" }]);

          const threadId = ThreadId.make("thread-claude-native-collision-second");
          const runtime = yield* harness.adapter.openSession({
            threadId,
            providerSessionId: ProviderSessionId.make("provider-session-native-second"),
            modelSelection: CLAUDE_TEST_MODEL_SELECTION,
            runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
          });
          const providerThread = yield* runtime.ensureThread({
            threadId,
            modelSelection: CLAUDE_TEST_MODEL_SELECTION,
            runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
          });
          yield* startWithGithub(threadId, runtime, providerThread);
          // If this query can't list its servers, github stays withheld.
          assert.deepStrictEqual(harness.openInputs[1]?.connectors?.lastNativeServerNames, [
            "github",
          ]);
        }),
      ).pipe(Effect.provide(adapterServices)),
  );
});

describe("ClaudeAdapter thread MCP status", () => {
  it.effect("reports native MCP health on the thread status and adds no sign-in rows", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const turnEndStatus: ReadonlyArray<McpServerStatus> = [
          { name: "github", status: "needs-auth", scope: "user" },
          { name: "sentry", status: "failed", scope: "project", error: "spawn ENOENT" },
          { name: "claude.ai Gmail", status: "needs-auth", scope: "claudeai" },
          { name: "scient", status: "connected", source: "dynamic" },
          { name: "linear", status: "failed", source: "dynamic", error: "handshake failed" },
        ];
        // The inventory report follows the status publication for the same sample.
        const sampled = yield* Deferred.make<void>();
        const harness = yield* makeWakeHarnessWithOptions({
          mcpServerStatus: Effect.succeed(turnEndStatus),
          onNativeInventory: (inventory) =>
            (inventory.mcpServers ?? []).some((server) => server.status === "needs-auth")
              ? Deferred.succeed(sampled, undefined).pipe(Effect.asVoid)
              : Effect.void,
        });
        yield* (yield* McpProviderSessions.McpProviderSessions).set({
          environmentId: EnvironmentId.make("environment-claude-thread-mcp-status"),
          threadId: harness.threadId,
          providerSessionId: "mcp-session-claude-thread-mcp-status",
          providerInstanceId: ClaudeAdapter.CLAUDE_DEFAULT_INSTANCE_ID,
          endpoint: "http://127.0.0.1:43123/mcp",
          authorizationHeader: "Bearer thread-mcp-status-token",
          capabilities: new Set(),
          connectors: [
            {
              connectorId: "connector-linear",
              serverName: "linear",
              displayName: "Linear",
              url: "http://127.0.0.1:43123/mcp/connectors/connector-linear",
            },
          ],
        });
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("attempt-claude-thread-mcp-status"),
            text: "List my issues.",
            attachments: [],
          }),
        );
        yield* harness.offerAndWait(
          claudeSdkFrame({
            type: "system",
            subtype: "init",
            uuid: "00000000-0000-4000-8000-000000009101",
            session_id: WAKE_NATIVE_SESSION,
            mcp_servers: [
              { name: "github", status: "pending", source: "user" },
              { name: "sentry", status: "pending", source: "project" },
              { name: "scient", status: "connected", source: "dynamic" },
              { name: "linear", status: "pending", source: "dynamic" },
            ],
          }),
        );
        const registry = yield* ThreadMcpStatusRegistry.ThreadMcpStatusRegistry;
        const initial = yield* registry.snapshot(harness.threadId);
        assert.deepStrictEqual(
          initial.servers.map((server) => [server.name, server.status]),
          [
            ["github", "checking"],
            ["sentry", "checking"],
          ],
        );

        yield* harness.offerAndWait(
          makeResultFrame({ uuid: "00000000-0000-4000-8000-000000009102", result: "Done." }),
        );
        yield* Deferred.await(sampled);
        const settled = yield* registry.snapshot(harness.threadId);
        assert.deepStrictEqual(
          settled.servers.map((server) => [server.name, server.source, server.status]),
          [
            ["github", "native", "needs-sign-in"],
            ["sentry", "native", "unreachable"],
            ["claude.ai Gmail", "claudeai", "needs-sign-in"],
          ],
        );
        assert.deepStrictEqual(
          harness.events.filter(
            (event) =>
              event.type === "turn_item.updated" && event.turnItem.type === "system_notice",
          ),
          [],
        );
      }),
    ).pipe(Effect.provide(Layer.merge(adapterServices, ThreadMcpStatusRegistry.layer))),
  );

  it.effect("puts a Sign in row in the running turn when the agent asks for a server", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const status = { current: [] as ReadonlyArray<McpServerStatus> };
        const harness = yield* makeWakeHarnessWithOptions({
          mcpServerStatus: Effect.sync(() => status.current),
        });
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("attempt-claude-mcp-sign-in-request"),
            text: "Search my wiki.",
            attachments: [],
          }),
        );
        yield* harness.offerAndWait(
          claudeSdkFrame({
            type: "system",
            subtype: "init",
            uuid: "00000000-0000-4000-8000-000000009201",
            session_id: WAKE_NATIVE_SESSION,
            mcp_servers: [
              { name: "guru", status: "pending", source: "user" },
              { name: "notion", status: "pending", source: "user" },
            ],
          }),
        );
        const registry = yield* ThreadMcpStatusRegistry.ThreadMcpStatusRegistry;
        const signInRows = () =>
          harness.events.flatMap((event) =>
            event.type === "turn_item.updated" && event.turnItem.type === "system_notice"
              ? [event.turnItem]
              : [],
          );

        // Still settling when asked: the session reads its servers again before answering.
        status.current = [
          { name: "guru", status: "needs-auth", scope: "user" },
          { name: "notion", status: "connected", scope: "user" },
        ];
        assert.deepStrictEqual(
          yield* registry.requestSignIn({ threadId: harness.threadId, server: "Guru" }),
          { _tag: "shown", displayName: "guru" },
        );
        assert.deepStrictEqual(
          yield* registry.requestSignIn({ threadId: harness.threadId, server: "notion" }),
          { _tag: "signed-in", displayName: "notion" },
        );
        // Asked again in the same turn: the first row stays the only one.
        assert.deepStrictEqual(
          yield* registry.requestSignIn({ threadId: harness.threadId, server: "guru" }),
          { _tag: "shown", displayName: "guru" },
        );
        const row = (yield* Queue.take(harness.systemNoticeReceipts)).turnItem;
        assert.deepStrictEqual(row.type === "system_notice" ? row.mcpSignIn : undefined, {
          server: "guru",
        });
        assert.ok(row.nativeItemRef?.nativeId?.startsWith(MCP_SIGN_IN_REQUEST_NATIVE_PREFIX));
        assert.strictEqual(isLegacyMcpStartupNotice(row), false);

        // Signed in meanwhile: the agent is told to go ahead, and no new row appears.
        status.current = [{ name: "guru", status: "connected", scope: "user" }];
        assert.deepStrictEqual(
          yield* registry.requestSignIn({ threadId: harness.threadId, server: "guru" }),
          { _tag: "signed-in", displayName: "guru" },
        );
        assert.strictEqual(signInRows().length, 1);
      }),
    ).pipe(Effect.provide(Layer.merge(adapterServices, ThreadMcpStatusRegistry.layer))),
  );
});

describe("ClaudeAdapter session permissions (Policy)", () => {
  it.each([
    {
      decision: "decline",
      feedback: "  Use a dry run.  ",
      message: "The user declined this tool call and said:\nUse a dry run.",
    },
    { decision: "decline", feedback: "   ", message: "User declined tool execution." },
    {
      decision: "cancel",
      feedback: "Stop here.",
      message: "The user declined this tool call and said:\nStop here.",
    },
  ] as const)(
    "returns $decision feedback $feedback to the requesting tool",
    ({ decision, feedback, message }) => {
      const result = ClaudeAdapter.permissionResultFromDecision({
        toolName: "Bash",
        decision,
        feedback,
        toolInput: { command: "rm -rf build" },
        toolUseID: "tool-3",
      });

      assert.equal(result.behavior, "deny");
      if (result.behavior !== "deny") {
        return;
      }
      assert.equal(result.message, message);
      assert.equal(result.interrupt, decision === "cancel" ? true : undefined);
    },
  );
});

describe("ClaudeAdapter background wake turns (Replacements)", () => {
  it.effect("refuses a model change that would kill a running background subagent", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const SUBAGENT_TASK_ID = "task-model-change-running-subagent";
        const SUBAGENT_TOOL_USE_ID = "toolu-model-change-running-subagent";
        const fileSystem = yield* FileSystem.FileSystem;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const attachmentsDir = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-claude-v2-model-change-running-subagent-",
        });
        const processQueues: Array<Queue.Queue<SDKMessage>> = [];
        const events: Array<ProviderAdapterEvent> = [];
        const adapter = yield* ClaudeAdapter.makeClaudeAdapter({
          random: yield* SecureRandom.SecureRandom,
          instanceId: ClaudeAdapter.CLAUDE_DEFAULT_INSTANCE_ID,
          settings: DEFAULT_CLAUDE_SETTINGS,
          environment: {},
          attachmentsDir,
          fileSystem,
          path: yield* Path.Path,
          idAllocator,
          continuationRequests: { offer: () => Effect.void },
          queryRunner: {
            allocateSessionId: Effect.succeed(WAKE_NATIVE_SESSION),
            open: () =>
              Effect.gen(function* () {
                const sdkMessages = yield* Queue.unbounded<SDKMessage>();
                processQueues.push(sdkMessages);
                return {
                  renameSession: () => Effect.void,
                  stopTask: () => Effect.die("Unexpected workflow task stop in this fixture."),
                  backgroundTasks: () => Effect.succeed(false),
                  hasListeningServer: Effect.succeed(false),
                  mcpServerStatus: Effect.succeed([]),
                  readMcpResource: () => Effect.die("unexpected MCP resource read"),
                  mcpAuthenticate: () => Effect.die("unexpected MCP sign-in"),
                  mcpSubmitOAuthCallbackUrl: () => Effect.die("unexpected MCP sign-in"),
                  reconnectMcpServer: () => Effect.die("unexpected MCP reconnect"),
                  callMcpTool: () => Effect.die("unexpected MCP tool call"),
                  listPermissionRules: Effect.die("unexpected permission rules read"),
                  setPermissionMode: () =>
                    Effect.die("Permission-mode mutation is outside this fixture."),
                  messages: Stream.fromQueue(sdkMessages),
                  offer: () => Effect.void,
                  setModel: () => Effect.void,
                  applyFlagSettings: () => Effect.void,
                  interrupt: Effect.void,
                  close: Queue.shutdown(sdkMessages),
                };
              }),
            forkSession: () => Effect.die("unused forkSession"),
            subagentLaunchToolUseId: () => Effect.succeed(null),
            subagentModel: () => Effect.succeed(null),
            assertComplete: Effect.void,
          },
        });
        const threadId = ThreadId.make("thread-claude-model-change-running-subagent");
        const runtime = yield* adapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make(
            "provider-session-claude-model-change-running-subagent",
          ),
          modelSelection: CLAUDE_TEST_MODEL_SELECTION,
          runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
        });
        const providerThread = yield* runtime.ensureThread({
          threadId,
          modelSelection: CLAUDE_TEST_MODEL_SELECTION,
          runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
        });
        yield* runtime.events.pipe(
          Stream.runForEach((event) =>
            Effect.sync(() => {
              events.push(event);
            }),
          ),
          Effect.forkScoped,
        );
        const terminals = () => events.filter((event) => event.type === "turn.terminal");
        const now = yield* DateTime.now;

        yield* runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId,
            providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-model-change-running-subagent-a"),
            text: "Spawn a background subagent and stop.",
            attachments: [],
          }),
        );
        const firstProcess = processQueues[0]!;
        yield* Queue.offer(
          firstProcess,
          claudeSdkFrame({
            type: "system",
            subtype: "task_started",
            task_id: SUBAGENT_TASK_ID,
            tool_use_id: SUBAGENT_TOOL_USE_ID,
            description: "Background research",
            subagent_type: "general-purpose",
            task_type: "local_agent",
            prompt: "Research, then report.",
            uuid: "00000000-0000-4000-8000-000000000901",
            session_id: WAKE_NATIVE_SESSION,
          }),
        );
        yield* Queue.offer(
          firstProcess,
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000902",
            result: "Spawned the subagent in the background.",
          }),
        );
        yield* awaitUntil(() => terminals().length === 1, "first turn terminal");
        const settledTurn = terminals()[0]!;

        // The subagent runs inside the first CLI process. Another model needs
        // another process, so the turn must not start and close this one.
        const alternateModel = {
          ...CLAUDE_TEST_MODEL_SELECTION,
          model: "claude-haiku-4-5-20251001",
        } satisfies ModelSelection;
        const switchTurn = (attempt: string) =>
          runtime.startTurn(
            makeClaudeTestTurnInput({
              threadId,
              providerThread: { ...providerThread, status: "active" },
              now,
              attemptId: RunAttemptId.make(attempt),
              text: "Switch model while the subagent runs.",
              attachments: [],
              providerTurnOrdinal: 2,
              modelSelection: alternateModel,
            }),
          );
        const refused = yield* switchTurn("attempt-claude-model-change-running-subagent-b").pipe(
          Effect.flip,
        );
        assert.equal(
          makeProviderFailure({ cause: refused, class: "provider_error" }).message,
          new ClaudeAdapter.ClaudeBackgroundWorkBlocksQueryReplacementError().message,
        );
        assert.lengthOf(processQueues, 1);

        // Stop ends the background work, so the switch may replace the process.
        yield* runtime.interruptTurn({
          providerThread,
          providerTurnId: settledTurn.providerTurnId,
          requestRuntimeRestart: true,
        });
        yield* switchTurn("attempt-claude-model-change-running-subagent-c");
        assert.lengthOf(processQueues, 2);

        // The stopped subagent never reports its end, so it must not block
        // later changes on the replacement process either.
        yield* Queue.offer(
          processQueues[1]!,
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000903",
            result: "Switched model.",
          }),
        );
        yield* awaitUntil(() => terminals().length === 2, "switched turn terminal");
        // Model and effort now change on the live process, so turn thinking
        // off: that launch flag still needs another process.
        yield* runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId,
            providerThread: { ...providerThread, status: "active" },
            now,
            attemptId: RunAttemptId.make("attempt-claude-model-change-running-subagent-d"),
            text: "Stop thinking.",
            attachments: [],
            providerTurnOrdinal: 3,
            modelSelection: { ...alternateModel, options: [{ id: "thinking", value: false }] },
          }),
        );
        assert.lengthOf(processQueues, 3);
      }).pipe(Effect.provide(adapterServices)),
    ),
  );
});

describe("ClaudeAdapter executable path (Sessions)", () => {
  it.effect("expands ~ in the configured binary path for the SDK", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const homeDirectory = yield* HostProcess.HomeDirectory;
        const executablePaths: Array<string | undefined> = [];
        const adapter = yield* ClaudeAdapter.createClaudeAdapter(
          {
            instanceId: ClaudeAdapter.CLAUDE_DEFAULT_INSTANCE_ID,
            displayName: undefined,
            environment: [],
            enabled: true,
            config: { ...DEFAULT_CLAUDE_SETTINGS, binaryPath: "~/bin/claude" },
          },
          {},
        ).pipe(
          Effect.provide(
            ServerConfig.layerTest(yield* HostProcess.WorkingDirectory, {
              prefix: "t3-claude-binary-home-",
            }),
          ),
          Effect.provideService(ClaudeAdapter.ClaudeAgentSdkQueryRunner, {
            allocateSessionId: Effect.succeed("native-thread-claude-binary-home"),
            open: (input) =>
              Effect.sync(() => {
                executablePaths.push(input.options.pathToClaudeCodeExecutable);
                return {
                  renameSession: () => Effect.void,
                  stopTask: () => Effect.die("Unexpected workflow task stop in this fixture."),
                  backgroundTasks: () => Effect.succeed(false),
                  hasListeningServer: Effect.succeed(false),
                  mcpServerStatus: Effect.succeed([]),
                  readMcpResource: () => Effect.die("unexpected MCP resource read"),
                  mcpAuthenticate: () => Effect.die("unexpected MCP sign-in"),
                  mcpSubmitOAuthCallbackUrl: () => Effect.die("unexpected MCP sign-in"),
                  reconnectMcpServer: () => Effect.die("unexpected MCP reconnect"),
                  callMcpTool: () => Effect.die("unexpected MCP tool call"),
                  listPermissionRules: Effect.die("unexpected permission rules read"),
                  setPermissionMode: () =>
                    Effect.die("Permission-mode mutation is outside this fixture."),
                  messages: Stream.never,
                  offer: () => Effect.void,
                  setModel: () => Effect.void,
                  applyFlagSettings: () => Effect.void,
                  interrupt: Effect.void,
                  close: Effect.void,
                };
              }),
            forkSession: () => Effect.die("unused"),
            subagentLaunchToolUseId: () => Effect.succeed(null),
            subagentModel: () => Effect.succeed(null),
            assertComplete: Effect.void,
          }),
        );
        const threadId = ThreadId.make("thread-claude-binary-home");
        const runtime = yield* adapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make("provider-session-claude-binary-home"),
          modelSelection: CLAUDE_TEST_MODEL_SELECTION,
          runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
        });
        const providerThread = yield* runtime.ensureThread({
          threadId,
          modelSelection: CLAUDE_TEST_MODEL_SELECTION,
          runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
        });
        yield* runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId,
            providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("attempt-claude-binary-home"),
            text: "hello",
            attachments: [],
          }),
        );

        assert.deepEqual(executablePaths, [path.join(homeDirectory, "bin", "claude")]);
      }),
    ).pipe(
      Effect.provide(
        Layer.mergeAll(
          IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layerSecureRandom)),
          NodeServices.layer,
          NodeCrypto.layer,
          McpProviderSessions.layer,
          ProviderInstallationGate.layer,
        ),
      ),
    ),
  );
});

describe("ClaudeAdapter resume compaction (Sessions)", () => {
  // Upstream's same-named case in ClaudeAdapter.test.ts dropped the native-bypass ask below.
  it.effect(
    "resolves the SDK resume dialog and still asks for CLI-forwarded tools under native bypass",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const idAllocator = yield* IdAllocator.IdAllocatorV2;
          const attachmentsDir = yield* fileSystem.makeTempDirectoryScoped({
            prefix: "t3-claude-resume-",
          });
          let openedOptions: ClaudeAdapter.ClaudeAgentSdkQueryOptions | undefined;
          const adapter = yield* ClaudeAdapter.makeClaudeAdapter({
            random: yield* SecureRandom.SecureRandom,
            instanceId: ClaudeAdapter.CLAUDE_DEFAULT_INSTANCE_ID,
            settings: DEFAULT_CLAUDE_SETTINGS,
            environment: {},
            attachmentsDir,
            fileSystem,
            path: yield* Path.Path,
            idAllocator,
            queryRunner: {
              allocateSessionId: Effect.succeed("native-thread-claude-resume"),
              open: (input) =>
                Effect.sync(() => {
                  openedOptions = input.options;
                  return {
                    renameSession: () => Effect.void,
                    stopTask: () => Effect.die("Unexpected workflow task stop in this fixture."),
                    backgroundTasks: () => Effect.succeed(false),
                    hasListeningServer: Effect.succeed(false),
                    mcpServerStatus: Effect.succeed([]),
                    readMcpResource: () => Effect.die("unexpected MCP resource read"),
                    mcpAuthenticate: () => Effect.die("unexpected MCP sign-in"),
                    mcpSubmitOAuthCallbackUrl: () => Effect.die("unexpected MCP sign-in"),
                    reconnectMcpServer: () => Effect.die("unexpected MCP reconnect"),
                    callMcpTool: () => Effect.die("unexpected MCP tool call"),
                    listPermissionRules: Effect.die("unexpected permission rules read"),
                    setPermissionMode: () =>
                      Effect.die("Permission-mode mutation is outside this fixture."),
                    messages: Stream.never,
                    offer: () => Effect.void,
                    setModel: () => Effect.void,
                    applyFlagSettings: () => Effect.void,
                    interrupt: Effect.void,
                    close: Effect.void,
                  };
                }),
              forkSession: () => Effect.die("unused"),
              subagentLaunchToolUseId: () => Effect.succeed(null),
              subagentModel: () => Effect.succeed(null),
              assertComplete: Effect.void,
            },
          });
          const threadId = ThreadId.make("thread-claude-resume");
          const runtime = yield* adapter.openSession({
            threadId,
            providerSessionId: ProviderSessionId.make("provider-session-claude-resume"),
            modelSelection: CLAUDE_TEST_MODEL_SELECTION,
            runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
          });
          const providerThread = yield* runtime.ensureThread({
            threadId,
            modelSelection: CLAUDE_TEST_MODEL_SELECTION,
            runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
          });
          const now = yield* DateTime.now;
          yield* runtime.startTurn(
            makeClaudeTestTurnInput({
              threadId,
              providerThread,
              now,
              attemptId: RunAttemptId.make("attempt-claude-resume"),
              text: "continue",
              attachments: [],
            }),
          );
          const callback = openedOptions?.onUserDialog;
          assert.isFunction(callback);
          const canUseTool = openedOptions?.canUseTool;
          assert.isFunction(canUseTool);
          const ordinaryToolRequest = yield* runtime.events.pipe(
            Stream.filter((event) => event.type === "runtime_request.updated"),
            Stream.runHead,
            Effect.forkScoped,
          );
          const ordinaryToolResult = yield* Effect.promise(() =>
            canUseTool!(
              "Bash",
              { command: "pwd" },
              {
                signal: new AbortController().signal,
                toolUseID: "tool-bash-full-access",
                requestId: "request-bash-full-access",
              },
            ),
          ).pipe(Effect.forkScoped);
          const ordinaryRequest = yield* Fiber.join(ordinaryToolRequest);
          assert.isTrue(Option.isSome(ordinaryRequest));
          if (
            Option.isNone(ordinaryRequest) ||
            ordinaryRequest.value.type !== "runtime_request.updated"
          ) {
            return;
          }
          // CLI-forwarded asks still require a decision under native bypass.
          assert.equal(ordinaryRequest.value.runtimeRequest.kind, "command");
          yield* runtime.respondToRuntimeRequest({
            requestId: ordinaryRequest.value.runtimeRequest.id,
            decision: "accept",
          });
          assert.deepEqual(yield* Fiber.join(ordinaryToolResult), {
            behavior: "allow",
            updatedInput: { command: "pwd" },
            toolUseID: "tool-bash-full-access",
            decisionClassification: "user_temporary",
          });
          const longQuestion = `Choose a deployment target: ${"region ".repeat(80)}`;
          const questionRequestEvent = yield* runtime.events.pipe(
            Stream.filter((event) => event.type === "runtime_request.updated"),
            Stream.runHead,
            Effect.forkScoped,
          );
          const questionResult = yield* Effect.promise(() =>
            canUseTool!(
              "AskUserQuestion",
              {
                questions: [
                  {
                    header: "Target",
                    question: longQuestion,
                    options: [
                      { label: "Production", description: "Deploy to production." },
                      { label: "Staging", description: "Deploy to staging." },
                    ],
                    multiSelect: true,
                  },
                ],
              },
              {
                signal: new AbortController().signal,
                toolUseID: "tool-question-full-access",
                requestId: "request-question-full-access",
              },
            ),
          ).pipe(Effect.forkScoped);
          const questionEvent = yield* Fiber.join(questionRequestEvent);
          assert.isTrue(Option.isSome(questionEvent));
          if (
            Option.isNone(questionEvent) ||
            questionEvent.value.type !== "runtime_request.updated"
          ) {
            return;
          }
          yield* runtime.respondToRuntimeRequest({
            requestId: questionEvent.value.runtimeRequest.id,
            answers: { [longQuestion]: ["Production", "Staging"] },
          });
          assert.deepEqual(yield* Fiber.join(questionResult), {
            behavior: "allow",
            updatedInput: {
              questions: [
                {
                  header: "Target",
                  question: longQuestion,
                  options: [
                    { label: "Production", description: "Deploy to production." },
                    { label: "Staging", description: "Deploy to staging." },
                  ],
                  multiSelect: true,
                },
              ],
              answers: { [longQuestion]: "Production, Staging" },
            },
            toolUseID: "tool-question-full-access",
          });
          const longPlan = `# Deployment plan\n\n${"Validate every region before promotion.\n".repeat(120)}`;
          const proposedPlanEvent = yield* runtime.events.pipe(
            Stream.filter((event) => event.type === "plan.updated"),
            Stream.runHead,
            Effect.forkScoped,
          );
          const exitPlanResult = yield* Effect.promise(() =>
            canUseTool!(
              "ExitPlanMode",
              { plan: longPlan },
              {
                signal: new AbortController().signal,
                toolUseID: "tool-exit-plan-full-access",
                requestId: "request-exit-plan-full-access",
              },
            ),
          );
          assert.deepEqual(exitPlanResult, {
            behavior: "deny",
            message:
              "The client captured your proposed plan. Stop here and wait for the user's feedback or implementation request in a later turn.",
            toolUseID: "tool-exit-plan-full-access",
          });
          const planEvent = yield* Fiber.join(proposedPlanEvent);
          assert.isTrue(Option.isSome(planEvent));
          if (Option.isSome(planEvent) && planEvent.value.type === "plan.updated") {
            assert.equal(planEvent.value.plan.kind, "proposed_plan");
            if (planEvent.value.plan.kind === "proposed_plan") {
              assert.equal(planEvent.value.plan.markdown, longPlan.trim());
            }
          }
          const requestEvent = yield* runtime.events.pipe(
            Stream.filter((event) => event.type === "runtime_request.updated"),
            Stream.runHead,
            Effect.forkScoped,
          );
          const signal = yield* Effect.abortSignal;
          const dialog = yield* Effect.promise(() =>
            callback!(
              {
                dialogKind: "resume_return",
                payload: { sessionAgeMinutes: 90, estimatedTokens: 120000 },
              },
              { signal, requestId: "dialog-resume-1" },
            ),
          ).pipe(Effect.forkScoped);
          const event = yield* Fiber.join(requestEvent);
          assert.isTrue(Option.isSome(event));
          if (Option.isNone(event) || event.value.type !== "runtime_request.updated") return;
          const question = formatClaudeResumeCompactionQuestion({
            ageMinutes: 90,
            estimatedTokens: 120000,
          });
          yield* runtime.respondToRuntimeRequest({
            requestId: event.value.runtimeRequest.id,
            answers: { [question]: "Compact and continue" },
          });
          assert.deepEqual(yield* Fiber.join(dialog), { behavior: "completed", result: "compact" });

          const cancelledSignal = AbortSignal.abort();
          assert.deepEqual(
            yield* Effect.promise(() =>
              callback!(
                {
                  dialogKind: "resume_return",
                  payload: { sessionAgeMinutes: 90, estimatedTokens: 120000 },
                },
                { signal: cancelledSignal, requestId: "dialog-resume-2" },
              ),
            ),
            { behavior: "cancelled" },
          );
        }).pipe(Effect.provide(adapterServices)),
      ),
  );
});

describe("ClaudeAdapter background wake turns (Stop)", () => {
  it.effect.each([false, true])(
    "refuses delayed native Stop rejection after a newer root settled, replacement=%s",
    (replacement) =>
      Effect.scoped(
        Effect.gen(function* () {
          const h = yield* makeCapturedStopHarness(`settled-newer-${replacement}`);
          yield* Effect.gen(function* () {
            const a = yield* h.start("captured-A");
            const peer = yield* h.start("untouched-peer", CLAUDE_TEST_MODEL_SELECTION, h.peer);
            const stop = yield* h.source.runtime
              .interruptTurn({
                providerThread: h.source.providerThread,
                providerTurnId: a.turnId,
                requestRuntimeRestart: true,
              })
              .pipe(Effect.exit, Effect.forkChild);
            yield* Deferred.await(h.interruptEntered);
            yield* h.settle(a.query, a.turnId);
            assert.lengthOf(h.terminals(a.turnId), 1);
            const selection = replacement
              ? { ...CLAUDE_TEST_MODEL_SELECTION, model: "claude-haiku-4-5-20251001" }
              : CLAUDE_TEST_MODEL_SELECTION;
            const b = yield* h.start("newer-B", selection);
            yield* h.settle(b.query, b.turnId);
            assert.lengthOf(h.terminals(b.turnId), 1);
            const beforeCloses = h.queries.map((q) => q.closes);
            yield* Deferred.succeed(h.interruptRelease, undefined);
            const outcome = yield* Fiber.join(stop);
            assert.isTrue(Exit.isFailure(outcome));
            if (Exit.isSuccess(outcome))
              return yield* Effect.die("Stale Stop unexpectedly succeeded");
            const error = Cause.squash(outcome.cause);
            if (
              !isStopInterruptError(error) ||
              !isStopQueryRunnerError(error.cause) ||
              !(error.cause.cause instanceof AggregateError)
            )
              return yield* Effect.die("Stale refusal lost the original native cause");
            assert.isTrue(
              error.cause.cause.errors.some(
                (cause: unknown) =>
                  isStopQueryRunnerError(cause) &&
                  cause.cause === "Held exact native interrupt rejected",
              ),
            );
            assert.deepEqual(
              h.queries.map((q) => q.closes),
              beforeCloses,
            );
            assert.equal(b.query.closes, 0);
            assert.isFalse(
              h.events.some((e) => e.type === "turn_item.updated" && e.turnItem.type === "error"),
            );
            const c = yield* h.start("usable-C", selection);
            assert.strictEqual(c.query, b.query);
            yield* h.settle(c.query, c.turnId);
            assert.lengthOf(h.terminals(c.turnId), 1);
            yield* h.peer.runtime.steerTurn({
              threadId: h.peer.threadId,
              runId: peer.input.runId,
              providerThread: h.peer.providerThread,
              providerTurnId: peer.turnId,
              message: {
                messageId: MessageId.make("peer-steer"),
                createdBy: "user",
                creationSource: "web",
                text: "Peer still usable",
                attachments: [],
              },
            });
            assert.equal(peer.query.offers.length, 2);
            assert.equal(peer.query.closes, 0);
            assert.equal(peer.query.interrupts, 0);
            yield* h.settle(peer.query, peer.turnId);
            assert.lengthOf(h.terminals(peer.turnId), 1);
          }).pipe(Effect.ensuring(h.save));
        }).pipe(Effect.provide(adapterServices)),
      ),
  );

  it.effect.each(["prepare", "open"] as const)(
    "refuses stale Stop while a newer native start is in flight at %s",
    (phase) =>
      Effect.scoped(
        Effect.gen(function* () {
          const h = yield* makeCapturedStopHarness(`inflight-${phase}`);
          yield* Effect.gen(function* () {
            const a = yield* h.start("inflight-A");
            const stop = yield* h.source.runtime
              .interruptTurn({ providerThread: h.source.providerThread, providerTurnId: a.turnId })
              .pipe(Effect.exit, Effect.forkChild);
            yield* Deferred.await(h.interruptEntered);
            yield* h.settle(a.query, a.turnId);
            h.setPause(phase);
            const selection =
              phase === "open"
                ? { ...CLAUDE_TEST_MODEL_SELECTION, model: "claude-haiku-4-5-20251001" }
                : CLAUDE_TEST_MODEL_SELECTION;
            const start = yield* h.start("inflight-B", selection).pipe(Effect.forkChild);
            yield* Deferred.await(h.pauseEntered);
            const closes = a.query.closes;
            const offers = a.query.offers.length;
            yield* Deferred.succeed(h.interruptRelease, undefined);
            assert.isTrue(Exit.isFailure(yield* Fiber.join(stop)));
            assert.equal(
              a.query.closes,
              closes,
              "stale Stop cannot close over pending native start",
            );
            assert.equal(a.query.offers.length, offers, "pending start has not offered");
            yield* Deferred.succeed(h.pauseRelease, undefined);
            const b = yield* Fiber.join(start);
            yield* h.settle(b.query, b.turnId);
            assert.lengthOf(h.terminals(b.turnId), 1);
            assert.equal(b.query.closes, 0);
          }).pipe(Effect.ensuring(h.save));
        }).pipe(Effect.provide(adapterServices)),
      ),
  );

  it.effect.each([false, true])(
    "fences ordinary reuse and replacement until actual captured-query EOF, closeFails=%s",
    (closeFails) =>
      Effect.scoped(
        Effect.gen(function* () {
          const h = yield* makeCapturedStopHarness(`close-fence-${closeFails}`, closeFails);
          yield* Effect.gen(function* () {
            const a = yield* h.start("fenced-A");
            if (!closeFails) h.setPause("close");
            const stop = yield* h.source.runtime
              .interruptTurn({ providerThread: h.source.providerThread, providerTurnId: a.turnId })
              .pipe(Effect.exit, Effect.forkChild);
            yield* Deferred.await(h.interruptEntered);
            yield* Deferred.succeed(h.interruptRelease, undefined);
            yield* Deferred.await(h.closeEntered);
            if (closeFails) {
              assert.isTrue(Exit.isFailure(yield* Fiber.join(stop)));
              yield* awaitUntil(
                () =>
                  h.events.some(
                    (e) =>
                      e.type === "turn_item.updated" &&
                      e.turnItem.type === "error" &&
                      e.turnItem.providerTurnId === a.turnId,
                  ),
                "truthful owned Stop failure",
              );
              assert.lengthOf(h.terminals(a.turnId), 0);
              const retry = yield* h.source.runtime
                .interruptTurn({
                  providerThread: h.source.providerThread,
                  providerTurnId: a.turnId,
                })
                .pipe(Effect.exit);
              assert.isTrue(Exit.isFailure(retry));
              assert.equal(a.query.closes, 1);
              assert.equal(a.query.interrupts, 1);
            } else yield* Deferred.await(h.pauseEntered);
            yield* h.settle(a.query, a.turnId);
            assert.lengthOf(h.terminals(a.turnId), 1, "genuine root result, not query EOF");
            const opens = h.queries.length;
            const offers = a.query.offers.length;
            for (const model of ["claude-sonnet-4-6", "claude-haiku-4-5-20251001"]) {
              const rejected = yield* h
                .start(`blocked-${model}`, { ...CLAUDE_TEST_MODEL_SELECTION, model })
                .pipe(Effect.exit);
              assert.isTrue(Exit.isFailure(rejected));
            }
            assert.equal(h.queries.length, opens);
            assert.equal(a.query.offers.length, offers);
            assert.equal(a.query.closes, 1);
            if (closeFails) yield* Queue.shutdown(a.query.sdkMessages);
            else {
              yield* Deferred.succeed(h.pauseRelease, undefined);
              assert.isTrue(Exit.isSuccess(yield* Fiber.join(stop)));
            }
            yield* awaitUntil(
              () =>
                h.events.some(
                  (e) => e.type === "provider_thread.updated" && e.providerThread.status === "idle",
                ),
              "genuine query exit settlement",
            );
            // The stream consumer's EOF receipt is observed by an ordinary start;
            // yielding lets that existing exact-query finalizer complete.
            let yields = 0;
            yield* awaitUntil(() => ++yields >= 50, "native EOF finalizer");
            const next = yield* h.start("after-real-EOF");
            assert.notStrictEqual(next.query, a.query);
            assert.equal(a.query.closes, 1);
            yield* h.settle(next.query, next.turnId);
            assert.lengthOf(h.terminals(a.turnId), 1);
            assert.lengthOf(h.terminals(next.turnId), 1);
            assert.equal(
              h.events.filter(
                (e) =>
                  e.type === "turn_item.updated" &&
                  e.turnItem.type === "error" &&
                  e.turnItem.providerTurnId === a.turnId,
              ).length,
              closeFails ? 1 : 0,
            );
          }).pipe(Effect.ensuring(h.save));
        }).pipe(Effect.provide(adapterServices)),
      ),
  );

  it.effect("lets the native SDK acknowledge Stop before closing its own query", () =>
    Effect.scoped(
      Effect.gen(function* () {
        let closes = 0;
        let acknowledge = Effect.void;
        const harness = yield* makeWakeHarnessWithOptions({
          interrupt: Effect.suspend(() => {
            assert.equal(closes, 0);
            return acknowledge;
          }),
          close: (messages) =>
            Effect.sync(() => {
              closes++;
            }).pipe(Effect.andThen(Queue.shutdown(messages))),
        });
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("graceful-stop"),
            text: "Work until stopped",
            attachments: [],
          }),
        );
        const userMessageUuid = harness.offeredMessages.at(-1)?.uuid;
        if (userMessageUuid === undefined) return yield* Effect.die("Missing native user message");
        acknowledge = harness.offerAndWait(
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000620",
            result: "",
            subtype: "error_during_execution",
            errors: ["Error: Request was aborted."],
            terminalReason: "aborted_streaming",
            userMessageUuid,
          }),
        );
        yield* awaitUntil(
          () =>
            harness.events.some(
              (event) =>
                event.type === "provider_turn.updated" && event.providerTurn.status === "running",
            ),
          "running native turn",
        );
        const active = harness.events.find(
          (event) =>
            event.type === "provider_turn.updated" && event.providerTurn.status === "running",
        );
        if (active?.type !== "provider_turn.updated")
          return yield* Effect.die("Missing running native turn");
        yield* harness.runtime.interruptTurn({
          providerThread: harness.providerThread,
          providerTurnId: active.providerTurn.id,
          requestRuntimeRestart: true,
        });
        assert.equal((yield* Queue.take(harness.terminalReceipts)).status, "interrupted");
        assert.equal(closes, 1);
        assert.lengthOf(harness.terminalEvents(), 1);
      }).pipe(Effect.provide(adapterServices)),
    ),
  );

  it.effect("bounds an unacknowledged native Stop and settles its turn once", () =>
    Effect.scoped(
      Effect.gen(function* () {
        let closes = 0;
        const interruptStarted = yield* Deferred.make<void>();
        const harness = yield* makeWakeHarnessWithOptions({
          interrupt: Deferred.succeed(interruptStarted, undefined).pipe(
            Effect.andThen(Effect.never),
          ),
          close: (messages) =>
            Effect.sync(() => {
              closes++;
            }).pipe(Effect.andThen(Queue.shutdown(messages))),
        });
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("unacknowledged-stop"),
            text: "Work until stopped",
            attachments: [],
          }),
        );
        yield* awaitUntil(
          () =>
            harness.events.some(
              (event) =>
                event.type === "provider_turn.updated" && event.providerTurn.status === "running",
            ),
          "running native turn",
        );
        const active = harness.events.find(
          (event) =>
            event.type === "provider_turn.updated" && event.providerTurn.status === "running",
        );
        if (active?.type !== "provider_turn.updated")
          return yield* Effect.die("Missing running native turn");
        const stop = yield* harness.runtime
          .interruptTurn({
            providerThread: harness.providerThread,
            providerTurnId: active.providerTurn.id,
            requestRuntimeRestart: true,
          })
          .pipe(Effect.forkChild);
        yield* Deferred.await(interruptStarted);
        assert.equal(closes, 0);
        yield* TestClock.adjust("11 seconds");
        assert.isDefined(
          stop.pollUnsafe(),
          "Stop must finish despite a missing SDK acknowledgement",
        );
        yield* Fiber.join(stop);
        assert.equal((yield* Queue.take(harness.terminalReceipts)).status, "interrupted");
        assert.equal(closes, 1);
        assert.lengthOf(harness.terminalEvents(), 1);
      }).pipe(Effect.provide(adapterServices)),
    ),
  );
});

describe("ClaudeAdapter background wake turns (Workflows)", () => {
  it.effect("projects native workflow phases and stable inert member slots", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* makeWakeHarness;
        const now = yield* DateTime.now;
        yield* h.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: h.threadId,
            providerThread: h.providerThread,
            now,
            attemptId: RunAttemptId.make("workflow-presentation-attempt"),
            text: "Run a workflow",
            attachments: [],
          }),
        );
        const taskId = "workflow-verification";
        yield* Queue.offer(
          h.sdkMessages,
          claudeSdkFrame({
            type: "system",
            subtype: "task_started",
            task_id: taskId,
            task_type: "local_workflow",
            description: "Verification",
            workflow_name: "Audit",
            subagent_type: "researcher",
            tool_use_id: "workflow-tool",
            uuid: "00000000-0000-4000-8000-000000000901",
            session_id: WAKE_NATIVE_SESSION,
          }),
        );
        const progress = claudeSdkFrame({
          type: "system",
          subtype: "task_progress",
          task_id: taskId,
          description: "Checking",
          usage: { total_tokens: 100, input_tokens: 80, tool_uses: 3 },
          last_tool_name: "Read",
          workflow_progress: [
            { type: "workflow_phase", index: 0, title: "Inspect" },
            {
              type: "workflow_agent",
              index: 0,
              state: "done",
              label: "Reader",
              phaseIndex: 0,
              phaseTitle: "Inspect",
              model: "claude/reader",
              attempt: 1,
              tokens: 40,
              toolCalls: 2,
            },
            { type: "workflow_agent", index: 1, state: "pending", label: "Auditor", phaseIndex: 0 },
          ],
          uuid: "00000000-0000-4000-8000-000000000902",
          session_id: WAKE_NATIVE_SESSION,
        });
        yield* Queue.offer(h.sdkMessages, progress);
        yield* Queue.offer(h.sdkMessages, progress);
        yield* awaitUntil(
          () =>
            h.events.filter(
              (event) =>
                event.type === "subagent.updated" &&
                event.subagent.presentation?.kind === "workflow_agent",
            ).length === 2,
          "two unique workflow members",
        );
        const native = h.events.flatMap((event) =>
          event.type === "subagent.updated" ? [event.subagent] : [],
        );
        const coordinator = native.findLast((agent) => agent.presentation?.kind === "workflow");
        assert.isDefined(coordinator);
        assert.deepEqual(coordinator?.presentation?.phases, [{ index: 0, title: "Inspect" }]);
        assert.equal(coordinator?.presentation?.usage?.totalTokens, 100);
        assert.equal(coordinator?.presentation?.role, "researcher");
        const members = native.filter((agent) => agent.presentation?.kind === "workflow_agent");
        assert.lengthOf(members, 2);
        assert.equal(members[0]?.presentation?.workflowId, coordinator?.id);
        assert.equal(members[0]?.presentation?.usage?.toolUses, 2);
        assert.equal(members[0]?.model, "claude/reader");
        assert.isTrue(
          members.every(
            (agent) =>
              agent.nativeTaskRef === null &&
              agent.runId === null &&
              agent.providerThreadId === null,
          ),
        );
        const firstTerminal = members[0]?.completedAt;
        yield* h.offerAndWait(
          claudeSdkFrame({
            ...progress,
            workflow_progress: [
              { type: "workflow_phase", index: 0, title: "Inspect" },
              {
                type: "workflow_agent",
                index: 0,
                state: "done",
                label: "Reader",
                phaseIndex: 0,
                phaseTitle: "Inspect",
                model: "claude/reader",
                attempt: 1,
                tokens: 65,
                toolCalls: 4,
              },
              {
                type: "workflow_agent",
                index: 1,
                state: "pending",
                label: "Auditor",
                phaseIndex: 0,
              },
            ],
            uuid: "00000000-0000-4000-8000-000000000905",
          }),
        );
        yield* awaitUntil(
          () =>
            h.events.some(
              (event) =>
                event.type === "subagent.updated" &&
                event.subagent.id === members[0]?.id &&
                event.subagent.presentation?.usage?.totalTokens === 65 &&
                event.subagent.presentation?.usage?.toolUses === 4,
            ),
          "rich member counter-only publication",
        );
        const usageUpdate = h.events.findLast(
          (event) => event.type === "subagent.updated" && event.subagent.id === members[0]?.id,
        );
        assert.equal(usageUpdate?.type, "subagent.updated");
        if (usageUpdate?.type !== "subagent.updated") return yield* Effect.die("Missing member.");
        assert.deepEqual(usageUpdate.subagent.presentation?.usage, {
          totalTokens: 65,
          toolUses: 4,
        });
        assert.equal(usageUpdate.subagent.childThreadId, members[0]?.childThreadId);
        assert.isNotNull(usageUpdate.subagent.childThreadId);
        assert.equal(usageUpdate.subagent.completedAt, firstTerminal);
        assert.equal(usageUpdate.subagent.startedAt, members[0]?.startedAt);
        assert.isNull(usageUpdate.subagent.runId);
        assert.isNull(usageUpdate.subagent.nativeTaskRef);
        yield* Queue.offer(
          h.sdkMessages,
          makeSubagentNotificationFrame({
            taskId,
            toolUseId: "workflow-tool",
            summary: "Verified",
            uuid: "00000000-0000-4000-8000-000000000903",
          }),
        );
        yield* Queue.offer(
          h.sdkMessages,
          makeResultFrame({ uuid: "00000000-0000-4000-8000-000000000904", result: "Done" }),
        );
        yield* awaitUntil(() => h.terminalEvents().length === 1, "workflow root terminal");
        const final = h.events.flatMap((event) =>
          event.type === "subagent.updated" ? [event.subagent] : [],
        );
        assert.equal(
          final.findLast((agent) => agent.id === members[0]?.id)?.completedAt,
          firstTerminal,
        );
        assert.equal(final.findLast((agent) => agent.id === members[1]?.id)?.status, "completed");
        assert.equal(
          final.findLast((agent) => agent.id === coordinator?.id)?.presentation?.kind,
          "workflow",
        );
      }).pipe(Effect.provide(adapterServices)),
    ),
  );

  it.effect("rejects late workflow members until an authoritative coordinator activation", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* makeWakeHarness;
        yield* h.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: h.threadId,
            providerThread: h.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("workflow-late-attempt"),
            text: "Workflow",
            attachments: [],
          }),
        );
        const taskId = "workflow-late";
        const started = claudeSdkFrame({
          type: "system",
          subtype: "task_started",
          task_id: taskId,
          task_type: "local_workflow",
          description: "Audit",
          tool_use_id: "late-tool",
          uuid: "00000000-0000-4000-8000-000000000911",
          session_id: WAKE_NATIVE_SESSION,
        });
        const progress = (attempt: number, index = 0) =>
          claudeSdkFrame({
            type: "system",
            subtype: "task_progress",
            task_id: taskId,
            description: "Checking",
            workflow_progress: [
              {
                type: "workflow_agent",
                index,
                state: "running",
                startedAt: "2026-10-04T00:00:00.000Z",
                attempt,
              },
            ],
            uuid: "00000000-0000-4000-8000-000000000912",
            session_id: WAKE_NATIVE_SESSION,
          });
        yield* h.offerAndWait(started);
        yield* h.offerAndWait(progress(1));
        yield* h.offerAndWait(
          claudeSdkFrame({ ...started, task_id: "unrelated-workflow", tool_use_id: "other-tool" }),
        );
        yield* h.offerAndWait(claudeSdkFrame({ ...progress(1), task_id: "unrelated-workflow" }));
        const coordinatorId = (yield* IdAllocator.IdAllocatorV2).derive.nodeFromProviderItem({
          driver: ClaudeAdapter.CLAUDE_PROVIDER,
          nativeItemId: `task:${taskId}`,
        });
        yield* h.offerAndWait(
          makeSubagentNotificationFrame({
            taskId,
            toolUseId: "late-tool",
            summary: "Finished",
            uuid: "00000000-0000-4000-8000-000000000913",
          }),
        );
        yield* h.offerAndWait(progress(9));
        yield* h.offerAndWait(progress(1, 1));
        yield* h.offerAndWait(
          makeAssistantTextFrame({
            uuid: "00000000-0000-4000-8000-000000000914",
            text: "workflow late-frame barrier",
          }),
        );
        yield* awaitUntil(
          () =>
            h.events.some(
              (event) =>
                event.type === "message.updated" &&
                event.message.text === "workflow late-frame barrier",
            ),
          "late progress output barrier",
        );
        const before = h.events.flatMap((event) =>
          event.type === "subagent.updated" &&
          event.subagent.presentation?.workflowId === coordinatorId
            ? [event.subagent]
            : [],
        );
        assert.deepEqual(
          before.map((member) => member.status),
          ["running", "completed"],
        );
        assert.equal(new Set(before.map((member) => member.id)).size, 1);
        assert.equal(
          h.events.findLast(
            (event) =>
              event.type === "subagent.updated" &&
              event.subagent.presentation?.kind === "workflow_agent" &&
              event.subagent.presentation?.workflowId !== coordinatorId,
          )?.type,
          "subagent.updated",
        );
        const unrelated = h.events
          .flatMap((event) =>
            event.type === "subagent.updated" &&
            event.subagent.presentation?.kind === "workflow_agent" &&
            event.subagent.presentation?.workflowId !== coordinatorId
              ? [event.subagent]
              : [],
          )
          .at(-1);
        assert.equal(unrelated?.status, "running");
        yield* h.offerAndWait(started);
        yield* h.offerAndWait(progress(1));
        yield* awaitUntil(
          () =>
            h.events.filter(
              (event) =>
                event.type === "subagent.updated" &&
                event.subagent.presentation?.workflowId === coordinatorId,
            ).length === 3,
          "authoritative workflow activation",
        );
        const reopened = h.events
          .flatMap((event) =>
            event.type === "subagent.updated" &&
            event.subagent.presentation?.workflowId === coordinatorId
              ? [event.subagent]
              : [],
          )
          .at(-1);
        assert.equal(reopened?.status, "running");
        assert.equal(reopened?.presentation?.activationCount, 2);
        assert.isNull(reopened?.completedAt);
        assert.equal(reopened?.presentation?.firstSeenAt, before[0]?.presentation?.firstSeenAt);
      }).pipe(Effect.provide(adapterServices)),
    ),
  );

  it.effect(
    "preserves count-only workflow observations and progress buffered before idle activation drain",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const h = yield* makeWakeHarness;
          const now = yield* DateTime.now;
          yield* h.runtime.startTurn(
            makeClaudeTestTurnInput({
              threadId: h.threadId,
              providerThread: h.providerThread,
              now,
              attemptId: RunAttemptId.make("workflow-counts-first"),
              text: "Audit",
              attachments: [],
            }),
          );
          const started = claudeSdkFrame({
            type: "system",
            subtype: "task_started",
            task_id: "count-workflow",
            task_type: "local_workflow",
            description: "Audit",
            tool_use_id: "count-tool",
            uuid: "00000000-0000-4000-8000-000000000971",
            session_id: WAKE_NATIVE_SESSION,
          });
          const progress = (tokens: number | undefined, toolCalls: number) =>
            claudeSdkFrame({
              type: "system",
              subtype: "task_progress",
              task_id: "count-workflow",
              description: "Inspect",
              workflow_progress: [
                {
                  type: "workflow_agent",
                  index: 0,
                  state: "running",
                  attempt: 1,
                  startedAt: "2026-10-04T00:00:00.000Z",
                  ...(tokens === undefined ? {} : { tokens }),
                  toolCalls,
                },
              ],
              uuid: "00000000-0000-4000-8000-000000000972",
              session_id: WAKE_NATIVE_SESSION,
            });
          const members = () =>
            h.events.flatMap((event) =>
              event.type === "subagent.updated" &&
              event.subagent.presentation?.kind === "workflow_agent"
                ? [event.subagent]
                : [],
            );
          yield* h.offerAndWait(started);
          yield* h.offerAndWait(progress(undefined, 2));
          yield* awaitUntil(() => members().length === 1, "count-only member receipt");
          assert.deepEqual(members().at(-1)?.presentation?.usage, { toolUses: 2 });
          const firstSeen = members().at(-1)?.presentation?.firstSeenAt;
          yield* h.offerAndWait(progress(40, 2));
          yield* h.offerAndWait(progress(undefined, 5));
          yield* awaitUntil(
            () => members().at(-1)?.presentation?.usage?.toolUses === 5,
            "sparse tool count receipt",
          );
          assert.deepEqual(members().at(-1)?.presentation?.usage, { totalTokens: 40, toolUses: 5 });
          yield* h.offerAndWait(
            makeSubagentNotificationFrame({
              taskId: "count-workflow",
              toolUseId: "count-tool",
              summary: "Done",
              uuid: "00000000-0000-4000-8000-000000000973",
            }),
          );
          yield* h.offerAndWait(
            makeResultFrame({ uuid: "00000000-0000-4000-8000-000000000974", result: "Done" }),
          );
          yield* Queue.take(h.terminalReceipts);
          // The authoritative start is buffered while root is idle. Progress must
          // travel with it, rather than be consumed against the old terminal context.
          yield* h.offerAndWait(started);
          yield* h.offerAndWait(progress(60, 7));
          yield* h.runtime.startTurn(
            makeClaudeTestTurnInput({
              threadId: h.threadId,
              providerThread: h.providerThread,
              now,
              attemptId: RunAttemptId.make("workflow-counts-continuation"),
              text: "Continue",
              attachments: [],
              providerTurnOrdinal: 2,
              messageCreatedBy: "agent",
              messageCreationSource: "provider",
            }),
          );
          yield* awaitUntil(
            () => members().at(-1)?.presentation?.usage?.totalTokens === 60,
            "buffered workflow progress after activation",
          );
          const reopened = members().at(-1);
          assert.equal(reopened?.status, "running");
          assert.equal(reopened?.presentation?.activationCount, 2);
          assert.equal(reopened?.presentation?.firstSeenAt, firstSeen);
          assert.deepEqual(reopened?.presentation?.usage, { totalTokens: 60, toolUses: 7 });
          assert.lengthOf(h.offeredMessages, 1);
        }).pipe(Effect.provide(adapterServices)),
      ),
  );

  it.effect.each(["failed", "interrupted"] as const)(
    "settles workflow members on native query %s lifecycle",
    (status) =>
      Effect.scoped(
        Effect.gen(function* () {
          const h = yield* makeWakeHarnessWithOptions({
            close: (messages) => Queue.shutdown(messages),
          });
          yield* h.runtime.startTurn(
            makeClaudeTestTurnInput({
              threadId: h.threadId,
              providerThread: h.providerThread,
              now: yield* DateTime.now,
              attemptId: RunAttemptId.make(`workflow-query-${status}`),
              text: "Workflow",
              attachments: [],
            }),
          );
          yield* h.offerAndWait(
            claudeSdkFrame({
              type: "system",
              subtype: "task_started",
              task_id: "query-workflow",
              task_type: "local_workflow",
              description: "Audit",
              uuid: "00000000-0000-4000-8000-000000000921",
              session_id: WAKE_NATIVE_SESSION,
            }),
          );
          yield* h.offerAndWait(
            claudeSdkFrame({
              type: "system",
              subtype: "task_progress",
              task_id: "query-workflow",
              description: "Checking",
              workflow_progress: [
                {
                  type: "workflow_agent",
                  index: 0,
                  state: "running",
                  startedAt: "2026-10-04T00:00:00.000Z",
                  attempt: 1,
                },
              ],
              uuid: "00000000-0000-4000-8000-000000000922",
              session_id: WAKE_NATIVE_SESSION,
            }),
          );
          if (status === "interrupted") {
            yield* awaitUntil(
              () => h.events.some((event) => event.type === "provider_turn.updated"),
              "native provider turn receipt",
            );
            const providerTurn = h.events.findLast(
              (event) => event.type === "provider_turn.updated",
            );
            assert.isTrue(providerTurn?.type === "provider_turn.updated");
            if (providerTurn?.type !== "provider_turn.updated") return;
            yield* h.runtime.interruptTurn({
              providerThread: h.providerThread,
              providerTurnId: providerTurn.providerTurn.id,
            });
          } else yield* Queue.shutdown(h.sdkMessages);
          yield* Queue.take(h.terminalReceipts);
          const members = h.events.flatMap((event) =>
            event.type === "subagent.updated" &&
            event.subagent.presentation?.kind === "workflow_agent"
              ? [event.subagent]
              : [],
          );
          assert.equal(members.at(-1)?.status, status);
          assert.isNotNull(members.at(-1)?.completedAt);
          assert.isFalse(yield* h.hasPendingBackgroundWork);
        }).pipe(Effect.provide(adapterServices)),
      ),
  );
});

it.effect(
  "reserves a settled query through causal EOF cleanup before same-native replacement",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const clock = yield* Clock.Clock;
        const cleanupEntered = yield* Deferred.make<void>();
        const cleanupRelease = yield* Deferred.make<void>();
        const closeJoined = yield* Deferred.make<void>();
        let firstExit = true;
        let cleanupPending = false;
        const controlledClock = {
          ...clock,
          currentTimeMillis: Effect.suspend(() => {
            if (!cleanupPending) return clock.currentTimeMillis;
            cleanupPending = false;
            return Deferred.succeed(cleanupEntered, undefined).pipe(
              Effect.andThen(Deferred.await(cleanupRelease)),
              Effect.andThen(clock.currentTimeMillis),
            );
          }),
        };
        yield* Effect.gen(function* () {
          const h = yield* makeWakeHarnessWithOptions({
            freshQueueOnReopen: true,
            onStreamExit: Effect.sync(() => {
              if (firstExit) {
                cleanupPending = true;
                firstExit = false;
              }
            }),
            close: () => Deferred.succeed(closeJoined, undefined).pipe(Effect.asVoid),
            forkSession: () => Effect.succeed({ sessionId: "synthetic-eof-close-observer" }),
          });
          const turn = (attempt: string) =>
            makeClaudeTestTurnInput({
              threadId: h.threadId,
              providerThread: h.providerThread,
              now: DateTime.makeUnsafe("2026-10-12T00:00:00.000Z"),
              attemptId: RunAttemptId.make(attempt),
              text: "Run a workflow",
              attachments: [],
            });
          yield* h.runtime.startTurn(turn("eof-cleanup-owner"));
          yield* h.offerAndWait(
            claudeSdkFrame({
              type: "system",
              subtype: "task_started",
              task_id: "eof-legacy-workflow",
              task_type: "local_workflow",
              workflow_name: "Legacy cleanup",
              description: "Still working",
              tool_use_id: "eof-legacy-workflow-tool",
              uuid: "00000000-0000-4000-8000-000000001801",
              session_id: WAKE_NATIVE_SESSION,
            }),
          );
          const coordinator = yield* Queue.take(h.subagentReceipts);
          assert.equal(coordinator.subagent.status, "running");
          yield* h.offerAndWait(
            makeResultFrame({
              uuid: "00000000-0000-4000-8000-000000001802",
              result: "Launched.",
            }),
          );
          assert.equal((yield* Queue.take(h.terminalReceipts)).status, "completed");
          yield* Queue.shutdown(h.sdkMessages);
          // The first cleanup clock read occurs inside legacy coordinator retirement,
          // after native EOF and its queryOwnership reservation, with the root settled.
          yield* Deferred.await(cleanupEntered);
          const refused = yield* h.runtime
            .startTurn(turn("eof-cleanup-replacement"))
            .pipe(Effect.result);
          assert.equal(refused._tag, "Failure");
          assert.include(JSON.stringify(refused), "Claude captured Stop close remains unresolved.");
          assert.lengthOf(h.processQueues, 1, "cleanup must not open a replacement process");
          // Use the existing public fork close owner to join the captured query's
          // real closed receipt. Its SDK fork is synthetic and writes no native files.
          const joined = yield* h.runtime
            .forkThread({
              sourceProviderThread: h.providerThread,
              targetThreadId: ThreadId.make("synthetic-eof-close-observer"),
            })
            .pipe(Effect.forkChild);
          yield* Deferred.await(closeJoined);
          yield* Deferred.succeed(cleanupRelease, undefined);
          yield* Fiber.join(joined);
          const ended = yield* Queue.take(h.subagentReceipts);
          assert.equal(ended.subagent.id, coordinator.subagent.id);
          assert.notEqual(ended.subagent.status, "running");
          yield* h.runtime.startTurn(turn("eof-cleanup-replacement"));
          assert.lengthOf(
            h.processQueues,
            2,
            "the same native thread can start after cleanup joins",
          );
        }).pipe(Effect.provideService(Clock.Clock, controlledClock));
      }).pipe(Effect.provide(adapterServices)),
    ),
);

// Upstream deleted these cases in 05696c636e; Scient keeps them because they are the only
// guards of behaviour Scient still ships (mutation-checked or restored conservatively).
describe("ClaudeAdapter restored upstream cases", () => {
  // regression: de34391427 feat(orchestrator): introduce new orchestrator (#2829)

  it.effect(
    "does not opaque-misclassify a buffered subagent notification across model/policy query replacement",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const SUBAGENT_TASK_ID = "task-buffer-replace-subagent";
          const SUBAGENT_TOOL_USE_ID = "toolu-buffer-replace-subagent";
          const SUBAGENT_SUMMARY = "SUB_BUFFER_REPLACE_DONE";
          const subagentTaskStarted = claudeSdkFrame({
            type: "system",
            subtype: "task_started",
            task_id: SUBAGENT_TASK_ID,
            tool_use_id: SUBAGENT_TOOL_USE_ID,
            description: "Background research",
            subagent_type: "general-purpose",
            task_type: "local_agent",
            prompt: "Research then return SUB_BUFFER_REPLACE_DONE.",
            uuid: "00000000-0000-4000-8000-000000000801",
            session_id: WAKE_NATIVE_SESSION,
          });
          const subagentNotification = claudeSdkFrame({
            type: "system",
            subtype: "task_notification",
            task_id: SUBAGENT_TASK_ID,
            tool_use_id: SUBAGENT_TOOL_USE_ID,
            status: "completed",
            output_file: "/tmp/task-buffer-replace-subagent.output",
            summary: SUBAGENT_SUMMARY,
            uuid: "00000000-0000-4000-8000-000000000802",
            session_id: WAKE_NATIVE_SESSION,
          });
          const subagentAsyncAck = claudeSdkFrame({
            type: "user",
            message: {
              role: "user",
              content: [
                {
                  type: "tool_result",
                  tool_use_id: SUBAGENT_TOOL_USE_ID,
                  content: [{ type: "text", text: "Async agent launched successfully." }],
                },
              ],
            },
            parent_tool_use_id: null,
            uuid: "00000000-0000-4000-8000-000000000803",
            session_id: WAKE_NATIVE_SESSION,
            tool_use_result: {
              isAsync: true,
              status: "async_launched",
              agentId: SUBAGENT_TASK_ID,
              prompt: "Research then return SUB_BUFFER_REPLACE_DONE.",
            },
          });

          const fileSystem = yield* FileSystem.FileSystem;
          const idAllocator = yield* IdAllocator.IdAllocatorV2;
          const attachmentsDir = yield* fileSystem.makeTempDirectoryScoped({
            prefix: "t3-claude-v2-subagent-buffer-replace-",
          });
          const processQueues: Array<Queue.Queue<SDKMessage>> = [];
          const events: Array<ProviderAdapterEvent> = [];
          const continuationRequests: Array<ProviderContinuationRequest> = [];
          const adapter = yield* ClaudeAdapter.makeClaudeAdapter({
            random: yield* SecureRandom.SecureRandom,
            instanceId: ClaudeAdapter.CLAUDE_DEFAULT_INSTANCE_ID,
            settings: DEFAULT_CLAUDE_SETTINGS,
            environment: {},
            attachmentsDir,
            fileSystem,
            path: yield* Path.Path,
            idAllocator,
            continuationRequests: {
              offer: (request) =>
                Effect.sync(() => {
                  continuationRequests.push(request);
                }),
            },
            queryRunner: {
              allocateSessionId: Effect.succeed(WAKE_NATIVE_SESSION),
              open: () =>
                Effect.gen(function* () {
                  const sdkMessages = yield* Queue.unbounded<SDKMessage>();
                  processQueues.push(sdkMessages);
                  return {
                    renameSession: () => Effect.void,
                    stopTask: () => Effect.die("Unexpected workflow task stop in this fixture."),
                    backgroundTasks: () => Effect.succeed(false),
                    hasListeningServer: Effect.succeed(false),
                    mcpServerStatus: Effect.succeed([]),
                    readMcpResource: () => Effect.die("unexpected MCP resource read"),
                    mcpAuthenticate: () => Effect.die("unexpected MCP sign-in"),
                    mcpSubmitOAuthCallbackUrl: () => Effect.die("unexpected MCP sign-in"),
                    reconnectMcpServer: () => Effect.die("unexpected MCP reconnect"),
                    callMcpTool: () => Effect.die("unexpected MCP tool call"),
                    listPermissionRules: Effect.die("unexpected permission rules read"),
                    setPermissionMode: () =>
                      Effect.die("Permission-mode mutation is outside this fixture."),
                    messages: Stream.fromQueue(sdkMessages),
                    offer: () => Effect.void,
                    setModel: () => Effect.void,
                    applyFlagSettings: () => Effect.void,
                    interrupt: Effect.void,
                    close: Queue.shutdown(sdkMessages),
                  };
                }),
              forkSession: () => Effect.die("unused forkSession"),
              subagentLaunchToolUseId: () => Effect.succeed(null),
              subagentModel: () => Effect.succeed(null),
              assertComplete: Effect.void,
            },
          });
          const threadId = ThreadId.make("thread-claude-subagent-buffer-replace");
          const runtime = yield* adapter.openSession({
            threadId,
            providerSessionId: ProviderSessionId.make(
              "provider-session-claude-subagent-buffer-replace",
            ),
            modelSelection: CLAUDE_TEST_MODEL_SELECTION,
            runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
          });
          const providerThread = yield* runtime.ensureThread({
            threadId,
            modelSelection: CLAUDE_TEST_MODEL_SELECTION,
            runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
          });
          yield* runtime.events.pipe(
            Stream.runForEach((event) =>
              Effect.sync(() => {
                events.push(event);
              }),
            ),
            Effect.forkScoped,
          );
          if (runtime.hasPendingBackgroundWork === undefined) {
            return yield* Effect.die(
              "Claude adapter runtime must expose hasPendingBackgroundWork.",
            );
          }
          const hasPendingBackgroundWork = runtime.hasPendingBackgroundWork;
          const subagentEvents = () =>
            events.filter(
              (event): event is Extract<ProviderAdapterEvent, { type: "subagent.updated" }> =>
                event.type === "subagent.updated",
            );
          const now = yield* DateTime.now;

          yield* runtime.startTurn(
            makeClaudeTestTurnInput({
              threadId,
              providerThread,
              now,
              attemptId: RunAttemptId.make("attempt-claude-subagent-buffer-replace-a"),
              text: "Spawn a background subagent and stop.",
              attachments: [],
            }),
          );
          assert.equal(processQueues.length, 1);
          const firstProcess = processQueues[0]!;
          yield* Queue.offer(firstProcess, subagentTaskStarted);
          yield* awaitUntil(() => subagentEvents().length >= 1, "subagent node created");
          assert.equal(subagentEvents()[0]?.subagent.status, "running");
          yield* Queue.offer(firstProcess, subagentAsyncAck);
          yield* Queue.offer(
            firstProcess,
            makeResultFrame({
              uuid: "00000000-0000-4000-8000-000000000804",
              result: "Spawned the subagent in the background.",
            }),
          );
          yield* awaitUntil(
            () => events.some((event) => event.type === "turn.terminal"),
            "first turn terminal",
          );
          assert.isTrue(yield* hasPendingBackgroundWork);

          // Session-registered subagent completion buffers; no opaque tombstone.
          yield* Queue.offer(firstProcess, subagentNotification);
          yield* awaitUntil(() => continuationRequests.length === 1, "continuation after notify");
          assert.equal(continuationRequests[0]?.detail, SUBAGENT_SUMMARY);

          // Model-changing user turn replaces the query while continuation stays
          // queued. Process reset must not invent opaque classification for the
          // buffered subagent notification.
          const alternateModel = {
            ...CLAUDE_TEST_MODEL_SELECTION,
            model: "claude-haiku-4-5-20251001",
          } satisfies ModelSelection;
          yield* runtime.startTurn(
            makeClaudeTestTurnInput({
              threadId,
              providerThread: { ...providerThread, status: "active" },
              now,
              attemptId: RunAttemptId.make("attempt-claude-subagent-buffer-replace-user"),
              text: "Switch model while the subagent completes.",
              attachments: [],
              providerTurnOrdinal: 2,
              modelSelection: alternateModel,
            }),
          );
          assert.equal(processQueues.length, 2);
          const secondProcess = processQueues[1]!;
          yield* Queue.offer(
            secondProcess,
            makeResultFrame({
              uuid: "00000000-0000-4000-8000-000000000805",
              result: "User turn finished after model switch.",
            }),
          );
          yield* awaitUntil(
            () => events.filter((event) => event.type === "turn.terminal").length === 2,
            "user turn terminal after replace",
          );
          // Native completion was published while idle, before the wake replay.
          assert.isFalse(yield* hasPendingBackgroundWork);
          assert.equal(subagentEvents().at(-1)?.subagent.status, "completed");
          assert.lengthOf(continuationRequests, 1);

          yield* Queue.offer(
            secondProcess,
            makeResultFrame({
              uuid: "00000000-0000-4000-8000-000000000806",
              result: "The subagent finished with SUB_BUFFER_REPLACE_DONE.",
            }),
          );
          yield* runtime.startTurn(
            makeClaudeTestTurnInput({
              threadId,
              providerThread: { ...providerThread, status: "active" },
              now,
              attemptId: RunAttemptId.make("attempt-claude-subagent-buffer-replace-cont"),
              text: "Background task completed.",
              attachments: [],
              providerTurnOrdinal: 3,
              modelSelection: alternateModel,
              messageCreatedBy: "agent",
              messageCreationSource: "provider",
            }),
          );
          yield* awaitUntil(
            () => events.filter((event) => event.type === "turn.terminal").length === 3,
            "continuation terminal after buffered subagent drain",
          );

          const finalSubagent = subagentEvents().at(-1)?.subagent;
          assert.equal(finalSubagent?.status, "completed");
          assert.equal(finalSubagent?.result, SUBAGENT_SUMMARY);
          assert.equal(finalSubagent?.runId, subagentEvents()[0]?.subagent.runId);
          const subagentNodeEvents = events.filter(
            (event): event is Extract<ProviderAdapterEvent, { type: "node.updated" }> =>
              event.type === "node.updated" &&
              event.node.kind === "subagent" &&
              event.node.nativeItemRef?.nativeId === SUBAGENT_TASK_ID,
          );
          assert.equal(subagentNodeEvents.at(-1)?.node.status, "completed");
          assert.isFalse(yield* hasPendingBackgroundWork);
        }).pipe(Effect.provide(adapterServices)),
      ),
  );
  // regression: de34391427 feat(orchestrator): introduce new orchestrator (#2829)

  it.effect("keeps usage warnings and provisioned overage silent", () =>
    Effect.gen(function* () {
      const harness = yield* makeWakeHarness;
      const now = yield* DateTime.now;
      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now,
          attemptId: RunAttemptId.make("attempt-claude-overage"),
          text: "Continue.",
          attachments: [],
        }),
      );
      for (const rate_limit_info of [
        { status: "allowed_warning" },
        { status: "rejected", overageStatus: "allowed" },
        { status: "rejected", overageStatus: "allowed_warning" },
        { status: "rejected", isUsingOverage: true },
        { status: "rejected", overageInUse: true },
      ]) {
        yield* Queue.offer(
          harness.sdkMessages,
          claudeSdkFrame({
            type: "rate_limit_event",
            rate_limit_info,
            session_id: WAKE_NATIVE_SESSION,
            uuid: "00000000-0000-4000-8000-000000000604",
          }),
        );
      }
      yield* Queue.offer(
        harness.sdkMessages,
        makeResultFrame({
          uuid: "00000000-0000-4000-8000-000000000605",
          result: "Done.",
        }),
      );
      yield* Queue.take(harness.terminalReceipts);
      assert.isFalse(
        harness.events.some(
          (event) => event.type === "turn_item.updated" && event.turnItem.type === "system_notice",
        ),
      );
    }).pipe(Effect.provide(adapterServices)),
  );
  // regression: de34391427 feat(orchestrator): introduce new orchestrator (#2829)

  it.effect.each([
    { recovered: false, expected: "Claude usage limit reached" },
    { recovered: true, expected: "Claude gave up after repeated API errors" },
  ])("tracks whether a rejected usage window recovered ($recovered)", ({ recovered, expected }) =>
    Effect.gen(function* () {
      const harness = yield* makeWakeHarness;
      const now = yield* DateTime.now;
      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now,
          attemptId: RunAttemptId.make(`attempt-claude-window-${recovered}`),
          text: "Continue.",
          attachments: [],
        }),
      );
      yield* Queue.offer(
        harness.sdkMessages,
        claudeSdkFrame({
          type: "rate_limit_event",
          rate_limit_info: { status: "rejected", rateLimitType: "five_hour" },
          uuid: "00000000-0000-4000-8000-000000000608",
          session_id: WAKE_NATIVE_SESSION,
        }),
      );
      if (recovered) {
        yield* Queue.offer(
          harness.sdkMessages,
          claudeSdkFrame({
            type: "rate_limit_event",
            rate_limit_info: { status: "allowed", rateLimitType: "five_hour" },
            uuid: "00000000-0000-4000-8000-000000000609",
            session_id: WAKE_NATIVE_SESSION,
          }),
        );
      }
      yield* Queue.offer(
        harness.sdkMessages,
        makeResultFrame({
          uuid: "00000000-0000-4000-8000-000000000610",
          result: "API Error",
          terminalReason: "api_error",
        }),
      );

      const terminal = yield* Queue.take(harness.terminalReceipts);
      assert.equal(terminal.status, "failed");
      if (terminal.status !== "failed") return;
      assert.include(terminal.failure.message, expected);
      assert.equal(terminal.failure.class, recovered ? "provider_error" : "usage_limit");
    }).pipe(Effect.provide(adapterServices)),
  );
  // regression: de34391427 feat(orchestrator): introduce new orchestrator (#2829)

  it.effect.each([429, 401, 529])(
    "classifies the current Claude API status %s after rate-limit evidence",
    (apiErrorStatus) =>
      Effect.gen(function* () {
        const harness = yield* makeWakeHarness;
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make(`attempt-status-${apiErrorStatus}`),
            text: "Continue.",
            attachments: [],
          }),
        );
        yield* Queue.offer(
          harness.sdkMessages,
          makeAssistantErrorFrame({
            uuid: "00000000-0000-4000-8000-000000000650",
            error: "rate_limit",
          }),
        );
        yield* Queue.offer(
          harness.sdkMessages,
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000651",
            result: "API Error",
            terminalReason: "api_error",
            isError: true,
            apiErrorStatus,
          }),
        );
        const terminal = yield* Queue.take(harness.terminalReceipts);
        assert.equal(terminal.status, "failed");
        if (terminal.status !== "failed") return;
        assert.equal(
          terminal.failure.class,
          apiErrorStatus === 429 ? "usage_limit" : "provider_error",
        );
        if (apiErrorStatus !== 429)
          assert.notInclude(terminal.failure.message.toLowerCase(), "usage limit");
      }).pipe(Effect.provide(adapterServices)),
  );
  // regression: de34391427 feat(orchestrator): introduce new orchestrator (#2829)

  it.effect.each([
    { error: "oauth_org_not_allowed", apiErrorStatus: 403, authFailure: "wrong_account" },
    // Claude also labels a 403 authentication_failed: signed in, but without access.
    { error: "authentication_failed", apiErrorStatus: 403, authFailure: "policy" },
    { error: "billing_error", apiErrorStatus: 400, authFailure: "plan" },
  ] as const)(
    "says what Claude's $error with API status $apiErrorStatus means for the account",
    ({ error, apiErrorStatus, authFailure }) =>
      Effect.gen(function* () {
        const harness = yield* makeWakeHarness;
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make(`attempt-auth-${error}`),
            text: "Continue.",
            attachments: [],
          }),
        );
        yield* Queue.offerAll(harness.sdkMessages, [
          claudeSdkFrame({
            type: "assistant",
            message: {
              model: "claude-sonnet-4-6",
              id: "msg_auth_failure",
              type: "message",
              role: "assistant",
              content: [{ type: "text", text: "Claude could not complete this request." }],
              stop_reason: null,
              stop_sequence: null,
              usage: {
                input_tokens: 1,
                output_tokens: 1,
                cache_creation_input_tokens: 0,
                cache_read_input_tokens: 0,
              },
            },
            parent_tool_use_id: null,
            error,
            uuid: "00000000-0000-4000-8000-000000000652",
            session_id: WAKE_NATIVE_SESSION,
          }),
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000653",
            result: "API Error",
            terminalReason: "api_error",
            isError: true,
            apiErrorStatus,
          }),
        ]);
        const terminal = yield* Queue.take(harness.terminalReceipts);
        assert.equal(terminal.status, "failed");
        if (terminal.status !== "failed") return;
        assert.equal(terminal.failure.code, `api_error_${apiErrorStatus}`);
        assert.equal(terminal.failure.authFailure, authFailure);
      }).pipe(Effect.provide(adapterServices)),
  );
  // regression: de34391427 feat(orchestrator): introduce new orchestrator (#2829)

  // regression: de34391427 feat(orchestrator): introduce new orchestrator (#2829)

  it("keys live-query reuse on the MCP-derived pre-approvals", () => {
    const threadId = ThreadId.make("thread-claude-mcp-query-key");
    const mcpSession = makeMcpSession(threadId);
    const queryPolicy = ClaudeAdapter.claudeRuntimeQueryPolicyForRuntimePolicy(
      ProviderAdapterRuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: "/workspace",
        approvalPolicy: "on-request",
        sandboxPolicy: {
          type: "readOnly",
          access: { type: "fullAccess" },
          networkAccess: false,
        },
      }),
    );

    const readOnlyKey = ClaudeAdapter.claudeEffectiveQueryPolicyKey(
      queryPolicy,
      ClaudeAdapter.claudeMcpQueryOverrides({ mcpSession, readOnlySandbox: true }),
    );
    const fullAccessKey = ClaudeAdapter.claudeEffectiveQueryPolicyKey(
      queryPolicy,
      ClaudeAdapter.claudeMcpQueryOverrides({ mcpSession, readOnlySandbox: false }),
    );
    const detachedKey = ClaudeAdapter.claudeEffectiveQueryPolicyKey(queryPolicy, {});

    assert.notEqual(readOnlyKey, fullAccessKey);
    assert.notEqual(fullAccessKey, detachedKey);
  });
  // regression: de34391427 feat(orchestrator): introduce new orchestrator (#2829)

  it("logs query options without leaking environment values or callback functions", () => {
    const options: ClaudeAdapter.ClaudeAgentSdkQueryOptions = {
      model: "claude-sonnet-4-6",
      tools: {
        type: "preset",
        preset: "claude_code",
      },
      permissionMode: "default",
      sessionId: "native-thread-1",
      cwd: "/workspace",
      env: {
        ANTHROPIC_API_KEY: "secret",
      },
      extraArgs: {
        "append-system-prompt": "secret launch prompt",
      },
      canUseTool: (_toolName, input, callbackOptions) =>
        Promise.resolve({
          behavior: "allow",
          updatedInput: input,
          toolUseID: callbackOptions.toolUseID,
          decisionClassification: "user_temporary",
        }),
    };

    assert.deepEqual(ClaudeAdapter.loggedClaudeQueryOptions(options), {
      model: "claude-sonnet-4-6",
      tools: {
        type: "preset",
        preset: "claude_code",
      },
      permissionMode: "default",
      sessionId: "native-thread-1",
      cwd: "/workspace",
      hasCanUseTool: true,
      hasEnvironment: true,
      hasExtraArgs: true,
    });
    assert.notInclude(
      JSON.stringify(ClaudeAdapter.loggedClaudeQueryOptions(options)),
      "secret launch prompt",
    );
  });
  // regression: de34391427 feat(orchestrator): introduce new orchestrator (#2829)

  it.effect("does not offer a continuation for notification-only opaque work", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;

        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-notification-only"),
            text: "Start opaque background work.",
            attachments: [],
          }),
        );
        yield* Queue.offer(harness.sdkMessages, wakeTaskStarted);
        yield* Queue.offer(harness.sdkMessages, turnOneResult);
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "first turn terminal");
        assert.isTrue(yield* harness.hasPendingBackgroundWork);

        yield* Queue.offer(harness.sdkMessages, wakeNotification);
        let quietYields = 0;
        yield* awaitUntil(() => quietYields++ >= 100, "notification-only quiet window");
        assert.lengthOf(harness.continuationRequests, 0);
        assert.lengthOf(harness.terminalEvents(), 1);
        assert.isFalse(yield* harness.hasPendingBackgroundWork);

        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-notification-only-continuation"),
            text: "Background task completed.",
            attachments: [],
            providerTurnOrdinal: 2,
            messageCreatedBy: "agent",
            messageCreationSource: "provider",
          }),
        );
        yield* awaitUntil(
          () => harness.terminalEvents().length === 2,
          "notification-only continuation terminal",
        );
        assert.equal(harness.terminalEvents()[1]?.status, "completed");
        assert.lengthOf(harness.offeredMessages, 1);
      }).pipe(Effect.provide(adapterServices)),
    ),
  );
  // regression: de34391427 feat(orchestrator): introduce new orchestrator (#2829)

  it.effect("terminalizes an agent server wake from a positive task-notification result", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;
        const wakeText = "The background command completed.";

        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-agent-server-wake"),
            text: "Background task completed.",
            attachments: [],
            messageCreatedBy: "agent",
            messageCreationSource: "server",
          }),
        );
        yield* Queue.offer(
          harness.sdkMessages,
          makeAssistantTextFrame({
            uuid: "00000000-0000-4000-8000-00000000010b",
            text: wakeText,
          }),
        );
        yield* Queue.offer(
          harness.sdkMessages,
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-00000000010c",
            result: wakeText,
            numTurns: 154,
            origin: { kind: "task-notification" },
          }),
        );
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "server wake terminal");
        assert.equal(harness.terminalEvents()[0]?.status, "completed");

        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-agent-server-next"),
            text: "What finished?",
            attachments: [],
            providerTurnOrdinal: 2,
          }),
        );
        yield* Queue.offer(
          harness.sdkMessages,
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-00000000010d",
            result: "The background command finished.",
          }),
        );
        yield* awaitUntil(() => harness.terminalEvents().length === 2, "queued turn terminal");
        assert.equal(harness.terminalEvents()[1]?.status, "completed");
      }).pipe(Effect.provide(adapterServices)),
    ),
  );
  // regression: de34391427 feat(orchestrator): introduce new orchestrator (#2829)

  // regression: de34391427 feat(orchestrator): introduce new orchestrator (#2829)

  it.effect("terminalizes a zero-turn task-notification result in a provider continuation", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;

        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-zero-continuation-1"),
            text: "Run the build in the background.",
            attachments: [],
          }),
        );
        yield* Queue.offer(harness.sdkMessages, wakeTaskStarted);
        yield* Queue.offer(harness.sdkMessages, turnOneResult);
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "first turn terminal");
        yield* Queue.offer(harness.sdkMessages, wakeNotification);
        yield* Queue.offer(
          harness.sdkMessages,
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-00000000010f",
            result: "Wake result with no model turns.",
            numTurns: 0,
            origin: { kind: "task-notification" },
          }),
        );
        yield* awaitUntil(() => harness.continuationRequests.length === 1, "continuation request");

        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-zero-continuation-2"),
            text: "Background task completed.",
            attachments: [],
            providerTurnOrdinal: 2,
            messageCreatedBy: "agent",
            messageCreationSource: "provider",
          }),
        );
        yield* awaitUntil(() => harness.terminalEvents().length === 2, "continuation terminal");
        assert.equal(harness.terminalEvents()[1]?.status, "completed");
      }).pipe(Effect.provide(adapterServices)),
    ),
  );
  // regression: de34391427 feat(orchestrator): introduce new orchestrator (#2829)

  it.effect("drops zero-turn task-notification debris racing interrupt", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const closeGate = yield* Deferred.make<void>();
        const testScope = yield* Scope.Scope;
        yield* Scope.addFinalizer(testScope, Deferred.succeed(closeGate, undefined));
        const interruptStarted = yield* Deferred.make<void>();
        const harness = yield* makeWakeHarnessWithOptions({
          close: (sdkMessages) =>
            Deferred.await(closeGate).pipe(Effect.andThen(Queue.shutdown(sdkMessages))),
          interrupt: Deferred.succeed(interruptStarted, undefined),
        });
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const now = yield* DateTime.now;
        const attemptId = RunAttemptId.make("attempt-claude-interrupt-zero-notif");
        const providerTurnId = idAllocator.derive.providerTurn({
          driver: ClaudeAdapter.CLAUDE_PROVIDER,
          nativeTurnId: `turn:${attemptId}`,
        });
        const staleText = "Zero-turn debris must not leak.";

        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId,
            text: "Stop this task.",
            attachments: [],
          }),
        );
        yield* harness.runtime
          .interruptTurn({ providerThread: harness.providerThread, providerTurnId })
          .pipe(Effect.forkScoped);
        yield* Deferred.await(interruptStarted);
        yield* Queue.offer(
          harness.sdkMessages,
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000116",
            result: staleText,
            numTurns: 0,
            origin: { kind: "task-notification" },
          }),
        );
        let debrisYields = 0;
        yield* awaitUntil(() => debrisYields++ >= 50, "zero-turn debris consumed");
        yield* Deferred.succeed(closeGate, undefined);
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "interrupted terminal");
        assert.lengthOf(harness.terminalEvents(), 1);
        assert.equal(harness.terminalEvents()[0]?.status, "interrupted");
        assert.isFalse(
          harness.events.some(
            (event) => event.type === "message.updated" && event.message.text === staleText,
          ),
        );
      }).pipe(Effect.provide(adapterServices)),
    ),
  );
  // regression: de34391427 feat(orchestrator): introduce new orchestrator (#2829)

  it.effect("fails a positive task-notification error result", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;

        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-positive-notif-error"),
            text: "Run the task.",
            attachments: [],
          }),
        );
        yield* Queue.offer(
          harness.sdkMessages,
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000117",
            result: "The task failed.",
            numTurns: 7,
            origin: { kind: "task-notification" },
            subtype: "error_during_execution",
            isError: true,
            errors: ["The task failed."],
          }),
        );
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "failed terminal");
        assert.equal(harness.terminalEvents()[0]?.status, "failed");
      }).pipe(Effect.provide(adapterServices)),
    ),
  );
  // regression: de34391427 feat(orchestrator): introduce new orchestrator (#2829)

  // regression: de34391427 feat(orchestrator): introduce new orchestrator (#2829)

  it.effect("a subagent re-run in the foreground does not join a later wake", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;
        const taskId = "task-foreground-rerun";
        const toolUseId = "toolu_foreground_rerun";
        const userTurn = (attempt: string, providerTurnOrdinal: number) =>
          harness.runtime.startTurn(
            makeClaudeTestTurnInput({
              threadId: harness.threadId,
              providerThread: harness.providerThread,
              now,
              attemptId: RunAttemptId.make(attempt),
              text: "Go on.",
              attachments: [],
              providerTurnOrdinal,
            }),
          );
        const result = (uuid: string) => makeResultFrame({ uuid, result: "Done." });
        const ended = (uuid: string) =>
          makeSubagentNotificationFrame({ taskId, toolUseId, summary: "AUDITED", uuid });

        yield* userTurn("attempt-rerun-1", 1);
        yield* Queue.offer(
          harness.sdkMessages,
          makeSubagentTaskStartedFrame({
            taskId,
            toolUseId,
            uuid: "00000000-0000-4000-8000-000000000901",
          }),
        );
        yield* Queue.offer(harness.sdkMessages, result("00000000-0000-4000-8000-000000000902"));
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "first turn terminal");
        // The backgrounded subagent ends idle; its wake names it.
        yield* Queue.offer(harness.sdkMessages, ended("00000000-0000-4000-8000-000000000903"));
        yield* awaitUntil(() => harness.continuationRequests.length === 1, "subagent wake");
        yield* Queue.offer(harness.sdkMessages, result("00000000-0000-4000-8000-000000000904"));
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-rerun-2"),
            text: "Background task completed.",
            attachments: [],
            providerTurnOrdinal: 2,
            messageCreatedBy: "agent",
            messageCreationSource: "provider",
          }),
        );
        yield* awaitUntil(() => harness.terminalEvents().length === 2, "wake terminal");

        // A later turn re-runs it in the foreground and starts a background command.
        yield* userTurn("attempt-rerun-3", 3);
        yield* Queue.offer(
          harness.sdkMessages,
          claudeSdkFrame({
            ...makeSubagentTaskStartedFrame({
              taskId,
              toolUseId,
              uuid: "00000000-0000-4000-8000-000000000905",
            }),
            is_backgrounded: false,
          }),
        );
        yield* Queue.offer(harness.sdkMessages, ended("00000000-0000-4000-8000-000000000906"));
        yield* Queue.offer(harness.sdkMessages, wakeTaskStarted);
        yield* Queue.offer(harness.sdkMessages, result("00000000-0000-4000-8000-000000000907"));
        yield* awaitUntil(() => harness.terminalEvents().length === 3, "third turn terminal");

        yield* Queue.offer(harness.sdkMessages, wakeNotification);
        yield* Queue.offer(harness.sdkMessages, wakeAssistant);
        yield* awaitUntil(() => harness.continuationRequests.length === 2, "command wake");
        assert.equal(
          harness.continuationRequests[1]?.notification?.summary,
          `Command "${WAKE_TASK_DESCRIPTION}" finished`,
        );
      }).pipe(Effect.provide(adapterServices)),
    ),
  );
  // regression: de34391427 feat(orchestrator): introduce new orchestrator (#2829)

  it.effect("a turn that fails to start does not expire a queued wake's report", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;
        const userTurn = (
          attempt: string,
          providerTurnOrdinal: number,
          attachments: ProviderAdapterTurnInput["message"]["attachments"] = [],
        ) =>
          harness.runtime.startTurn(
            makeClaudeTestTurnInput({
              threadId: harness.threadId,
              providerThread: harness.providerThread,
              now,
              attemptId: RunAttemptId.make(attempt),
              text: "Go on.",
              attachments,
              providerTurnOrdinal,
            }),
          );

        yield* userTurn("attempt-failed-start-1", 1);
        yield* Queue.offer(harness.sdkMessages, wakeTaskStarted);
        yield* Queue.offer(harness.sdkMessages, turnOneResult);
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "first turn terminal");
        // The command ends idle; Claude has not started its wake yet.
        yield* Queue.offer(harness.sdkMessages, wakeNotification);
        let notificationYields = 0;
        yield* awaitUntil(() => notificationYields++ >= 50, "notification to be recorded");
        assert.isFalse(yield* harness.hasPendingBackgroundWork);

        // The next prompt names an attachment that is gone, so it never reaches Claude.
        const missing = ChatImageAttachment.make({
          type: "image",
          id: ChatAttachmentId.make("thread-claude-wake-12345678-1234-1234-1234-123456789abc"),
          name: "gone.png",
          mimeType: "image/png",
          sizeBytes: 4,
        });
        const failed = yield* Effect.exit(userTurn("attempt-failed-start-2", 2, [missing]));
        assert.isTrue(Exit.isFailure(failed));

        // The user's next prompt runs before Claude's wake does.
        yield* userTurn("attempt-failed-start-3", 2);
        yield* Queue.offer(
          harness.sdkMessages,
          makeResultFrame({ uuid: "00000000-0000-4000-8000-000000000911", result: "Answered." }),
        );
        yield* awaitUntil(() => harness.terminalEvents().length === 2, "second turn terminal");

        yield* Queue.offer(harness.sdkMessages, wakeAssistant);
        yield* awaitUntil(() => harness.continuationRequests.length === 1, "command wake");
        assert.equal(
          harness.continuationRequests[0]?.notification?.summary,
          `Command "${WAKE_TASK_DESCRIPTION}" finished`,
        );
      }).pipe(Effect.provide(adapterServices)),
    ),
  );
  // regression: de34391427 feat(orchestrator): introduce new orchestrator (#2829)

  it.effect("keeps a subagent a queued wake turn launches with its continuation", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const TASK_ID = "a-wake-launched-subagent";
        const TOOL_USE_ID = "toolu_01WakeLaunchedAgent";
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;
        const firstAttempt = RunAttemptId.make("attempt-claude-wake-subagent-1");
        const userAttempt = RunAttemptId.make("attempt-claude-wake-subagent-2");
        const continuationAttempt = RunAttemptId.make("attempt-claude-wake-subagent-3");
        const runOf = (attemptId: RunAttemptId) => RunId.make(`run-${attemptId}`);
        const promptUuids = new Map<RunAttemptId, string>();
        const stamp = (frame: SDKMessage, attemptId: RunAttemptId) => {
          const uuid = promptUuids.get(attemptId);
          if (!uuid) throw new Error("Missing actually offered Claude prompt UUID");
          return claudeSdkFrame({ ...frame, user_message_uuid: uuid });
        };

        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: firstAttempt,
            text: "Run the build in the background.",
            attachments: [],
          }),
        );
        yield* awaitUntil(() => harness.offeredMessages.length === 1, "first prompt offered");
        promptUuids.set(firstAttempt, harness.offeredMessages[0]!.uuid!);
        yield* Queue.offer(harness.sdkMessages, stamp(wakeTaskStarted, firstAttempt));
        yield* Queue.offer(
          harness.sdkMessages,
          stamp(
            makeResultFrame({ uuid: "00000000-0000-4000-8000-000000000770", result: "STARTED" }),
            firstAttempt,
          ),
        );
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "first turn terminal");

        // While the user's prompt is queued, the wake turn launches a
        // subagent; its lifecycle and child frames follow the wake turn.
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: userAttempt,
            text: "Reply with exactly: USER_REPLY",
            attachments: [],
            providerTurnOrdinal: 2,
          }),
        );
        yield* awaitUntil(() => harness.offeredMessages.length === 2, "user prompt offered");
        promptUuids.set(userAttempt, harness.offeredMessages[1]!.uuid!);
        const wakeFrames = [
          wakeNotification,
          claudeSdkFrame({
            type: "assistant",
            message: {
              model: "claude-sonnet-4-6",
              id: "msg_wake_agent",
              type: "message",
              role: "assistant",
              content: [
                {
                  type: "tool_use",
                  id: TOOL_USE_ID,
                  name: "Agent",
                  input: { description: "Audit recent commits", prompt: "Audit them." },
                },
              ],
            },
            parent_tool_use_id: null,
            uuid: "00000000-0000-4000-8000-000000000771",
            session_id: WAKE_NATIVE_SESSION,
          }),
          makeSubagentTaskStartedFrame({
            taskId: TASK_ID,
            toolUseId: TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000000772",
          }),
          ...makeSubagentAssistantFrames({
            parentToolUseId: TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000000773",
            text: "AUDIT_DONE",
          }),
          makeSubagentNotificationFrame({
            taskId: TASK_ID,
            toolUseId: TOOL_USE_ID,
            summary: "AUDIT_DONE",
            uuid: "00000000-0000-4000-8000-000000000774",
          }),
          claudeSdkFrame({
            type: "user",
            message: {
              role: "user",
              content: [{ type: "tool_result", tool_use_id: TOOL_USE_ID, content: "AUDIT_DONE" }],
            },
            parent_tool_use_id: null,
            uuid: "00000000-0000-4000-8000-000000000775",
            session_id: WAKE_NATIVE_SESSION,
          }),
          wakeResult,
          stamp(
            makeAssistantTextFrame({
              uuid: "00000000-0000-4000-8000-000000000776",
              text: "USER_REPLY",
            }),
            userAttempt,
          ),
          stamp(
            makeResultFrame({ uuid: "00000000-0000-4000-8000-000000000777", result: "USER_REPLY" }),
            userAttempt,
          ),
        ];
        for (const frame of wakeFrames) {
          yield* Queue.offer(harness.sdkMessages, frame);
        }
        yield* awaitUntil(() => harness.terminalEvents().length === 2, "user turn terminal");

        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: continuationAttempt,
            text: "Background task completed.",
            attachments: [],
            providerTurnOrdinal: 3,
            messageCreatedBy: "agent",
            messageCreationSource: "provider",
          }),
        );
        yield* awaitUntil(() => harness.terminalEvents().length === 3, "continuation terminal");

        const subagentRuns = harness.events.flatMap((event) =>
          event.type === "subagent.updated" && event.subagent.nativeTaskRef?.nativeId === TASK_ID
            ? [event.subagent.runId]
            : [],
        );
        assert.isNotEmpty(subagentRuns);
        assert.isTrue(subagentRuns.every((runId) => runId === runOf(continuationAttempt)));
        const finalSubagent = harness.events.findLast(
          (event) =>
            event.type === "subagent.updated" && event.subagent.nativeTaskRef?.nativeId === TASK_ID,
        );
        assert.equal(
          finalSubagent?.type === "subagent.updated" && finalSubagent.subagent.status,
          "completed",
        );
        const userRunItems = harness.events.flatMap((event) =>
          event.type === "turn_item.updated" && event.turnItem.runId === runOf(userAttempt)
            ? [event.turnItem.type]
            : [],
        );
        assert.deepEqual([...new Set(userRunItems)], ["assistant_message"]);
      }).pipe(Effect.provide(adapterServices)),
    ),
  );
  // regression: de34391427 feat(orchestrator): introduce new orchestrator (#2829)

  it.effect("routes a subagent that starts while the root turn is idle", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const TASK_ID = "task-idle-subagent";
        const TOOL_USE_ID = "toolu-idle-subagent";
        const FINAL_REPORT = "Idle auditor done.";
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-idle-subagent-1"),
            text: "Wait for background work.",
            attachments: [],
          }),
        );
        yield* Queue.offer(
          harness.sdkMessages,
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000331",
            result: "Waiting in the background.",
          }),
        );
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "first turn terminal");

        // A native wake turn launches a new subagent while T3 has no turn.
        const idleFrames = [
          makeSubagentTaskStartedFrame({
            taskId: TASK_ID,
            toolUseId: TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000000332",
          }),
          ...makeSubagentAssistantFrames({
            parentToolUseId: TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000000333",
            text: "Idle auditor working.",
            bashToolUseId: "toolu-idle-bash",
          }),
          makeSubagentToolResultFrame({
            parentToolUseId: TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000000334",
            toolUseId: "toolu-idle-bash",
          }),
          ...makeSubagentAssistantFrames({
            parentToolUseId: TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000000335",
            text: FINAL_REPORT,
          }),
          makeSubagentNotificationFrame({
            taskId: TASK_ID,
            toolUseId: TOOL_USE_ID,
            summary: FINAL_REPORT,
            uuid: "00000000-0000-4000-8000-000000000336",
          }),
        ];
        for (const frame of idleFrames) {
          yield* Queue.offer(harness.sdkMessages, frame);
        }
        yield* awaitUntil(() => harness.continuationRequests.length === 1, "continuation request");
        yield* Queue.offer(
          harness.sdkMessages,
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000337",
            result: "The idle auditor finished.",
          }),
        );
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-idle-subagent-2"),
            text: "Background task completed.",
            attachments: [],
            providerTurnOrdinal: 2,
            messageCreatedBy: "agent",
            messageCreationSource: "provider",
          }),
        );
        yield* awaitUntil(() => harness.terminalEvents().length === 2, "continuation terminal");

        const routing = subagentRouting(harness.events, ["toolu-idle-bash"]);
        assert.isDefined(routing.childThreadId);
        assert.deepEqual(
          [...(routing.toolThreadIds.get("toolu-idle-bash") ?? [])],
          [routing.childThreadId],
        );
        assert.deepEqual(routing.assistantTexts(routing.childThreadId), [
          "Idle auditor working.",
          FINAL_REPORT,
        ]);
        assert.deepEqual(routing.assistantTexts(harness.threadId), [
          "Waiting in the background.",
          "The idle auditor finished.",
        ]);
        const finalSubagent = harness.events.findLast((event) => event.type === "subagent.updated");
        assert.equal(
          finalSubagent?.type === "subagent.updated" && finalSubagent.subagent.status,
          "completed",
        );
      }).pipe(Effect.provide(adapterServices)),
    ),
  );
  // regression: de34391427 feat(orchestrator): introduce new orchestrator (#2829)

  it.effect("releases held frames before the notification that first names the tool use", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const TASK_ID = "task-late-tool-use";
        const TOOL_USE_ID = "toolu-late-tool-use";
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-late-tool-use"),
            text: "Run an auditor.",
            attachments: [],
          }),
        );
        const frames = [
          claudeSdkFrame({
            type: "system",
            subtype: "task_started",
            task_id: TASK_ID,
            description: "Audit recent commits",
            task_type: "local_agent",
            prompt: "Audit the last five commits.",
            uuid: "00000000-0000-4000-8000-000000000341",
            session_id: WAKE_NATIVE_SESSION,
          }),
          // task_started carried no tool_use_id, so these frames are held
          // until the notification pairs the task with its tool use. The SDK
          // types tool_use_id as optional; no recorded or logged task_started
          // has omitted it, so this guards the typed contract only.
          ...makeSubagentAssistantFrames({
            parentToolUseId: TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000000342",
            text: "Working.",
          }),
          // The final answer arrives as one snapshot per text block.
          ...makeSubagentAssistantFrames({
            parentToolUseId: TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000000344",
            messageId: "msg_late_final",
            text: "Part one.",
          }),
          ...makeSubagentAssistantFrames({
            parentToolUseId: TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000000345",
            messageId: "msg_late_final",
            text: "Part two.",
          }),
          makeSubagentNotificationFrame({
            taskId: TASK_ID,
            toolUseId: TOOL_USE_ID,
            summary: "Part one.\n\nPart two.",
            uuid: "00000000-0000-4000-8000-000000000346",
          }),
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000347",
            result: "The auditor finished.",
          }),
        ];
        for (const frame of frames) {
          yield* Queue.offer(harness.sdkMessages, frame);
        }
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "turn terminal");

        const routing = subagentRouting(harness.events, []);
        assert.deepEqual(routing.assistantTexts(routing.childThreadId), [
          "Working.",
          "Part one.",
          "Part two.",
        ]);
        assert.deepEqual(routing.assistantTexts(harness.threadId), ["The auditor finished."]);
      }).pipe(Effect.provide(adapterServices)),
    ),
  );
  // regression: de34391427 feat(orchestrator): introduce new orchestrator (#2829)

  it.effect("does not resolve a newer API retry when replaying a held subagent frame", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const TOOL_USE_ID = "toolu-retry-subagent";
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-retry-subagent"),
            text: "Run an auditor.",
            attachments: [],
          }),
        );
        const frames = [
          ...makeSubagentAssistantFrames({
            parentToolUseId: TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000000351",
            text: "Held before registration.",
          }),
          claudeSdkFrame({
            type: "system",
            subtype: "api_retry",
            attempt: 2,
            max_retries: 10,
            retry_delay_ms: 1_500,
            error_status: 529,
            error: "overloaded",
            uuid: "00000000-0000-4000-8000-000000000352",
            session_id: WAKE_NATIVE_SESSION,
          }),
          makeSubagentTaskStartedFrame({
            taskId: "task-retry-subagent",
            toolUseId: TOOL_USE_ID,
            uuid: "00000000-0000-4000-8000-000000000353",
          }),
        ];
        for (const frame of frames) {
          yield* Queue.offer(harness.sdkMessages, frame);
        }
        const childTexts = () => {
          const routing = subagentRouting(harness.events, []);
          return routing.childThreadId === undefined
            ? []
            : routing.assistantTexts(routing.childThreadId);
        };
        yield* awaitUntil(() => childTexts().length === 1, "replayed subagent text");
        const retryStatuses = harness.events.flatMap((event) =>
          event.type === "turn_item.updated" &&
          event.turnItem.type === "error" &&
          event.turnItem.retry !== undefined
            ? [event.turnItem.status]
            : [],
        );
        assert.deepEqual(retryStatuses, ["running"]);
      }).pipe(Effect.provide(adapterServices)),
    ),
  );
  // regression: de34391427 feat(orchestrator): introduce new orchestrator (#2829)

  it.effect("rejects unsupported image types before opening a provider query", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const attachmentsDir = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-claude-v2-unsupported-attachment-",
        });
        let openCount = 0;
        const adapter = yield* ClaudeAdapter.makeClaudeAdapter({
          random: yield* SecureRandom.SecureRandom,
          instanceId: ClaudeAdapter.CLAUDE_DEFAULT_INSTANCE_ID,
          settings: DEFAULT_CLAUDE_SETTINGS,
          environment: {},
          attachmentsDir,
          fileSystem,
          path: yield* Path.Path,
          idAllocator,
          queryRunner: {
            allocateSessionId: Effect.succeed("native-thread-claude-unsupported-attachment"),
            open: () =>
              Effect.sync(() => {
                openCount += 1;
                return {
                  renameSession: () => Effect.void,
                  stopTask: () => Effect.die("Unexpected workflow task stop in this fixture."),
                  backgroundTasks: () => Effect.succeed(false),
                  hasListeningServer: Effect.succeed(false),
                  mcpServerStatus: Effect.succeed([]),
                  readMcpResource: () => Effect.die("unexpected MCP resource read"),
                  mcpAuthenticate: () => Effect.die("unexpected MCP sign-in"),
                  mcpSubmitOAuthCallbackUrl: () => Effect.die("unexpected MCP sign-in"),
                  reconnectMcpServer: () => Effect.die("unexpected MCP reconnect"),
                  callMcpTool: () => Effect.die("unexpected MCP tool call"),
                  listPermissionRules: Effect.die("unexpected permission rules read"),
                  setPermissionMode: () =>
                    Effect.die("Permission-mode mutation is outside this fixture."),
                  messages: Stream.never,
                  offer: () => Effect.void,
                  setModel: () => Effect.void,
                  applyFlagSettings: () => Effect.void,
                  interrupt: Effect.void,
                  close: Effect.void,
                };
              }),
            forkSession: () => Effect.die("unused forkSession"),
            subagentLaunchToolUseId: () => Effect.succeed(null),
            subagentModel: () => Effect.succeed(null),
            assertComplete: Effect.void,
          },
        });
        const threadId = ThreadId.make("thread-claude-unsupported-attachment");
        const runtime = yield* adapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make(
            "provider-session-claude-unsupported-attachment",
          ),
          modelSelection: CLAUDE_TEST_MODEL_SELECTION,
          runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
        });
        const providerThread = yield* runtime.ensureThread({
          threadId,
          modelSelection: CLAUDE_TEST_MODEL_SELECTION,
          runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
        });
        const attachment = ChatImageAttachment.make({
          type: "image",
          id: ChatAttachmentId.make(
            "thread-claude-unsupported-12345678-1234-1234-1234-123456789abc",
          ),
          name: "diagram.svg",
          mimeType: "image/svg+xml",
          sizeBytes: 4,
        });
        const now = yield* DateTime.now;

        const error = yield* runtime
          .startTurn(
            makeClaudeTestTurnInput({
              threadId,
              providerThread,
              now,
              attemptId: RunAttemptId.make("attempt-claude-unsupported-attachment"),
              text: "Inspect this image.",
              attachments: [attachment],
            }),
          )
          .pipe(Effect.flip);

        assert.equal(error._tag, "ProviderAdapterTurnStartError");
        assert.include(String(error.cause), "Unsupported Claude image attachment type");
        assert.equal(openCount, 0);
      }).pipe(Effect.provide(adapterServices)),
    ),
  );
  // regression: de34391427 feat(orchestrator): introduce new orchestrator (#2829)

  it.effect("surfaces a Claude safety model fallback without failing the turn", () =>
    Effect.gen(function* () {
      const harness = yield* makeWakeHarness;
      const now = yield* DateTime.now;
      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now,
          attemptId: RunAttemptId.make("claude-safety-fallback-attempt"),
          text: "Continue the audit",
          attachments: [],
        }),
      );
      const notice = "Safeguards flagged this message. Switched to Opus 4.8.";
      const uuid = "00000000-0000-4000-8000-000000000301";
      yield* Queue.offer(
        harness.sdkMessages,
        claudeSdkFrame({
          type: "system",
          subtype: "model_refusal_fallback",
          trigger: "refusal",
          direction: "retry",
          original_model: "claude-fable-5",
          fallback_model: "claude-opus-4-8",
          request_id: "request-safety-fallback",
          api_refusal_category: "cyber",
          api_refusal_explanation: null,
          content: notice,
          session_id: WAKE_NATIVE_SESSION,
          uuid,
        }),
      );
      yield* Queue.offer(
        harness.sdkMessages,
        makeResultFrame({
          uuid: "00000000-0000-4000-8000-000000000302",
          result: "Audit complete.",
        }),
      );
      yield* Queue.take(harness.terminalReceipts);
      const notices = harness.events.flatMap((event) =>
        event.type === "turn_item.updated" && event.turnItem.type === "system_notice"
          ? [event.turnItem]
          : [],
      );
      assert.lengthOf(notices, 1);
      assert.equal(notices[0]?.message, notice);
      assert.equal(notices[0]?.status, "completed");
      assert.equal(notices[0]?.nativeItemRef?.nativeId, uuid);
      assert.equal(harness.terminalEvents()[0]?.status, "completed");
      assert.isFalse(
        harness.events.some(
          (event) => event.type === "turn_item.updated" && event.turnItem.type === "error",
        ),
      );
    }).pipe(Effect.scoped, Effect.provide(adapterServices)),
  );
  // regression: de34391427 feat(orchestrator): introduce new orchestrator (#2829)

  // regression: de34391427 feat(orchestrator): introduce new orchestrator (#2829)

  it.effect("drops a zero-turn task-notification result while awaiting a prompt echo", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;
        const firstAttempt = RunAttemptId.make("attempt-claude-echo-debris-1");
        const secondAttempt = RunAttemptId.make("attempt-claude-echo-debris-2");
        const stamp = (frame: SDKMessage, promptIndex: number) =>
          claudeSdkFrame({
            ...frame,
            user_message_uuid: harness.promptUuid(promptIndex),
          });

        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: firstAttempt,
            text: "First.",
            attachments: [],
          }),
        );
        // The first turn echoes on its first frame: this process echoes early.
        yield* Queue.offer(
          harness.sdkMessages,
          stamp(
            makeAssistantTextFrame({ uuid: "00000000-0000-4000-8000-000000000760", text: "One." }),
            0,
          ),
        );
        yield* Queue.offer(
          harness.sdkMessages,
          stamp(
            makeResultFrame({ uuid: "00000000-0000-4000-8000-000000000761", result: "One." }),
            0,
          ),
        );
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "first turn terminal");

        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: secondAttempt,
            text: "Second.",
            attachments: [],
            providerTurnOrdinal: 2,
          }),
        );
        // Lifecycle debris ahead of the prompt's own turn: a stale wake's
        // unstamped output, then its zero-turn result.
        yield* Queue.offer(
          harness.sdkMessages,
          makeAssistantTextFrame({ uuid: "00000000-0000-4000-8000-000000000764", text: "Stale." }),
        );
        yield* Queue.offer(harness.sdkMessages, staleTaskNotificationResult);
        yield* Queue.offer(
          harness.sdkMessages,
          stamp(
            makeAssistantTextFrame({ uuid: "00000000-0000-4000-8000-000000000762", text: "Two." }),
            1,
          ),
        );
        yield* Queue.offer(
          harness.sdkMessages,
          stamp(
            makeResultFrame({ uuid: "00000000-0000-4000-8000-000000000763", result: "Two." }),
            1,
          ),
        );
        yield* awaitUntil(() => harness.terminalEvents().length === 2, "second turn terminal");
        assert.equal(harness.terminalEvents()[1]?.status, "completed");
        assert.lengthOf(harness.continuationRequests, 0);
        // The debris' held output is released to the prompt's turn with its
        // echo, as it streamed before the gate existed.
        assert.deepEqual(
          harness.events.flatMap((event) =>
            event.type === "message.updated" && event.message.role === "assistant"
              ? [event.message.text]
              : [],
          ),
          ["One.", "Stale.", "Two."],
        );
        assert.isFalse(
          harness.events.some(
            (event) =>
              event.type === "message.updated" &&
              event.message.text === STALE_TASK_NOTIFICATION_RESULT_TEXT,
          ),
        );
      }).pipe(Effect.provide(adapterServices)),
    ),
  );
  // regression: de34391427 feat(orchestrator): introduce new orchestrator (#2829)

  // regression: de34391427 feat(orchestrator): introduce new orchestrator (#2829)

  // regression: de34391427 feat(orchestrator): introduce new orchestrator (#2829)

  // regression: de34391427 feat(orchestrator): introduce new orchestrator (#2829)

  // regression: de34391427 feat(orchestrator): introduce new orchestrator (#2829)

  it("maps canonical read-only on-request policy to Claude default with callbacks", () => {
    const queryPolicy = ClaudeAdapter.claudeRuntimeQueryPolicyForRuntimePolicy(
      ProviderAdapterRuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: "/workspace",
        approvalPolicy: "on-request",
        sandboxPolicy: {
          type: "readOnly",
          access: { type: "fullAccess" },
          networkAccess: false,
        },
      }),
    );

    assert.deepEqual(queryPolicy, {
      permissionMode: "default",
      tools: ClaudeAdapter.CLAUDE_READ_ONLY_ALLOWED_TOOLS,
      allowedTools: ClaudeAdapter.CLAUDE_READ_ONLY_ALLOWED_TOOLS,
      installPermissionCallback: true,
    });
  });
  // regression: de34391427 feat(orchestrator): introduce new orchestrator (#2829)

  it("installs the permission callback for approval-required plan mode", () => {
    const queryPolicy = ClaudeAdapter.claudeRuntimeQueryPolicyForRuntimePolicy(
      ProviderAdapterRuntimePolicy.make({
        runtimeMode: "approval-required",
        interactionMode: "plan",
        cwd: "/workspace",
      }),
    );

    assert.deepEqual(queryPolicy, {
      permissionMode: "plan",
      installPermissionCallback: true,
    });
  });
  // regression: de34391427 feat(orchestrator): introduce new orchestrator (#2829)

  it("honors never approvals for approval-required workspace-write policy", () => {
    const queryPolicy = ClaudeAdapter.claudeRuntimeQueryPolicyForRuntimePolicy(
      ProviderAdapterRuntimePolicy.make({
        runtimeMode: "approval-required",
        interactionMode: "default",
        cwd: "/workspace",
        approvalPolicy: "never",
        sandboxPolicy: {
          type: "workspaceWrite",
        },
      }),
    );

    assert.deepEqual(queryPolicy, {
      permissionMode: "dontAsk",
      installPermissionCallback: false,
    });
  });
  // regression: de34391427 feat(orchestrator): introduce new orchestrator (#2829)

  it("honors never approvals for externally sandboxed policy", () => {
    const queryPolicy = ClaudeAdapter.claudeRuntimeQueryPolicyForRuntimePolicy(
      ProviderAdapterRuntimePolicy.make({
        runtimeMode: "approval-required",
        interactionMode: "default",
        cwd: "/workspace",
        approvalPolicy: "never",
        sandboxPolicy: {
          type: "externalSandbox",
        },
      }),
    );

    assert.deepEqual(queryPolicy, {
      permissionMode: "bypassPermissions",
      allowDangerouslySkipPermissions: true,
      installPermissionCallback: false,
    });
  });
  // regression: de34391427 feat(orchestrator): introduce new orchestrator (#2829)

  it("projects assistant usage against the given context window", () => {
    const usage = ClaudeAdapter.claudeProviderTurnTokenUsage(
      {
        input_tokens: 42_000,
        cache_creation_input_tokens: 2_000,
        cache_read_input_tokens: 5_000,
        output_tokens: 1_000,
      },
      200_000,
      "2026-08-29T00:00:00.000Z",
    );

    assert.deepEqual(usage, {
      usedTokens: 50_000,
      maxTokens: 200_000,
      inputTokens: 49_000,
      cachedInputTokens: 5_000,
      outputTokens: 1_000,
      reasoningOutputTokens: 0,
      updatedAt: "2026-08-29T00:00:00.000Z",
    });
  });
  // regression: de34391427 feat(orchestrator): introduce new orchestrator (#2829)

  // The CLI process exits on its own after the turn settled (idle, crash),
  // leaving its background task on the roster. Stop must succeed so the
  // orchestrator goes on to settle what the thread still shows.
  it.effect("a settled Stop with no CLI process left succeeds and clears the roster", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeWakeHarnessWithOptions();
        const now = yield* DateTime.now;
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-settled-stop-no-process"),
            text: "Run the build in the background.",
            attachments: [],
          }),
        );
        yield* Queue.offer(harness.sdkMessages, wakeTaskStarted);
        yield* Queue.offer(harness.sdkMessages, turnOneResult);
        yield* awaitUntil(() => harness.terminalEvents().length === 1, "first turn terminal");
        const settledThread = providerThreadRosterEvents(harness.events).at(-1)?.providerThread;
        assert.equal(settledThread?.pendingBackgroundTasks?.[0]?.taskId, WAKE_TASK_ID);

        yield* Queue.shutdown(harness.sdkMessages);
        let quietYields = 0;
        yield* awaitUntil(() => quietYields++ >= 50, "query exit");

        yield* harness.runtime.interruptTurn({
          providerThread: settledThread ?? harness.providerThread,
          providerTurnId: harness.terminalEvents()[0]!.providerTurnId,
          requestRuntimeRestart: true,
        });
        yield* awaitUntil(
          () =>
            (providerThreadRosterEvents(harness.events).at(-1)?.providerThread
              .pendingBackgroundTasks?.length ?? 0) === 0,
          "roster clear after Stop",
        );
        assert.isFalse(yield* harness.hasPendingBackgroundWork);
        assert.lengthOf(harness.continuationRequests, 0);
      }).pipe(Effect.provide(adapterServices)),
    ),
  );
  // regression: de34391427 feat(orchestrator): introduce new orchestrator (#2829)

  // regression: de34391427 feat(orchestrator): introduce new orchestrator (#2829)

  it.effect(
    "clears buffered wake and continuation state when same-native-thread replacement open fails",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const idAllocator = yield* IdAllocator.IdAllocatorV2;
          const attachmentsDir = yield* fileSystem.makeTempDirectoryScoped({
            prefix: "t3-claude-v2-replace-open-fail-wake-",
          });
          let openCount = 0;
          const processQueues: Array<Queue.Queue<SDKMessage>> = [];
          const events: Array<ProviderAdapterEvent> = [];
          const continuationRequests: Array<ProviderContinuationRequest> = [];
          const adapter = yield* ClaudeAdapter.makeClaudeAdapter({
            random: yield* SecureRandom.SecureRandom,
            instanceId: ClaudeAdapter.CLAUDE_DEFAULT_INSTANCE_ID,
            settings: DEFAULT_CLAUDE_SETTINGS,
            environment: {},
            attachmentsDir,
            fileSystem,
            path: yield* Path.Path,
            idAllocator,
            continuationRequests: {
              offer: (request) =>
                Effect.sync(() => {
                  continuationRequests.push(request);
                }),
            },
            queryRunner: {
              allocateSessionId: Effect.succeed(WAKE_NATIVE_SESSION),
              open: () => {
                openCount += 1;
                if (openCount === 2) {
                  return Effect.fail(
                    new ClaudeAdapter.ClaudeAgentSdkQueryRunnerError({
                      method: "open",
                      cause: "forced replacement open failure",
                    }),
                  );
                }
                return Effect.gen(function* () {
                  const sdkMessages = yield* Queue.unbounded<SDKMessage>();
                  processQueues.push(sdkMessages);
                  return {
                    renameSession: () => Effect.void,
                    stopTask: () => Effect.die("Unexpected workflow task stop in this fixture."),
                    backgroundTasks: () => Effect.succeed(false),
                    hasListeningServer: Effect.succeed(false),
                    mcpServerStatus: Effect.succeed([]),
                    readMcpResource: () => Effect.die("unexpected MCP resource read"),
                    mcpAuthenticate: () => Effect.die("unexpected MCP sign-in"),
                    mcpSubmitOAuthCallbackUrl: () => Effect.die("unexpected MCP sign-in"),
                    reconnectMcpServer: () => Effect.die("unexpected MCP reconnect"),
                    callMcpTool: () => Effect.die("unexpected MCP tool call"),
                    listPermissionRules: Effect.die("unexpected permission rules read"),
                    setPermissionMode: () =>
                      Effect.die("Permission-mode mutation is outside this fixture."),
                    messages: Stream.fromQueue(sdkMessages),
                    offer: () => Effect.void,
                    setModel: () => Effect.void,
                    applyFlagSettings: () => Effect.void,
                    interrupt: Effect.void,
                    close: Queue.shutdown(sdkMessages),
                  };
                });
              },
              forkSession: () => Effect.die("unused forkSession"),
              subagentLaunchToolUseId: () => Effect.succeed(null),
              subagentModel: () => Effect.succeed(null),
              assertComplete: Effect.void,
            },
          });
          const threadId = ThreadId.make("thread-claude-replace-open-fail-wake");
          const runtime = yield* adapter.openSession({
            threadId,
            providerSessionId: ProviderSessionId.make(
              "provider-session-claude-replace-open-fail-wake",
            ),
            modelSelection: CLAUDE_TEST_MODEL_SELECTION,
            runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
          });
          const providerThread = yield* runtime.ensureThread({
            threadId,
            modelSelection: CLAUDE_TEST_MODEL_SELECTION,
            runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
          });
          yield* runtime.events.pipe(
            Stream.runForEach((event) =>
              Effect.sync(() => {
                events.push(event);
              }),
            ),
            Effect.forkScoped,
          );
          if (runtime.hasPendingBackgroundWork === undefined) {
            return yield* Effect.die(
              "Claude adapter runtime must expose hasPendingBackgroundWork.",
            );
          }
          const hasPendingBackgroundWork = runtime.hasPendingBackgroundWork;
          const now = yield* DateTime.now;

          yield* runtime.startTurn(
            makeClaudeTestTurnInput({
              threadId,
              providerThread,
              now,
              attemptId: RunAttemptId.make("attempt-claude-replace-open-fail-wake-a"),
              text: "Run the build in the background.",
              attachments: [],
            }),
          );
          yield* Queue.offer(processQueues[0]!, wakeTaskStarted);
          yield* Queue.offer(processQueues[0]!, turnOneResult);
          yield* awaitUntil(
            () => events.filter((event) => event.type === "turn.terminal").length === 1,
            "first turn terminal",
          );
          yield* Queue.offer(processQueues[0]!, wakeNotification);
          yield* Queue.offer(processQueues[0]!, wakeAssistant);
          yield* awaitUntil(() => continuationRequests.length === 1, "first continuation request");
          assert.isTrue(yield* hasPendingBackgroundWork);

          const alternateModel = {
            ...CLAUDE_TEST_MODEL_SELECTION,
            model: "claude-haiku-4-5-20251001",
          } satisfies ModelSelection;
          const failedStart = yield* runtime
            .startTurn(
              makeClaudeTestTurnInput({
                threadId,
                providerThread: { ...providerThread, status: "active" },
                now,
                attemptId: RunAttemptId.make("attempt-claude-replace-open-fail-wake-b"),
                text: "Replace process but fail open.",
                attachments: [],
                providerTurnOrdinal: 2,
                modelSelection: alternateModel,
              }),
            )
            .pipe(Effect.exit);
          assert.isTrue(Exit.isFailure(failedStart));
          assert.isFalse(yield* hasPendingBackgroundWork);

          yield* runtime.startTurn(
            makeClaudeTestTurnInput({
              threadId,
              providerThread: { ...providerThread, status: "active" },
              now,
              attemptId: RunAttemptId.make("attempt-claude-replace-open-fail-wake-c"),
              text: "Retry after the failed replacement.",
              attachments: [],
              providerTurnOrdinal: 2,
              modelSelection: alternateModel,
            }),
          );
          const retryProcess = processQueues[1]!;
          const retryTaskId = "task-wake-build-after-retry";
          yield* Queue.offer(
            retryProcess,
            claudeSdkFrame({
              type: "system",
              subtype: "task_started",
              task_id: retryTaskId,
              tool_use_id: "toolu-wake-build-after-retry",
              description: "npm run build after retry",
              is_backgrounded: true,
              task_type: "local_bash",
              uuid: "00000000-0000-4000-8000-000000000901",
              session_id: WAKE_NATIVE_SESSION,
            }),
          );
          yield* Queue.offer(
            retryProcess,
            makeResultFrame({
              uuid: "00000000-0000-4000-8000-000000000902",
              result: "Kicked off the retry build in the background.",
            }),
          );
          yield* awaitUntil(
            () => events.filter((event) => event.type === "turn.terminal").length === 2,
            "retry turn terminal",
          );
          yield* Queue.offer(
            retryProcess,
            claudeSdkFrame({
              type: "system",
              subtype: "task_notification",
              task_id: retryTaskId,
              tool_use_id: "toolu-wake-build-after-retry",
              status: "completed",
              output_file: "/tmp/task-wake-build-after-retry.log",
              summary: "Retry build completed successfully",
              uuid: "00000000-0000-4000-8000-000000000903",
              session_id: WAKE_NATIVE_SESSION,
            }),
          );
          yield* Queue.offer(
            retryProcess,
            makeAssistantTextFrame({
              uuid: "00000000-0000-4000-8000-000000000904",
              text: "The retry build has finished.",
            }),
          );
          yield* awaitUntil(
            () => continuationRequests.length === 2,
            "continuation request after retry",
          );
          assert.equal(continuationRequests[1]?.detail, "Retry build completed successfully");
        }).pipe(Effect.provide(adapterServices)),
      ),
  );
  // regression: de34391427 feat(orchestrator): introduce new orchestrator (#2829)

  it.effect("does not invent process reset state on a first-ever failed open", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const attachmentsDir = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-claude-v2-first-open-fail-",
        });
        const events: Array<ProviderAdapterEvent> = [];
        const adapter = yield* ClaudeAdapter.makeClaudeAdapter({
          random: yield* SecureRandom.SecureRandom,
          instanceId: ClaudeAdapter.CLAUDE_DEFAULT_INSTANCE_ID,
          settings: DEFAULT_CLAUDE_SETTINGS,
          environment: {},
          attachmentsDir,
          fileSystem,
          path: yield* Path.Path,
          idAllocator,
          continuationRequests: {
            offer: () => Effect.void,
          },
          queryRunner: {
            allocateSessionId: Effect.succeed(WAKE_NATIVE_SESSION),
            open: () =>
              Effect.fail(
                new ClaudeAdapter.ClaudeAgentSdkQueryRunnerError({
                  method: "open",
                  cause: "forced first open failure",
                }),
              ),
            forkSession: () => Effect.die("unused forkSession"),
            subagentLaunchToolUseId: () => Effect.succeed(null),
            subagentModel: () => Effect.succeed(null),
            assertComplete: Effect.void,
          },
        });
        const threadId = ThreadId.make("thread-claude-first-open-fail");
        const runtime = yield* adapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make("provider-session-claude-first-open-fail"),
          modelSelection: CLAUDE_TEST_MODEL_SELECTION,
          runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
        });
        const providerThread = yield* runtime.ensureThread({
          threadId,
          modelSelection: CLAUDE_TEST_MODEL_SELECTION,
          runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
        });
        yield* runtime.events.pipe(
          Stream.runForEach((event) =>
            Effect.sync(() => {
              events.push(event);
            }),
          ),
          Effect.forkScoped,
        );
        const now = yield* DateTime.now;
        const failedStart = yield* runtime
          .startTurn(
            makeClaudeTestTurnInput({
              threadId,
              providerThread,
              now,
              attemptId: RunAttemptId.make("attempt-claude-first-open-fail"),
              text: "First open fails.",
              attachments: [],
            }),
          )
          .pipe(Effect.exit);
        assert.isTrue(Exit.isFailure(failedStart));
        // No live process ever existed: do not emit a fabricated empty roster.
        assert.lengthOf(providerThreadRosterEvents(events), 0);
      }).pipe(Effect.provide(adapterServices)),
    ),
  );
});

describe("Restored ClaudeAdapter.Mcp.test.ts", () => {
  describe("ClaudeAdapter native protocol logging", () => {
    // regression: 2a48f8bac2 refactor(orchestration): publish the qualified V2 alignment tree

    it("injects thread-scoped MCP configuration without logging the credential", () => {
      const threadId = ThreadId.make("thread-claude-mcp");
      const mcpSession: McpProviderSessionConfig = {
        environmentId: EnvironmentId.make("environment-claude-mcp"),
        threadId,
        providerSessionId: "mcp-session-claude",
        providerInstanceId: ProviderInstanceId.make("claudeAgent"),
        endpoint: "http://127.0.0.1:43123/mcp",
        authorizationHeader: "Bearer secret-claude-token",
        capabilities: new Set(["preview"] as const),
        connectors: [],
      };
      const overrides = ClaudeAdapter.claudeMcpQueryOverrides({
        mcpSession,
        readOnlySandbox: false,
        allowedTools: ["Read"],
      });
      assert.deepEqual(overrides, {
        scientAwareness: buildScientAwareness(new Set(["preview"]), CLAUDE_SCIENT_TOOL_PROJECTION),
        allowedTools: ["Read", "mcp__scient__*"],
        mcpServers: {
          scient: {
            type: "http",
            url: "http://127.0.0.1:43123/mcp",
            headers: {
              Authorization: "Bearer secret-claude-token",
            },
            timeout: ClaudeAdapter.CLAUDE_T3_MCP_TOOL_TIMEOUT_MS,
          },
        },
      });

      const options = ClaudeAdapter.makeClaudeQueryOptions({
        modelSelection: {
          instanceId: ProviderInstanceId.make("claudeAgent"),
          model: "claude-sonnet-4-6",
        },
        nativeThreadId: "native-thread-claude-mcp",
        resume: false,
        cwd: "/workspace",
        ...overrides,
        environment: {},
      });
      assert.equal(options.env?.T3_CODE_MCP_AUTHORIZATION, undefined);
      assert.isObject(options.systemPrompt);
      const systemPrompt = options.systemPrompt as {
        readonly type: string;
        readonly preset: string;
        readonly append?: string;
      };
      assert.equal(systemPrompt.type, "preset");
      assert.equal(systemPrompt.preset, "claude_code");
      assert.include(systemPrompt.append ?? "", "Use `delegate_task`");
      assert.include(systemPrompt.append ?? "", "mcp__scient__preview_status");
      assert.notInclude(systemPrompt.append ?? "", "scient_pdf_build");
      const logged = ClaudeAdapter.loggedClaudeQueryOptions(options);
      assert.equal(logged.hasMcpServers, true);
      assert.notInclude(JSON.stringify(logged), "secret-claude-token");
    });
  });
});

// regression: success-shaped provider failures must not become assistant answers.
const successShapedClaudeFailureReasons: ReadonlyArray<
  NonNullable<Parameters<typeof makeResultFrame>[0]["terminalReason"]> | "overloaded_status"
> = [
  "malformed_tool_use_exhausted",
  "budget_exhausted",
  "structured_output_retry_exhausted",
  "tool_deferred_unavailable",
  "turn_setup_failed",
  "rapid_refill_breaker",
  "image_error",
  "model_error",
];
it.effect.each(
  successShapedClaudeFailureReasons.map((terminalReason) => ({
    caseTitle: `fails a success-shaped Claude result with ${terminalReason}`,
    terminalReason,
  })),
)("$caseTitle", ({ terminalReason }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const harness = yield* makeWakeHarness;
      const now = yield* DateTime.now;
      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now,
          attemptId: RunAttemptId.make("attempt-structured-terminal-failure"),
          text: "Complete the task.",
          attachments: [],
        }),
      );
      yield* Queue.offer(
        harness.sdkMessages,
        makeResultFrame({
          uuid: "00000000-0000-4000-8000-000000000205",
          result: "Provider failure details.",
          isError: false,
          ...(terminalReason === "overloaded_status"
            ? { apiErrorStatus: 529 }
            : { terminalReason }),
        }),
      );
      const terminal = yield* Queue.take(harness.terminalReceipts);
      assert.equal(terminal.status, "failed");
      if (terminal.status !== "failed") return;
      assert.isNotEmpty(terminal.failure.message);
      // Without rate-limit evidence, a blocking limit is not a usage limit.
      assert.equal(terminal.failure.class, "provider_error");
      assert.isFalse(
        harness.events.some(
          (event) =>
            event.type === "message.updated" && event.message.text === "Provider failure details.",
        ),
      );
      assert.equal(
        terminal.failure.code,
        terminalReason === "overloaded_status" ? "api_error_529" : terminalReason,
      );
    }).pipe(Effect.provide(adapterServices)),
  ),
);

describe("ClaudeAdapter custom API endpoint failures", () => {
  it.effect.each([
    { result: "API Error: Connection refused.", expected: "transport_error" },
    { result: "API Error: Connection refused (ECONNREFUSED)", expected: "transport_error" },
    {
      result: "API Error: Unable to connect to API (ConnectionRefused)",
      expected: "transport_error",
    },
    { result: "API Error: ECONNREFUSED", expected: "transport_error" },
    { result: "API Error: connect ECONNREFUSED [::1]:8080", expected: "transport_error" },
    { result: "API Error: ECONNREFUSED by upstream (502)", expected: "assistant_server_error" },
    {
      result: "API Error: connect ECONNREFUSED 192.0.2.1:443 from upstream model server",
      expected: "assistant_server_error",
    },
    { result: "API Error: connect ECONNREFUSED 127.0.0.1:1234", expected: "transport_error" },
    {
      result: "API Error: Unable to connect to API (ECONNREFUSED)",
      noAssistant: true,
      expected: "transport_error",
    },
    {
      result:
        "API Error: Connection refused — a firewall or proxy may be blocking it (ECONNREFUSED)",
      expected: "transport_error",
    },
    {
      result: "API Error: Connection refused by upstream model server",
      expected: "assistant_server_error",
    },
    { result: "API Error: Connection refused (502)", expected: "assistant_server_error" },
    {
      result: "API Error: Connection refused",
      auth: true,
      expected: "assistant_authentication_failed",
    },
    { result: "API Error: Connection refused", status: 502, expected: "api_error_502" },
    { result: "API Error: 502 upstream connection refused", expected: "assistant_server_error" },
    { result: "API Error: Connection error.", expected: "assistant_server_error" },
    { result: "Connection refused is a network error.", expected: "completed" },
  ])(
    "distinguishes terminal Claude refusals after a retry: $result",
    ({ result, status, expected, noAssistant, auth }) =>
      Effect.gen(function* () {
        const harness = yield* makeWakeHarnessWithOptions({
          environment: {
            CLAUDE_CONFIG_DIR: "/synthetic/no-claude-config",
            ANTHROPIC_BASE_URL: "https://user:secret@gateway.example.test/tenant/private?key=abc",
          },
        }).pipe(Effect.provideService(HostProcess.Platform, "win32"));
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("claude-refusal"),
            text: "Continue.",
            attachments: [],
          }),
        );
        yield* Queue.offer(
          harness.sdkMessages,
          claudeSdkFrame({
            type: "system",
            subtype: "api_retry",
            attempt: 1,
            max_retries: 3,
            retry_delay_ms: 500,
            error_status: null,
            error: "unknown",
            uuid: "00000000-0000-4000-8000-000000000790",
            session_id: WAKE_NATIVE_SESSION,
          }),
        );
        const recovered = expected === "completed";
        if (!recovered && !noAssistant) {
          yield* Queue.offer(
            harness.sdkMessages,
            makeAssistantErrorFrame({
              uuid: "00000000-0000-4000-8000-000000000791",
              error: auth ? "authentication_failed" : "server_error",
            }),
          );
        }
        yield* Queue.offer(
          harness.sdkMessages,
          makeResultFrame({
            uuid: "00000000-0000-4000-8000-000000000792",
            result,
            isError: !recovered,
            terminalReason: recovered ? "completed" : "api_error",
            ...(status === undefined ? {} : { apiErrorStatus: status }),
          }),
        );
        const terminal = yield* Queue.take(harness.terminalReceipts);
        assert.equal(terminal.status, recovered ? "completed" : "failed");
        if (terminal.status !== "failed") return;
        const refused = expected === "transport_error";
        assert.equal(
          terminal.failure.code,
          refused ? (noAssistant ? "api_error" : "assistant_server_error") : expected,
        );
        assert.equal(terminal.failure.retryable, null);
        assert.deepEqual(terminal.failure.customEndpoint, {
          origin: "https://gateway.example.test",
          source: "environment",
        });
        if (refused) {
          assert.equal(terminal.failure.class, "transport_error");
          assert.equal(
            terminal.failure.message,
            "Connection refused. Check the API address, proxy and firewall on the Windows PC running Claude Code.",
          );
        } else {
          assert.equal(terminal.failure.class, "provider_error");
          if (auth) assert.equal(terminal.failure.authFailure, "invalid");
          else assert.include(terminal.failure.message, result);
        }
      }).pipe(Effect.provide(adapterServices)),
  );

  it.effect.each([
    {
      name: "a custom endpoint",
      baseUrl: "https://user:secret@gateway.example.test/v1?key=abc",
      expected: { origin: "https://gateway.example.test", source: "environment" as const },
    },
    { name: "Anthropic's own API", baseUrl: "https://api.anthropic.com", expected: undefined },
    {
      name: "a turn that failed before any request",
      baseUrl: "https://gateway.example.test/v1",
      expected: undefined,
      setupFailure: true,
    },
  ])("records where a failed request went: $name", ({ baseUrl, expected, setupFailure }) =>
    Effect.gen(function* () {
      // Windows without ProgramData or ProgramFiles has no managed settings to read, so the
      // host's own policy cannot change the result.
      const harness = yield* makeWakeHarnessWithOptions({
        environment: {
          CLAUDE_CONFIG_DIR: "/synthetic/no-claude-config",
          ANTHROPIC_BASE_URL: baseUrl,
        },
      }).pipe(Effect.provideService(HostProcess.Platform, "win32"));
      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now: yield* DateTime.now,
          attemptId: RunAttemptId.make("custom-endpoint-failure"),
          text: "Continue.",
          attachments: [],
        }),
      );
      yield* Queue.offer(
        harness.sdkMessages,
        setupFailure === true
          ? makeResultFrame({
              uuid: "00000000-0000-4000-8000-000000000799",
              result: "",
              terminalReason: "turn_setup_failed",
              isError: true,
            })
          : makeResultFrame({
              uuid: "00000000-0000-4000-8000-000000000799",
              result: "API Error: 404 model not found",
              terminalReason: "api_error",
              apiErrorStatus: 404,
              isError: true,
            }),
      );
      const terminal = yield* Queue.take(harness.terminalReceipts);
      assert.equal(terminal.status, "failed");
      if (terminal.status !== "failed") return;
      // The provider's own text stays as it was; the app names the endpoint beside it.
      if (setupFailure !== true) {
        assert.equal(terminal.failure.message, "Claude Code: API Error: 404 model not found");
      }
      assert.deepEqual(terminal.failure.customEndpoint, expected);
    }).pipe(Effect.provide(adapterServices)),
  );

  it.effect("takes managed settings over the environment", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const programData = yield* fileSystem.makeTempDirectoryScoped({ prefix: "scient-managed-" });
      yield* fileSystem.makeDirectory(`${programData}/ClaudeCode`, { recursive: true });
      yield* fileSystem.writeFileString(
        `${programData}/ClaudeCode/managed-settings.json`,
        JSON.stringify({ env: { ANTHROPIC_BASE_URL: "https://managed.example.test" } }),
      );
      const harness = yield* makeWakeHarnessWithOptions({
        environment: {
          CLAUDE_CONFIG_DIR: "/synthetic/no-claude-config",
          ANTHROPIC_BASE_URL: "https://environment.example.test",
          ProgramData: programData,
        },
      }).pipe(Effect.provideService(HostProcess.Platform, "win32"));
      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now: yield* DateTime.now,
          attemptId: RunAttemptId.make("managed-endpoint-failure"),
          text: "Continue.",
          attachments: [],
        }),
      );
      yield* Queue.offer(
        harness.sdkMessages,
        makeResultFrame({
          uuid: "00000000-0000-4000-8000-000000000798",
          result: "API Error: 404 model not found",
          terminalReason: "api_error",
          apiErrorStatus: 404,
          isError: true,
        }),
      );
      const terminal = yield* Queue.take(harness.terminalReceipts);
      assert.equal(terminal.status, "failed");
      if (terminal.status !== "failed") return;
      assert.deepEqual(terminal.failure.customEndpoint, {
        origin: "https://managed.example.test",
        source: "claude-settings",
      });
    }).pipe(Effect.scoped, Effect.provide(adapterServices)),
  );
});

describe("ClaudeAdapter background wake turns (Replacement close)", () => {
  it.effect(
    "retires captured wake reports when same-thread replacement is cancelled during close",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const closeStarted = yield* Deferred.make<void>();
          const closeGate = yield* Deferred.make<void>();
          const streamExited = yield* Deferred.make<Fiber.Fiber<unknown, unknown>>();
          const scope = yield* Scope.Scope;
          const h = yield* makeWakeHarnessWithOptions({
            freshQueueOnReopen: true,
            onStreamExit: Effect.withFiber((fiber) =>
              Deferred.succeed(streamExited, fiber).pipe(Effect.asVoid),
            ),
            close: (messages) =>
              Queue.shutdown(messages).pipe(
                Effect.andThen(Deferred.succeed(closeStarted, undefined)),
                Effect.andThen(Deferred.await(closeGate)),
              ),
          });
          yield* Scope.addFinalizer(scope, Deferred.succeed(closeGate, undefined));
          const now = yield* DateTime.now;
          const input = makeClaudeTestTurnInput({
            threadId: h.threadId,
            providerThread: h.providerThread,
            now,
            attemptId: RunAttemptId.make("replacement-close-initial"),
            text: "Start background work.",
            attachments: [],
          });
          yield* h.runtime.startTurn(input);
          yield* h.offerAndWait(wakeTaskStarted);
          yield* h.offerAndWait(turnOneResult);
          yield* Queue.take(h.terminalReceipts);
          yield* h.offerAndWait(wakeNotification);
          yield* h.offerAndWait(wakeResult);
          yield* awaitUntil(() => h.continuationRequests.length === 1, "captured wake request");
          assert.isTrue(yield* h.hasPendingBackgroundWork);
          const replacementInput = {
            ...input,
            attemptId: RunAttemptId.make("replacement-close-cancelled"),
            providerTurnOrdinal: 2,
            modelSelection: { ...CLAUDE_TEST_MODEL_SELECTION, model: "claude-haiku-4-5-20251001" },
            text: "Replace the settled query.",
          };
          const replacement = yield* h.runtime.startTurn(replacementInput).pipe(Effect.forkScoped);
          yield* Deferred.await(closeStarted);
          const queryWorker = yield* Deferred.await(streamExited);
          yield* Fiber.interrupt(replacement);
          yield* Fiber.await(queryWorker);
          assert.isFalse(yield* h.hasPendingBackgroundWork);
          assert.lengthOf(h.processQueues, 1);
          assert.lengthOf(h.terminalEvents(), 1);
          yield* h.runtime.startTurn({
            ...replacementInput,
            attemptId: RunAttemptId.make("replacement-close-recovery"),
          });
          assert.lengthOf(h.processQueues, 2);
          assert.lengthOf(h.continuationRequests, 1);
        }).pipe(Effect.provide(adapterServices)),
      ),
  );
});
