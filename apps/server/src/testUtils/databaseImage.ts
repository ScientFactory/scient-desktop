// oxlint-disable effecttsgo/node-builtin-import -- Tests share one file between processes.
import * as NodeFS from "node:fs";
import * as NodeWorkerThreads from "node:worker_threads";

/** Names the run's own file, for its processes. Only databaseImage.globalSetup.ts sets it. */
export const IMAGE_PATH = "SCIENT_TEST_DATABASE_IMAGE";

/** The migrated database of this test run: read once it exists, saved by the first file to need it. */
export const databaseImage = {
  read(): Uint8Array | undefined {
    try {
      return NodeFS.readFileSync(process.env[IMAGE_PATH]!);
    } catch {
      return undefined;
    }
  },
  // Renamed into place whole, so no reader sees part of one. Any writer's image will do.
  publish(image: Uint8Array) {
    const path = process.env[IMAGE_PATH]!;
    const staged = `${path}.${process.pid}-${NodeWorkerThreads.threadId}`;
    try {
      NodeFS.writeFileSync(staged, image);
      NodeFS.renameSync(staged, path);
    } catch {
      NodeFS.rmSync(staged, { force: true });
    }
  },
};
