import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopWslServerTree from "./DesktopWslServerTree.ts";

// Electron's asar-aware fs accepts a plain server.asar directory under Node for extraction checks.

const layerEnvironment = (input: {
  readonly baseDir: string;
  readonly resourcesPath: string;
  readonly appVersion?: string;
  readonly isPackaged?: boolean;
}) =>
  DesktopEnvironment.layer({
    dirname: "/repo/apps/desktop/src",
    homeDirectory: input.baseDir,
    platform: "win32",
    processArch: "x64",
    appVersion: input.appVersion ?? "1.2.3",
    appPath: "/repo",
    isPackaged: input.isPackaged ?? true,
    resourcesPath: input.resourcesPath,
    runningUnderArm64Translation: false,
  }).pipe(
    Layer.provide(
      Layer.mergeAll(
        NodeServices.layer,
        DesktopConfig.layerTest({
          SCIENT_NEXT_HOME: input.baseDir,
          T3CODE_MODE: "desktop",
        }),
      ),
    ),
  );

const withTempDir = <A, E, R>(run: (tempDir: string) => Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const tempDir = yield* fileSystem.makeTempDirectoryScoped({
      prefix: "t3-wsl-server-tree-test-",
    });
    return yield* run(tempDir);
  });

const ensureWith = (input: {
  readonly baseDir: string;
  readonly resourcesPath: string;
  readonly appVersion?: string;
  readonly isPackaged?: boolean;
}) =>
  Effect.gen(function* () {
    const tree = yield* DesktopWslServerTree.DesktopWslServerTree;
    return yield* tree.ensure;
  }).pipe(
    Effect.provide(DesktopWslServerTree.layer.pipe(Layer.provideMerge(layerEnvironment(input)))),
  );

describe("DesktopWslServerTree cache integrity", () => {
  it.effect("reuses an intact cache and re-extracts one whose server entry is missing", () =>
    withTempDir((tempDir) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const resourcesPath = path.join(tempDir, "resources");
        const serverRoot = path.join(resourcesPath, "server.asar");
        yield* fs.makeDirectory(path.join(serverRoot, "apps/server/dist"), { recursive: true });
        yield* fs.writeFileString(
          path.join(serverRoot, "apps/server/dist/bin.mjs"),
          "server-entry",
        );
        const first = yield* ensureWith({ baseDir: tempDir, resourcesPath });
        if (!first.ok) return yield* Effect.die(first.reason);
        const sentinel = path.join(first.root, "reuse-sentinel");
        yield* fs.writeFileString(sentinel, "kept");

        const intact = yield* ensureWith({ baseDir: tempDir, resourcesPath });
        assert.deepEqual(intact, first);
        assert.isTrue(yield* fs.exists(sentinel));

        const entry = path.join(first.root, "apps/server/dist/bin.mjs");
        yield* fs.remove(entry);
        const repaired = yield* ensureWith({ baseDir: tempDir, resourcesPath });
        assert.deepEqual(repaired, first);
        assert.equal(yield* fs.readFileString(entry), "server-entry");
        assert.isFalse(yield* fs.exists(sentinel));
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );
});

describe("DesktopWslServerTree Cursor helpers", () => {
  it.effect(
    "rebuilds an old same-version cache with Linux Cursor helpers and preserves executable mode",
    () =>
      withTempDir((tempDir) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const resourcesPath = path.join(tempDir, "resources");
          const serverRoot = path.join(resourcesPath, "server.asar");
          yield* fs.makeDirectory(path.join(serverRoot, "apps/server/dist"), { recursive: true });
          yield* fs.writeFileString(path.join(serverRoot, "apps/server/dist/bin.mjs"), "new-entry");
          yield* fs.makeDirectory(path.join(serverRoot, "node_modules/@cursor/sdk"), {
            recursive: true,
          });
          const helper = path.join(resourcesPath, "node_modules/@cursor/sdk-linux-x64/bin/rg");
          yield* fs.makeDirectory(path.dirname(helper), { recursive: true });
          yield* fs.writeFileString(helper, "linux-helper", { mode: 0o755 });
          const oldRoot = path.join(tempDir, "userdata/wsl-server-tree/1.2.3");
          yield* fs.makeDirectory(oldRoot, { recursive: true });
          yield* fs.writeFileString(
            path.join(oldRoot, "t3code-wsl-server-tree.json"),
            '{"version":"1.2.3"}',
          );
          yield* fs.writeFileString(path.join(oldRoot, "stale"), "previous-incomplete-layout");
          const result = yield* ensureWith({ baseDir: tempDir, resourcesPath });
          if (!result.ok) return yield* Effect.die(result.reason);
          assert.equal(result.root, oldRoot);
          assert.isFalse(yield* fs.exists(path.join(oldRoot, "stale")));
          const installed = path.join(oldRoot, "node_modules/@cursor/sdk-linux-x64/bin/rg");
          assert.equal(yield* fs.readFileString(installed), "linux-helper");
          assert.equal((yield* fs.stat(installed)).mode & 0o777, 0o755);
          yield* fs.writeFileString(helper, "mutated-resource");
          const repeated = yield* ensureWith({ baseDir: tempDir, resourcesPath });
          assert.deepEqual(repeated, result);
          assert.equal(yield* fs.readFileString(installed), "linux-helper");
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("does not publish a fallback tree when only foreign Cursor helpers are packaged", () =>
    withTempDir((tempDir) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const resourcesPath = path.join(tempDir, "resources");
        const serverRoot = path.join(resourcesPath, "server.asar");
        yield* fs.makeDirectory(path.join(serverRoot, "node_modules/@cursor/sdk"), {
          recursive: true,
        });
        yield* fs.makeDirectory(path.join(resourcesPath, "node_modules/@cursor/sdk-win32-x64"), {
          recursive: true,
        });
        const result = yield* ensureWith({ baseDir: tempDir, resourcesPath });
        assert.isFalse(result.ok);
        assert.isFalse(yield* fs.exists(path.join(tempDir, "userdata/wsl-server-tree/1.2.3")));
        assert.isTrue(
          yield* fs.exists(path.join(resourcesPath, "node_modules/@cursor/sdk-win32-x64")),
        );
        const treeRoot = path.join(tempDir, "userdata/wsl-server-tree");
        assert.deepEqual(yield* fs.readDirectory(treeRoot), []);
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );
});
