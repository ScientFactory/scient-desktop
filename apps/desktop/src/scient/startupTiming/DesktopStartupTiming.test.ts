// oxlint-disable effecttsgo/node-builtin-import -- a real temporary state directory.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { onTestFinished, vi } from "vite-plus/test";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as DesktopConfig from "../../app/DesktopConfig.ts";
import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import * as DesktopManagedPolicy from "../../app/DesktopManagedPolicy.ts";
import * as DesktopObservability from "../../app/DesktopObservability.ts";
import { LAST_STARTED_VERSION_FILE } from "./lastStartedVersionFile.ts";
import * as DesktopUpdateFacts from "../updateOutcomes/DesktopUpdateFacts.ts";
import * as Tracer from "effect/Tracer";
import * as WindowsStartup from "./WindowsStartup.ts";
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
    yield* (yield* WindowsStartup.WindowsStartup).mark("backend-requested", 0);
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
    Effect.provide(
      Layer.merge(
        launchLayer(home, appVersion),
        WindowsStartup.layer(
          Tracer.make({ span: (input) => new Tracer.NativeSpan(input) }),
          Effect.succeed("launch"),
        ),
      ),
    ),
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
  it.effect("keeps precise Windows milestones in the local trace, not OTLP or analytics", () =>
    Effect.gen(function* () {
      const home = temporaryHome();
      const exported: string[] = [];
      const collector = HttpClient.make((request) =>
        Effect.sync(() => {
          if (request.body._tag === "Uint8Array") {
            exported.push(new TextDecoder().decode(request.body.body));
          }
          return HttpClientResponse.fromWeb(request, new Response(null, { status: 200 }));
        }),
      );
      const trace = yield* Effect.gen(function* () {
        const timing = yield* DesktopStartupTiming.DesktopStartupTiming;
        const environment = yield* DesktopEnvironment.DesktopEnvironment;
        yield* timing.windowShown.pipe(Effect.annotateLogs({ runId: "desktop-launch" }));
        yield* timing.backendReady;
        yield* timing.backendReady;
        yield* (yield* timing.workspaceReady({ projectRestored: false }))(undefined);
        const journal = yield* DesktopUpdateFacts.DesktopUpdateFacts;
        assert.deepEqual(yield* journal.pending, []);
        return NodePath.join(environment.logDir, "desktop.trace.ndjson");
      }).pipe(
        Effect.withSpan("exported-control-span"),
        Effect.provide(
          DesktopObservability.layer.pipe(
            Layer.provideMerge(launchLayer(home, "1.2.3")),
            Layer.provide(
              Layer.mergeAll(
                NodeServices.layer,
                Layer.succeed(HttpClient.HttpClient, collector),
                DesktopConfig.layerTest({
                  OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: "https://collector.example/v1/traces",
                  OTEL_EXPORTER_OTLP_TRACES_PROTOCOL: "http/json",
                }),
              ),
            ),
          ),
        ),
        Effect.provideService(HostProcess.Environment, { SCIENT_ANALYTICS_ENABLED: "false" }),
      );
      const decode = Schema.decodeEffect(
        Schema.fromJsonString(
          Schema.Struct({
            name: Schema.String,
            attributes: Schema.Record(Schema.String, Schema.Unknown),
          }),
        ),
      );
      const records = yield* Effect.forEach(
        NodeFS.readFileSync(trace, "utf8").trim().split("\n"),
        (line) => decode(line),
      );
      const milestones = records
        .filter((span) => span.name === "desktop.startup.phase")
        .map((span) => span.attributes);
      assert.deepEqual(
        milestones.map(({ phase }) => phase),
        ["window-shown", "backend-ready", "workspace-ready"],
      );
      for (const milestone of milestones) assert.isNumber(milestone.sinceProcessStartMs);
      for (const milestone of milestones) assert.equal(milestone.launchId, "desktop-launch");
      assert.notInclude(exported.join(""), "desktop-launch");
      assert.include(exported.join(""), "exported-control-span");
      assert.notInclude(exported.join(""), "desktop.startup.phase");
    }),
  );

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
          assert.equal(facts[0]?.properties.shellBucket, "under-2s");
          assert.equal(
            facts[0]?.properties.backendWaitBucket,
            facts[0]?.properties.backendReadyBucket,
          );
          assert.isString(facts[0]?.properties.restoreBucket);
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

  it.effect("buckets the gap to readiness from each first milestone before rounding", () =>
    Effect.gen(function* () {
      const timing = yield* DesktopStartupTiming.DesktopStartupTiming;
      using clock = vi.spyOn(performance, "now").mockReturnValue(16_000);
      yield* timing.backendReady;
      clock.mockReturnValue(22_000);
      yield* timing.windowShown;
      clock.mockReturnValue(24_999);
      yield* timing.windowShown;
      yield* (yield* timing.workspaceReady({ projectRestored: true }))(undefined);
      const [fact] = yield* (yield* DesktopUpdateFacts.DesktopUpdateFacts).pending;
      assert.equal(fact?.properties.uiReadyBucket, "15-30s");
      assert.equal(fact?.properties.windowShownBucket, "15-30s");
      assert.equal(fact?.properties.windowToReadyBucket, "2-4s");
      assert.equal(fact?.properties.restoreBucket, "8-15s");
    }).pipe(
      Effect.scoped,
      Effect.provide(launchLayer(temporaryHome(), "1.2.3")),
      Effect.provideService(HostProcess.Environment, { SCIENT_ANALYTICS_ENABLED: "true" }),
    ),
  );

  it.effect("does not invent wait times when no earlier milestones were observed", () =>
    Effect.gen(function* () {
      const timing = yield* DesktopStartupTiming.DesktopStartupTiming;
      yield* (yield* timing.workspaceReady({ projectRestored: false }))(undefined);
      const [fact] = yield* (yield* DesktopUpdateFacts.DesktopUpdateFacts).pending;
      assert.exists(fact);
      assert.notProperty(fact.properties, "windowToReadyBucket");
      assert.notProperty(fact.properties, "restoreBucket");
    }).pipe(
      Effect.scoped,
      Effect.provide(launchLayer(temporaryHome(), "1.2.3")),
      Effect.provideService(HostProcess.Environment, { SCIENT_ANALYTICS_ENABLED: "true" }),
    ),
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
