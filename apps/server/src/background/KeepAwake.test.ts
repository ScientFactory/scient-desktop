import {
  EventId,
  MessageId,
  NodeId,
  RunAttemptId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as FfiRs from "ffi-rs";

import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as SqlClient from "effect/sql/SqlClient";
import * as KeepAwake from "./KeepAwake.ts";
import {
  ES_CONTINUOUS,
  ES_CONTINUOUS_SYSTEM_REQUIRED,
  NativeBinding,
  holdWindowsSleepInhibitorNative,
} from "./windowsKeepAwake.ts";

describe("KeepAwake.holdWhileWanted", () => {
  it.effect("keeps one hold across a gap shorter than the grace and releases after it", () =>
    Effect.gen(function* () {
      const wanted = yield* Queue.unbounded<boolean>();
      const transitions = yield* Queue.unbounded<"held" | "released">();
      const hold = Effect.acquireRelease(Queue.offer(transitions, "held"), () =>
        Queue.offer(transitions, "released"),
      ).pipe(Effect.andThen(Effect.never), Effect.scoped);
      yield* KeepAwake.holdWhileWanted(Stream.fromQueue(wanted), hold, "60 seconds").pipe(
        Effect.forkScoped,
      );

      yield* Queue.offer(wanted, true);
      expect(yield* Queue.take(transitions)).toBe("held");

      yield* Queue.offer(wanted, false);
      yield* TestClock.adjust("30 seconds");
      yield* Queue.offer(wanted, true);
      yield* TestClock.adjust("120 seconds");
      expect(yield* Queue.size(transitions)).toBe(0);

      yield* Queue.offer(wanted, false);
      yield* TestClock.adjust("120 seconds");
      expect(yield* Queue.take(transitions)).toBe("released");
      expect(yield* Queue.size(transitions)).toBe(0);
    }),
  );
});

describe("holdWindowsSleepInhibitorNative", () => {
  const binding = (calls: Array<number>, result: (flags: number) => number) =>
    ({
      DataType: FfiRs.DataType,
      load: ({ paramsValue }: { readonly paramsValue: ReadonlyArray<number> }) => {
        calls.push(paramsValue[0]!);
        return result(paramsValue[0]!);
      },
    }) as unknown as typeof FfiRs;

  it.effect(
    "holds until interrupted, then clears it; a rejected hold falls back without clearing",
    () =>
      Effect.gen(function* () {
        const calls: Array<number> = [];
        const acquired = yield* Deferred.make<void>();
        const fiber = yield* holdWindowsSleepInhibitorNative().pipe(
          Effect.provideService(HostProcess.Platform, "win32"),
          Effect.provideService(
            NativeBinding,
            binding(calls, () => {
              Deferred.doneUnsafe(acquired, Effect.void);
              return ES_CONTINUOUS;
            }),
          ),
          Effect.forkScoped,
        );
        yield* Deferred.await(acquired);
        yield* Fiber.interrupt(fiber);
        expect(calls).toEqual([ES_CONTINUOUS_SYSTEM_REQUIRED, ES_CONTINUOUS]);

        const rejected: Array<number> = [];
        const held = yield* holdWindowsSleepInhibitorNative().pipe(
          Effect.provideService(HostProcess.Platform, "win32"),
          Effect.provideService(
            NativeBinding,
            binding(rejected, () => 0),
          ),
        );
        expect(held).toBe(false);
        expect(rejected).toEqual([ES_CONTINUOUS_SYSTEM_REQUIRED]);
      }),
  );
});

it.effect(
  "the work stream survives a large unrelated event and follows a background agent to its end",
  () =>
    Effect.gen(function* () {
      const store = yield* OrchestrationEventStore.OrchestrationEventStore;
      const sql = yield* SqlClient.SqlClient;
      const now = yield* DateTime.now;
      const at = DateTime.formatIso(now);
      const threadId = ThreadId.make("thread-1");
      const streamFailed = yield* Deferred.make<void>();
      const signals = yield* Queue.unbounded<boolean>();
      yield* (yield* KeepAwake.activeWork(KeepAwake.hasProviderWork)).pipe(
        Stream.runForEach((busy) => Queue.offer(signals, busy)),
        Effect.provide(
          Logger.layer(
            [
              Logger.make(
                ({ logLevel }) =>
                  logLevel === "Warn" && Deferred.doneUnsafe(streamFailed, Effect.void),
              ),
            ],
            { mergeWithExisting: false },
          ),
        ),
        Effect.forkScoped,
      );
      expect(yield* Queue.take(signals)).toBe(false);

      // Over the live buffer's byte budget on its own.
      const [streaming] = yield* store.appendAgentEvents({
        events: [
          {
            id: EventId.make("event:large-tool-output"),
            type: "turn-item.updated",
            threadId,
            occurredAt: now,
            payload: {
              id: TurnItemId.make("tool:large"),
              type: "command_execution",
              threadId,
              runId: null,
              nodeId: null,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 1,
              status: "running",
              title: "Large command",
              input: "x".repeat(9 * 1024 * 1024),
              startedAt: now,
              completedAt: null,
              updatedAt: now,
            },
          },
        ],
      });
      const runId = RunId.make("run-1");
      const [runCreated] = yield* store.appendAgentEvents({
        events: [
          {
            id: EventId.make("event:run-created"),
            type: "run.created",
            threadId,
            occurredAt: now,
            payload: {
              id: runId,
              threadId,
              ordinal: 1,
              providerInstanceId: ProviderInstanceId.make("codex"),
              modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
              providerThreadId: null,
              userMessageId: MessageId.make("message-1"),
              rootNodeId: NodeId.make("node-1"),
              activeAttemptId: RunAttemptId.make("attempt-1"),
              status: "running",
              requestedAt: now,
              startedAt: now,
              completedAt: null,
              checkpointId: null,
              contextHandoffId: null,
            },
          },
        ],
      });
      yield* sql`
      INSERT INTO orchestration_v2_projection_runs (
        run_id, thread_id, ordinal, provider, status, requested_at, payload_json
      ) VALUES (${runId}, ${threadId}, 1, 'codex', 'running', ${at}, '{}')
    `;
      yield* store.publishCommitted([streaming!, runCreated!]);

      const next = yield* Effect.raceFirst(
        Queue.take(signals),
        Deferred.await(streamFailed).pipe(Effect.as("stream failed" as const)),
      );
      expect(next).toBe(true);

      // The run ends with an agent still going: progress is not read again, its end is.
      yield* sql`DELETE FROM orchestration_v2_projection_runs WHERE run_id = ${runId}`;
      const agentId = NodeId.make("agent-1");
      const publishAgent = (id: string, status: "running" | "completed") =>
        store
          .appendAgentEvents({
            events: [
              {
                id: EventId.make(`event:${id}`),
                type: "subagent.updated",
                threadId,
                occurredAt: now,
                payload: {
                  id: agentId,
                  threadId,
                  runId,
                  parentNodeId: NodeId.make("node-1"),
                  origin: "provider_native",
                  createdBy: "agent",
                  driver: ProviderDriverKind.make("claudeAgent"),
                  providerInstanceId: ProviderInstanceId.make("claudeAgent"),
                  providerThreadId: null,
                  childThreadId: null,
                  nativeTaskRef: null,
                  prompt: "",
                  title: null,
                  model: null,
                  status,
                  result: null,
                  startedAt: now,
                  completedAt: null,
                  updatedAt: now,
                },
              },
            ],
          })
          .pipe(Effect.flatMap(store.publishCommitted));
      yield* sql`INSERT INTO orchestration_v2_projection_threads (
      thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
      created_at, updated_at, payload_json
    ) VALUES (${threadId}, 'project-1', 'agent', 'claudeAgent', 'full-access', 'default',
      ${at}, ${at}, '{}')`;
      yield* sql`INSERT INTO orchestration_v2_projection_subagents (
      subagent_id, thread_id, parent_node_id, provider, origin, status, updated_at, payload_json
    ) VALUES (${agentId}, ${threadId}, 'node-1', 'claudeAgent', 'provider_native', 'running', ${at}, '{}')`;
      yield* publishAgent("agent-started", "running");
      expect(yield* Queue.take(signals)).toBe(true);
      yield* publishAgent("agent-progress", "running");
      yield* sql`UPDATE orchestration_v2_projection_subagents SET status = 'completed'
      WHERE subagent_id = ${agentId}`;
      yield* publishAgent("agent-ended", "completed");
      expect(yield* Queue.take(signals)).toBe(false);
      // A read for the progress note would have queued a second false before this.
      yield* sql`UPDATE orchestration_v2_projection_subagents SET status = 'running'
      WHERE subagent_id = ${agentId}`;
      yield* publishAgent("agent-resumed", "running");
      expect(yield* Queue.take(signals)).toBe(true);
    }).pipe(
      Effect.provide(
        OrchestrationEventStore.layer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory)),
      ),
    ),
);
