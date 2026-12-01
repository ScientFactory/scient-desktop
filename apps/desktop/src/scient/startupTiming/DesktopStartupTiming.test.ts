// @effect-diagnostics nodeBuiltinImport:off -- a real temporary state directory.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as DesktopConfig from "../../app/DesktopConfig.ts";
import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import * as DesktopManagedPolicy from "../../app/DesktopManagedPolicy.ts";
import * as DesktopStartupRecovery from "../../app/DesktopStartupRecovery.ts";
import * as DesktopUpdateFacts from "../updateOutcomes/DesktopUpdateFacts.ts";
import * as DesktopStartupTiming from "./DesktopStartupTiming.ts";

describe("classifyLaunch", () => {
  it.each([
    [null, false, "first-after-install"],
    // State with no launch record: an older build, or a first launch that stopped before its backend was ready.
    [null, true, "unknown"],
    ["1.2.2", true, "first-after-update"],
    ["1.2.2", false, "first-after-update"],
    ["1.2.3", true, "later"],
  ] as const)("last started %s, ran before %s: %s", (lastStartedVersion, ranBefore, kind) => {
    assert.equal(
      DesktopStartupTiming.classifyLaunch({ lastStartedVersion, appVersion: "1.2.3", ranBefore }),
      kind,
    );
  });
});

describe("startupBucket", () => {
  it.each([
    [0, "under-2s"],
    [1_999, "under-2s"],
    [2_000, "2-4s"],
    [3_999, "2-4s"],
    [4_000, "4-8s"],
    [7_999, "4-8s"],
    [8_000, "8-15s"],
    [14_999, "8-15s"],
    [15_000, "15-30s"],
    [29_999, "15-30s"],
    [30_000, "30-60s"],
    [59_999, "30-60s"],
    [60_000, "1-3m"],
    [179_999, "1-3m"],
    [180_000, "3-10m"],
    [599_999, "3-10m"],
    [600_000, "over-10m"],
    [3_600_000, "over-10m"],
    [-1, "unknown"],
    [Number.NaN, "unknown"],
    [Number.POSITIVE_INFINITY, "unknown"],
  ])("puts a %s ms startup stage in %s", (ms, bucket) => {
    assert.equal(DesktopStartupTiming.startupBucket(ms), bucket);
  });
});

describe("makeStartupTiming", () => {
  it.effect("records one fact at the first workspace report, with the first sub-phases", () =>
    Effect.gen(function* () {
      let now = 0;
      const recorded: Array<DesktopUpdateFacts.DesktopUpdateFactProperties> = [];
      const timing = DesktopStartupTiming.makeStartupTiming({
        launchKind: "first-after-update",
        platform: "win32",
        architecture: "ia32",
        sinceProcessStart: Effect.sync(() => now),
        record: (properties) => Effect.sync(() => recorded.push(properties)),
      });
      now = 9_100;
      yield* timing.backendReady;
      now = 12_400;
      yield* timing.windowShown;
      // A restarted backend and a second window are not this launch's startup.
      now = 30_000;
      yield* timing.backendReady;
      yield* timing.windowShown;
      now = 16_200;
      const record = yield* timing.workspaceReady({ projectRestored: true });
      now = 45_000;
      yield* (yield* timing.workspaceReady({ projectRestored: false }))(9_000);
      assert.deepEqual(recorded, []);
      // This report also completed an update restart, clicked before this process started.
      yield* record(75_000);

      assert.deepEqual(recorded, [
        {
          launchKind: "first-after-update",
          platform: "windows",
          architecture: "other",
          uiReadyBucket: "15-30s",
          backendReadyBucket: "8-15s",
          windowShownBucket: "8-15s",
          restartReadyBucket: "1-3m",
          projectRestored: true,
        },
      ]);
    }),
  );

  it.effect("leaves out a sub-phase this launch never reached", () =>
    Effect.gen(function* () {
      const recorded: Array<DesktopUpdateFacts.DesktopUpdateFactProperties> = [];
      const timing = DesktopStartupTiming.makeStartupTiming({
        launchKind: "later",
        platform: "darwin",
        architecture: "arm64",
        sinceProcessStart: Effect.succeed(1_500),
        record: (properties) => Effect.sync(() => recorded.push(properties)),
      });
      yield* (yield* timing.workspaceReady({ projectRestored: false }))(undefined);
      assert.deepEqual(recorded, [
        {
          launchKind: "later",
          platform: "macos",
          architecture: "arm64",
          uiReadyBucket: "under-2s",
          projectRestored: false,
        },
      ]);
    }),
  );
});

function environmentLayer(home: string, appVersion: string) {
  return DesktopEnvironment.layer({
    dirname: "/repo/apps/desktop/src",
    homeDirectory: home,
    platform: "win32",
    processArch: "x64",
    appVersion,
    appPath: "/repo",
    isPackaged: true,
    resourcesPath: "/missing/resources",
    runningUnderArm64Translation: false,
  }).pipe(
    Layer.provide(
      Layer.mergeAll(NodeServices.layer, DesktopConfig.layerTest({ SCIENT_NEXT_HOME: home })),
    ),
  );
}

function launchLayer(home: string, appVersion: string) {
  return DesktopStartupTiming.layer.pipe(
    Layer.provideMerge(DesktopUpdateFacts.layer),
    Layer.provideMerge(environmentLayer(home, appVersion)),
    Layer.provide(
      Layer.succeed(DesktopManagedPolicy.DesktopManagedPolicy, { read: Effect.undefined }),
    ),
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
}

/** One desktop process that reaches a ready workspace; returns the facts it journaled. */
function launch(home: string, appVersion: string, analytics: "true" | "false") {
  return Effect.gen(function* () {
    const timing = yield* DesktopStartupTiming.DesktopStartupTiming;
    yield* timing.backendReady;
    // What startup recovery does once the primary backend is ready, whatever analytics says.
    const { stateDir } = yield* DesktopEnvironment.DesktopEnvironment;
    NodeFS.mkdirSync(stateDir, { recursive: true });
    NodeFS.writeFileSync(
      NodePath.join(stateDir, DesktopStartupRecovery.LAST_STARTED_VERSION_FILE),
      appVersion,
    );
    yield* timing.windowShown;
    yield* (yield* timing.workspaceReady({ projectRestored: false }))(undefined);
    yield* (yield* timing.workspaceReady({ projectRestored: false }))(undefined);
    const facts = yield* (yield* DesktopUpdateFacts.DesktopUpdateFacts).pending;
    // The next launch starts from what this one leaves; delivery is the journal's own concern.
    yield* (yield* DesktopUpdateFacts.DesktopUpdateFacts).acknowledge(facts.map((f) => f.id));
    return facts;
  }).pipe(
    Effect.scoped,
    Effect.provide(launchLayer(home, appVersion)),
    Effect.provideService(HostProcess.Environment, { SCIENT_ANALYTICS_ENABLED: analytics }),
  );
}

function temporaryHome(): string {
  return NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-startup-timing-"));
}

describe("DesktopStartupTiming layer", () => {
  it.effect(
    "journals one fact per launch, first after install, then later, then after update",
    () =>
      Effect.gen(function* () {
        const home = temporaryHome();
        const kinds = [];
        for (const version of ["1.2.3", "1.2.3", "1.3.0", "1.3.0"]) {
          const facts = yield* launch(home, version, "true");
          assert.lengthOf(facts, 1);
          assert.equal(facts[0]?.name, "app.startup.timing");
          assert.equal(facts[0]?.appVersion, version);
          kinds.push(facts[0]?.properties.launchKind);
          assert.equal(facts[0]?.properties.platform, "windows");
          // Only buckets reach the journal, never a raw time.
          assert.include(
            ["under-2s", "2-4s", "4-8s", "8-15s", "15-30s", "30-60s", "1-3m"],
            facts[0]?.properties.uiReadyBucket,
          );
          assert.isEmpty(Object.keys(facts[0]?.properties ?? {}).filter((k) => k.endsWith("Ms")));
        }
        assert.deepEqual(kinds, ["first-after-install", "later", "first-after-update", "later"]);
      }),
  );

  it.effect(
    "reports an unknown kind after a first launch that stopped before its backend was ready",
    () =>
      Effect.gen(function* () {
        const home = temporaryHome();
        const { stateDir } = yield* DesktopEnvironment.DesktopEnvironment.pipe(
          Effect.provide(environmentLayer(home, "1.2.3")),
        );
        // The server writes its environment id while it starts, before startup recovery's record.
        NodeFS.mkdirSync(stateDir, { recursive: true });
        NodeFS.writeFileSync(NodePath.join(stateDir, "environment-id"), "local\n");
        const facts = yield* launch(home, "1.2.3", "true");
        assert.equal(facts[0]?.properties.launchKind, "unknown");
      }),
  );

  it.effect("records nothing while analytics is off; the next launch still counts as later", () =>
    Effect.gen(function* () {
      const home = temporaryHome();
      assert.deepEqual(yield* launch(home, "1.2.3", "false"), []);
      const facts = yield* launch(home, "1.2.3", "true");
      assert.equal(facts[0]?.properties.launchKind, "later");
    }),
  );
});
