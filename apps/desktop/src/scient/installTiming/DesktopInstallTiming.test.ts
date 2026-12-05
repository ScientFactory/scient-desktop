import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as PlatformError from "effect/PlatformError";
import * as Stream from "effect/Stream";

import * as DesktopConfig from "../../app/DesktopConfig.ts";
import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import * as DesktopUpdateFacts from "../updateOutcomes/DesktopUpdateFacts.ts";
import * as DesktopInstallTiming from "./DesktopInstallTiming.ts";

function written(appVersion = "1.2.3") {
  const endedAt = Math.floor(performance.timeOrigin) - 1_000;
  return JSON.stringify({
    version: 1,
    appVersion,
    kind: "update",
    fromUpdater: true,
    startedAt: String(endedAt - 75_000),
    endedAt: String(endedAt),
  });
}

const failed = (method: string) =>
  Effect.fail(
    PlatformError.systemError({ module: "FileSystem", method, _tag: "PermissionDenied" }),
  );

function fixture(
  options: {
    readonly text?: string;
    readonly size?: number;
    readonly type?: "Directory";
    readonly hangs?: boolean;
    readonly locked?: boolean;
    readonly platform?: NodeJS.Platform;
    readonly isPackaged?: boolean;
  } = {},
) {
  let text: string | undefined = options.text ?? written();
  const io: string[] = [];
  const recorded: unknown[] = [];
  const platform = options.platform ?? "win32";
  const fileSystem = FileSystem.layerNoop({
    stat: (path) =>
      Effect.suspend(() => {
        io.push(`stat ${path}`);
        if (options.hangs) return Effect.never;
        if (text === undefined) return failed("stat");
        return Effect.succeed({
          type: options.type ?? "File",
          size: ByteSize.bytes(options.size ?? text.length),
        } as FileSystem.File.Info);
      }),
    readFileString: () =>
      Effect.sync(() => {
        io.push("read");
        return text ?? "";
      }),
    remove: () =>
      Effect.suspend(() => {
        io.push("remove");
        if (options.locked) return failed("remove");
        text = undefined;
        return Effect.void;
      }),
  });
  const environment = DesktopEnvironment.layer({
    dirname: "/repo/apps/desktop/src",
    homeDirectory: "/home/user",
    platform,
    processArch: "arm64",
    appVersion: "1.2.3",
    appPath: "/repo",
    isPackaged: options.isPackaged ?? true,
    resourcesPath: "/missing/resources",
    runningUnderArm64Translation: false,
  }).pipe(Layer.provide(Layer.mergeAll(NodeServices.layer, DesktopConfig.layerTest({}))));
  const facts = Layer.succeed(
    DesktopUpdateFacts.DesktopUpdateFacts,
    DesktopUpdateFacts.DesktopUpdateFacts.of({
      record: (name, properties) =>
        Effect.sync(() => {
          io.push("record");
          recorded.push({ name, properties });
        }),
      deliveries: () => Stream.empty,
      sourceReady: () => Effect.void,
      sourceRemoved: () => Effect.void,
      acknowledge: () => Effect.void,
      pending: Effect.succeed([]),
    }),
  );
  const layer = DesktopInstallTiming.layer.pipe(
    Layer.provide(Layer.mergeAll(fileSystem, facts, environment)),
    Layer.provide(
      Layer.succeed(HostProcess.Environment, { LOCALAPPDATA: "/local" } as NodeJS.ProcessEnv),
    ),
  );
  return { io, recorded, layer, remaining: () => text };
}

const STAT = "stat /local/com.scientfactory.scient.install-timing.json";

/** Readiness, then whatever it started in the background. */
const reportReady = (restartConfirmedAt?: number) =>
  Effect.gen(function* () {
    const timing = yield* DesktopInstallTiming.DesktopInstallTiming;
    yield* timing.workspaceReady({ restartConfirmedAt });
    yield* Effect.yieldNow;
  });

describe("DesktopInstallTiming", () => {
  it.effect("touches nothing before readiness, then deletes the file and reports it once", () => {
    const f = fixture();
    return Effect.gen(function* () {
      yield* DesktopInstallTiming.DesktopInstallTiming;
      yield* Effect.yieldNow;
      assert.deepEqual(f.io, []);
      yield* reportReady(Math.floor(performance.timeOrigin) - 81_000);
      // Deleted before it is recorded, so a crash in between cannot report it twice.
      assert.deepEqual(f.io, [STAT, "read", "remove", "record"]);
      assert.deepEqual(f.recorded, [
        {
          name: "app.install.timing",
          properties: {
            platform: "windows",
            architecture: "arm64",
            installKind: "update",
            installerRunBucket: "1-3m",
            restartToInstallerBucket: "4-8s",
            installerToLaunchBucket: "under-2s",
          },
        },
      ]);
      // Another window's report does not look for the file again.
      yield* reportReady();
      assert.lengthOf(f.io, 4);
    }).pipe(Effect.provide(f.layer));
  });

  it.effect("does not hold up readiness while the file cannot be read", () => {
    const f = fixture({ hangs: true });
    return Effect.gen(function* () {
      // Never returns if readiness waits for the file.
      yield* reportReady();
      assert.deepEqual(f.io, [STAT]);
    }).pipe(Effect.provide(f.layer));
  });

  it.effect.each([
    { name: "a garbled file", options: { text: "{" }, io: [STAT, "read", "remove"] },
    { name: "a file too large to be its own", options: { size: 5_000 }, io: [STAT, "remove"] },
    {
      name: "another version's file",
      options: { text: written("1.2.2") },
      io: [STAT, "read", "remove"],
    },
    {
      name: "a file with no usable time",
      options: {
        text: JSON.stringify({ ...JSON.parse(written()), startedAt: "", endedAt: "" }),
      },
      io: [STAT, "read", "remove"],
    },
  ])("deletes $name and reports nothing", ({ options, io }) => {
    const f = fixture(options);
    return Effect.gen(function* () {
      yield* reportReady();
      assert.deepEqual(f.io, io);
      assert.isUndefined(f.remaining());
    }).pipe(Effect.provide(f.layer));
  });

  it.effect("leaves a folder with that name alone", () => {
    const f = fixture({ type: "Directory" });
    return Effect.gen(function* () {
      yield* reportReady();
      assert.deepEqual(f.io, [STAT]);
    }).pipe(Effect.provide(f.layer));
  });

  it.effect("reports nothing from a file it cannot delete, which would repeat", () => {
    const f = fixture({ locked: true });
    return Effect.gen(function* () {
      yield* reportReady();
      assert.deepEqual(f.io, [STAT, "read", "remove"]);
    }).pipe(Effect.provide(f.layer));
  });

  it.effect.each([
    { name: "macOS", options: { platform: "darwin" as const } },
    { name: "Linux", options: { platform: "linux" as const } },
    { name: "a development app", options: { isPackaged: false } },
  ])("leaves the file alone on $name", ({ options }) => {
    const f = fixture(options);
    return Effect.gen(function* () {
      yield* reportReady();
      assert.deepEqual(f.io, []);
    }).pipe(Effect.provide(f.layer));
  });
});
