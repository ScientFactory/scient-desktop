import { assert, it } from "@effect/vitest";
import {
  CheckpointId,
  CommandId,
  EventId,
  MessageId,
  NodeId,
  type OrchestrationV2ProviderCapabilities,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import { ClaudeProviderCapabilities } from "./Adapters/ClaudeAdapter.ts";
import { readRunForkAncestorItems } from "./ContextHandoffService.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import {
  ProjectionStoreReadError,
  ProjectionStoreThreadNotFoundError,
  ProjectionStoreV2,
  type ProjectionRecords,
  type ProjectionStoreV2Shape,
} from "./ProjectionStore.ts";
import { historyCost } from "@t3tools/provider-core/server/handoffBudget";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { conversationForkOf } from "../../testkit/ConversationForkCommand.ts";

const forkCases = (["codex", "claudeAgent"] as const).map((driverName) => {
  const driver = ProviderDriverKind.make(driverName);
  const instanceId = ProviderInstanceId.make(driver);
  const modelSelection = { instanceId, model: "test-model" };
  const adapter: ProviderAdapter.ProviderAdapter["Service"] = {
    instanceId,
    driver,
    getCapabilities: () =>
      Effect.succeed(driver === "codex" ? CodexProviderCapabilities : ClaudeProviderCapabilities),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
    openSession: () => Effect.die("Execution is paused after dispatch for handoff inspection"),
  };
  const layer = ProviderReplayHarness.layerWithRegistry(
    { name: `fork-boundary-${driver}` },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    { runEffectWorker: false },
  );

  return { driver, instanceId, modelSelection, adapter, layer };
});

it.effect.each(
  forkCases.flatMap((forkCase) =>
    (["live", "deleted", "source"] as const).map((destinationState) => ({
      ...forkCase,
      destinationState,
    })),
  ),
)(
  "preserves $driver fork identities for a $destinationState destination",
  ({ destinationState, instanceId, modelSelection, layer }) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const now = yield* DateTime.now;
      const sourceThreadId = ThreadId.make("immutable-native-source");
      const occupiedThreadId =
        destinationState === "source" ? sourceThreadId : ThreadId.make("immutable-native-occupied");
      const freshThreadId = ThreadId.make("immutable-native-fresh");
      const sourceRunId = RunId.make("immutable-native-source-run");
      for (const threadId of new Set([sourceThreadId, occupiedThreadId])) {
        const runId =
          threadId === sourceThreadId ? sourceRunId : RunId.make("immutable-native-occupied-run");
        const messageId = MessageId.make(`history:${threadId}`);
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make(`create:${threadId}`),
          threadId,
          projectId: ProjectId.make("immutable-native-project"),
          title: `History ${threadId}`,
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          createdBy: "user",
          creationSource: "web",
        });
        yield* eventSink.write({
          events: [
            {
              id: EventId.make(`run:${threadId}`),
              type: "run.created",
              threadId,
              runId,
              occurredAt: now,
              payload: {
                id: runId,
                threadId,
                ordinal: 1,
                providerInstanceId: instanceId,
                modelSelection,
                providerThreadId: null,
                userMessageId: messageId,
                rootNodeId: null,
                activeAttemptId: null,
                status: "completed",
                queuePosition: null,
                requestedAt: now,
                startedAt: now,
                completedAt: now,
                checkpointId: null,
                contextHandoffId: null,
              },
            },
            {
              id: EventId.make(`item:${threadId}`),
              type: "turn-item.updated",
              threadId,
              runId,
              occurredAt: now,
              payload: {
                id: TurnItemId.make(`item:${threadId}`),
                threadId,
                runId,
                nodeId: null,
                providerThreadId: null,
                providerTurnId: null,
                nativeItemRef: null,
                parentItemId: null,
                ordinal: 1,
                status: "completed",
                title: null,
                startedAt: now,
                completedAt: now,
                updatedAt: now,
                type: "user_message",
                createdBy: "user",
                creationSource: "web",
                inputIntent: "turn_start",
                messageId,
                text: `Immutable history ${threadId}`,
                attachments: [],
              },
            },
          ],
        });
      }
      if (destinationState === "deleted")
        yield* orchestrator.dispatch({
          type: "thread.delete",
          commandId: CommandId.make("delete-occupied"),
          threadId: occupiedThreadId,
        });
      const sourceBefore = yield* orchestrator.getThreadProjection(sourceThreadId);
      const occupiedBefore = yield* orchestrator.getThreadProjection(occupiedThreadId);
      const rejected = yield* orchestrator
        .dispatch({
          type: "thread.fork",
          commandId: CommandId.make("reject-identity-reuse"),
          sourceThreadId,
          targetThreadId: occupiedThreadId,
          sourcePoint: { type: "run", runId: sourceRunId },
          createdBy: "user",
          creationSource: "web",
        })
        .pipe(Effect.flip);
      assert.equal(rejected._tag, "OrchestratorCommandRejectedError");
      assert.deepEqual(yield* orchestrator.getThreadProjection(sourceThreadId), sourceBefore);
      assert.deepEqual(yield* orchestrator.getThreadProjection(occupiedThreadId), occupiedBefore);
      const command = {
        type: "thread.fork" as const,
        commandId: CommandId.make("fresh-identity"),
        sourceThreadId,
        targetThreadId: freshThreadId,
        sourcePoint: { type: "run" as const, runId: sourceRunId },
        createdBy: "user" as const,
        creationSource: "web" as const,
      };
      const first = yield* orchestrator.dispatch(command);
      const fresh = yield* orchestrator.getThreadProjection(freshThreadId);
      const retried = yield* orchestrator.dispatch(command);
      assert.equal(retried.sequence, first.sequence);
      assert.deepEqual(yield* orchestrator.getThreadProjection(freshThreadId), fresh);
      assert.equal(fresh.thread.lineage.parentThreadId, sourceThreadId);
      assert.equal(fresh.thread.lineage.relationshipToParent, "fork");
      assert.isNull(fresh.thread.deletedAt);
      assert.lengthOf(fresh.contextTransfers, 1);
      assert.lengthOf(fresh.runs, 0);
      // The fork shows the source's items by reference, frozen.
      const inheritedRows = fresh.visibleTurnItems.filter((row) => row.visibility === "inherited");
      const copied = inheritedRows.map((row) => row.item);
      assert.deepEqual(
        inheritedRows.map((row) => [row.sourceThreadId, row.sourceItemId]),
        sourceBefore.visibleTurnItems.map((row) => [sourceThreadId, row.item.id]),
      );
      assert.deepEqual(
        copied.map((item) => item.type),
        sourceBefore.visibleTurnItems.map((row) => row.item.type),
      );
      assert.isTrue(
        copied.every(
          (item) => item.inheritedFrom?.threadId === sourceThreadId && item.runId === null,
        ),
      );
      const boundary = fresh.turnItems.filter((item) => item.inheritedFrom === undefined);
      assert.lengthOf(boundary, 1);
      assert.equal(boundary[0]?.type, "fork");
      if (boundary[0]?.type !== "fork") return assert.fail("Expected destination boundary");
      assert.equal(boundary[0].id, TurnItemId.make(`turn-item:fork:${freshThreadId}`));
      assert.equal(boundary[0].ordinal, copied.at(-1)!.ordinal + 1);
      assert.deepEqual(boundary[0].source, {
        type: "run",
        threadId: sourceThreadId,
        runId: sourceRunId,
      });
      assert.equal(boundary[0].targetThreadId, freshThreadId);
      assert.isNull(boundary[0].nodeId);
      assert.isNull(boundary[0].providerTurnId);
      assert.isNull(boundary[0].nativeItemRef);
      assert.isUndefined(boundary[0].providerThreadId);
      assert.isTrue(
        fresh.turnItems.every((item) => item.runId === null && item.threadId === freshThreadId),
      );
      assert.isNull(fresh.thread.forkedFrom);
      assert.equal((yield* conversationForkOf(fresh.thread.id))?.sourceThreadId, sourceThreadId);
      assert.lengthOf(fresh.providerSessions, 0);
      const sourceAfter = yield* orchestrator.getThreadProjection(sourceThreadId);
      // The new fork adds its legitimate outgoing relation to the source
      // read model; all original identity, history and execution state stay intact.
      assert.deepEqual(
        { ...sourceAfter, contextTransfers: sourceBefore.contextTransfers },
        sourceBefore,
      );
      if (destinationState === "live") {
        const opposite = yield* Effect.all(
          [
            orchestrator
              .dispatch({
                ...command,
                commandId: CommandId.make("opposite-fork-forward"),
                targetThreadId: occupiedThreadId,
              })
              .pipe(Effect.exit),
            orchestrator
              .dispatch({
                ...command,
                commandId: CommandId.make("opposite-fork-reverse"),
                sourceThreadId: occupiedThreadId,
                targetThreadId: sourceThreadId,
              })
              .pipe(Effect.exit),
          ],
          { concurrency: 2 },
        ).pipe(Effect.timeout("5 seconds"));
        assert.isTrue(opposite.every(Exit.isFailure));
        const racedTargetId = ThreadId.make("native-fork-delete-race-target");
        const racedCommand = {
          ...command,
          commandId: CommandId.make("native-fork-delete-race"),
          targetThreadId: racedTargetId,
        };
        const [forked, deleted] = yield* Effect.all(
          [
            orchestrator.dispatch(racedCommand).pipe(Effect.exit),
            orchestrator
              .dispatch({
                type: "thread.delete",
                commandId: CommandId.make("delete-fork-source-race"),
                threadId: sourceThreadId,
              })
              .pipe(Effect.exit),
          ],
          { concurrency: 2 },
        ).pipe(Effect.timeout("5 seconds"));
        assert.isTrue(Exit.isSuccess(deleted));
        if (Exit.isSuccess(forked)) {
          const owned = yield* orchestrator.getThreadProjection(racedTargetId);
          assert.isTrue(
            owned.turnItems.every((item) => item.threadId === racedTargetId && item.runId === null),
          );
          const racedRows = owned.visibleTurnItems.filter((row) => row.visibility === "inherited");
          const racedPrefix = racedRows.map((row) => row.item);
          assert.deepEqual(
            racedRows.map((row) => [row.sourceThreadId, row.sourceItemId]),
            sourceBefore.visibleTurnItems.map((row) => [sourceThreadId, row.item.id]),
          );
          assert.isTrue(
            racedPrefix.every(
              (item) => item.inheritedFrom?.threadId === sourceThreadId && item.runId === null,
            ),
          );
          assert.deepEqual(
            racedPrefix.map((item) => item.type),
            sourceBefore.visibleTurnItems.map((row) => row.item.type),
          );
          const racedBoundary = owned.turnItems.filter((item) => item.inheritedFrom === undefined);
          assert.lengthOf(racedBoundary, 1);
          if (racedBoundary[0]?.type !== "fork")
            return assert.fail("Expected raced destination boundary");
          assert.equal(racedBoundary[0].id, TurnItemId.make(`turn-item:fork:${racedTargetId}`));
          assert.equal(racedBoundary[0].ordinal, racedPrefix.at(-1)!.ordinal + 1);
          assert.deepEqual(racedBoundary[0].source, {
            type: "run",
            threadId: sourceThreadId,
            runId: sourceRunId,
          });
          assert.equal(racedBoundary[0].targetThreadId, racedTargetId);
          assert.isNull(racedBoundary[0].nodeId);
          assert.isNull(racedBoundary[0].providerTurnId);
          assert.isNull(racedBoundary[0].nativeItemRef);
          assert.isUndefined(racedBoundary[0].providerThreadId);
          assert.equal(
            (yield* orchestrator.dispatch(racedCommand)).sequence,
            forked.value.sequence,
          );
        } else {
          assert.isTrue(
            Exit.isFailure(
              yield* orchestrator.getThreadProjection(racedTargetId).pipe(Effect.exit),
            ),
          );
        }
      }
      assert.deepEqual(sourceAfter.contextTransfers, fresh.contextTransfers);
      assert.equal(sourceAfter.contextTransfers[0]?.type, "fork");
      assert.equal(sourceAfter.contextTransfers[0]?.sourceThreadId, sourceThreadId);
      assert.equal(sourceAfter.contextTransfers[0]?.targetThreadId, freshThreadId);
      if (occupiedThreadId !== sourceThreadId)
        assert.deepEqual(yield* orchestrator.getThreadProjection(occupiedThreadId), occupiedBefore);
    }).pipe(Effect.provide(layer)),
);

const writeParentRun = (input: {
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly ordinal: number;
  /** Preparing, failed, and interrupted runs asked for a new worktree. */
  readonly status:
    | "preparing"
    | "running"
    | "queued"
    | "completed"
    | "rolled_back"
    | "failed"
    | "interrupted"
    | "cancelled";
  readonly text: string;
  /** A checkpointed run on a native provider thread, which `latest_stable` forks start from. */
  readonly stable?: boolean;
  readonly inputIntent?: "turn_start" | "queued_turn";
  /** The run this one resumes after a usage limit, as upstream's automatic resume records it. */
  readonly usageLimitContinuationOfRunId?: RunId;
}) =>
  Effect.gen(function* () {
    const eventSink = yield* EventSink.EventSinkV2;
    const now = yield* DateTime.now;
    const { driver, instanceId, modelSelection } = forkCases[0]!;
    const messageId = MessageId.make(`${input.runId}:message`);
    const providerThreadId = input.stable
      ? ProviderThreadId.make(`${input.runId}:provider-thread`)
      : null;
    const setupUnfinished =
      input.status === "preparing" || input.status === "failed" || input.status === "interrupted";
    yield* eventSink.write({
      events: [
        ...(providerThreadId === null
          ? []
          : [
              {
                id: EventId.make(`${input.runId}:provider-thread`),
                type: "provider-thread.updated" as const,
                threadId: input.threadId,
                occurredAt: now,
                payload: {
                  id: providerThreadId,
                  driver,
                  providerInstanceId: instanceId,
                  providerSessionId: null,
                  appThreadId: input.threadId,
                  ownerNodeId: null,
                  nativeThreadRef: {
                    driver,
                    nativeId: `${input.runId}:native`,
                    strength: "strong" as const,
                  },
                  nativeConversationHeadRef: null,
                  status: "idle" as const,
                  firstRunOrdinal: input.ordinal,
                  lastRunOrdinal: input.ordinal,
                  handoffIds: [],
                  forkedFrom: null,
                  createdAt: now,
                  updatedAt: now,
                },
              },
            ]),
        {
          id: EventId.make(`${input.runId}:created`),
          type: "run.created",
          threadId: input.threadId,
          runId: input.runId,
          occurredAt: now,
          payload: {
            id: input.runId,
            threadId: input.threadId,
            ordinal: input.ordinal,
            providerInstanceId: instanceId,
            modelSelection,
            providerThreadId,
            userMessageId: messageId,
            rootNodeId: null,
            activeAttemptId: null,
            status: input.status,
            queuePosition: null,
            requestedAt: now,
            // A cancelled run here never started, so its queued input was never delivered.
            startedAt: setupUnfinished || input.status === "cancelled" ? null : now,
            completedAt:
              input.status === "preparing" ||
              input.status === "running" ||
              input.status === "queued"
                ? null
                : now,
            checkpointId: input.stable ? CheckpointId.make(`${input.runId}:checkpoint`) : null,
            contextHandoffId: null,
            ...(setupUnfinished
              ? { workspacePreparation: { type: "worktree" as const, baseRef: "main" } }
              : {}),
            ...(input.usageLimitContinuationOfRunId === undefined
              ? {}
              : { usageLimitContinuationOfRunId: input.usageLimitContinuationOfRunId }),
          },
        },
        {
          id: EventId.make(`${input.runId}:item`),
          type: "turn-item.updated",
          threadId: input.threadId,
          runId: input.runId,
          occurredAt: now,
          payload: {
            id: TurnItemId.make(`${input.runId}:item`),
            threadId: input.threadId,
            runId: input.runId,
            nodeId: null,
            providerThreadId,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: input.ordinal * 100,
            status: "completed",
            title: null,
            startedAt: now,
            completedAt: now,
            updatedAt: now,
            type: "user_message",
            createdBy: "user",
            creationSource: "web",
            inputIntent: input.inputIntent ?? "turn_start",
            messageId,
            text: input.text,
            attachments: [],
          },
        },
      ],
    });
  });

/** Marks `threadId` as imported from V1 and gives it one runless imported user message. */
const createParent = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`${threadId}:create`),
      threadId,
      projectId: ProjectId.make("side-chat-project"),
      title: "Side chat parent",
      modelSelection: forkCases[0]!.modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
  });

const forkSideChat = (commandId: string, sourceThreadId: ThreadId, targetThreadId: ThreadId) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    return yield* orchestrator.dispatch({
      type: "thread.fork",
      commandId: CommandId.make(commandId),
      sourceThreadId,
      targetThreadId,
      sourcePoint: { type: "latest_stable" },
      sideChat: true,
      createdBy: "user",
      creationSource: "web",
    });
  });

const askSideChat = (
  threadId: ThreadId,
  commandId: string,
  modelSelection?: (typeof forkCases)[number]["modelSelection"],
) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(commandId),
      threadId,
      messageId: MessageId.make(commandId),
      text: "What is the main thread doing?",
      attachments: [],
      ...(modelSelection === undefined ? {} : { modelSelection }),
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
  });

const forkFrozenParent = (grandparentId: ThreadId, parentId: ThreadId) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const grandparentRunId = RunId.make(`${grandparentId}:run`);
    yield* createParent(grandparentId);
    yield* writeParentRun({
      threadId: grandparentId,
      runId: grandparentRunId,
      ordinal: 1,
      status: "completed",
      text: "GRANDPARENT_MARKER",
      stable: true,
    });
    yield* orchestrator.dispatch({
      type: "thread.fork",
      commandId: CommandId.make(`${parentId}:fork`),
      sourceThreadId: grandparentId,
      targetThreadId: parentId,
      sourcePoint: { type: "run", runId: grandparentRunId },
      createdBy: "user",
      creationSource: "web",
    });
  });

it.effect("a merge-back keeps the side chat's instruction ahead of its usage-limit resume", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const parentId = ThreadId.make("merge-back-resume-parent");
    const parentRunId = RunId.make("merge-back-resume-parent-run");
    const sideChatId = ThreadId.make("merge-back-resume-side-chat");
    const limitedRunId = RunId.make("merge-back-resume-limited");
    const resumedRunId = RunId.make("merge-back-resume-resumed");
    yield* createParent(parentId);
    yield* writeParentRun({
      threadId: parentId,
      runId: parentRunId,
      ordinal: 1,
      status: "completed",
      text: "Parent work",
    });
    yield* orchestrator.dispatch({
      type: "thread.fork",
      commandId: CommandId.make("merge-back-resume-fork"),
      sourceThreadId: parentId,
      targetThreadId: sideChatId,
      sourcePoint: { type: "run", runId: parentRunId },
      sideChat: true,
      createdBy: "user",
      creationSource: "web",
    });
    yield* writeParentRun({
      threadId: sideChatId,
      runId: limitedRunId,
      ordinal: 1,
      status: "completed",
      text: "SIDE_INSTRUCTION_MARKER: rename the parser module",
      stable: true,
    });
    yield* writeParentRun({
      threadId: sideChatId,
      runId: resumedRunId,
      ordinal: 2,
      status: "completed",
      text: "Continue where you left off.",
      stable: true,
      usageLimitContinuationOfRunId: limitedRunId,
    });
    yield* orchestrator.dispatch({
      type: "thread.merge_back",
      commandId: CommandId.make("merge-back-resume-merge"),
      sourceThreadId: sideChatId,
      targetThreadId: parentId,
      sourcePoint: { type: "run", runId: resumedRunId },
      createdBy: "user",
      creationSource: "web",
    });
    // The parent's next turn prepares the merge-back's fork delta.
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("merge-back-resume-parent-send"),
      threadId: parentId,
      messageId: MessageId.make("merge-back-resume-parent-send"),
      text: "Carry on",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    const parent = yield* orchestrator.getThreadProjection(parentId);
    const handoff = parent.contextHandoffs.find(
      (candidate) => candidate.strategy === "fork_delta_summary",
    );
    assert.ok(handoff?.historySource);
    const store = yield* ProjectionStoreV2;
    const coverage = "Merged side chat";
    const resolve = (budget: number) =>
      store.resolveContextHistory({
        handoffs: [handoff],
        coverage,
        budget,
        alreadyDeliveredItemIds: new Set(),
      });
    const full = yield* resolve(1_000_000);
    const [instruction, resume] = full.messages;
    assert.include(instruction?.text, "SIDE_INSTRUCTION_MARKER");
    assert.equal(resume?.text, "Continue where you left off.");
    // Room for one user message after the history's reservations: it must be the instruction.
    const tight = yield* resolve(historyCost([instruction!], coverage) + 400);
    assert.deepEqual(
      tight.messages.map((message) => message.itemId),
      [instruction!.itemId],
    );
  }).pipe(Effect.provide(forkCases[0]!.layer)),
);

it.effect("a side chat of a busy Scient fork carries its frozen history by reference", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const parentId = ThreadId.make("side-chat-frozen-parent");
    const sideChatId = ThreadId.make("side-chat-frozen-child");
    const stableRunId = RunId.make("side-chat-frozen-parent-stable-run");
    yield* forkFrozenParent(ThreadId.make("side-chat-frozen-grandparent"), parentId);
    yield* writeParentRun({
      threadId: parentId,
      runId: RunId.make("side-chat-frozen-parent-rolled-back-run"),
      ordinal: 1,
      status: "rolled_back",
      text: "PARENT_ROLLED_BACK_MARKER",
    });
    yield* writeParentRun({
      threadId: parentId,
      runId: RunId.make("side-chat-frozen-parent-cancelled-run"),
      ordinal: 2,
      status: "cancelled",
      text: "PARENT_CANCELLED_QUEUED_MARKER",
      inputIntent: "queued_turn",
    });
    yield* writeParentRun({
      threadId: parentId,
      runId: stableRunId,
      ordinal: 3,
      status: "completed",
      text: "PARENT_STABLE_MARKER",
      stable: true,
    });
    yield* writeParentRun({
      threadId: parentId,
      runId: RunId.make("side-chat-frozen-parent-later-run"),
      ordinal: 4,
      status: "running",
      text: "PARENT_LATER_MARKER",
    });

    yield* forkSideChat("side-chat-frozen-fork", parentId, sideChatId);
    const created = yield* orchestrator.getThreadProjection(sideChatId);
    assert.isTrue(created.thread.lineage.sideChat);
    assert.deepEqual(created.thread.forkedFrom, {
      type: "run",
      threadId: parentId,
      runId: stableRunId,
    });
    assert.equal(created.thread.historyOrigin, "native");
    assert.isNull(yield* conversationForkOf(created.thread.id));
    assert.lengthOf(created.visibleTurnItems, 0);

    // A later switch must use the same frozen membership as the initial portable fork.
    const store = yield* ProjectionStoreV2;
    const references = yield* readRunForkAncestorItems(
      {
        ...store,
        getThreadRecords: (id, fields, filter) =>
          fields.some((field) => field === "turnItems")
            ? Effect.die("Unexpected ancestor transcript read")
            : store.getThreadRecords(id, fields, filter),
        getForkHistoryItems: () => Effect.die("Unexpected frozen body read"),
      },
      created.thread,
      true,
    );
    assert.deepEqual(
      references.map((item) => [
        "threadId" in item ? item.threadId : null,
        item.id,
        "sourceOnly" in item ? item.forkPosition : "body",
      ]),
      [
        [parentId, "side-chat-frozen-grandparent:run:item", 0],
        [parentId, `${stableRunId}:item`, undefined],
      ],
    );

    yield* askSideChat(sideChatId, "side-chat-frozen-first-message");
    const started = yield* orchestrator.getThreadProjection(sideChatId);
    const resolution = started.contextTransfers[0]?.resolution;
    assert.equal(resolution?.strategy, "portable_context");
    assert.lengthOf(started.contextHandoffs, 2);
    const portable = started.contextHandoffs.find(
      (handoff) =>
        resolution?.strategy === "portable_context" && handoff.id === resolution.contextHandoffId,
    );
    const digest = started.contextHandoffs.find((handoff) => handoff !== portable);
    assert.ok(portable);
    assert.ok(digest);
    const retained = yield* (yield* ProjectionStoreV2).resolveContextHistory({
      handoffs: [portable],
      coverage: "Retained side chat history",
      budget: 1_000_000,
      alreadyDeliveredItemIds: new Set(),
    });
    const history = retained.messages.map((message) => message.text).join("\n");
    assert.include(history, "GRANDPARENT_MARKER");
    assert.include(history, "PARENT_STABLE_MARKER");
    assert.notInclude(history, "PARENT_ROLLED_BACK_MARKER");
    assert.notInclude(history, "PARENT_CANCELLED_QUEUED_MARKER");
    assert.notInclude(history, "PARENT_LATER_MARKER");
    assert.include(digest.summaryText, "You are in a side chat beside the main thread.");
    assert.include(digest.summaryText, "- User: PARENT_LATER_MARKER");
    assert.notInclude(digest.summaryText, "GRANDPARENT_MARKER");
  }).pipe(Effect.provide(forkCases[0]!.layer)),
);

it.effect("a side chat of an idle Scient fork forks its native thread", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const parentId = ThreadId.make("side-chat-native-frozen-parent");
    const sideChatId = ThreadId.make("side-chat-native-frozen-child");
    yield* forkFrozenParent(ThreadId.make("side-chat-native-frozen-grandparent"), parentId);
    yield* writeParentRun({
      threadId: parentId,
      runId: RunId.make("side-chat-native-frozen-parent-run"),
      ordinal: 1,
      status: "completed",
      text: "PARENT_STABLE_MARKER",
      stable: true,
    });

    yield* forkSideChat("side-chat-native-frozen-fork", parentId, sideChatId);
    yield* askSideChat(sideChatId, "side-chat-native-frozen-first-message");

    const started = yield* orchestrator.getThreadProjection(sideChatId);
    assert.isNotNull(started.providerThreads[0]?.forkedFrom);
    assert.lengthOf(started.contextHandoffs, 1);
    assert.isTrue(
      started.contextHandoffs[0]!.summaryText.startsWith(
        "You are in a side chat beside the main thread.",
      ),
    );
  }).pipe(Effect.provide(forkCases[0]!.layer)),
);

const runForkWithFailingNativeSource = (
  forkFailures: number,
  // Changes the source after the fork is admitted, before its first turn starts.
  scient?: {
    readonly afterAdmission: (source: {
      readonly threadId: ThreadId;
      readonly providerThreadId: ProviderThreadId;
      readonly instanceId: ProviderInstanceId;
      readonly driver: ProviderDriverKind;
    }) => Effect.Effect<void, EventSink.EventSinkV2Error, EventSink.EventSinkV2>;
    readonly wrapProjectionStore: (store: ProjectionStoreV2Shape) => ProjectionStoreV2Shape;
    readonly capabilities?: OrchestrationV2ProviderCapabilities;
  },
) => {
  const driver = ProviderDriverKind.make("claudeAgent");
  const instanceId = ProviderInstanceId.make("claudeAgent");
  const modelSelection = { instanceId, model: "test-model" };
  const started = Deferred.makeUnsafe<ProviderAdapter.ProviderAdapterTurnInput>();
  let forkCalls = 0;
  let forkOwner: ProviderThreadId | undefined;
  // The fallback asks for a fresh native session after a clone attempt.
  let forcedNewThreads = 0;
  const adapter: ProviderAdapter.ProviderAdapter["Service"] = {
    instanceId,
    driver,
    // A test may give the agent other fork support.
    getCapabilities: () => Effect.succeed(scient?.capabilities ?? ClaudeProviderCapabilities),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
    openSession: (input) =>
      Effect.gen(function* () {
        const now = yield* DateTime.now;
        return {
          instanceId,
          driver,
          providerSessionId: input.providerSessionId,
          providerSession: {
            id: input.providerSessionId,
            driver,
            providerInstanceId: instanceId,
            status: "ready",
            cwd: "/tmp/fork-missing-native-source",
            model: modelSelection.model,
            // A test may give the agent other fork support.
            capabilities: scient?.capabilities ?? ClaudeProviderCapabilities,
            createdAt: now,
            updatedAt: now,
            lastError: null,
          },
          events: Stream.never,
          ensureThread: ({ threadId, existingProviderThread, forceNewNativeThread }) =>
            Effect.sync(() => {
              if (forceNewNativeThread === true) forcedNewThreads += 1;
            }).pipe(
              Effect.as({
                ...existingProviderThread!,
                appThreadId: threadId,
                nativeThreadRef: { driver, nativeId: "native-fresh-fork", strength: "strong" },
                status: "idle",
                updatedAt: now,
              }),
            ),
          resumeThread: ({ providerThread }) => Effect.succeed(providerThread),
          startTurn: (turn) => Deferred.succeed(started, turn).pipe(Effect.asVoid),
          steerTurn: () => Effect.void,
          interruptTurn: () => Effect.void,
          respondToRuntimeRequest: () => Effect.void,
          readThreadSnapshot: () => Effect.die("unused"),
          rollbackThread: () => Effect.die("unused"),
          forkThread: ({ sourceProviderThread, targetThreadId, targetProviderThreadId }) => {
            forkOwner = targetProviderThreadId;
            return ++forkCalls <= forkFailures
              ? Effect.fail(
                  new ProviderAdapter.ProviderAdapterForkThreadError({
                    driver,
                    providerThreadId: sourceProviderThread.id,
                    cause:
                      "Session not found: native-deleted-source; authorization=BearerSyntheticSecret",
                  }),
                )
              : Effect.succeed({
                  ...sourceProviderThread,
                  id: targetProviderThreadId ?? sourceProviderThread.id,
                  appThreadId: targetThreadId,
                  nativeThreadRef: { driver, nativeId: "native-forked", strength: "strong" },
                  updatedAt: now,
                });
          },
        } satisfies ProviderAdapter.ProviderAdapterSessionRuntime;
      }),
  };
  return Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const eventSink = yield* EventSink.EventSinkV2;
    const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
    const now = yield* DateTime.now;
    const sourceThreadId = ThreadId.make("fork-missing-source");
    const targetThreadId = ThreadId.make("fork-missing-target");
    const providerThreadId = ProviderThreadId.make("fork-missing-native-thread");
    const sourceRunId = RunId.make("fork-missing-source-run");
    const userMessageId = MessageId.make("fork-missing-source-message");
    // Native boundary identities for the source run.
    const sourceRootNodeId = NodeId.make("fork-missing-source-root");
    const sourceAttemptId = RunAttemptId.make("fork-missing-source-attempt");
    const sourceProviderTurnId = ProviderTurnId.make("fork-missing-source-turn");

    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("fork-missing-create-source"),
      threadId: sourceThreadId,
      projectId: ProjectId.make("fork-missing-project"),
      title: "Fork missing source",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    yield* eventSink.write({
      events: [
        {
          id: EventId.make("fork-missing-provider-thread"),
          type: "provider-thread.updated",
          threadId: sourceThreadId,
          occurredAt: now,
          payload: {
            id: providerThreadId,
            driver,
            providerInstanceId: instanceId,
            providerSessionId: null,
            appThreadId: sourceThreadId,
            ownerNodeId: null,
            nativeThreadRef: { driver, nativeId: "native-deleted-source", strength: "strong" },
            nativeConversationHeadRef: null,
            status: "idle",
            firstRunOrdinal: 1,
            lastRunOrdinal: 1,
            handoffIds: [],
            forkedFrom: null,
            createdAt: now,
            updatedAt: now,
          },
        },
        {
          id: EventId.make("fork-missing-source-run"),
          type: "run.created",
          threadId: sourceThreadId,
          runId: sourceRunId,
          occurredAt: now,
          payload: {
            id: sourceRunId,
            threadId: sourceThreadId,
            ordinal: 1,
            providerInstanceId: instanceId,
            modelSelection,
            providerThreadId,
            userMessageId,
            // Scient forks natively only from a completed native turn
            // whose attempt and provider turn identify the exact boundary.
            rootNodeId: sourceRootNodeId,
            activeAttemptId: sourceAttemptId,
            status: "completed",
            queuePosition: null,
            requestedAt: now,
            startedAt: now,
            completedAt: now,
            checkpointId: null,
            contextHandoffId: null,
          },
        },
        // The source run's native attempt and provider turn.
        {
          id: EventId.make("fork-missing-source-attempt"),
          type: "run-attempt.created",
          threadId: sourceThreadId,
          runId: sourceRunId,
          nodeId: sourceRootNodeId,
          providerInstanceId: instanceId,
          occurredAt: now,
          payload: {
            id: sourceAttemptId,
            nativeThreadId: "native-deleted-source",
            runId: sourceRunId,
            attemptOrdinal: 1,
            rootNodeId: sourceRootNodeId,
            providerInstanceId: instanceId,
            providerThreadId,
            providerTurnId: sourceProviderTurnId,
            reason: "initial",
            status: "completed",
            startedAt: now,
            completedAt: now,
          },
        },
        {
          id: EventId.make("fork-missing-source-turn"),
          type: "provider-turn.updated",
          threadId: sourceThreadId,
          runId: sourceRunId,
          occurredAt: now,
          payload: {
            id: sourceProviderTurnId,
            providerThreadId,
            nodeId: sourceRootNodeId,
            runAttemptId: sourceAttemptId,
            nativeTurnRef: { driver, nativeId: "native-deleted-source-turn", strength: "strong" },
            ordinal: 1,
            status: "completed",
            startedAt: now,
            completedAt: now,
          },
        },
        {
          id: EventId.make("fork-missing-user-item"),
          type: "turn-item.updated",
          threadId: sourceThreadId,
          runId: sourceRunId,
          occurredAt: now,
          payload: {
            id: TurnItemId.make("fork-missing-user-item"),
            threadId: sourceThreadId,
            runId: sourceRunId,
            nodeId: null,
            providerThreadId,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 1,
            status: "completed",
            title: null,
            startedAt: now,
            completedAt: now,
            updatedAt: now,
            type: "user_message",
            createdBy: "user",
            creationSource: "web",
            inputIntent: "turn_start",
            messageId: userMessageId,
            text: "FORKED_SOURCE_MARKER",
            attachments: [],
          },
        },
      ],
    });
    yield* orchestrator.dispatch({
      type: "thread.fork",
      commandId: CommandId.make("fork-missing-fork"),
      sourceThreadId,
      targetThreadId,
      sourcePoint: { type: "run", runId: sourceRunId },
      createdBy: "user",
      creationSource: "web",
    });
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("fork-missing-continue"),
      threadId: targetThreadId,
      messageId: MessageId.make("fork-missing-continue"),
      text: "Continue the fork",
      attachments: [],
      modelSelection,
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    if (scient !== undefined) {
      yield* scient.afterAdmission({
        threadId: sourceThreadId,
        providerThreadId,
        instanceId,
        driver,
      });
    }
    // Run every start attempt so the last one runs with willRetry false.
    for (let attempt = 0; attempt < 5; attempt++) {
      yield* worker.drain();
      yield* TestClock.adjust("1 second");
    }

    const projection = yield* orchestrator.getThreadProjection(targetThreadId);
    assert.deepEqual(
      projection.turnItems.flatMap((item) => (item.type === "error" ? [item.title] : [])),
      [],
    );
    assert.equal(projection.runs[0]?.status, "running");
    const turn = yield* Deferred.await(started);
    if (forkCalls > 0) assert.equal(forkOwner, turn.providerThread.id);
    return { projection, turn, forkCalls, forcedNewThreads };
  }).pipe(
    Effect.provide(
      ProviderReplayHarness.layerWithRegistry(
        { name: "fork-missing-native-source" },
        ProviderAdapterRegistry.layerFromAdapters([adapter]),
        // A test may make the source unreadable.
        {
          runEffectWorker: false,
          ...(scient === undefined ? {} : { wrapProjectionStore: scient.wrapProjectionStore }),
        },
      ),
    ),
  );
};

it.effect(
  "a fork whose source moved on and then cannot be read starts from its frozen history",
  () =>
    Effect.gen(function* () {
      let unreadableThreadId: ThreadId | undefined;
      const { projection, forkCalls } = yield* runForkWithFailingNativeSource(0, {
        wrapProjectionStore: (store) => ({
          ...store,
          getThreadRecords: (threadId, fields, filter) =>
            threadId === unreadableThreadId
              ? Effect.fail(new ProjectionStoreReadError({ threadId }))
              : store.getThreadRecords(threadId, fields, filter),
        }),
        afterAdmission: ({ threadId, providerThreadId, instanceId, driver }) =>
          Effect.gen(function* () {
            const eventSink = yield* EventSink.EventSinkV2;
            const now = yield* DateTime.now;
            const runId = RunId.make("fork-unreadable-later-run");
            const attemptId = RunAttemptId.make("fork-unreadable-later-attempt");
            const providerTurnId = ProviderTurnId.make("fork-unreadable-later-turn");
            const rootNodeId = NodeId.make("fork-unreadable-later-root");
            yield* eventSink.write({
              events: [
                {
                  id: EventId.make("fork-unreadable-later-run"),
                  type: "run.created",
                  threadId,
                  runId,
                  occurredAt: now,
                  payload: {
                    id: runId,
                    threadId,
                    ordinal: 2,
                    providerInstanceId: instanceId,
                    modelSelection: { instanceId, model: "test-model" },
                    providerThreadId,
                    userMessageId: MessageId.make("fork-unreadable-later-message"),
                    rootNodeId,
                    activeAttemptId: attemptId,
                    status: "completed",
                    queuePosition: null,
                    requestedAt: now,
                    startedAt: now,
                    completedAt: now,
                    checkpointId: null,
                    contextHandoffId: null,
                  },
                },
                {
                  id: EventId.make("fork-unreadable-later-attempt"),
                  type: "run-attempt.created",
                  threadId,
                  runId,
                  nodeId: rootNodeId,
                  providerInstanceId: instanceId,
                  occurredAt: now,
                  payload: {
                    id: attemptId,
                    nativeThreadId: "native-deleted-source",
                    runId,
                    attemptOrdinal: 1,
                    rootNodeId,
                    providerInstanceId: instanceId,
                    providerThreadId,
                    providerTurnId,
                    reason: "initial",
                    status: "completed",
                    startedAt: now,
                    completedAt: now,
                  },
                },
                {
                  id: EventId.make("fork-unreadable-later-turn"),
                  type: "provider-turn.updated",
                  threadId,
                  runId,
                  occurredAt: now,
                  payload: {
                    id: providerTurnId,
                    providerThreadId,
                    nodeId: rootNodeId,
                    runAttemptId: attemptId,
                    nativeTurnRef: { driver, nativeId: "native-later-turn", strength: "strong" },
                    ordinal: 2,
                    status: "completed",
                    startedAt: now,
                    completedAt: now,
                  },
                },
              ],
            });
            // The clone must stop before this turn, but the source can no longer be read.
            unreadableThreadId = threadId;
          }),
      });
      assert.equal(forkCalls, 0);
      assert.equal(projection.contextTransfers[0]?.resolution?.strategy, "portable_context");
      assert.include(projection.contextTransfers[0]?.portableReason ?? "", "could not be read");
    }),
);

// A deleted source keeps its records while a fork shows it. Without them its later turns are
// unknown, and Kiro and Pi find the cut from those turns.
it.effect("a fork whose source records are gone starts from its frozen history", () =>
  Effect.gen(function* () {
    let goneThreadId: ThreadId | undefined;
    const { projection, forkCalls } = yield* runForkWithFailingNativeSource(0, {
      wrapProjectionStore: (store) => ({
        ...store,
        getThreadRecords: (threadId, fields, filter) =>
          threadId === goneThreadId
            ? Effect.fail(new ProjectionStoreThreadNotFoundError({ threadId }))
            : store.getThreadRecords(threadId, fields, filter),
      }),
      afterAdmission: ({ threadId }) =>
        Effect.sync(() => {
          goneThreadId = threadId;
        }),
    });
    assert.equal(forkCalls, 0);
    assert.equal(projection.contextTransfers[0]?.resolution?.strategy, "portable_context");
  }),
);

it.effect(
  "a fork whose source cannot be read when its first message is sent hands off context",
  () =>
    Effect.gen(function* () {
      const { projection, forkCalls } = yield* runForkWithFailingNativeSource(0, {
        wrapProjectionStore: (store) => ({
          ...store,
          // Only the fork's first-message admission reads the source's provider sessions.
          getThreadRecords: (threadId, fields, filter) =>
            threadId === ThreadId.make("fork-missing-source") &&
            fields.some((field) => field === "providerSessions")
              ? Effect.fail(new ProjectionStoreReadError({ threadId }))
              : store.getThreadRecords(threadId, fields, filter),
        }),
        afterAdmission: () => Effect.void,
      });
      assert.equal(forkCalls, 0);
      assert.equal(projection.contextTransfers[0]?.resolution?.strategy, "portable_context");
    }),
);

// The start reads the source before and after the clone; `laterRunFrom` adds a source run from
// that read on. No turn follows the fork point, so Pi and Kiro would copy that run's prompt.
const headCopyingAgent = {
  ...ClaudeProviderCapabilities,
  threads: { ...ClaudeProviderCapabilities.threads, canForkWhileSourceRunning: false },
};
const runForkWhileSourceStarts = (
  laterRunFrom: number,
  options: {
    readonly capabilities?: OrchestrationV2ProviderCapabilities;
    // A later turn without a native cursor, as a refused Pi /compact leaves; Pi cuts past it.
    readonly uncutLaterTurn?: boolean;
  } = {},
) => {
  let decisionReads = 0;
  return runForkWithFailingNativeSource(0, {
    capabilities: options.capabilities ?? headCopyingAgent,
    wrapProjectionStore: (store) => ({
      ...store,
      getThreadRecords: (threadId, fields, filter) => {
        const read = store.getThreadRecords(threadId, fields, filter);
        if (threadId !== ThreadId.make("fork-missing-source") || fields.length !== 4) return read;
        decisionReads += 1;
        const withTurn =
          options.uncutLaterTurn === true
            ? read.pipe(
                Effect.map((records) => {
                  const { providerTurns } =
                    records as unknown as ProjectionRecords<"providerTurns">;
                  const later = {
                    ...providerTurns[0]!,
                    id: ProviderTurnId.make("fork-race-uncut-turn"),
                    ordinal: 2,
                    nativeTurnRef: null,
                  };
                  return { ...records, providerTurns: [...providerTurns, later] } as typeof records;
                }),
              )
            : read;
        if (decisionReads < laterRunFrom) return withTurn;
        return withTurn.pipe(
          Effect.map((records) => {
            const { runs } = records as unknown as ProjectionRecords<"runs">;
            const source = runs[0]!;
            const later: (typeof runs)[number] = {
              ...source,
              id: RunId.make("fork-race-later-run"),
              ordinal: 2,
              activeAttemptId: null,
              status: "running",
              completedAt: null,
            };
            return { ...records, runs: [...runs, later] } as typeof records;
          }),
        );
      },
    }),
    afterAdmission: () => Effect.void,
  }).pipe(Effect.map((result) => ({ ...result, decisionReads })));
};

it.effect("a fork keeps its native clone while no source run starts", () =>
  Effect.gen(function* () {
    const { projection, forkCalls, decisionReads } = yield* runForkWhileSourceStarts(
      Number.POSITIVE_INFINITY,
    );
    assert.equal(forkCalls, 1);
    assert.equal(decisionReads, 2);
    assert.equal(projection.contextTransfers[0]?.resolution?.strategy, "native_fork");
  }),
);

it.effect("a fork drops its native clone when a run starts past an uncut later turn", () =>
  Effect.gen(function* () {
    const { projection, decisionReads } = yield* runForkWhileSourceStarts(2, {
      uncutLaterTurn: true,
    });
    assert.equal(decisionReads, 2);
    assert.equal(projection.contextTransfers[0]?.resolution?.strategy, "portable_context");
  }),
);

it.effect("an agent that cuts at the fork point keeps its clone when a source run starts", () =>
  Effect.gen(function* () {
    const { projection, forkCalls, decisionReads } = yield* runForkWhileSourceStarts(2, {
      capabilities: ClaudeProviderCapabilities,
    });
    assert.equal(forkCalls, 1);
    assert.equal(decisionReads, 1);
    assert.equal(projection.contextTransfers[0]?.resolution?.strategy, "native_fork");
  }),
);

it.effect("a fork drops its native clone when a source run starts meanwhile", () =>
  Effect.gen(function* () {
    const { projection, forkCalls, forcedNewThreads } = yield* runForkWhileSourceStarts(2);
    assert.equal(forkCalls, 1);
    // ACP keeps serving a clone it made unless asked for a new session.
    assert.equal(forcedNewThreads, 1);
    assert.equal(projection.contextTransfers[0]?.resolution?.strategy, "portable_context");
    assert.include(projection.contextTransfers[0]?.portableReason ?? "", "moved on");
    assert.isNull(projection.providerThreads[0]?.forkedFrom);
    assert.isEmpty(projection.turnItems.filter((item) => item.type === "system_notice"));
  }),
);

it.effect(
  "a side chat reads V1 imports only through the bounded digest, after frozen history",
  () => {
    const parent = ThreadId.make("v1-digest-parent");
    const side = ThreadId.make("v1-digest-side");
    const pages: number[] = [];
    const layer = ProviderReplayHarness.layerWithRegistry(
      { name: "v1-side-chat-digest" },
      ProviderAdapterRegistry.layerFromAdapters([forkCases[0]!.adapter]),
      {
        runEffectWorker: false,
        wrapProjectionStore: (store) => ({
          ...store,
          getThreadRecords: (id, fields, filter) =>
            id === parent && filter?.turnItemRunIds?.includes(null)
              ? Effect.die("A side chat must not materialize runless V1 history")
              : store.getThreadRecords(id, fields, filter),
          getTurnItemTail: (id, input) => {
            if (id === parent && input.runIds.includes(null)) pages.push(input.limit);
            return store.getTurnItemTail(id, input);
          },
        }),
      },
    );
    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const sink = yield* EventSink.EventSinkV2;
      yield* forkFrozenParent(ThreadId.make("v1-digest-root"), parent);
      const { thread, visibleTurnItems } = yield* orchestrator.getThreadProjection(parent);
      const source = visibleTurnItems.find(({ item }) => item.type === "user_message")?.item;
      assert.ok(source?.type === "user_message");
      const now = yield* DateTime.now;
      yield* sink.write({
        events: [
          {
            id: EventId.make("v1-digest-imported"),
            type: "thread.metadata-updated",
            threadId: parent,
            occurredAt: now,
            payload: { ...thread, historyOrigin: "v1_import" },
          },
          {
            id: EventId.make("v1-digest-item"),
            type: "turn-item.updated",
            threadId: parent,
            occurredAt: now,
            payload: {
              ...source,
              inheritedFrom: undefined,
              id: TurnItemId.make("migration:v1:history:digest"),
              messageId: MessageId.make("migration:v1:history:digest"),
              text: "IMPORTED_ONCE",
              ordinal: 2,
            },
          },
        ],
      });
      yield* forkSideChat("v1-digest-fork", parent, side);
      yield* askSideChat(side, "v1-digest-send");
      const { contextHandoffs } = yield* orchestrator.getThreadProjection(side);
      assert.lengthOf(contextHandoffs, 1);
      assert.deepEqual(contextHandoffs[0]!.summaryText.match(/GRANDPARENT_MARKER|IMPORTED_ONCE/g), [
        "GRANDPARENT_MARKER",
        "IMPORTED_ONCE",
      ]);
      assert.deepEqual(pages, [32]);
    }).pipe(Effect.provide(layer));
  },
);
