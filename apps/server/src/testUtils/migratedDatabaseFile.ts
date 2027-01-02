import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { databaseImage } from "./databaseImage.ts";

/** Puts a copy of the run's migrated database at `path`, unless a file is there. */
export const seedMigratedDatabase = Effect.fnUntraced(function* (path: string) {
  const fs = yield* FileSystem.FileSystem;
  const nodePath = yield* Path.Path;
  if (yield* fs.exists(path)) return;
  // The run's first database saves the image.
  if (databaseImage.read() === undefined)
    yield* Effect.scoped(Layer.build(SqlitePersistence.layerMemory));
  const image = databaseImage.read();
  if (image === undefined) return;
  yield* fs.makeDirectory(nodePath.dirname(path), { recursive: true });
  yield* fs.writeFile(path, image);
});

/**
 * `SqlitePersistence.layerFromPath`, where a missing file starts as its own copy of the run's
 * migrated database. Not for tests of migration, upgrade or recovery.
 */
export const layerFromMigratedPath = (path: string) =>
  Layer.unwrap(seedMigratedDatabase(path).pipe(Effect.as(SqlitePersistence.layerFromPath(path))));
