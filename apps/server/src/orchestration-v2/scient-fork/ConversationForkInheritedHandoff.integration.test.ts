import * as AllocatorCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { CommandId, EventId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import { ContextHandoffPolicyOverride } from "../ScientContextHandoffPolicy.ts";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { layerMemory as SqlitePersistenceMemory } from "../../persistence/Sqlite.ts";
import { AcpProviderCapabilities } from "@t3tools/provider-acp/server/adapter";
import { makeNativeSessionAdapterV2 } from "../Adapters/NativeSessionAdapterV2.ts";
import { EventSinkV2 } from "../EventSink.ts";
import { IdAllocatorV2, layer as allocatorLayer } from "@t3tools/provider-core/server/IdAllocator";
import { OrchestratorV2 } from "../Orchestrator.ts";
import * as ProjectionReplay from "../../../testkit/ProjectionReplay.ts";
import { layerFromAdapters as makeLayer } from "../ProviderAdapterRegistry.ts";
import { layerWithRegistry as makeOrchestratorV2ReplayLayerWithRegistry } from "../../../testkit/ProviderReplayHarness.ts";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import { readForkBoundary } from "./ForkContextBoundary.ts";
import { forkConversation } from "../../../testkit/ConversationForkCommand.ts";

it.live.each(
  (
    [
      "stamped",
      "legacy-unannotated",
      "control",
      "clear",
      "clear-source-deleted",
      "clear-nested",
      "clear-draft",
      "clear-draft-no-handoff",
      "live-parent",
      "live-parent-local",
      "copied-parent",
      "nested-interleaved",
      "nested-pre-cut",
      "clear-switch",
      "clear-run",
      "pre-cut",
      "legacy-clear",
      "legacy-nested",
      "clear-byte",
      "second-clear",
      "later-switch",
    ] as const
  ).map((mode) => ({
    caseTitle:
      mode !== "stamped" && mode !== "legacy-unannotated"
        ? `keeps the selected context at provider send (${mode})`
        : `preserves ${mode} fork initialization through repeated SQL-frozen forks and source deletion`,
    mode,
  })),
)("$caseTitle", ({ mode }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const name = `inherited-fork-handoff-${mode}`;
      const cwd = yield* checkpointWorkspace(name);
      const allocator = yield* IdAllocatorV2;
      const first = ProviderInstanceId.make("omp");
      const second = ProviderInstanceId.make("omp-secondary");
      const model = (instanceId: ProviderInstanceId) => ({
        instanceId,
        model: "handoff-model",
      });
      const offers: Array<{ instanceId: ProviderInstanceId; text: string }> = [];
      const adapter = (instanceId: ProviderInstanceId) =>
        makeNativeSessionAdapterV2({
          instanceId,
          driver: ProviderDriverKind.make("omp"),
          capabilities:
            mode === "clear-draft-no-handoff"
              ? {
                  ...AcpProviderCapabilities,
                  context: {
                    ...AcpProviderCapabilities.context,
                    canConsumeHandoffSummaries: false,
                  },
                }
              : AcpProviderCapabilities,
          idAllocator: allocator,
          defaultCwd: cwd,
          continuations: {
            offer: () => Effect.die("No background continuation in fork fixture"),
          },
          open: (input, publish) =>
            Effect.succeed({
              nativeId: `handoff-chain:${input.providerSessionId}`,
              nativeThreadKnown: true,
              resume: () => Effect.void,
              respond: () => Effect.die("No native question in fork fixture"),
              interrupt: publish({ type: "terminal", status: "cancelled" }),
              send: (turn, nativeTurnId) =>
                Effect.gen(function* () {
                  offers.push({ instanceId, text: turn.message.text });
                  yield* publish({ type: "accepted", nativeTurnId });
                  const id = `answer:${nativeTurnId}`;
                  yield* publish({
                    type: "text",
                    id,
                    delta: `ANSWER ${turn.message.messageId}`,
                  });
                  yield* publish({ type: "text-completed", id });
                  yield* publish({
                    type: "terminal",
                    status: "completed",
                    stopReason: "end_turn",
                  });
                }),
            }),
        });
      const runtime = makeOrchestratorV2ReplayLayerWithRegistry(
        { name, runtimePolicyOverride: { cwd } },
        makeLayer([adapter(first), adapter(second)]),
        { configureMcp: false },
      ).pipe(
        Layer.provideMerge(SqlitePersistenceMemory),
        Layer.provide(
          Layer.succeed(ContextHandoffPolicyOverride, mode === "clear-byte" ? "byte" : undefined),
        ),
      );
      yield* Effect.gen(function* () {
        const orchestrator = yield* OrchestratorV2;
        const sink = yield* EventSinkV2;
        const projectId = ProjectId.make("project:handoff-chain");
        const sourceId = ThreadId.make("thread:handoff-source");
        const childId = ThreadId.make("thread:handoff-child");
        const grandId = ThreadId.make("thread:handoff-grand");
        const greatId = ThreadId.make("thread:handoff-great");
        const now = yield* DateTime.now;
        yield* sink.commitProjectCommand({
          commandId: CommandId.make("handoff-chain:project"),
          projectId,
          commandType: "project.create",
          acceptedAt: now,
          event: {
            eventId: EventId.make("handoff-chain:project-event"),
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
              title: name,
              workspaceRoot: cwd,
              scripts: [],
              defaultModelSelection: model(first),
              createdAt: DateTime.formatIso(now),
              updatedAt: DateTime.formatIso(now),
            },
          },
        });
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make("handoff-chain:create"),
          threadId: sourceId,
          projectId,
          title: name,
          modelSelection: model(first),
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          createdBy: "user",
          creationSource: "web",
        });
        const waitFor = Effect.fn(function* (threadId: ThreadId, ordinal: number) {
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
              projection.runs.some((run) => run.ordinal === ordinal && run.status === "completed"),
            ),
            Stream.runHead,
            Effect.timeout("15 seconds"),
          );
          assert.ok(Option.isSome(result), "Native completion must reach actual SQL");
          return result.value;
        });
        const send = Effect.fn(function* (
          threadId: ThreadId,
          text: string,
          instanceId: ProviderInstanceId,
          ordinal: number,
          freshContext = false,
        ) {
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make(`handoff-chain:send:${text}`),
            threadId,
            messageId: MessageId.make(`m:${threadId}:${ordinal}`),
            ...(freshContext ? { freshContext: true } : {}),
            text,
            attachments: [],
            modelSelection: model(instanceId),
            dispatchMode: { type: "start_immediately" },
            createdBy: "user",
            creationSource: "web",
          });
          return yield* waitFor(threadId, ordinal);
        });
        const fork = Effect.fn(function* (
          source: OrchestrationV2ThreadProjection,
          target: ThreadId,
        ) {
          const answer = source.visibleTurnItems.findLast(
            (row) => row.item.type === "assistant_message",
          );
          assert.ok(answer?.item.type === "assistant_message");
          yield* forkConversation({
            type: "thread.fork",
            commandId: CommandId.make(`handoff-chain:fork:${target}`),
            originThreadId: source.thread.id,
            newThreadId: target,
            sourceAssistantMessageId: answer.item.messageId,
            workspaceMode: "local",
          });
          return yield* orchestrator.getThreadProjection(target);
        });
        if (mode !== "stamped" && mode !== "legacy-unannotated") {
          const old = yield* send(sourceId, "BEFORE_SENTINEL", first, 1);
          const source = yield* send(sourceId, "AFTER_RESET", first, 2, mode !== "control");
          assert.equal(source.runs[1]!.freshContext === true, mode !== "control");
          if (mode === "second-clear") yield* send(sourceId, "FUTURE_RESET", first, 3, true);
          const sql = yield* SqlClient.SqlClient;
          if (mode === "nested-interleaved") {
            // Run 2 was queued before the first answer landed.
            const response = source.turnItems.find((item) => item.type === "assistant_message");
            const reset = source.turnItems.find(
              (item) => item.type === "user_message" && item.freshContext,
            );
            assert.ok(response && reset);
            yield* sql`UPDATE orchestration_v2_projection_turn_items SET ordinal=ordinal+1000 WHERE thread_id=${sourceId}`;
            yield* sql`UPDATE orchestration_v2_projection_turn_items SET ordinal=CASE turn_item_id
              WHEN ${response.id} THEN ${reset.ordinal} WHEN ${reset.id} THEN ${response.ordinal}
              ELSE ordinal-1000 END, payload_json=json_set(payload_json,'$.ordinal',CASE turn_item_id
              WHEN ${response.id} THEN ${reset.ordinal} WHEN ${reset.id} THEN ${response.ordinal}
              ELSE ordinal-1000 END) WHERE thread_id=${sourceId}`;
          }
          const draft = mode === "clear-draft" || mode === "clear-draft-no-handoff";
          if (draft) {
            const reset = source.turnItems.find(
              (item) => item.type === "user_message" && item.freshContext,
            );
            assert.ok(reset?.type === "user_message");
            yield* forkConversation({
              commandId: CommandId.make("fork-draft"),
              originThreadId: sourceId,
              newThreadId: childId,
              sourceUserMessageId: reset.messageId,
              workspaceMode: "local",
            });
          } else if (mode === "clear-run") {
            yield* orchestrator.dispatch({
              type: "thread.fork",
              commandId: CommandId.make("fork-run"),
              sourceThreadId: sourceId,
              targetThreadId: childId,
              sourcePoint: { type: "latest_stable" },
              createdBy: "user",
              creationSource: "web",
            });
          } else yield* fork(mode === "pre-cut" ? old : source, childId);
          const live = mode === "live-parent" || mode === "live-parent-local";
          if (live || mode === "copied-parent") {
            // Before frozen membership, T3 read the parent runs and Scient stored local copies.
            yield* sql`DELETE FROM scient_fork_history WHERE thread_id=${childId}`;
            yield* sql`DELETE FROM scient_conversation_forks WHERE thread_id=${childId}`;
            if (live) {
              yield* sql`DELETE FROM orchestration_v2_projection_turn_items WHERE thread_id=${childId} AND type='fork'`;
              yield* sql`UPDATE orchestration_v2_projection_threads SET fork_run_ids_json=NULL,
                payload_json=json_set(json_remove(payload_json,'$.historyOrigin','$.forkLineage'),
                '$.forkedFrom',json_object('type','run','threadId',${sourceId},'runId',${source.runs[1]!.id}))
                WHERE thread_id=${childId}`;
            } else {
              yield* sql`INSERT INTO orchestration_v2_projection_turn_items
                (turn_item_id,thread_id,ordinal,type,status,updated_at,payload_json,inline_work_output)
                SELECT 'copy:'||turn_item_id,${childId},ordinal,type,status,updated_at,
                  json_set(payload_json,'$.id','copy:'||turn_item_id,'$.threadId',${childId},
                  '$.inheritedFrom',json_object('threadId',thread_id,'itemId',turn_item_id,'runId',run_id,'status',status),
                  '$.runId',NULL,'$.nodeId',NULL,'$.providerThreadId',NULL,'$.providerTurnId',NULL,'$.nativeItemRef',NULL),
                  inline_work_output FROM orchestration_v2_projection_turn_items WHERE thread_id=${sourceId}`;
            }
          }
          const child =
            mode === "live-parent-local"
              ? yield* send(childId, "LOCAL", first, 1)
              : yield* orchestrator.getThreadProjection(childId);
          if (draft) assert.isEmpty(child.contextTransfers);
          assert.isTrue(
            child.visibleTurnItems.some(
              ({ item }) => item.type === "user_message" && item.text === "BEFORE_SENTINEL",
            ),
          );
          if (mode === "legacy-clear" || mode === "legacy-nested") {
            const sql = yield* SqlClient.SqlClient;
            yield* sql`UPDATE scient_conversation_forks SET fork_json=json_remove(fork_json,'$.contextBoundary') WHERE thread_id=${childId}`;
            const firstRead = yield* readForkBoundary(sql, childId);
            assert.lengthOf(firstRead.resets, 1);
            assert.strictEqual(yield* readForkBoundary(sql, childId), firstRead);
          }
          if (mode === "clear-source-deleted" || mode === "legacy-clear") {
            yield* orchestrator.dispatch({
              type: "thread.delete",
              commandId: CommandId.make("probe-delete"),
              threadId: sourceId,
            });
          }
          const nested =
            mode === "clear-nested" || mode === "legacy-nested" || live || mode === "copied-parent";
          if (nested) {
            const grand = yield* fork(child, grandId);
            assert.isTrue(
              grand.visibleTurnItems.some(
                ({ item }) => item.type === "user_message" && item.text === "BEFORE_SENTINEL",
              ),
            );
          }
          const earlier = mode === "nested-pre-cut" || mode === "nested-interleaved";
          if (earlier) {
            const answer = child.visibleTurnItems.find(
              (row) => row.item.type === "assistant_message",
            );
            assert.ok(answer?.item.type === "assistant_message");
            yield* forkConversation({
              commandId: CommandId.make("fork-before"),
              originThreadId: childId,
              newThreadId: grandId,
              sourceAssistantMessageId: answer.item.messageId,
              workspaceMode: "local",
            });
          }
          yield* send(
            nested || earlier ? grandId : childId,
            "CONTINUE_CHILD",
            mode === "clear-switch" ? second : first,
            1,
          );
          const delivered = offers.at(-1)!.text;
          assert.include(delivered, "CONTINUE_CHILD");
          assert.notInclude(delivered, "FUTURE_RESET");
          if (draft) assert.equal(delivered, "CONTINUE_CHILD");
          if (mode === "live-parent-local") assert.include(delivered, "LOCAL");
          const before = mode === "pre-cut" || earlier;
          assert.equal(delivered.includes("AFTER_RESET"), !before && !draft);
          assert.equal(delivered.includes("BEFORE_SENTINEL"), mode === "control" || before);
          if (mode === "later-switch") {
            yield* send(childId, "SWITCH_LATER", second, 2);
            assert.notInclude(offers.at(-1)!.text, "BEFORE_SENTINEL");
            assert.include(offers.at(-1)!.text, "AFTER_RESET");
          }
          return;
        }
        const source = yield* send(sourceId, "SOURCE", first, 1);
        yield* fork(source, childId);
        const initialized = yield* send(childId, "CHILD", first, 1);
        const initialization = initialized.turnItems.find((item) => item.type === "handoff");
        assert.ok(initialization?.type === "handoff");
        const transfer = initialized.contextTransfers.find((transfer) => transfer.type === "fork");
        assert.ok(transfer);
        assert.deepEqual(initialization.forkInitialization, {
          transferId: transfer.id,
          contextHandoffId: initialization.contextHandoffId,
          threadId: childId,
          runId: initialized.runs[0]!.id,
        });
        if (mode === "legacy-unannotated") {
          // An older local row still has its exact durable transfer at first freeze.
          const { forkInitialization: _proof, ...oldItem } = initialization;
          yield* sink.write({
            events: [
              {
                id: EventId.make("handoff-chain:legacy-row"),
                type: "turn-item.updated",
                threadId: childId,
                occurredAt: yield* DateTime.now,
                payload: oldItem,
              },
            ],
          });
        }
        const child = yield* send(childId, "SWITCH", second, 2);
        const childHandoffs = child.turnItems.filter((item) => item.type === "handoff");
        assert.lengthOf(
          childHandoffs,
          2,
          "Initial fork and later genuine provider switch remain stored",
        );
        const grand = yield* fork(child, grandId);
        const copiedHandoffs = grand.turnItems.filter((item) => item.type === "handoff");
        assert.lengthOf(copiedHandoffs, 2);
        assert.property(
          copiedHandoffs[0],
          "forkInitialization",
          "Frozen history must preserve exact initialization cause",
        );
        assert.deepEqual(copiedHandoffs[0]?.forkInitialization, initialization.forkInitialization);
        assert.notProperty(
          copiedHandoffs[1],
          "forkInitialization",
          "Later genuine provider switch must remain visible",
        );
        assert.deepEqual(
          grand.messages.map((message) => message.text),
          child.messages.map((message) => message.text),
        );
        assert.ok(
          copiedHandoffs.every(
            (item) =>
              item.runId === null &&
              item.nodeId === null &&
              item.providerThreadId === null &&
              item.providerTurnId === null &&
              item.nativeItemRef === null,
          ),
        );
        yield* orchestrator.dispatch({
          type: "thread.delete",
          commandId: CommandId.make("handoff-chain:delete-source"),
          threadId: sourceId,
        });
        yield* orchestrator.dispatch({
          type: "thread.delete",
          commandId: CommandId.make("handoff-chain:delete-child"),
          threadId: childId,
        });
        const great = yield* fork(yield* orchestrator.getThreadProjection(grandId), greatId);
        assert.deepEqual(
          great.messages.map((message) => message.text),
          grand.messages.map((message) => message.text),
        );
        const before = great.turnItems.filter((item) => item.type === "handoff");
        assert.deepEqual(before[0]?.forkInitialization, initialization.forkInitialization);
        assert.deepEqual(before[0]?.inheritedFrom, copiedHandoffs[0]?.inheritedFrom);
        assert.notProperty(before[1], "forkInitialization");
        const rebuilt = yield* Effect.gen(function* () {
          return yield* (yield* ProjectionReplay.ProjectionReplay).rebuild;
        }).pipe(Effect.provide(ProjectionReplay.layer));
        assert.equal(rebuilt.valid, true);
        const reloaded = yield* orchestrator.getThreadProjection(greatId);
        assert.deepEqual(
          reloaded.turnItems.filter((item) => item.type === "handoff"),
          before,
        );
        yield* send(greatId, "GREAT", second, 1);
        const delivered = offers.at(-1)!;
        assert.equal(delivered.instanceId, second);
        for (const text of ["SOURCE", "CHILD", "SWITCH", "GREAT"])
          assert.include(delivered.text, text);
      }).pipe(Effect.provide(runtime));
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          NodeServices.layer,
          allocatorLayer.pipe(Layer.provide(AllocatorCrypto.layerSecureRandom)),
        ),
      ),
    ),
  ),
);
