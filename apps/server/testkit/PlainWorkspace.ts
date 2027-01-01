import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

/**
 * A folder outside Git, for a test that reads no checkpoint. In `checkpointWorkspace` every turn
 * runs Git about a dozen times to capture one.
 */
export const plainWorkspace = Effect.fnUntraced(function* (name: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.makeTempDirectoryScoped({ prefix: `scient-plain-${name}-` });
}, Effect.provide(NodeServices.layer));
