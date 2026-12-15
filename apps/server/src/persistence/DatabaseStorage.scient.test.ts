import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as ProjectionMaintenance from "../orchestration-v2/ProjectionMaintenance.ts";
import * as ServerConfig from "../config.ts";
import * as DatabaseStorage from "./DatabaseStorage.ts";
import * as Sqlite from "./Sqlite.ts";

const layer = DatabaseStorage.layer.pipe(
  Layer.provide(ProjectionMaintenance.layer),
  Layer.provideMerge(Sqlite.layerConfig),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "history-pause-" })),
  Layer.provide(NodeServices.layer),
);

it.live("honors a persisted pause and resumes cleanup through the existing storage service", () =>
  Effect.gen(function* () {
    const storage = yield* DatabaseStorage.DatabaseStorage;
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO orchestration_v2_projection_turn_items(turn_item_id,thread_id,ordinal,type,status,updated_at,payload_json,inline_work_output)
 VALUES ('a','t',1,'command_execution','completed','now',${JSON.stringify({ type: "command_execution", input: "ls", output: "abc".repeat(5000) })},0)`;
    yield* storage.optimizeHistory("pause");
    const paused = yield* storage.status.pipe(Stream.runHead);
    assert.isTrue(paused._tag === "Some" && paused.value?.history?.activity === "paused");
    assert.deepEqual(yield* sql`SELECT cursor FROM scient_storage_progress WHERE job='paused'`, [
      { cursor: 1 },
    ]);
    assert.deepEqual(yield* sql`SELECT scient_packed FROM orchestration_v2_projection_turn_items`, [
      { scient_packed: null },
    ]);
    yield* storage.optimizeHistory("optimize");

    const status = yield* storage.status.pipe(
      Stream.filter((s) => s?.history?.activity === "complete"),
      Stream.runHead,
    );
    assert.equal(status._tag, "Some");
    assert.deepEqual(
      yield* sql`SELECT converted FROM scient_storage_progress WHERE job='turn_items'`,
      [{ converted: 1 }],
    );
    // Simulate an offline repair moving new work behind the scan cursor.
    yield* sql`DELETE FROM orchestration_v2_projection_turn_items`;
    yield* sql`INSERT INTO orchestration_v2_projection_turn_items(turn_item_id,thread_id,ordinal,type,status,updated_at,payload_json,inline_work_output)
      VALUES ('moved','t',2,'command_execution','completed','now',${JSON.stringify({ type: "command_execution", output: "x".repeat(20000) })},0)`;
    yield* storage.optimizeHistory("optimize");
    yield* storage.status.pipe(
      Stream.filter((s) => s?.history?.activity === "complete"),
      Stream.runHead,
    );
    assert.deepEqual(
      yield* sql`SELECT converted FROM scient_storage_progress WHERE job='turn_items'`,
      [{ converted: 2 }],
    );
  }).pipe(Effect.provide(layer)),
);
