import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { expect } from "vite-plus/test";
import { localDriveFolder } from "./localDrive.ts";

it.effect(
  "offers a local Drive folder only when present and lets users choose between accounts",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped({ prefix: "scient-drive-" });
      const findDrive = localDriveFolder.pipe(
        Effect.provideService(HostProcess.HomeDirectory, home),
        Effect.provideService(HostProcess.Platform, "darwin"),
      );
      expect(yield* findDrive).toBeNull();
      const mirror = path.join(home, "Google Drive");
      yield* fs.makeDirectory(mirror);
      expect(yield* findDrive).toBe(mirror);
      const storage = path.join(home, "Library", "CloudStorage");
      const work = path.join(storage, "GoogleDrive-work");
      yield* fs.makeDirectory(work, { recursive: true });
      yield* fs.writeFileString(path.join(storage, "GoogleDrive-file"), "");
      expect(yield* findDrive).toBe(work);
      yield* fs.makeDirectory(path.join(storage, "GoogleDrive-personal"));
      expect(yield* findDrive).toBe(storage);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("recognizes mirrored folders on Windows and alternate Linux mounts", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "scient-mirror-" });
    const findDrive = (platform: "linux" | "win32") =>
      localDriveFolder.pipe(
        Effect.provideService(HostProcess.HomeDirectory, home),
        Effect.provideService(HostProcess.Platform, platform),
      );
    const linux = path.join(home, "google-drive");
    yield* fs.makeDirectory(linux);
    expect(yield* findDrive("linux")).toBe(linux);
    const mirror = path.join(home, "Google Drive");
    yield* fs.makeDirectory(mirror);
    expect(yield* findDrive("win32")).toBe(mirror);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
