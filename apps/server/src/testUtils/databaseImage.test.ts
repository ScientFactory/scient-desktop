// oxlint-disable effecttsgo/node-builtin-import -- the setup runs before any Effect runtime.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import type { TestProject } from "vite-plus/test/node";

import { layerMemoryMigratedHere } from "../persistence/Sqlite.ts";
import setup, { migrationSourcesKey } from "./databaseImage.globalSetup.ts";
import { databaseImage, IMAGE_PATH } from "./databaseImage.ts";

const project = { onTestsRerun: () => {} } as unknown as TestProject;

it("gives a run its own database file, whatever path it inherited, and removes only its own", () => {
  const runs = process.env[IMAGE_PATH];
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-inherited-image-"));
  const inherited = NodePath.join(directory, "inherited.sqlite");
  NodeFS.writeFileSync(inherited, "another run's database");
  try {
    process.env[IMAGE_PATH] = inherited;
    const stop = setup(project);
    const own = process.env[IMAGE_PATH];
    expect(own).not.toBe(inherited);
    expect(databaseImage.read()).toBeUndefined();
    databaseImage.publish(Buffer.from("this run's database"));
    // Each later project of the run keeps the same file.
    expect(setup(project)).toBeUndefined();
    expect(process.env[IMAGE_PATH]).toBe(own);
    expect(Buffer.from(databaseImage.read()!).toString()).toBe("this run's database");
    expect(NodeFS.readdirSync(NodePath.dirname(own))).toEqual([NodePath.basename(own)]);

    stop!();
    expect(process.env[IMAGE_PATH]).toBe(inherited);
    expect(NodeFS.existsSync(NodePath.dirname(own))).toBe(false);
    expect(NodeFS.readFileSync(inherited, "utf8")).toBe("another run's database");
  } finally {
    process.env[IMAGE_PATH] = runs;
    NodeFS.rmSync(directory, { recursive: true, force: true });
  }
});

it("names the file by the migrations, so an edited one is never opened", () => {
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-migration-key-"));
  const write = (name: string, text: string) => {
    NodeFS.mkdirSync(NodePath.join(directory, "Migrations"), { recursive: true });
    NodeFS.writeFileSync(NodePath.join(directory, "Migrations", name), text);
    return migrationSourcesKey([directory]);
  };
  try {
    const first = write("001_First.ts", "one");
    expect(write("001_First.test.ts", "its test")).toBe(first);
    expect(write("001_First.ts", "two")).not.toBe(first);
    expect(write("001_First.ts", "one")).toBe(first);
    expect(write("002_Second.ts", "")).not.toBe(first);
  } finally {
    NodeFS.rmSync(directory, { recursive: true, force: true });
  }
  expect(migrationSourcesKey()).not.toBe(migrationSourcesKey([]));
});

it.effect("never opens the image for the tests of the migrations themselves", () => {
  const runs = process.env[IMAGE_PATH];
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-broken-image-"));
  const broken = NodePath.join(directory, "broken.sqlite");
  NodeFS.writeFileSync(broken, "not a database");
  process.env[IMAGE_PATH] = broken;
  return Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    expect((yield* sql`SELECT name FROM scient_schema_migrations`).length).toBeGreaterThan(0);
    expect(NodeFS.readFileSync(broken, "utf8")).toBe("not a database");
  }).pipe(
    Effect.provide(layerMemoryMigratedHere),
    Effect.ensuring(
      Effect.sync(() => {
        process.env[IMAGE_PATH] = runs;
        NodeFS.rmSync(directory, { recursive: true, force: true });
      }),
    ),
  );
});
