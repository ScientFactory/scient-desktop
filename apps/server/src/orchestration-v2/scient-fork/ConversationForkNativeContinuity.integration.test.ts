import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  ThreadId,
  RunId,
  RuntimeRequestId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId, ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as CodexReplay from "effect-codex-app-server/replay";
import {
  CodexOrchestratorReplayHarness,
  layer as makeCodexProviderAdapterRegistryReplayLayer,
} from "../Adapters/CodexAdapter.testkit.ts";
import { CODEX_THREAD_CONFIG } from "../Adapters/CodexAdapter.ts";
import { EventSinkV2 } from "../EventSink.ts";
import { historicalMessage } from "../ScientHistoricalContext.ts";
import {
  handoffCoverage,
  historyResponseItems,
  selectHistory,
} from "@t3tools/provider-core/server/handoffBudget";
import { OrchestratorV2 } from "../Orchestrator.ts";
import { ProjectionStoreV2 } from "../ProjectionStore.ts";
import { conversationSnapshotProjection } from "../../scient/conversationExport/conversationSnapshotProjection.ts";
import { layerWithRegistry as makeOrchestratorV2ReplayLayerWithRegistry } from "../../../testkit/ProviderReplayHarness.ts";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import {
  materializeReplayTranscriptWorkspace,
  readProviderReplayTranscript,
} from "@t3tools/provider-testing/replayTranscript";
import {
  THREAD_FORK_NATIVE_SOURCE_PROMPT,
  THREAD_FORK_NATIVE_TARGET_PROMPT,
} from "../../../testkit/fixtures/shared.ts";
import { CheckpointStore } from "../../checkpointing/CheckpointStore.ts";
import { withTurnStartLease } from "../../workspace/workspaceLease.ts";
import { layerFromMigratedPath as makeSqlitePersistenceLive } from "../../testUtils/migratedDatabaseFile.ts";
import { forkConversation } from "../../../testkit/ConversationForkCommand.ts";
import {
  liveCodexThreadSetup,
  materializeCodexThreadSetup,
} from "../../../testkit/CodexReplayThreadSetup.ts";

// SCIENT-FORK: native thread names follow their app threads' titles (upstream 767f194fd9).
const forkThreadNames = (nativeThreadId: string) =>
  nativeThreadId === "native-source-thread" ? "Source" : "Source (2)";

const encodeFrame = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeFrame = Schema.decodeSync(Schema.fromJsonString(Schema.Unknown));

const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" };
const projectId = ProjectId.make("scient-native-fork-project");
const sourceId = ThreadId.make("scient-native-fork-source");
const targetId = ThreadId.make("scient-native-fork-target");
const waitCompleted = Effect.fn("NativeFork.waitCompleted")(function* (
  threadId: ThreadId,
  expectedStatus: "completed" | "failed" | "interrupted" = "completed",
  expectedRunId?: RunId,
  requireReadyCheckpoint = false,
) {
  const orchestrator = yield* OrchestratorV2;
  const cursor = yield* orchestrator.getThreadEventSequence(threadId);
  const pull = yield* Stream.toPull(
    orchestrator.streamStoredEventsFrom({ threadId, afterSequence: cursor }),
  );
  const initial = yield* orchestrator.getThreadProjection(threadId);
  const complete = yield* Stream.concat(
    Stream.succeed(initial),
    Stream.fromPull(Effect.succeed(pull)).pipe(
      Stream.mapEffect(() => orchestrator.getThreadProjection(threadId)),
    ),
  ).pipe(
    Stream.filter((projection) => {
      const run =
        expectedRunId === undefined
          ? projection.runs.at(-1)
          : projection.runs.find((run) => run.id === expectedRunId);
      if (!run || !["completed", "failed", "interrupted", "cancelled"].includes(run.status))
        return false;
      // A run completes before its turn-end checkpoint capture commits.
      if (run.status === "completed" && run.checkpointId === null) return false;
      if (!requireReadyCheckpoint) return true;
      const checkpoint = projection.checkpoints.find(
        (checkpoint) => checkpoint.id === run.checkpointId,
      );
      return (
        checkpoint?.status === "ready" &&
        checkpoint.runId === run.id &&
        projection.checkpoints.some(
          (baseline) =>
            baseline.scopeId === checkpoint.scopeId &&
            baseline.runId === null &&
            baseline.status === "ready",
        )
      );
    }),
    Stream.runHead,
    Effect.timeout("15 seconds"),
  );
  assert.ok(Option.isSome(complete));
  assert.equal(
    (expectedRunId === undefined
      ? complete.value.runs.at(-1)
      : complete.value.runs.find((run) => run.id === expectedRunId)
    )?.status,
    expectedStatus,
    encodeFrame(complete.value.turnItems.filter((item) => item.type === "error")),
  );
  return complete.value;
});

const createSource = Effect.fn("NativeFork.createSource")(function* (
  cwd: string,
  expectedStatus: "completed" | "failed" | "interrupted" = "completed",
) {
  const orchestrator = yield* OrchestratorV2;
  const sink = yield* EventSinkV2;
  const now = yield* DateTime.now;
  yield* sink.commitProjectCommand({
    commandId: CommandId.make("native-fork-project"),
    projectId,
    commandType: "project.create",
    acceptedAt: now,
    event: {
      eventId: EventId.make("native-fork-project-created"),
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
        title: "Native fork",
        workspaceRoot: cwd,
        scripts: [],
        defaultModelSelection: modelSelection,
        createdAt: DateTime.formatIso(now),
        updatedAt: DateTime.formatIso(now),
      },
    },
  });
  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make("native-fork-source-create"),
    threadId: sourceId,
    projectId,
    title: "Source",
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
  yield* orchestrator.dispatch({
    type: "message.dispatch",
    commandId: CommandId.make("native-fork-source-dispatch"),
    threadId: sourceId,
    messageId: MessageId.make("native-fork-source-message"),
    text: THREAD_FORK_NATIVE_SOURCE_PROMPT,
    attachments: [],
    modelSelection,
    dispatchMode: { type: "start_immediately" },
    createdBy: "user",
    creationSource: "web",
  });
  return yield* waitCompleted(sourceId, expectedStatus);
});

it.live("retained native continuity preserves the frozen prefix: native-failure", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const name = "scient-native-fork-continuity-native-failure";
      const cwd = yield* checkpointWorkspace(name);
      const recorded = yield* readProviderReplayTranscript(
        new URL("./fixtures/thread_fork_native/codex_transcript.ndjson", import.meta.url),
      );
      const transcript = yield* CodexOrchestratorReplayHarness.decodeTranscript(
        materializeReplayTranscriptWorkspace(recorded, cwd),
      );
      const entries = [...transcript.entries];
      // SCIENT-FORK: the imported recording predates upstream's thread setup requests.
      const driverTranscript = {
        ...transcript,
        entries: liveCodexThreadSetup(transcript, entries, forkThreadNames),
      };
      const driver = yield* CodexReplay.makeReplayDriver(driverTranscript);
      const layer = makeOrchestratorV2ReplayLayerWithRegistry(
        { name, runtimePolicyOverride: { cwd } },
        makeCodexProviderAdapterRegistryReplayLayer({
          transcript: driverTranscript,
          driver,
          instanceIds: [modelSelection.instanceId],
        }),
        { configureMcp: false },
      );
      yield* Effect.gen(function* () {
        const orchestrator = yield* OrchestratorV2;
        const sink = yield* EventSinkV2;
        const now = yield* DateTime.now;
        const source = yield* createSource(cwd);
        assert.equal(source.runs[0]?.status, "completed");
        {
          const sourceRun = source.runs[0];
          const providerTurn = source.providerTurns[0];
          if (sourceRun === undefined || providerTurn === undefined)
            return assert.fail("Expected actual completed native source owner");
          yield* sink.write({
            events: [
              {
                id: EventId.make("native-fork-question-submitted"),
                type: "turn-item.updated",
                threadId: sourceId,
                runId: sourceRun.id,
                providerInstanceId: sourceRun.providerInstanceId,
                occurredAt: now,
                payload: {
                  id: TurnItemId.make("native-fork-submitted-question"),
                  threadId: sourceId,
                  runId: sourceRun.id,
                  nodeId: sourceRun.rootNodeId,
                  providerThreadId: providerTurn.providerThreadId,
                  providerTurnId: providerTurn.id,
                  nativeItemRef: {
                    driver: ProviderDriverKind.make("codex"),
                    nativeId: "source-question",
                    strength: "strong",
                  },
                  parentItemId: null,
                  ordinal: 100,
                  status: "completed",
                  title: "Dataset",
                  startedAt: now,
                  completedAt: now,
                  updatedAt: now,
                  type: "user_input_request",
                  requestId: RuntimeRequestId.make("source-submitted-question"),
                  questions: [
                    { id: "dataset", header: "Dataset", question: "Which dataset?", options: [] },
                  ],
                  questionAnswer: {
                    requestId: "source-submitted-question",
                    answers: { dataset: "Measured dataset" },
                    questionTextById: { dataset: "Which dataset?" },
                    attachmentsByQuestionId: {},
                  },
                },
              },
            ],
          });
        }
        const answer = source.turnItems.find(
          (item) => item.type === "assistant_message" && item.status === "completed",
        );
        assert.ok(answer?.type === "assistant_message");
        assert.equal(answer.runId, source.runs[0]?.id);
        assert.isFalse(answer.streaming);
        assert.equal(answer.text, "source fork seed ok");
        const persistedSource = yield* (yield* ProjectionStoreV2).getThreadProjection(sourceId);
        assert.equal(persistedSource.runs[0]?.status, "completed");
        assert.ok(
          persistedSource.turnItems.some(
            (item) =>
              item.id === answer.id &&
              item.status === "completed" &&
              item.type === "assistant_message" &&
              !item.streaming &&
              item.runId === answer.runId,
          ),
          "The selected completed answer must survive SQL settlement of its own run",
        );
        const forkCommand = {
          type: "thread.fork" as const,
          commandId: CommandId.make("scient-native-fork"),
          originThreadId: sourceId,
          newThreadId: targetId,
          sourceAssistantMessageId: answer.messageId,
          workspaceMode: "local" as const,
        };
        const receipt = yield* forkConversation(forkCommand);
        const frozen = yield* orchestrator.getThreadProjection(targetId);
        assert.lengthOf(
          frozen.contextTransfers,
          1,
          "The accepted retained fork must durably own its native continuity proof",
        );
        assert.equal(frozen.contextTransfers[0]?.status, "pending");
        assert.equal(
          frozen.contextTransfers[0]?.frozenSource?.providerTurnId,
          source.providerTurns[0]?.id,
          encodeFrame({
            reason: frozen.contextTransfers[0]?.portableReason,
            runs: source.runs,
            attempts: source.attempts,
            turns: source.providerTurns,
          }),
        );
        assert.lengthOf(frozen.providerThreads, 0, "A fork receipt grants no provider execution");
        {
          const forkIndex = entries.findIndex(
            (entry) => entry.type === "expect_outbound" && entry.label === "thread/fork",
          );
          assert.ok(forkIndex > 0);
          const sourceStart = entries.find(
            (entry) => entry.type === "emit_inbound" && entry.label === "thread/start/source",
          );
          assert.ok(sourceStart?.type === "emit_inbound");
          // The fork's frozen history: inherited items by reference, then its boundary.
          const owned = frozen.visibleTurnItems
            .map((row) => row.item)
            .filter((item) => item.runId === null && historicalMessage(item) !== null);
          const messages = owned.flatMap((item) => {
            const message = historicalMessage(item);
            return message === null ? [] : [message];
          });
          assert.deepEqual(
            messages.map((message) => [message.role, message.text]),
            [
              ["user", THREAD_FORK_NATIVE_SOURCE_PROMPT],
              ["assistant", "source fork seed ok"],
              [
                "user",
                historicalMessage(owned.find((item) => item.type === "user_input_request")!)?.text,
              ],
            ],
          );
          const selected = selectHistory({
            messages,
            budget: 16000,
            coverage: `Context handoff (full_thread_summary):\n${handoffCoverage({ threadId: targetId, coveredRunOrdinals: { from: 1, to: 1 }, items: owned.filter((item) => historicalMessage(item) !== null) })}`,
          });
          const freshResult: unknown = decodeFrame(
            encodeFrame(sourceStart.frame)
              .replace('"id":2', '"id":6')
              .replaceAll("native-source-thread", "native-portable-thread"),
          );
          const suffix = entries.slice(forkIndex + 2).map((entry) => {
            if (entry.type !== "expect_outbound" && entry.type !== "emit_inbound") return entry;
            const frame: unknown = decodeFrame(
              encodeFrame(entry.frame).replaceAll("native-fork-thread", "native-portable-thread"),
            );
            // The fallback's thread/start and inject_items take two request ids.
            return typeof frame === "object" &&
              frame !== null &&
              "id" in frame &&
              typeof frame.id === "number"
              ? { ...entry, frame: { ...frame, id: frame.id + 2 } }
              : { ...entry, frame };
          });
          entries.splice(
            forkIndex + 1,
            entries.length - forkIndex - 1,
            {
              type: "emit_inbound",
              label: "thread/fork/failure",
              frame: { id: 5, error: { code: -32000, message: "fork exploded" } },
            },
            {
              type: "expect_outbound",
              label: "thread/start/fallback",
              frame: {
                id: 6,
                method: "thread/start",
                params: { config: CODEX_THREAD_CONFIG },
              },
            },
            { type: "emit_inbound", label: "thread/start/fallback", frame: freshResult },
            {
              type: "expect_outbound",
              label: "thread/inject_items/fallback",
              frame: {
                id: 7,
                method: "thread/inject_items",
                params: {
                  threadId: "native-portable-thread",
                  items: historyResponseItems(selected.messages, selected.context),
                },
              },
            },
            {
              type: "emit_inbound",
              label: "thread/inject_items/fallback",
              frame: { id: 7, result: {} },
            },
            ...suffix,
          );
        }
        {
          const forkIndex = entries.findIndex(
            (entry) => entry.type === "expect_outbound" && entry.label === "thread/fork",
          );
          const shifted = entries.slice(forkIndex).map((entry) => {
            if (entry.type !== "expect_outbound" && entry.type !== "emit_inbound") return entry;
            const frame = entry.frame;
            return typeof frame === "object" &&
              frame !== null &&
              "id" in frame &&
              typeof frame.id === "number"
              ? { ...entry, frame: { ...frame, id: frame.id + 1 } }
              : entry;
          });
          entries.splice(
            forkIndex,
            entries.length - forkIndex,
            {
              type: "expect_outbound",
              label: "thread/unsubscribe/deleted-source",
              frame: {
                id: 5,
                method: "thread/unsubscribe",
                params: { threadId: "later-source-native-thread" },
              },
            },
            {
              type: "emit_inbound",
              label: "thread/unsubscribe/deleted-source",
              frame: { id: 5, result: {} },
            },
            ...shifted,
          );
          const original = source.providerThreads[0]!;
          yield* sink.write({
            events: [
              {
                id: EventId.make("source-native-identity-mutated"),
                type: "provider-thread.updated",
                threadId: sourceId,
                occurredAt: now,
                payload: {
                  ...original,
                  nativeThreadRef: {
                    driver: original.driver,
                    nativeId: "later-source-native-thread",
                    strength: "strong",
                  },
                },
              },
            ],
          });
          yield* orchestrator.dispatch({
            type: "thread.delete",
            commandId: CommandId.make("native-fork-source-delete"),
            threadId: sourceId,
          });
          assert.ok((yield* orchestrator.getThreadProjection(sourceId)).thread.deletedAt !== null);
        }
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("native-fork-target-dispatch"),
          threadId: targetId,
          messageId: MessageId.make("native-fork-target-message"),
          text: THREAD_FORK_NATIVE_TARGET_PROMPT,
          attachments: [],
          modelSelection: modelSelection,
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        });
        const target = yield* waitCompleted(targetId).pipe(
          Effect.onExit(() =>
            Ref.get(driver.state).pipe(Effect.tap((state) => Effect.logInfo(encodeFrame(state)))),
          ),
        );
        assert.equal(
          target.providerThreads[0]?.nativeThreadRef?.nativeId,
          "native-portable-thread",
        );
        assert.equal(target.providerThreads[0]?.providerInstanceId, modelSelection.instanceId);
        assert.equal(target.providerThreads[0]?.forkedFrom?.providerThreadId, undefined);
        assert.equal(target.contextTransfers[0]?.status, "consumed");
        assert.equal(target.contextTransfers[0]?.resolution?.strategy, "portable_context");
        assert.lengthOf(
          target.contextHandoffs,
          1,
          "The frozen prefix must be delivered exactly once",
        );
        {
          assert.include(
            target.contextTransfers[0]?.portableReason ?? "",
            "The native fork failed:",
          );
          assert.equal(target.contextHandoffs[0]?.delivery?.status, "injected");
          const retained = yield* ProjectionStoreV2.use((store) =>
            store.resolveContextHistory({
              handoffs: [target.contextHandoffs[0]!],
              coverage: "Native fallback retention witness",
              budget: 64_000,
              alreadyDeliveredItemIds: new Set(),
            }),
          );
          assert.deepEqual(
            retained.messages.map((message) => message.text),
            [
              THREAD_FORK_NATIVE_SOURCE_PROMPT,
              "source fork seed ok",
              ...frozen.visibleTurnItems.flatMap(({ item }) =>
                item.type === "user_input_request" ? [historicalMessage(item)?.text] : [],
              ),
            ],
          );
          {
            assert.include(retained.messages.at(-1)?.text ?? "", "Which dataset?");
            assert.include(retained.messages.at(-1)?.text ?? "", "Measured dataset");
          }
        }
        assert.include(target.messages.at(-1)?.text ?? "", "fork native ok");
        const repeated = yield* forkConversation(forkCommand);
        assert.equal(repeated.sequence, receipt.sequence);
        assert.lengthOf((yield* orchestrator.getThreadProjection(targetId)).contextTransfers, 1);
      }).pipe(Effect.scoped, Effect.provide(layer));
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

it.live(
  "reopens file-backed SQL and consumes the receipt's exact native boundary after source deletion",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const name = "scient-native-fork-restart";
        const cwd = yield* checkpointWorkspace(name);
        const fs = yield* FileSystem.FileSystem;
        const stateDir = yield* fs.makeTempDirectoryScoped({
          prefix: "scient-native-fork-restart-",
        });
        const databaseLayer = makeSqlitePersistenceLive(`${stateDir}/statev2.sqlite`).pipe(
          Layer.provide(NodeServices.layer),
        );
        const recorded = yield* readProviderReplayTranscript(
          new URL("./fixtures/thread_fork_native/codex_transcript.ndjson", import.meta.url),
        );
        const decoded = yield* CodexOrchestratorReplayHarness.decodeTranscript(
          materializeReplayTranscriptWorkspace(recorded, cwd),
        );
        const boundary = decoded.entries.findIndex(
          (entry) => entry.type === "expect_outbound" && entry.label === "thread/fork",
        );
        assert.isAbove(boundary, 0);
        const before = {
          ...decoded,
          entries: [
            ...decoded.entries.slice(0, boundary),
            {
              type: "expect_outbound" as const,
              label: "thread/unsubscribe/source",
              frame: {
                id: 5,
                method: "thread/unsubscribe",
                params: { threadId: "native-source-thread" },
              },
            },
            {
              type: "emit_inbound" as const,
              label: "thread/unsubscribe/source",
              frame: { id: 5, result: {} },
            },
          ],
        };
        const beforeLayer = makeOrchestratorV2ReplayLayerWithRegistry(
          { name, runtimePolicyOverride: { cwd } },
          CodexOrchestratorReplayHarness.makeProviderAdapterRegistryLayer(
            // SCIENT-FORK: the imported recording predates upstream's thread setup requests.
            materializeCodexThreadSetup(before, forkThreadNames),
          ),
          { databaseLayer, configureMcp: false },
        );
        const accepted = yield* Effect.scoped(
          Effect.gen(function* () {
            const orchestrator = yield* OrchestratorV2;
            const source = yield* createSource(cwd);
            const answer = source.turnItems.find(
              (item) => item.type === "assistant_message" && item.status === "completed",
            );
            assert.ok(answer?.type === "assistant_message");
            const command = {
              type: "thread.fork" as const,
              commandId: CommandId.make("native-fork-restart-receipt"),
              originThreadId: sourceId,
              newThreadId: targetId,
              sourceAssistantMessageId: answer.messageId,
              workspaceMode: "local" as const,
            };
            const receipt = yield* forkConversation(command);
            yield* orchestrator.dispatch({
              type: "thread.delete",
              commandId: CommandId.make("native-fork-restart-delete"),
              threadId: sourceId,
            });
            return { command, receipt };
          }),
        ).pipe(Effect.provide(beforeLayer));

        const after = {
          ...decoded,
          entries: [
            ...decoded.entries.slice(0, 3),
            ...decoded.entries.slice(boundary).map((entry) => {
              if (entry.type !== "expect_outbound" && entry.type !== "emit_inbound") return entry;
              const frame = entry.frame;
              return typeof frame === "object" &&
                frame !== null &&
                "id" in frame &&
                typeof frame.id === "number"
                ? { ...entry, frame: { ...frame, id: frame.id - 3 } }
                : entry;
            }),
          ],
        };
        const afterLayer = makeOrchestratorV2ReplayLayerWithRegistry(
          { name, runtimePolicyOverride: { cwd } },
          CodexOrchestratorReplayHarness.makeProviderAdapterRegistryLayer(
            materializeCodexThreadSetup(after, forkThreadNames),
          ),
          { databaseLayer, configureMcp: false, recoverOnStartup: true },
        );
        yield* Effect.scoped(
          Effect.gen(function* () {
            const orchestrator = yield* OrchestratorV2;
            const frozen = yield* orchestrator.getThreadProjection(targetId);
            assert.equal(
              frozen.contextTransfers[0]?.frozenSource?.sourceProviderTurns.at(-1)?.nativeTurnRef
                ?.nativeId,
              "native-source-turn",
            );
            assert.equal(
              (yield* forkConversation(accepted.command)).sequence,
              accepted.receipt.sequence,
            );
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              commandId: CommandId.make("native-fork-restart-target"),
              threadId: targetId,
              messageId: MessageId.make("native-fork-restart-message"),
              text: THREAD_FORK_NATIVE_TARGET_PROMPT,
              attachments: [],
              modelSelection,
              dispatchMode: { type: "start_immediately" },
              createdBy: "user",
              creationSource: "web",
            });
            const target = yield* waitCompleted(targetId);
            assert.equal(
              target.providerThreads[0]?.nativeThreadRef?.nativeId,
              "native-fork-thread",
            );
            assert.equal(target.contextTransfers[0]?.resolution?.strategy, "native_fork");
            assert.lengthOf(target.contextHandoffs, 0);
            assert.lengthOf(target.providerThreads, 1);
          }),
        ).pipe(Effect.provide(afterLayer));
      }).pipe(Effect.provide(NodeServices.layer)),
    ),
);

it.live(
  "native baseline rollback preserves a Scient fork's inherited transcript, work log and lineage",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const name = "scient-fork-baseline-rollback-false";
        const cwd = yield* checkpointWorkspace(name);
        const recorded = yield* readProviderReplayTranscript(
          new URL("./fixtures/thread_fork_native/codex_transcript.ndjson", import.meta.url),
        );
        const transcript = yield* CodexOrchestratorReplayHarness.decodeTranscript(
          materializeReplayTranscriptWorkspace(recorded, cwd),
        );
        const entries = [...transcript.entries];
        const sourceTerminalIndex = entries.findIndex(
          (entry) => entry.type === "emit_inbound" && entry.label === "turn/completed/source",
        );
        assert.isAbove(sourceTerminalIndex, 0);
        entries.splice(sourceTerminalIndex, 0, {
          type: "emit_inbound",
          label: "item/completed/source-work-log",
          frame: {
            method: "item/completed",
            params: {
              threadId: "native-source-thread",
              turnId: "native-source-turn",
              item: {
                type: "commandExecution",
                id: "native-source-work-log",
                pluginId: null,
                scriptPath: null,
                command: "echo inherited evidence",
                cwd,
                processId: null,
                source: "agent",
                status: "completed",
                commandActions: [],
                aggregatedOutput: "inherited evidence",
                exitCode: 0,
                durationMs: 1,
              },
            },
          },
        });
        const nativeFork = entries.find(
          (entry) => entry.type === "emit_inbound" && entry.label === "thread/fork",
        );
        assert.ok(nativeFork?.type === "emit_inbound");
        const revertedFrame = decodeFrame(
          encodeFrame(nativeFork.frame).replace('"id":5', '"id":10'),
        );
        const exitIndex = entries.findIndex((entry) => entry.type === "runtime_exit");
        assert.isAbove(exitIndex, 0);
        entries.splice(
          exitIndex,
          0,
          {
            type: "expect_outbound",
            label: "thread/read/fork-rollback",
            frame: {
              id: 8,
              method: "thread/read",
              params: { threadId: "native-fork-thread", includeTurns: false },
            },
          },
          {
            type: "emit_inbound",
            label: "thread/read/fork-rollback",
            frame: {
              id: 8,
              result: {
                thread: {
                  id: "native-fork-thread",
                  historyMode: "paginated",
                  status: { type: "idle" },
                },
              },
            },
          },
          {
            type: "expect_outbound",
            label: "thread/turns/list/fork-rollback",
            frame: {
              id: 9,
              method: "thread/turns/list",
              params: {
                threadId: "native-fork-thread",
                cursor: null,
                limit: 100,
                sortDirection: "desc",
                itemsView: "summary",
              },
            },
          },
          {
            type: "emit_inbound",
            label: "thread/turns/list/fork-rollback",
            frame: {
              id: 9,
              result: {
                data: [{ id: "native-fork-turn", items: [], status: "completed", error: null }],
                nextCursor: null,
              },
            },
          },
          {
            type: "expect_outbound",
            label: "thread/revert/fork-baseline",
            frame: {
              id: 10,
              method: "thread/revert",
              params: { threadId: "native-fork-thread", beforeTurnId: "native-fork-turn" },
            },
          },
          { type: "emit_inbound", label: "thread/revert/fork-baseline", frame: revertedFrame },
        );
        let checkoutReleased = false;
        // SCIENT-FORK: the imported recording predates upstream's thread setup requests.
        const driverTranscript = {
          ...transcript,
          entries: liveCodexThreadSetup(transcript, entries, forkThreadNames),
        };
        const driver = yield* CodexReplay.makeReplayDriver(driverTranscript, {
          beforeEmitInbound: (entry) =>
            // Make the copy wait for another turn to acquire the same checkout.
            entry.label === "thread/fork"
              ? withTurnStartLease(
                  cwd,
                  Effect.sync(() => {
                    checkoutReleased = true;
                  }),
                ).pipe(Effect.timeoutOption("9 seconds"), Effect.asVoid)
              : Effect.void,
        });
        const layer = makeOrchestratorV2ReplayLayerWithRegistry(
          { name, runtimePolicyOverride: { cwd } },
          makeCodexProviderAdapterRegistryReplayLayer({ transcript: driverTranscript, driver }),
          { configureMcp: false },
        );
        yield* Effect.gen(function* () {
          const orchestrator = yield* OrchestratorV2;
          const store = yield* ProjectionStoreV2;
          const source = yield* createSource(cwd);
          assert.ok(source.visibleTurnItems.some((row) => row.item.type === "command_execution"));
          const sourceAnswer = source.messages.findLast((message) => message.role === "assistant");
          assert.ok(sourceAnswer);
          yield* forkConversation({
            type: "thread.fork",
            commandId: CommandId.make("scient-rollback-fork"),
            originThreadId: sourceId,
            newThreadId: targetId,
            sourceAssistantMessageId: sourceAnswer.id,
            workspaceMode: "local",
          });
          const frozen = yield* store.getThreadProjection(targetId);
          const inheritedActivity = (yield* store.getTimelinePage(targetId, {
            view: "activity",
            limit: 100,
          })).items;
          const baselineExport = conversationSnapshotProjection(frozen, cwd).messages;
          assert.lengthOf(frozen.runs, 0);
          assert.ok(inheritedActivity.some((row) => row.item.type === "command_execution"));
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("scient-rollback-local-send"),
            threadId: targetId,
            messageId: MessageId.make("scient-rollback-local-message"),
            text: THREAD_FORK_NATIVE_TARGET_PROMPT,
            attachments: [],
            modelSelection,
            dispatchMode: { type: "start_immediately" },
            createdBy: "user",
            creationSource: "web",
          });
          const executed = yield* waitCompleted(
            targetId,
            "completed",
            (yield* store.getThreadProjection(targetId)).runs[0]!.id,
            true,
          );
          const local = executed.runs[0];
          assert.ok(local);
          assert.isNotNull(local.rootNodeId);
          assert.isNotNull(local.activeAttemptId);
          assert.isNotNull(local.providerThreadId);
          assert.isNotNull(local.checkpointId);
          assert.lengthOf(
            executed.providerTurns.filter((turn) => turn.runAttemptId === local.activeAttemptId),
            1,
          );
          const localAttempt = executed.attempts.find(
            (attempt) => attempt.id === local.activeAttemptId,
          );
          const nativeTurn = executed.providerTurns.find(
            (turn) => turn.runAttemptId === localAttempt?.id,
          );
          assert.equal(localAttempt?.status, "completed");
          assert.equal(nativeTurn?.nativeTurnRef?.nativeId, "native-fork-turn");
          assert.include(
            conversationSnapshotProjection(executed, cwd).messages.map((message) => message.text),
            THREAD_FORK_NATIVE_TARGET_PROMPT,
          );
          const baseline = (yield* store.getThreadProjection(targetId)).checkpoints.find(
            (checkpoint) => checkpoint.runId === null && checkpoint.status === "ready",
          );
          assert.ok(baseline);
          const checkpoint = executed.checkpoints.find((entry) => entry.id === local.checkpointId);
          assert.ok(checkpoint);
          assert.equal(checkpoint.status, "ready");
          assert.equal(checkpoint.runId, local.id);
          assert.equal(checkpoint.scopeId, baseline.scopeId);
          const checkpointScope = executed.checkpointScopes.find(
            (scope) => scope.id === checkpoint.scopeId,
          );
          assert.ok(checkpointScope);
          assert.equal(checkpointScope.cwd, cwd);
          const checkpointStore = yield* CheckpointStore;
          for (const ref of [checkpoint.ref, baseline.ref]) {
            assert.isTrue(
              yield* checkpointStore.hasCheckpointRef({
                cwd: checkpointScope.cwd,
                checkpointRef: ref,
              }),
            );
          }
          const rollbackId = CommandId.make("scient-rollback-to-baseline");
          const cursor = yield* orchestrator.getThreadEventSequence(targetId);
          const pull = yield* Stream.toPull(
            orchestrator.streamStoredEventsFrom({ threadId: targetId, afterSequence: cursor }),
          );
          const receipt = yield* orchestrator.dispatch({
            type: "checkpoint.rollback",
            commandId: rollbackId,
            threadId: targetId,
            checkpointId: baseline.id,
            scopeId: baseline.scopeId,
            restoreFiles: false,
          });
          const observed = yield* Stream.concat(
            Stream.succeed(yield* store.getThreadProjection(targetId)),
            Stream.fromPull(Effect.succeed(pull)).pipe(
              Stream.mapEffect(() => store.getThreadProjection(targetId)),
            ),
          ).pipe(
            Stream.filter(
              (projection) =>
                projection.thread.rollbackCompletedRequestId === rollbackId ||
                projection.thread.rollbackFailure !== null,
            ),
            Stream.runHead,
            Effect.timeout("15 seconds"),
          );
          assert.ok(Option.isSome(observed));
          const reverted = observed.value;
          assert.isNull(reverted.thread.rollbackFailure);
          assert.equal(reverted.thread.rollbackCompletedRequestId, rollbackId);
          assert.equal(
            (yield* orchestrator.dispatch({
              type: "checkpoint.rollback",
              commandId: rollbackId,
              threadId: targetId,
              checkpointId: baseline.id,
              scopeId: baseline.scopeId,
              restoreFiles: false,
            })).sequence,
            receipt.sequence,
          );
          assert.equal(reverted.runs.find((run) => run.id === local.id)?.status, "rolled_back");
          assert.equal(
            reverted.nodes.find((node) => node.id === local.rootNodeId)?.status,
            "rolled_back",
          );
          assert.equal(
            reverted.providerTurns.find((turn) => turn.id === nativeTurn?.id)?.runAttemptId,
            local.activeAttemptId,
          );
          assert.equal(
            reverted.attempts.find((attempt) => attempt.id === local.activeAttemptId)?.status,
            "completed",
          );
          assert.equal(
            reverted.checkpoints.find((checkpoint) => checkpoint.id === local.checkpointId)?.status,
            "stale",
          );
          assert.equal(
            reverted.checkpoints.find((checkpoint) => checkpoint.id === baseline.id)?.status,
            "ready",
          );
          const owner = reverted.providerThreads.find(
            (thread) => thread.id === local.providerThreadId,
          );
          assert.equal(owner?.nativeThreadRef?.nativeId, "native-fork-thread");
          assert.isNull(owner?.lastRunOrdinal);
          assert.isNull(owner?.nativeConversationHeadRef);
          assert.deepEqual(conversationSnapshotProjection(reverted, cwd).messages, baselineExport);
          assert.deepEqual(reverted.visibleTurnItems, frozen.visibleTurnItems);
          assert.deepEqual(
            (yield* store.getTimelinePage(targetId, {
              view: "activity",
              limit: 100,
            })).items,
            inheritedActivity,
          );
          assert.deepEqual(reverted.thread.forkLineage, frozen.thread.forkLineage);
          assert.deepEqual(
            (yield* store.getShellSnapshot()).threads.find((thread) => thread.id === targetId)
              ?.forkLineage,
            frozen.thread.forkLineage,
          );
          assert.deepEqual(
            (yield* store.getThreadProjection(sourceId)).visibleTurnItems,
            source.visibleTurnItems,
          );
          assert.isTrue(checkoutReleased);
          const replayState = yield* Ref.get(driver.state);
          assert.isNull(replayState.failure);
          assert.equal(replayState.cursor, driverTranscript.entries.length);
        }).pipe(Effect.scoped, Effect.provide(layer));
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
);
