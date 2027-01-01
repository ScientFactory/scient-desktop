import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../../../persistence/Migrations.ts";
import { layerMemoryMigratedHere } from "../../../persistence/Sqlite.ts";
import * as EventStore from "../../EventStore.ts";
import * as ProjectStore from "../../ProjectStore.ts";
import * as ProjectionStore from "../../ProjectionStore.ts";
import { runScientMigrations } from "../scientMigrator.ts";

const outerRuntime = Layer.mergeAll(
  EventStore.layer,
  ProjectStore.layer,
  ProjectionStore.layer,
).pipe(Layer.provideMerge(layerMemoryMigratedHere));

const seedProject = (sql: SqlClient.SqlClient, id: string) => sql`
  INSERT INTO projection_projects (
    project_id, title, workspace_root, scripts_json, created_at, updated_at
  ) VALUES (${id}, ${id}, ${`/fixture/${id}`}, '[]', '2026-10-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z')
`;

const snapshot = (sql: SqlClient.SqlClient) =>
  Effect.gen(function* () {
    return {
      projects: yield* sql`SELECT * FROM projection_projects`,
      events: yield* sql`SELECT stream_id, event_type FROM orchestration_events ORDER BY sequence`,
      stamps: yield* sql`SELECT projection_name FROM orchestration_v2_projection_metadata
        WHERE projection_name LIKE 'project-workspace-authority:%'`,
    };
  });

it.layer(outerRuntime)("Scient migration 19", (it) => {
  it.effect(
    "uses the migration database even when another database already has cached stores",
    () =>
      Effect.gen(function* () {
        const outer = yield* SqlClient.SqlClient;
        yield* seedProject(outer, "outer");
        const before = yield* snapshot(outer);

        const target = yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* runMigrations();
          yield* seedProject(sql, "target");
          yield* runScientMigrations(sql);
          return yield* snapshot(sql);
        }).pipe(Effect.provide(Layer.fresh(NodeSqliteClient.layer({ filename: ":memory:" }))));

        assert.deepEqual(
          { outer: yield* snapshot(outer), events: target.events, stamps: target.stamps },
          {
            outer: before,
            events: [
              { stream_id: "target", event_type: "project.created" },
              { stream_id: "target", event_type: "project.meta-updated" },
            ],
            stamps: [
              { projection_name: 'project-workspace-authority:["target","/fixture/target"]' },
            ],
          },
        );
      }),
  );
});
