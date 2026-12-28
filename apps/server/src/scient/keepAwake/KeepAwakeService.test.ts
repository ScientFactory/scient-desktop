import { assert, describe, it } from "@effect/vitest";
import { ProviderSessionId, ProviderThreadId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as Sqlite from "../../persistence/Sqlite.ts";
import { ProjectionStoreV2 } from "../../orchestration-v2/ProjectionStore.ts";
import { ProviderSessionManagerV2 } from "../../orchestration-v2/ProviderSessionManager.ts";
import { KeepAwakeService, layer } from "./KeepAwakeService.ts";

const threadId = ThreadId.make("thread");
const providerThreadId = ProviderThreadId.make("provider-thread");
const sessionId = ProviderSessionId.make("session");

const runningThread = (startedAtMs: number) =>
  ({
    id: threadId,
    archivedAt: null,
    deletedAt: null,
    status: "running",
    activityRunStatus: "running",
    activityRunStartedAt: DateTime.makeUnsafe(startedAtMs),
    activeProviderThreadId: providerThreadId,
    pendingRuntimeRequest: null,
    pendingBackgroundTasks: [],
  }) as unknown as OrchestrationV2ThreadShell;

const serviceLayer = (shell: OrchestrationV2ThreadShell, sessionLive: boolean, mayBeLive = true) =>
  layer.pipe(
    Layer.provideMerge(Sqlite.layerMemory),
    Layer.provide(
      Layer.mock(ProjectionStoreV2, {
        listActiveShellIndex: () =>
          Effect.succeed([
            { id: threadId, mayBeLive, lineage: { relationshipToParent: null } },
          ] as never),
        getShellSnapshot: () => Effect.succeed({ threads: [shell] } as never),
        getThreadRecords: () =>
          Effect.succeed({
            providerThreads: [{ id: providerThreadId, providerSessionId: sessionId }],
          } as never),
      }),
    ),
    Layer.provide(
      Layer.mock(ProviderSessionManagerV2, { isLive: () => Effect.succeed(sessionLive) }),
    ),
  );

const work = (shell: OrchestrationV2ThreadShell, sessionLive: boolean) =>
  Effect.flatMap(KeepAwakeService, (service) => service.work).pipe(
    Effect.provide(serviceLayer(shell, sessionLive)),
  );

const LONG_AGO = -60 * 60 * 1000;

describe("KeepAwakeService", () => {
  it.effect("holds an otherwise idle thread until its native subagent finishes", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const service = yield* KeepAwakeService;
      const at = "2026-12-27T00:00:00.000Z";
      yield* sql`INSERT INTO orchestration_v2_projection_threads (
        thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
        created_at, updated_at, payload_json
      ) VALUES (${threadId}, 'project', 'agent', 'claudeAgent', 'full-access', 'default',
        ${at}, ${at}, '{}')`;
      yield* sql`INSERT INTO orchestration_v2_projection_subagents (
        subagent_id, thread_id, parent_node_id, provider, origin, status, updated_at, payload_json
      ) VALUES ('agent', ${threadId}, 'node', 'claudeAgent', 'provider_native', 'running', ${at}, '{}')`;
      assert.isTrue(yield* service.anyWorking);
      assert.deepEqual((yield* service.work).working, [threadId]);
      yield* sql`UPDATE orchestration_v2_projection_subagents SET status = 'completed' WHERE subagent_id = 'agent'`;
      assert.isFalse(yield* service.anyWorking);
      assert.deepEqual((yield* service.work).working, []);
    }).pipe(
      Effect.provide(
        serviceLayer(
          {
            ...runningThread(LONG_AGO),
            status: "idle",
            activityRunStatus: null,
            activityRunStartedAt: null,
          },
          true,
          false,
        ),
      ),
    ),
  );

  it.effect("counts a long silent run while its provider session lives", () =>
    Effect.gen(function* () {
      const result = yield* work(runningThread(LONG_AGO), true);
      assert.deepEqual(result, { working: [threadId], waiting: [] });
    }),
  );

  it.effect("stops counting a saved run with no session behind it", () =>
    Effect.gen(function* () {
      const result = yield* work(runningThread(LONG_AGO), false);
      assert.deepEqual(result, { working: [], waiting: [threadId] });
    }),
  );

  it.effect("counts a run that is still starting its session", () =>
    Effect.gen(function* () {
      const result = yield* work(runningThread(0), false);
      assert.deepEqual(result, { working: [threadId], waiting: [] });
    }),
  );
});

// The server hold asks only whether anything works; it must answer as `work` would, with as few
// owner reads as possible.
const shellFor = (id: string, overrides: Partial<Record<string, unknown>> = {}) =>
  ({
    ...runningThread(LONG_AGO),
    id: ThreadId.make(id),
    activeProviderThreadId: ProviderThreadId.make(`provider-${id}`),
    ...overrides,
  }) as unknown as OrchestrationV2ThreadShell;

const observeMany = (
  shells: ReadonlyArray<OrchestrationV2ThreadShell>,
  live: ReadonlySet<string>,
  failingReads: ReadonlySet<string> = new Set(),
) =>
  Effect.gen(function* () {
    const provide = <A, E>(effect: Effect.Effect<A, E, KeepAwakeService>) =>
      effect.pipe(
        Effect.provide(
          layer.pipe(
            Layer.provide(Sqlite.layerMemory),
            Layer.provide(
              Layer.mock(ProjectionStoreV2, {
                listActiveShellIndex: () =>
                  Effect.succeed(
                    shells.map((shell) => ({
                      id: shell.id,
                      mayBeLive: true,
                      lineage: { relationshipToParent: null },
                    })) as never,
                  ),
                getShellSnapshot: () => Effect.succeed({ threads: shells } as never),
                getThreadRecords: (id: ThreadId) =>
                  Effect.suspend(() => {
                    if (failingReads.has(id)) return Effect.die(new Error(`read failed: ${id}`));
                    return Effect.succeed({
                      providerThreads: [
                        {
                          id: ProviderThreadId.make(`provider-${id}`),
                          providerSessionId: ProviderSessionId.make(`session-${id}`),
                        },
                      ],
                    } as never);
                  }),
              }),
            ),
            Layer.provide(
              Layer.mock(ProviderSessionManagerV2, {
                isLive: (session: ProviderSessionId) => Effect.succeed(live.has(session)),
              }),
            ),
          ),
        ),
      );
    const full = yield* provide(
      Effect.gen(function* () {
        return yield* (yield* KeepAwakeService).work;
      }),
    ).pipe(Effect.exit);
    const any = yield* provide(
      Effect.gen(function* () {
        return yield* (yield* KeepAwakeService).anyWorking;
      }),
    ).pipe(Effect.exit);
    return { full, any };
  });

describe("KeepAwakeService.anyWorking", () => {
  it.effect("answers exactly as work would, for every mix of threads", () =>
    Effect.gen(function* () {
      const finished = shellFor("finished", {
        activityRunStatus: null,
        activityRunStartedAt: null,
      });
      const asking = shellFor("asking", {
        pendingRuntimeRequest: { kind: "approval", blocking: true },
      });
      const cases: ReadonlyArray<
        readonly [string, ReadonlyArray<OrchestrationV2ThreadShell>, ReadonlyArray<string>]
      > = [
        ["nothing", [], []],
        ["an owned run", [shellFor("a")], ["session-a"]],
        ["a run without its session", [shellFor("a")], []],
        ["a starting run", [shellFor("a", { activityRunStartedAt: DateTime.makeUnsafe(0) })], []],
        ["unowned then owned", [shellFor("a"), shellFor("b")], ["session-b"]],
        ["finished and asking only", [finished, asking], ["session-finished", "session-asking"]],
      ];
      for (const [name, shells, live] of cases) {
        const result = yield* observeMany(shells, new Set(live));
        assert.isTrue(Exit.isSuccess(result.any) && Exit.isSuccess(result.full), name);
        if (Exit.isSuccess(result.any) && Exit.isSuccess(result.full))
          assert.strictEqual(result.any.value, result.full.value.working.length > 0, name);
      }
    }),
  );

  // A known working thread already settles the answer: a later thread's failed read can't
  // change it, so the hold takes it at once instead of retrying. A failure met first fails.
  it.effect("a failed owner read after a working thread does not delay the answer", () =>
    Effect.gen(function* () {
      const result = yield* observeMany(
        [shellFor("a"), shellFor("b")],
        new Set(["session-a"]),
        new Set(["b"]),
      );
      assert.isTrue(Exit.isFailure(result.full));
      assert.deepEqual(result.any, Exit.succeed(true));
    }),
  );

  it.effect("a failed owner read before any working thread fails the answer", () =>
    Effect.gen(function* () {
      const result = yield* observeMany(
        [shellFor("a"), shellFor("b")],
        new Set(["session-b"]),
        new Set(["a"]),
      );
      assert.isTrue(Exit.isFailure(result.any));
    }),
  );
});
