// oxlint-disable-next-line effecttsgo/node-builtin-import -- observes the children the launcher spawns with Node built-ins.
import type * as NodeChildProcess from "node:child_process";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { vi } from "vite-plus/test";

import { renderBootServicePlist } from "./cloud/bootService.ts";
import { SERVICE_ENV_FILE } from "./cloud/serviceProtocol.ts";
import { main } from "./serviceLauncher.ts";

const spawnedChildren = vi.hoisted((): Array<NodeChildProcess.ChildProcess> => []);

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof NodeChildProcess>();
  const spawn = (...args: Parameters<typeof actual.spawn>) => {
    const child = actual.spawn(...args);
    spawnedChildren.push(child);
    return child;
  };
  return { ...actual, spawn: spawn as typeof actual.spawn };
});

// Scient's unit runs the app's Node with the stable launcher copy, so no runtime version appears in it.
const unitPlan = (root: string) => ({
  nodePath: `${root}/node`,
  launcherPath: `${root}/runtime/service-launcher.mjs`,
  baseDir: root,
  logPath: `${root}/logs/boot-service.log`,
  unitPath: `${root}/unit/scient.service`,
});

// A pinned runtime is the server package's bin.mjs, which the launcher runs with its own Node.
const writeFakeRuntime = (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  versionDir: string,
  childSource: string,
) =>
  Effect.gen(function* () {
    const entryPath = path.join(versionDir, "node_modules", "t3", "dist", "bin.mjs");
    yield* fs.makeDirectory(path.dirname(entryPath), { recursive: true });
    yield* fs.writeFileString(entryPath, childSource);
    yield* fs.writeFileString(
      path.join(versionDir, ".install-complete"),
      `${path.basename(versionDir)}\n`,
    );
    return entryPath;
  });

const runLauncher = async (root: string) => {
  vi.stubEnv("T3CODE_HOME", root);
  try {
    await main();
  } finally {
    vi.unstubAllEnvs();
  }
};

it.layer(NodeServices.layer)("service launcher runtime choice (Scient)", (it) => {
  // Scient's stable launcher names no version, so a missing state file must not
  // pick the highest bundle; a stage-only or rejected trial bundle can be the highest.
  it.effect("refuses to choose among several runtimes when the state file is missing", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-service-launcher-ambiguous-" });
      const home = path.join(root, "home");
      const unitPath = path.join(home, "Library", "LaunchAgents", "scient.plist");
      const statePath = path.join(root, "runtime", "service-state.json");
      yield* fs.makeDirectory(path.dirname(unitPath), { recursive: true });
      yield* fs.writeFileString(
        unitPath,
        renderBootServicePlist(unitPlan(root), { homeDir: home, environmentPath: "" }),
      );
      const marker = `
import { writeFileSync } from "node:fs";
writeFileSync(new URL("./started", import.meta.url), "");
process.exit(0);
`;
      const entries: Array<string> = [];
      for (const version of ["1.0.0", "1.1.0"]) {
        entries.push(
          yield* writeFakeRuntime(
            fs,
            path,
            path.join(root, "runtime", "versions", version),
            marker,
          ),
        );
      }
      const childCount = spawnedChildren.length;
      vi.stubEnv("HOME", home);
      vi.stubEnv("T3_BOOT_SERVICE_UNIT", "scient.plist");

      yield* Effect.promise(() =>
        expect(runLauncher(root)).rejects.toThrow(
          "Service state is missing and 2 installed runtimes were found",
        ),
      );

      assert.equal(spawnedChildren.length, childCount);
      assert.isFalse(yield* fs.exists(statePath));
      for (const entryPath of entries) {
        assert.isFalse(yield* fs.exists(path.join(path.dirname(entryPath), "started")));
      }
    }),
  );

  // A versioned unit as installed: its program runs `version` from `programRoot`, and T3CODE_HOME is `home`.
  const versionedUnitPlist = (home: string, programRoot: string, version: string) =>
    `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0">\n<dict>\n<key>ProgramArguments</key>\n<array>\n<string>${programRoot}/node</string>\n<string>${programRoot}/runtime/versions/${version}/t3</string>\n<string>__service-launcher</string>\n</array>\n<key>EnvironmentVariables</key>\n<dict>\n<key>T3CODE_HOME</key>\n<string>${home}</string>\n</dict>\n</dict>\n</plist>\n`;

  const versionedUnitMarker = `
import { writeFileSync } from "node:fs";
writeFileSync(new URL("./started", import.meta.url), "");
process.exit(0);
`;

  // A bound versioned unit names a bundle, but its label does not prove it is this attempt.
  it.effect("refuses several runtimes when a versioned unit bound to this home names one", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-service-launcher-pinned-" });
      const home = path.join(root, "home");
      const unitPath = path.join(home, "Library", "LaunchAgents", "t3code.plist");
      const statePath = path.join(root, "runtime", "service-state.json");
      yield* fs.makeDirectory(path.dirname(unitPath), { recursive: true });
      yield* fs.writeFileString(unitPath, versionedUnitPlist(root, root, "1.0.0"));
      const entries: Array<string> = [];
      for (const version of ["1.0.0", "1.1.0"]) {
        entries.push(
          yield* writeFakeRuntime(
            fs,
            path,
            path.join(root, "runtime", "versions", version),
            versionedUnitMarker,
          ),
        );
      }
      const childCount = spawnedChildren.length;
      vi.stubEnv("HOME", home);
      vi.stubEnv("T3_BOOT_SERVICE_UNIT", "t3code.plist");

      yield* Effect.promise(() =>
        expect(runLauncher(root)).rejects.toThrow(
          "Service state is missing and 2 installed runtimes were found",
        ),
      );

      assert.equal(spawnedChildren.length, childCount);
      assert.isFalse(yield* fs.exists(statePath));
      for (const entryPath of entries) {
        assert.isFalse(yield* fs.exists(path.join(path.dirname(entryPath), "started")));
      }
    }),
  );

  it.effect("recovers the only runtime when a unit names another root's runtime", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-service-launcher-sole-" });
      const home = path.join(root, "home");
      const unitPath = path.join(home, "Library", "LaunchAgents", "t3code.plist");
      const statePath = path.join(root, "runtime", "service-state.json");
      yield* fs.makeDirectory(path.dirname(unitPath), { recursive: true });
      yield* fs.writeFileString(
        unitPath,
        versionedUnitPlist(root, path.join(root, "other-home"), "1.0.0"),
      );
      const sole = yield* writeFakeRuntime(
        fs,
        path,
        path.join(root, "runtime", "versions", "1.1.0"),
        versionedUnitMarker,
      );
      vi.stubEnv("HOME", home);
      vi.stubEnv("T3_BOOT_SERVICE_UNIT", "t3code.plist");

      yield* Effect.promise(() =>
        expect(runLauncher(root)).rejects.toThrow("Active child exited unexpectedly (0)."),
      );

      assert.isTrue(yield* fs.exists(path.join(path.dirname(sole), "started")));
      assert.include(yield* fs.readFileString(statePath), '"activeVersion": "1.1.0"');
    }),
  );
});

it.layer(NodeServices.layer)("Scient service launcher", (it) => {
  it.effect("starts the server on the launcher's home, whatever SCIENT_NEXT_HOME says", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "scient-service-launcher-home-" });
      const versionDir = path.join(root, "runtime", "versions", "1.0.0");
      const entryPath = path.join(versionDir, "node_modules", "t3", "dist", "bin.mjs");
      yield* fs.makeDirectory(path.dirname(entryPath), { recursive: true });
      yield* fs.writeFileString(
        entryPath,
        `import { writeFileSync } from "node:fs";
writeFileSync(new URL("./home", import.meta.url), process.env.SCIENT_NEXT_HOME ?? "");
process.exit(0);
`,
      );
      yield* fs.writeFileString(path.join(versionDir, ".install-complete"), "1.0.0\n");
      yield* fs.writeFileString(
        path.join(root, "runtime", "service-state.json"),
        JSON.stringify({ protocol: 4, activeVersion: "1.0.0" }),
      );
      yield* fs.writeFileString(
        path.join(root, SERVICE_ENV_FILE),
        `SCIENT_NEXT_HOME=${path.join(root, "from-service-env")}\n`,
      );

      vi.stubEnv("T3CODE_HOME", root);
      vi.stubEnv("SCIENT_NEXT_HOME", path.join(root, "ambient"));
      yield* Effect.promise(() =>
        expect(main()).rejects.toThrow("Active child exited unexpectedly (0)."),
      ).pipe(Effect.ensuring(Effect.sync(() => vi.unstubAllEnvs())));

      assert.equal(yield* fs.readFileString(path.join(path.dirname(entryPath), "home")), root);
    }),
  );
});
