// oxlint-disable effecttsgo/node-builtin-import -- reason not recorded before the move to Oxlint
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { initializeV2Database } from "./initializeV2Database.ts";
import { refreshLegacyV1Snapshot } from "./refreshLegacyV1Snapshot.ts";

it.effect("never falls back from development state to a sibling userdata V1 database", () => {
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-v2-isolation-"));
  const destinationPath = NodePath.join(directory, "scient-next-dev", "statev2.sqlite");
  const unrelatedSourcePath = NodePath.join(directory, "userdata", "state.sqlite");
  NodeFS.mkdirSync(NodePath.dirname(unrelatedSourcePath), { recursive: true });
  // An attempted read would fail; this synthetic other profile is not an import source.
  NodeFS.writeFileSync(unrelatedSourcePath, "Unrelated profile must not be opened");
  return Effect.gen(function* () {
    yield* initializeV2Database(destinationPath);
    assert.equal(yield* refreshLegacyV1Snapshot(destinationPath), 0);
    assert.isFalse(NodeFS.existsSync(destinationPath));
    assert.equal(
      NodeFS.readFileSync(unrelatedSourcePath, "utf8"),
      "Unrelated profile must not be opened",
    );
  }).pipe(
    Effect.provide(NodeServices.layer),
    Effect.ensuring(Effect.sync(() => NodeFS.rmSync(directory, { recursive: true, force: true }))),
  );
});

it.effect(
  "publishes one snapshot under concurrent startup and restores independent V1/V2 work",
  () => {
    const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-v2-recovery-"));
    const sourcePath = NodePath.join(directory, "state.sqlite");
    const destinationPath = NodePath.join(directory, "statev2.sqlite");
    const source = new NodeSqlite.DatabaseSync(sourcePath);
    source.exec(
      "CREATE TABLE messages(text TEXT); INSERT INTO messages VALUES ('legacy conversation')",
    );
    source.close();
    return Effect.gen(function* () {
      yield* Effect.all(
        [initializeV2Database(destinationPath), initializeV2Database(destinationPath)],
        { concurrency: 2 },
      );
      const v1 = new NodeSqlite.DatabaseSync(sourcePath);
      const v2 = new NodeSqlite.DatabaseSync(destinationPath);
      try {
        v1.exec("INSERT INTO messages VALUES ('continued in V1')");
        v2.exec("INSERT INTO messages VALUES ('continued in V2')");
        const recovery = NodePath.join(directory, "recovery");
        NodeFS.mkdirSync(recovery);
        yield* Effect.promise(() => NodeSqlite.backup(v1, NodePath.join(recovery, "state.sqlite")));
        yield* Effect.promise(() =>
          NodeSqlite.backup(v2, NodePath.join(recovery, "statev2.sqlite")),
        );
        v2.exec("INSERT INTO messages VALUES ('after backup')");
        yield* initializeV2Database(NodePath.join(recovery, "statev2.sqlite"));
        const restoredV1 = new NodeSqlite.DatabaseSync(NodePath.join(recovery, "state.sqlite"), {
          readOnly: true,
        });
        const restoredV2 = new NodeSqlite.DatabaseSync(NodePath.join(recovery, "statev2.sqlite"), {
          readOnly: true,
        });
        try {
          assert.deepEqual(
            restoredV1
              .prepare("SELECT text FROM messages ORDER BY rowid")
              .all()
              .map((row) => row.text),
            ["legacy conversation", "continued in V1"],
          );
          assert.deepEqual(
            restoredV2
              .prepare("SELECT text FROM messages ORDER BY rowid")
              .all()
              .map((row) => row.text),
            ["legacy conversation", "continued in V2"],
          );
          assert.equal(restoredV1.prepare("PRAGMA integrity_check").get()?.integrity_check, "ok");
          assert.equal(restoredV2.prepare("PRAGMA integrity_check").get()?.integrity_check, "ok");
          assert.deepEqual(
            v2
              .prepare("SELECT text FROM messages ORDER BY rowid")
              .all()
              .map((row) => row.text),
            ["legacy conversation", "continued in V2", "after backup"],
          );
        } finally {
          restoredV1.close();
          restoredV2.close();
        }
      } finally {
        v1.close();
        v2.close();
      }
    }).pipe(
      Effect.provide(NodeServices.layer),
      Effect.ensuring(
        Effect.sync(() => NodeFS.rmSync(directory, { recursive: true, force: true })),
      ),
    );
  },
);
