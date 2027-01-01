import { assert, it } from "@effect/vitest";
import { EventId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as EventSink from "../EventSink.ts";
import * as EventStore from "../EventStore.ts";
import * as LegacyV1ThreadImporter from "./LegacyV1ThreadImporter.ts";
import * as ProjectionReplay from "../../../testkit/ProjectionReplay.ts";
import * as ProjectionStore from "../ProjectionStore.ts";

import { layerReaderDatabase } from "../../persistence/testkit/SqliteRouting.ts";

const layerDatabase = layerReaderDatabase;
const layerEventStoreProvided = EventStore.layer.pipe(Layer.provideMerge(layerDatabase));
const layerProjectionStoreProvided = ProjectionStore.layer.pipe(
  Layer.provide(NodeCrypto.layerDigest),
  Layer.provideMerge(layerDatabase),
);
const layerStoresProvided = Layer.mergeAll(
  layerDatabase,
  layerEventStoreProvided,
  layerProjectionStoreProvided,
);
const layerEventSinkProvided = EventSink.layer.pipe(Layer.provide(layerStoresProvided));
const layerImporterProvided = LegacyV1ThreadImporter.layer.pipe(
  Layer.provide(Layer.mergeAll(layerStoresProvided, layerEventSinkProvided)),
);
const layerProjectionReplayProvided = ProjectionReplay.layer.pipe(
  Layer.provide(layerStoresProvided),
);
const layerTest = Layer.mergeAll(
  layerStoresProvided,
  layerEventSinkProvided,
  layerImporterProvided,
  layerProjectionReplayProvided,
);

it.effect.each(
  [true, false].map((missing) => ({
    caseTitle: missing
      ? "repairs an opt-out missing from otherwise complete imported metadata"
      : "preserves an explicit V2 auto-settle choice during metadata repair",
    missing,
  })),
)("$caseTitle", ({ missing }) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const importer = yield* LegacyV1ThreadImporter.LegacyV1ThreadImporter;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const maintenance = yield* ProjectionReplay.ProjectionReplay;
    const eventSink = yield* EventSink.EventSinkV2;
    const threadId = ThreadId.make(`thread:legacy-opt-out:${missing}`);
    const optOut = "2026-01-02T00:00:00.000Z";
    yield* sql`
            INSERT INTO projection_projects (
              project_id, title, workspace_root, scripts_json, created_at, updated_at
            ) VALUES (
              ${`project:legacy-opt-out:${missing}`}, 'Legacy project', '/tmp/legacy-opt-out',
              '[]', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'
            )
          `;
    yield* sql`
            INSERT INTO projection_threads (
              thread_id, project_id, title, model_selection_json, runtime_mode,
              interaction_mode, created_at, updated_at, auto_settle_disabled_at
            ) VALUES (
              ${threadId}, ${`project:legacy-opt-out:${missing}`}, 'Original title',
              '{"instanceId":"codex","model":"gpt-5.4"}', 'full-access', 'default',
              '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', ${optOut}
            )
          `;
    yield* importer.reconcileShells;
    const imported = yield* projections.getThreadProjection(threadId);
    const edited: {
      -readonly [K in keyof typeof imported.thread]: (typeof imported.thread)[K];
    } = {
      ...imported.thread,
      title: "Renamed in V2",
      autoSettleDisabledAt: null,
    };
    if (missing) delete edited.autoSettleDisabledAt;
    yield* eventSink.write({
      events: [
        {
          id: EventId.make(`metadata:opt-out:${missing}`),
          type: "thread.metadata-updated",
          threadId,
          providerInstanceId: edited.providerInstanceId,
          occurredAt: DateTime.makeUnsafe("2026-01-03T00:00:00.000Z"),
          payload: edited,
        },
      ],
    });
    assert.deepStrictEqual(yield* importer.reconcileShells, {
      importedThreadCount: missing ? 1 : 0,
      importedMessageCount: 0,
    });
    const repaired = yield* projections.getThreadProjection(threadId);
    assert.equal(repaired.thread.title, "Renamed in V2");
    assert.equal(
      repaired.thread.autoSettleDisabledAt === null
        ? null
        : DateTime.formatIso(repaired.thread.autoSettleDisabledAt!),
      missing ? optOut : null,
    );
    assert.deepStrictEqual(yield* importer.reconcileShells, {
      importedThreadCount: 0,
      importedMessageCount: 0,
    });
    assert.isTrue((yield* maintenance.rebuild).valid);
    assert.deepStrictEqual(
      (yield* projections.getThreadProjection(threadId)).thread,
      repaired.thread,
    );
  }).pipe(Effect.provide(layerTest)),
);

it.effect("retrieves the oldest of 501 imported legacy activities through the timeline", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const importer = yield* LegacyV1ThreadImporter.LegacyV1ThreadImporter;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threadId = ThreadId.make("thread:legacy-scoped-reader");
    const now = "2026-04-01T00:00:00.000Z";
    yield* sql`
      INSERT INTO projection_projects (
        project_id, title, workspace_root, scripts_json, created_at, updated_at
      ) VALUES (
        'project:legacy-scoped-reader', 'Legacy project', '/tmp/legacy-scoped-reader',
        '[]', ${now}, ${now}
      )
    `;
    yield* sql`
      INSERT INTO projection_threads (
        thread_id, project_id, title, model_selection_json, runtime_mode,
        interaction_mode, created_at, updated_at
      ) VALUES (
        ${threadId}, 'project:legacy-scoped-reader', 'Long thread',
        '{"instanceId":"codex","model":"gpt-5.4"}', 'full-access', 'default',
        ${now}, ${now}
      )
    `;
    for (let index = 0; index < 501; index++) {
      yield* sql`
        INSERT INTO projection_thread_activities (
          activity_id, thread_id, turn_id, tone, kind, summary, payload_json, sequence, created_at
        ) VALUES (
          ${"review-tool-" + index}, ${threadId}, NULL, 'tool', 'tool.completed',
          ${"Result " + index}, '{}', ${index + 10}, ${now}
        )
      `;
    }
    const source = yield* sql<{ readonly count: number }>`
      SELECT COUNT(*) AS count FROM projection_thread_activities WHERE thread_id = ${threadId}
    `;
    yield* Effect.logInfo("Legacy 501 source SQL", source);
    assert.strictEqual(source[0]?.count, 501);
    yield* importer.reconcileShells;
    yield* importer.ensureTranscript(threadId);
    const imported = yield* projections.getThreadProjection(threadId);
    assert.lengthOf(imported.turnItems, 501);
    const oldest = imported.turnItems.find(
      (item) => item.id === "migration:v1:history:activity:review-tool-0",
    );
    yield* Effect.logInfo("Legacy 501 imported oldest item", oldest);
    assert.isDefined(oldest);
    const page = yield* projections.getTimelinePage(threadId, {
      view: "activity",
      itemId: oldest!.id,
      limit: 1,
    });
    assert.strictEqual(page.totalItems, 501);
    assert.strictEqual(page.items.length, 1);
    assert.strictEqual(page.items[0]?.sourceItemId, "migration:v1:history:activity:review-tool-0");
    assert.include(JSON.stringify(page.items[0]!.item), "Result 0");
  }).pipe(Effect.provide(layerTest)),
);
