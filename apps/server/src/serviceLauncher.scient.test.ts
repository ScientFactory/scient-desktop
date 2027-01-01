// oxlint-disable-next-line effecttsgo/node-builtin-import -- observes the children the launcher spawns with Node built-ins.
import type * as NodeChildProcess from "node:child_process";
import * as NodeSqlite from "node:sqlite";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { vi } from "vite-plus/test";
import { SERVICE_ENV_FILE, SERVICE_LAUNCHER_PROTOCOL } from "./cloud/serviceProtocol.ts";
import { Launcher, main, writeServiceState } from "./serviceLauncher.ts";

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

  // The other launcher tests shorten these two waits.
  it.effect("waits two seconds for an update's reply and five for a database another holds", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "scient-service-launcher-waits-" });
      const statePath = path.join(root, "runtime", "service-state.json");
      const dbPath = path.join(root, "userdata", "statev2.sqlite");
      yield* fs.makeDirectory(path.dirname(dbPath), { recursive: true });
      using holder = new NodeSqlite.DatabaseSync(dbPath);
      holder.exec("CREATE TABLE events (payload TEXT); INSERT INTO events VALUES ('kept')");
      holder.exec("BEGIN; SELECT * FROM events");
      for (const version of ["1.0.0", "1.1.0"]) {
        yield* writeFakeRuntime(
          fs,
          path,
          path.join(root, "runtime", "versions", version),
          `const { update } = JSON.parse(process.env.T3_SERVICE_LAUNCHER_CONTEXT);
if (update === undefined) {
  process.send({ type: "request-update", targetVersion: "1.1.0", dbPath: ${JSON.stringify(dbPath)} });
  setInterval(() => {}, 1_000);
} else process.exit(update.status === "pending" ? 1 : 0);
`,
        );
      }
      const state = { protocol: SERVICE_LAUNCHER_PROTOCOL, activeVersion: "1.0.0" } as const;
      yield* Effect.promise(() => writeServiceState(statePath, state));

      // These two waits pass at once, and the clock the launcher reads moves with them.
      const waits: Array<number> = [];
      const { setTimeout, performance } = globalThis;
      const now = performance.now.bind(performance);
      const timers = vi.spyOn(globalThis, "setTimeout").mockImplementation(((
        run: () => void,
        ms: number,
      ) => {
        if (ms !== 2_000 && ms !== 100) return setTimeout(run, ms);
        waits.push(ms);
        return setTimeout(run, 0);
      }) as typeof setTimeout);
      const clock = vi
        .spyOn(performance, "now")
        .mockImplementation(() => now() + waits.reduce((total, ms) => total + ms, 0));
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          timers.mockRestore();
          clock.mockRestore();
        }),
      );
      yield* Effect.promise(() =>
        expect(new Launcher(root, state).run()).rejects.toThrow("exited unexpectedly (0)"),
      );

      assert.equal(waits[0], 2_000);
      const held = waits.slice(1);
      assert.isTrue(held.every((ms) => ms === 100));
      // Real time passes too, so a slow machine needs fewer looks.
      assert.isAbove(held.length, 25);
      assert.isAtMost(held.length, 50);
    }),
  );
});
