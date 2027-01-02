// Lets `layerMemory` in persistence/Sqlite.ts open copies of the run's migrated database.
import { databaseImage } from "./databaseImage.ts";

Object.assign(globalThis, { [Symbol.for("scient.test.databaseImage")]: databaseImage });
