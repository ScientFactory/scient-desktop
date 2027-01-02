// oxlint-disable effecttsgo/node-builtin-import -- reason not recorded before the move to Oxlint
import * as NodeFSP from "node:fs/promises";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import { afterAll } from "vite-plus/test";
import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { seedMigratedDatabase } from "./migratedDatabaseFile.ts";

let migratedTemplate: Promise<string> | undefined;
// Recorded as soon as it exists, so a failed migration still removes it.
let migratedTemplateBase: string | undefined;
/**
 * Fixtures copy this database only after the production migration layer has closed its connections.
 */
export const migratedDatabase = (config: ServerConfig.ServerConfig["Service"]) =>
  Effect.promise(() => {
    migratedTemplate ??= Effect.runPromise(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const base = yield* fs.makeTempDirectory({ prefix: "t3-router-database-" });
        migratedTemplateBase = base;
        const paths = yield* ServerConfig.deriveServerPaths(base, config.devUrl);
        yield* fs.makeDirectory(paths.stateDir, { recursive: true });
        yield* seedMigratedDatabase(paths.dbPath);
        yield* Effect.scoped(
          Layer.build(SqlitePersistence.layerConfig).pipe(
            Effect.provide(ServerConfig.layer({ ...config, baseDir: base, ...paths })),
          ),
        );
        return paths.dbPath;
      }).pipe(Effect.provide(NodeServices.layer)),
    );
    return migratedTemplate;
  });

/** Disposable replacement for layerMemory; each layer build owns a separate writable copy. */
export const freshMigratedDatabaseLayer = (prefix: string) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const config = yield* ServerConfig.ServerConfig;
      yield* fs.copyFile(yield* migratedDatabase(config), config.dbPath);
      return NodeSqliteClient.layer({ filename: config.dbPath });
    }),
  ).pipe(
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix })),
    Layer.provide(NodeServices.layer),
  );

afterAll(async () => {
  migratedTemplate = undefined;
  if (migratedTemplateBase)
    await NodeFSP.rm(migratedTemplateBase, { recursive: true, force: true });
  migratedTemplateBase = undefined;
});
