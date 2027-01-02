// oxlint-disable effecttsgo/node-builtin-import -- Vitest runs this before any Effect runtime.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import type { TestProject } from "vite-plus/test/node";

import { IMAGE_PATH } from "./databaseImage.ts";

const SERVER = NodePath.join(import.meta.dirname, "..");
// The migrations and everything of the server's they import, and the client that opens the database.
const SOURCES = [
  NodePath.join(SERVER, "persistence"),
  NodePath.join(SERVER, "orchestration-v2"),
  NodePath.join(SERVER, "../../../packages/shared/src/nodeSqliteClient.ts"),
  NodePath.join(SERVER, "../../../packages/shared/src/scientSqliteHistory.ts"),
];

let ownsImage = false;

export function migrationSourcesKey(sources = SOURCES) {
  const hash = NodeCrypto.createHash("sha256");
  for (const source of sources) {
    const files = NodeFS.statSync(source).isDirectory()
      ? NodeFS.readdirSync(source, { recursive: true, encoding: "utf8" })
          .filter((file) => file.endsWith(".ts") && !file.includes(".test."))
          .toSorted()
          .map((file) => NodePath.join(source, file))
      : [source];
    for (const file of files) {
      hash.update(`${file}\0`);
      hash.update(NodeFS.readFileSync(file));
    }
  }
  return hash.digest("hex").slice(0, 16);
}

/**
 * The first test file to need a migrated database saves it here for the run's other processes, each
 * of which opens its own copy. It is deleted with the run, and a rerun after an edit gets a new name.
 */
export default function setup(project: TestProject) {
  // Each project of a run calls this. A path this process inherited belongs to another run.
  if (ownsImage) return;
  ownsImage = true;
  const inherited = process.env[IMAGE_PATH];
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-test-database-"));
  const name = () => {
    process.env[IMAGE_PATH] = NodePath.join(directory, `${migrationSourcesKey()}.sqlite`);
  };
  name();
  project.onTestsRerun(name);
  return () => {
    ownsImage = false;
    if (inherited === undefined) delete process.env[IMAGE_PATH];
    else process.env[IMAGE_PATH] = inherited;
    NodeFS.rmSync(directory, { recursive: true, force: true });
  };
}
