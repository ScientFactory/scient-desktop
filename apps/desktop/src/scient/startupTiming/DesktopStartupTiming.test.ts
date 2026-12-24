// oxlint-disable effecttsgo/node-builtin-import -- a real temporary state directory.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { onTestFinished } from "vite-plus/test";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as DesktopConfig from "../../app/DesktopConfig.ts";
import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import * as DesktopManagedPolicy from "../../app/DesktopManagedPolicy.ts";
import { LAST_STARTED_VERSION_FILE } from "./lastStartedVersionFile.ts";
import * as DesktopUpdateFacts from "../updateOutcomes/DesktopUpdateFacts.ts";
import * as DesktopStartupTiming from "./DesktopStartupTiming.ts";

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
    NodeFS.writeFileSync(NodePath.join(stateDir, LAST_STARTED_VERSION_FILE), appVersion);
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
  const dir = NodeFS.mkdtempDisposableSync(
    NodePath.join(NodeOS.tmpdir(), "scient-startup-timing-"),
  );
  onTestFinished(() => dir.remove());
  return dir.path;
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

  it.effect("records nothing while analytics is off; the next launch still counts as later", () =>
    Effect.gen(function* () {
      const home = temporaryHome();
      assert.deepEqual(yield* launch(home, "1.2.3", "false"), []);
      const facts = yield* launch(home, "1.2.3", "true");
      assert.equal(facts[0]?.properties.launchKind, "later");
    }),
  );
});
