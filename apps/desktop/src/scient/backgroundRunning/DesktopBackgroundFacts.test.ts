// oxlint-disable effecttsgo/node-builtin-import -- a real temporary journal directory.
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
import * as DesktopUpdateFacts from "../updateOutcomes/DesktopUpdateFacts.ts";
import * as DesktopBackgroundDefault from "./DesktopBackgroundDefault.ts";
import * as DesktopBackgroundFacts from "./DesktopBackgroundFacts.ts";

function launchLayer(home: string) {
  const environment = DesktopEnvironment.layer({
    dirname: "/repo/apps/desktop/src",
    homeDirectory: home,
    platform: "linux",
    processArch: "x64",
    appVersion: "1.2.3",
    appPath: "/repo",
    isPackaged: true,
    resourcesPath: "/missing/resources",
    runningUnderArm64Translation: false,
  }).pipe(
    Layer.provide(
      Layer.mergeAll(NodeServices.layer, DesktopConfig.layerTest({ SCIENT_NEXT_HOME: home })),
    ),
  );
  return DesktopBackgroundFacts.layer.pipe(
    Layer.provideMerge(DesktopUpdateFacts.layer),
    Layer.provideMerge(environment),
    Layer.provide(DesktopBackgroundDefault.layerTest(false)),
    Layer.provide(
      Layer.succeed(DesktopManagedPolicy.DesktopManagedPolicy, { read: Effect.undefined }),
    ),
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
}

/** One desktop process in which the last window closes and the tray brings one back. */
function launch(home: string, analytics: "true" | "false") {
  return Effect.gen(function* () {
    const background = yield* DesktopBackgroundFacts.DesktopBackgroundFacts;
    yield* background.summaries(Effect.succeed(true));
    yield* background.windowlessStarted;
    yield* background.windowRequested.pipe(
      Effect.provideService(DesktopBackgroundFacts.CurrentReturnVia, "tray"),
    );
    yield* background.windowShown;
    return yield* (yield* DesktopUpdateFacts.DesktopUpdateFacts).pending;
  }).pipe(
    Effect.scoped,
    Effect.provide(launchLayer(home)),
    Effect.provideService(HostProcess.Environment, { SCIENT_ANALYTICS_ENABLED: analytics }),
  );
}

describe("DesktopBackgroundFacts layer", () => {
  it.effect("journals background facts only while analytics is on for the launch", () =>
    Effect.gen(function* () {
      using onHome = NodeFS.mkdtempDisposableSync(NodePath.join(NodeOS.tmpdir(), "scient-on-"));
      const on = yield* launch(onHome.path, "true");
      assert.deepEqual(
        on.map((fact) => [fact.name, fact.appVersion, fact.properties]),
        [
          [
            "app.background.summary",
            "1.2.3",
            { reason: "launch", platform: "linux", enabled: true, setBy: "person" },
          ],
          [
            "app.background.event",
            "1.2.3",
            {
              kind: "window-returned",
              platform: "linux",
              via: "tray",
              windowlessBucket: "under-1m",
            },
          ],
        ],
      );

      using offHome = NodeFS.mkdtempDisposableSync(NodePath.join(NodeOS.tmpdir(), "scient-off-"));
      assert.deepEqual(yield* launch(offHome.path, "false"), []);
      assert.isFalse(
        NodeFS.existsSync(
          NodePath.join(offHome.path, "runtime", DesktopUpdateFacts.DESKTOP_UPDATE_FACTS_FILE),
        ),
      );
    }),
  );
});
