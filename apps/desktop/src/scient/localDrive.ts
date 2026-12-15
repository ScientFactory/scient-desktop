import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as HostProcess from "@t3tools/shared/HostProcess";

// Inspect mount points only. Never enumerate files in a Drive or follow a custom remote path.
export const localDriveFolder = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  const platform = yield* HostProcess.Platform;
  const directory = (candidate: string) =>
    fs.stat(candidate).pipe(
      Effect.map((info) => info.type === "Directory"),
      Effect.orElseSucceed(() => false),
    );
  if (platform === "darwin") {
    const storage = path.join(home, "Library", "CloudStorage");
    const names = yield* fs.readDirectory(storage).pipe(Effect.orElseSucceed(() => []));
    const mounts = names.filter((name) => /^GoogleDrive-.+/.test(name));
    const roots = yield* Effect.filter(
      mounts.map((name) => path.join(storage, name)),
      directory,
    );
    // With multiple signed-in accounts, let the user choose one in Finder.
    if (roots.length > 1) return storage;
    if (roots[0]) return roots[0];
  }
  const mirrored = path.join(home, "Google Drive");
  if (yield* directory(mirrored)) return mirrored;
  if (platform === "linux") {
    for (const name of ["GoogleDrive", "google-drive"]) {
      const mount = path.join(home, name);
      if (yield* directory(mount)) return mount;
    }
  }
  if (platform === "win32" && (yield* directory("G:\\My Drive"))) return "G:\\My Drive";
  return null;
});
