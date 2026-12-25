import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as KeepAwake from "./KeepAwake.ts";

it.effect("pull request watches do not delay provider updates", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const at = "2026-09-01T00:00:00.000Z";
    const insertThread = (
      id: string,
      watch: object | undefined,
      options: { source?: string; archived?: boolean; deleted?: boolean } = {},
    ) =>
      sql`
          INSERT INTO orchestration_v2_projection_threads (
            thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
            created_at, updated_at, archived_at, deleted_at, payload_json
          ) VALUES (
            ${id}, 'project-1', ${id}, 'codex', 'full-access', 'default', ${at}, ${at},
            ${options.archived ? at : null}, ${options.deleted ? at : null},
            ${JSON.stringify({
              pullRequests: [
                {
                  host: "github.com",
                  repository: "acme/web",
                  number: 7,
                  source: options.source ?? "manual",
                  ...(watch === undefined ? {} : { watch }),
                },
              ],
            })}
          )
        `;

    yield* insertThread("unwatched", undefined);
    yield* insertThread("waiting-on-review", { checksPending: false });
    yield* insertThread("archived", { checksPending: true }, { archived: true });
    yield* insertThread("deleted", { checksPending: true }, { deleted: true });
    yield* insertThread("dismissed", { checksPending: true }, { source: "stack-dismissed" });
    yield* sql`INSERT INTO orchestration_v2_projection_threads (
        thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
        created_at, updated_at, payload_json
      ) VALUES ('not-json', 'project-1', 'not-json', 'codex', 'full-access', 'default',
        ${at}, ${at}, 'not json')`;

    yield* insertThread("checks-unread", {});
    yield* sql`DELETE FROM orchestration_v2_projection_threads WHERE thread_id = 'checks-unread'`;

    yield* insertThread("checks-running", { checksPending: true });
    // A watched pull request runs no provider CLI, so it does not hold back provider updates.
    expect(yield* KeepAwake.hasProviderWork).toBe(false);
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("a provider thread with pending background tasks delays provider updates", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const at = "2026-09-01T00:00:00.000Z";
    const insertProviderThread = (id: string, pendingBackgroundTasks: ReadonlyArray<object>) =>
      sql`
        INSERT INTO orchestration_v2_projection_provider_threads (
          provider_thread_id, thread_id, provider, status, updated_at, payload_json
        ) VALUES (
          ${id}, ${`thread-${id}`}, 'claudeAgent', 'idle', ${at},
          ${JSON.stringify({ status: "idle", pendingBackgroundTasks })}
        )
      `;

    yield* insertProviderThread("finished", []);
    // A background command the agent does not wait on is usually a dev server.
    yield* insertProviderThread("dev-server", [
      { kind: "command", taskId: "task-0", command: "vp run dev" },
    ]);

    expect(yield* KeepAwake.hasProviderWork).toBe(false);
    yield* insertProviderThread("awaited-command", [
      { kind: "command", taskId: "task-2", command: "sleep 240", awaited: true },
    ]);
    expect(yield* KeepAwake.hasProviderWork).toBe(true);
    yield* sql`DELETE FROM orchestration_v2_projection_provider_threads WHERE provider_thread_id = 'awaited-command'`;

    // A deleted thread's tasks are never cleared, since restart recovery skips deleted threads.
    yield* sql`INSERT INTO orchestration_v2_projection_threads (
      thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
      created_at, updated_at, deleted_at, payload_json
    ) VALUES ('thread-deleted-owner', 'project-1', 'deleted', 'claudeAgent', 'full-access',
      'default', ${at}, ${at}, ${at}, '{}')`;
    yield* insertProviderThread("deleted-owner", [
      { kind: "subagent", taskId: "task-3", itemId: "item-3", runId: "run-3" },
    ]);

    // The turn has ended (no run), but a Claude background subagent is still running.
    expect(yield* KeepAwake.hasProviderWork).toBe(false);
    yield* insertProviderThread("background-agent", [
      {
        kind: "subagent",
        taskId: "task-1",
        itemId: "item-1",
        runId: "run-1",
        description: "Background agent",
      },
    ]);
    expect(yield* KeepAwake.hasProviderWork).toBe(true);
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("queued, waiting and active runs delay provider updates", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const at = "2026-09-01T00:00:00.000Z";
    const insertRun = (id: string, ordinal: number, status: string, payload = "{}") =>
      sql`
        INSERT INTO orchestration_v2_projection_runs (
          run_id, thread_id, ordinal, provider, status, requested_at, payload_json
        ) VALUES (
          ${id}, 'thread-1', ${ordinal}, 'codex', ${status}, ${at}, ${payload}
        )
      `;

    yield* insertRun("run-completed", 1, "completed");
    // A held message can sit for days, so it must not hold back provider updates.
    yield* insertRun("run-held", 100, "queued", '{"queueHeld":true}');
    expect(yield* KeepAwake.hasProviderWork).toBe(false);
    for (const [index, status] of (
      ["queued", "waiting", "preparing", "starting", "running"] as const
    ).entries()) {
      const id = `run-${status}`;
      yield* insertRun(id, 2 + index, status);
      expect(yield* KeepAwake.hasProviderWork).toBe(true);
      yield* sql`DELETE FROM orchestration_v2_projection_runs WHERE run_id = ${id}`;
    }
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);
