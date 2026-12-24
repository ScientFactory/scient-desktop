import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import {
  MessageId,
  ProjectId,
  RunId,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as ThreadLaunchService from "../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import * as ManagedProjectFolders from "../../project/ManagedProjectFolders.ts";
import * as ScheduledTaskService from "../../scheduledTasks/ScheduledTaskService.ts";
import * as Scheduler from "../../scheduling/Scheduler.ts";
import * as SecretRequests from "../../secrets/SecretRequests.ts";
import { makeTalkUpdates } from "./talkUpdates.ts";

const talk = ThreadId.make("thread:wa");
const start = DateTime.toEpochMillis(DateTime.makeUnsafe("2026-12-13T09:00:00.000Z"));
const ms = (seconds: number) => start + seconds * 1000;
const at = (seconds: number) => DateTime.formatIso(DateTime.makeUnsafe(ms(seconds)));

const putTask = (id: string, origin: { thread: string; message: string } | null) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO scheduled_tasks ${sql.insert({
      task_id: id,
      title: id,
      prompt: "Check",
      enabled: 1,
      schedule_json: '{"type":"interval","everyMs":60000}',
      project_id: "project:test",
      thread_id: null,
      workspace_strategy_json: '{"type":"root"}',
      model_selection_json: '{"instanceId":"codex","model":"gpt-5"}',
      runtime_mode: "full-access",
      interaction_mode: "default",
      created_by: "agent",
      creation_source: "mcp",
      created_at: at(0),
      updated_at: at(0),
      next_run_at: null,
      last_run_at: null,
      last_run_status: "never",
      last_run_error: null,
      run_count: 0,
      origin_thread_id: origin?.thread ?? null,
      origin_message_id: origin?.message ?? null,
    })}`;
  });

const putRun = (run: {
  id: string;
  thread: string;
  ordinal: number;
  message: string;
  requested: number;
  started?: number;
  scheduledTaskId?: string;
}) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO orchestration_v2_projection_runs ${sql.insert({
      run_id: run.id,
      thread_id: run.thread,
      ordinal: run.ordinal,
      provider: "codex",
      provider_thread_id: null,
      status: "completed",
      requested_at: at(run.requested),
      completed_at: null,
      payload_json: JSON.stringify({
        id: run.id,
        userMessageId: run.message,
        requestedAt: at(run.requested),
        startedAt: run.started === undefined ? null : at(run.started),
      }),
    })}`;
    yield* sql`INSERT INTO orchestration_v2_projection_messages ${sql.insert({
      message_id: run.message,
      thread_id: run.thread,
      run_id: run.id,
      node_id: null,
      role: "user",
      streaming: 0,
      created_at: at(run.requested),
      updated_at: at(run.requested),
      payload_json: JSON.stringify({
        id: run.message,
        role: "user",
        text: "",
        ...(run.scheduledTaskId === undefined ? {} : { scheduledTaskId: run.scheduledTaskId }),
      }),
    })}`;
  });

const seed = Effect.gen(function* () {
  // Schedules an agent created while answering WhatsApp, in a new thread and in the talk thread.
  yield* putTask("task:wa", { thread: talk, message: "wa-request-1" });
  yield* putTask("task:bound", { thread: talk, message: "wa-request-2" });
  // Created from a desktop turn, from the Schedules page, and a task whose id extends `task:wa`.
  yield* putTask("task:desk", { thread: talk, message: "message:desktop-1" });
  yield* putTask("task:page", null);
  yield* putTask("task:wa:x", { thread: talk, message: "message:desktop-2" });
  const fired = (task: string, run: string, thread: string, ordinal: number, second: number) =>
    putRun({
      id: run,
      thread,
      ordinal,
      message: `scheduled-task-message:${task}:${ms(second)}:schedule`,
      requested: second,
      started: second,
      scheduledTaskId: task,
    });
  yield* fired("task:wa", "run:sched-wa", "thread:sched-wa", 1, 10);
  yield* fired("task:desk", "run:sched-desk", "thread:sched-desk", 1, 11);
  yield* fired("task:page", "run:sched-page", "thread:sched-page", 1, 12);
  yield* fired("task:wa:x", "run:sched-prefix", "thread:sched-prefix", 1, 13);

  yield* putRun({
    id: "manual",
    thread: "thread:manual",
    ordinal: 1,
    requested: 14,
    message: "scheduled-task-message:task:wa:14:manual",
    scheduledTaskId: "task:wa",
  });
  // The talk thread: a WhatsApp turn launches one thread, a desktop turn launches another.
  yield* putRun({
    id: "run:t1",
    thread: talk,
    ordinal: 1,
    message: "wa-1",
    requested: 1,
    started: 1,
  });
  yield* putRun({
    id: "run:launched-wa",
    thread: "thread:launch:wa",
    ordinal: 1,
    message: "message:launched-wa",
    requested: 2,
    started: 2,
  });
  yield* putRun({
    id: "run:t2",
    thread: talk,
    ordinal: 2,
    message: "message:desk",
    requested: 3,
    started: 3,
  });
  yield* putRun({
    id: "run:launched-desk",
    thread: "thread:launch:desk",
    ordinal: 1,
    message: "message:launched-desk",
    requested: 4,
    started: 4,
  });
  yield* fired("task:bound", "run:sched-bound", talk, 3, 15);
  // The desktop launch ends first, so its notice comes before the WhatsApp one.
  yield* putRun({
    id: "run:notice-desk",
    thread: talk,
    ordinal: 4,
    message: "message:launch-notice:here:thread:launch:desk:run:launched-desk",
    requested: 20,
    started: 20,
  });
  yield* putRun({
    id: "run:notice-wa",
    thread: talk,
    ordinal: 5,
    message: "message:launch-notice:wa-1:origin:here:thread:launch:wa:run:launched-wa",
    requested: 21,
    started: 21,
  });
  // A launch in another environment has no local run to place it.
  yield* putRun({
    id: "run:notice-remote",
    thread: talk,
    ordinal: 6,
    message: "message:launch-notice:env-1:thread:remote:run:remote",
    requested: 22,
    started: 22,
  });
  // A WhatsApp schedule from a conversation the caller did not ask about.
  yield* putTask("task:other", { thread: "thread:other", message: "wa-request-3" });
  yield* fired("task:other", "run:sched-other", "thread:sched-other", 1, 14);
});

it.effect("reports only runs that answer a WhatsApp request, in request order", () =>
  Effect.gen(function* () {
    yield* seed;
    const { updates } = yield* makeTalkUpdates;
    assert.deepStrictEqual(yield* updates([talk], ms(0), 10), [
      {
        threadId: talk,
        runId: RunId.make("run:sched-wa"),
        at: ms(10),
        origin: "wa-request-1",
        kind: "schedule",
        runThreadId: ThreadId.make("thread:sched-wa"),
      },
      {
        threadId: talk,
        runId: RunId.make("run:sched-bound"),
        at: ms(15),
        origin: "wa-request-2",
        kind: "schedule",
      },
      {
        threadId: talk,
        runId: RunId.make("run:notice-wa"),
        at: ms(21),
        origin: "wa-1",
        kind: "completion",
      },
    ]);
    // `after` is exclusive and `limit` keeps the earliest.
    assert.deepStrictEqual(
      (yield* updates([talk], ms(10), 1)).map((update) => update.runId),
      ["run:sched-bound"],
    );
    // A desktop launch's earlier notice does not use up the page.
    assert.deepStrictEqual(
      (yield* updates([talk], ms(15), 1)).map((update) => update.runId),
      ["run:notice-wa"],
    );
    assert.deepStrictEqual(yield* updates([talk], ms(21), 10), []);
    assert.deepStrictEqual(yield* updates([], ms(0), 10), []);
    assert.deepStrictEqual(
      (yield* updates([ThreadId.make("thread:other")], ms(0), 10)).map((update) => update.runId),
      ["run:sched-other"],
    );
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("a scheduled message that steered a running turn reports that turn when it joined", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* putTask("task:steer", { thread: talk, message: "wa-request-4" });
    // A desktop turn opened by another prompt is running when the occurrence steers it.
    yield* putRun({
      id: "run:desk",
      thread: talk,
      ordinal: 1,
      message: "message:desk",
      requested: 30,
    });
    const steered = `scheduled-task-message:task:steer:${ms(40)}:schedule`;
    yield* sql`INSERT INTO orchestration_v2_projection_messages ${sql.insert({
      message_id: steered,
      thread_id: talk,
      run_id: "run:desk",
      node_id: null,
      role: "user",
      streaming: 0,
      created_at: at(40),
      updated_at: at(40),
      payload_json: JSON.stringify({
        id: steered,
        role: "user",
        text: "",
        scheduledTaskId: "task:steer",
      }),
    })}`;
    const { updates } = yield* makeTalkUpdates;
    const expected = {
      threadId: talk,
      runId: RunId.make("run:desk"),
      at: ms(40),
      origin: "wa-request-4",
      kind: "schedule" as const,
    };
    assert.deepStrictEqual(yield* updates([talk], ms(0), 10), [expected]);
    // A cursor past the turn's start but before the steer still finds it.
    assert.deepStrictEqual(yield* updates([talk], ms(35), 10), [expected]);
    assert.deepStrictEqual(yield* updates([talk], ms(40), 10), []);

    // Send now moves a queued occurrence into the running turn: that turn answers it.
    const queued = `scheduled-task-message:task:steer:${ms(50)}:schedule`;
    yield* putRun({
      id: "run:queued",
      thread: talk,
      ordinal: 2,
      message: queued,
      requested: 50,
      scheduledTaskId: "task:steer",
    });
    yield* sql`UPDATE orchestration_v2_projection_runs SET status = 'cancelled' WHERE run_id = 'run:queued'`;
    yield* sql`UPDATE orchestration_v2_projection_messages SET run_id = 'run:desk' WHERE message_id = ${queued}`;
    assert.deepStrictEqual(yield* updates([talk], ms(40), 10), [{ ...expected, at: ms(50) }]);
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("a scheduled task keeps the origin it was created with", () =>
  Effect.gen(function* () {
    const layer = ScheduledTaskService.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          ManagedPolicy.layerTest(),
          Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
          Layer.mock(ThreadManagementService.ThreadManagementService)({}),
          Layer.mock(SecretRequests.SecretRequests)({}),
          Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
            namedProjectsRoot: "/projects",
            isScratchProject: () => Effect.succeed(false),
          }),
          NodeCrypto.layer,
          Layer.succeed(Scheduler.Scheduler, { register: () => Effect.void }),
        ),
      ),
    );
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const input = {
        id: ScheduledTaskId.make("task:origin"),
        title: "Check",
        prompt: "Check",
        enabled: true,
        schedule: { type: "interval", everyMs: 60_000 },
        projectId: ProjectId.make("project:test"),
        workspaceStrategy: { type: "root" },
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
        runtimeMode: "full-access",
        interactionMode: "default",
      } as const;
      yield* service.upsert(input, { threadId: talk, messageId: MessageId.make("wa-request") });
      // A later save, from the desktop or a replay from another turn, does not move it.
      yield* service.upsert({ ...input, title: "Renamed" });
      yield* service.upsert(input, {
        threadId: ThreadId.make("thread:desk"),
        messageId: MessageId.make("message:desk"),
      });
      assert.deepStrictEqual(
        yield* sql`SELECT title, origin_thread_id, origin_message_id FROM scheduled_tasks`,
        [{ title: "Check", origin_thread_id: talk, origin_message_id: "wa-request" }],
      );
    }).pipe(Effect.provide(layer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);
