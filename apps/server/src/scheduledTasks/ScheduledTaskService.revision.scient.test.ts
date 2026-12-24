import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import { ProjectId, ScheduledTaskId, SecretRef, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { SCHEDULED_TASK_CHANGED_ELSEWHERE } from "@t3tools/contracts/scient/scheduledTaskRevision";
import {
  type ScheduledTask,
  type ScheduledTaskUpsertInput,
  scheduledTaskThreadMode,
} from "@t3tools/contracts/scheduledTask";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as ScheduledTaskService from "./ScheduledTaskService.ts";

const projectId = ProjectId.make("project:revisions");
const threadA = ThreadId.make("thread:a");
const threadB = ThreadId.make("thread:b");

interface Hooks {
  /** Runs while a save resolves a worktree strategy: after its first read, before its write. */
  beforeWorkspace: Effect.Effect<void>;
  consumedSecrets: number;
}

const serviceLayer = (hooks: Hooks) =>
  ScheduledTaskService.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        ManagedPolicy.layerTest(),
        Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          getThreadShell: () =>
            Effect.succeed({ projectId, archivedAt: null, deletedAt: null } as never),
        }),
        Layer.mock(SecretRequests.SecretRequests)({
          consume: () =>
            Effect.sync(() => {
              hooks.consumedSecrets += 1;
              return "synthetic-signing-secret";
            }),
        }),
        Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
          namedProjectsRoot: "/projects",
          isScratchProject: () => Effect.suspend(() => hooks.beforeWorkspace).pipe(Effect.as(true)),
        }),
        NodeCrypto.layer,
        Scheduler.layer,
      ),
    ),
  );

const withService = <A, E>(
  body: (
    service: ScheduledTaskService.ScheduledTaskService["Service"],
    hooks: Hooks,
  ) => Effect.Effect<A, E, SqlClient.SqlClient>,
) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-12-01T07:00:00.000Z"));
    const hooks: Hooks = { beforeWorkspace: Effect.void, consumedSecrets: 0 };
    return yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      return yield* body(service, hooks);
    }).pipe(Effect.provide(serviceLayer(hooks)));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory));

const daily = {
  id: ScheduledTaskId.make("task:daily"),
  title: "Daily digest",
  prompt: "Summarize yesterday's runs",
  enabled: true,
  schedule: { type: "interval" as const, everyMs: 24 * 60 * 60_000 },
  projectId,
  workspaceStrategy: { type: "root" as const },
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
  runtimeMode: "full-access" as const,
  interactionMode: "default" as const,
} satisfies ScheduledTaskUpsertInput;

/** What an editor that opened `task` saves, as the web and mobile forms build it. */
const editOf = (task: ScheduledTask): ScheduledTaskUpsertInput => ({
  id: task.id,
  requireExisting: true,
  title: task.title,
  prompt: task.prompt,
  enabled: task.enabled,
  schedule: task.schedule,
  projectId: task.projectId,
  threadId: task.threadId,
  threadMode: scheduledTaskThreadMode(task),
  workspaceStrategy: task.workspaceStrategy,
  modelSelection: task.modelSelection,
  runtimeMode: task.runtimeMode,
  interactionMode: task.interactionMode,
  ...(task.revision === undefined ? {} : { expectedRevision: task.revision }),
});

const listed = (
  service: ScheduledTaskService.ScheduledTaskService["Service"],
  id: ScheduledTaskId,
) =>
  service.list().pipe(
    Effect.map(({ tasks }) => {
      const task = tasks.find((candidate) => candidate.id === id);
      assert.isDefined(task);
      return task!;
    }),
  );

it.effect("a save from a form opened before a pause is refused and the task stays paused", () =>
  withService((service) =>
    Effect.gen(function* () {
      const { task: opened } = yield* service.upsert(daily);
      assert.isString(opened.revision);
      const { task: paused } = yield* service.setEnabled({ id: opened.id, enabled: false });
      const afterPause = yield* listed(service, opened.id);
      // The pause's own result names the revision a fresh read reports.
      assert.strictEqual(paused.revision, afterPause.revision);
      assert.notStrictEqual(afterPause.revision, opened.revision);

      const refused = yield* service
        .upsert({ ...editOf(opened), title: "Daily digest, renamed" })
        .pipe(Effect.flip);
      assert.strictEqual(refused.reason, SCHEDULED_TASK_CHANGED_ELSEWHERE);
      assert.strictEqual(refused.taskId, opened.id);

      const after = yield* listed(service, opened.id);
      assert.isFalse(after.enabled);
      assert.isNull(after.nextRunAt);
      assert.strictEqual(after.title, daily.title);

      // A form that reads the paused task saves over it, and keeps it paused.
      const { task: saved } = yield* service.upsert({
        ...editOf(after),
        title: "Daily digest, renamed",
      });
      assert.strictEqual(saved.title, "Daily digest, renamed");
      assert.isFalse(saved.enabled);
    }),
  ),
);

it.effect("a save from a form opened before another edit is refused", () =>
  withService((service) =>
    Effect.gen(function* () {
      const { task: opened } = yield* service.upsert(daily);
      yield* service.upsert({ ...editOf(opened), prompt: "Summarize yesterday's failures" });
      const refused = yield* service
        .upsert({ ...editOf(opened), title: "Renamed" })
        .pipe(Effect.flip);
      assert.strictEqual(refused.reason, SCHEDULED_TASK_CHANGED_ELSEWHERE);
      const after = yield* listed(service, opened.id);
      assert.strictEqual(after.prompt, "Summarize yesterday's failures");
      assert.strictEqual(after.title, daily.title);
    }),
  ),
);

it.effect("runs, and the thread a first run binds, do not refuse an edit", () =>
  withService((service) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const { task: opened } = yield* service.upsert({ ...daily, threadMode: "continue" });
      assert.isNull(opened.threadId);
      // A run finished while the form was open, and bound the task's first thread.
      yield* sql`
        UPDATE scheduled_tasks
        SET thread_id = ${threadA}, run_count = 3, last_run_status = 'succeeded',
            last_run_at = '2026-12-01T07:30:00.000Z', updated_at = '2026-12-01T07:31:00.000Z'
        WHERE task_id = ${opened.id}
      `;
      const { task: saved } = yield* service.upsert({ ...editOf(opened), title: "Renamed" });
      assert.strictEqual(saved.title, "Renamed");
      assert.strictEqual(saved.threadId, threadA);
      assert.strictEqual(saved.runCount, 3);
      assert.strictEqual(saved.lastRunStatus, "succeeded");
    }),
  ),
);

it.effect("a save that read one thread is refused once the task moved to another", () =>
  withService((service) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const { task: opened } = yield* service.upsert({ ...daily, threadId: threadA });
      yield* sql`UPDATE scheduled_tasks SET thread_id = ${threadB} WHERE task_id = ${opened.id}`;
      const refused = yield* service
        .upsert({ ...editOf(opened), title: "Renamed" })
        .pipe(Effect.flip);
      assert.strictEqual(refused.reason, SCHEDULED_TASK_CHANGED_ELSEWHERE);
      const after = yield* listed(service, opened.id);
      assert.strictEqual(after.threadId, threadB);
      assert.strictEqual(after.title, daily.title);
    }),
  ),
);

it.effect("a save from a form opened before a delete does not bring the task back", () =>
  withService((service) =>
    Effect.gen(function* () {
      const { task: opened } = yield* service.upsert(daily);
      yield* service.delete({ id: opened.id });
      // Even without requireExisting, a save that read the task never recreates it.
      const { requireExisting: _requireExisting, ...edit } = editOf(opened);
      const refused = yield* service.upsert(edit).pipe(Effect.flip);
      assert.strictEqual(refused.message, "Schedule task not found.");
      const { tasks } = yield* service.list();
      assert.deepStrictEqual(
        tasks.map((task) => task.id),
        [],
      );
    }),
  ),
);

it.effect("a pause that lands while a save is in flight still refuses the save", () =>
  withService((service, hooks) =>
    Effect.gen(function* () {
      const { task: opened } = yield* service.upsert(daily);
      // Pause the task after the save's first check has passed, just before it writes.
      hooks.beforeWorkspace = service
        .setEnabled({ id: opened.id, enabled: false })
        .pipe(Effect.asVoid, Effect.orDie);
      const refused = yield* service
        .upsert({
          ...editOf(opened),
          title: "Renamed",
          workspaceStrategy: { type: "worktree", baseRef: "main" },
        })
        .pipe(Effect.flip);
      hooks.beforeWorkspace = Effect.void;
      assert.strictEqual(refused.reason, SCHEDULED_TASK_CHANGED_ELSEWHERE);
      const after = yield* listed(service, opened.id);
      assert.isFalse(after.enabled);
      assert.strictEqual(after.title, daily.title);
    }),
  ),
);

it.effect("a refused webhook save does not spend the secret it carries", () =>
  withService((service, hooks) =>
    Effect.gen(function* () {
      const { task: opened } = yield* service.upsert({
        ...daily,
        schedule: { type: "webhook", signature: null },
      });
      yield* service.setEnabled({ id: opened.id, enabled: false });
      const refused = yield* service
        .upsert({
          ...editOf(opened),
          schedule: {
            type: "webhook",
            signature: {
              header: "x-hub-signature-256",
              encoding: "hex",
              prefix: "sha256=",
              secretRef: SecretRef.make("secret-ref:synthetic"),
            },
          },
        })
        .pipe(Effect.flip);
      assert.strictEqual(refused.reason, SCHEDULED_TASK_CHANGED_ELSEWHERE);
      assert.strictEqual(hooks.consumedSecrets, 0);
      assert.isFalse((yield* listed(service, opened.id)).webhook?.hasSecret ?? true);
    }),
  ),
);

it.effect("saves that carry no revision behave as before", () =>
  withService((service) =>
    Effect.gen(function* () {
      const { task: opened } = yield* service.upsert(daily);
      yield* service.setEnabled({ id: opened.id, enabled: false });
      const { expectedRevision: _expectedRevision, ...legacy } = editOf(opened);
      const { task: saved } = yield* service.upsert({ ...legacy, title: "Renamed" });
      // Older clients and agents send none; their save is not checked.
      assert.strictEqual(saved.title, "Renamed");
      assert.isTrue(saved.enabled);
    }),
  ),
);
