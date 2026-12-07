import * as NodeServices from "@effect/platform-node/NodeServices";
import type { AnalyticsRuntime } from "@scientfactory/analytics";
import { assert, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ServerConfig from "../config.ts";
import * as ScientAnalytics from "./ScientAnalytics.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";

const factory = vi.hoisted(() => vi.fn());
vi.mock("@scientfactory/analytics", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@scientfactory/analytics")>()),
  createAnalyticsRuntime: factory,
}));

function fakeRuntime() {
  let alive = true;
  const recorded: string[] = [];
  const properties: unknown[] = [];
  const runtime: AnalyticsRuntime = {
    get enabled() {
      return alive;
    },
    record: (name, eventProperties) => {
      if (alive) {
        recorded.push(name);
        properties.push(eventProperties);
      }
      return alive;
    },
    ingest: async () => true,
    flush: async () => 0,
    pendingCount: async () => 0,
    close: async () => {
      alive = false;
    },
  };
  return { runtime, recorded, properties };
}

it.layer(NodeServices.layer)("ScientAnalytics controls", (it) => {
  it.effect("reports each owner once per process", () =>
    Effect.gen(function* () {
      const active = fakeRuntime();
      factory.mockReset().mockImplementation(() => active.runtime);
      const { analytics: service } = yield* ScientAnalytics.make;
      const owners = [
        { source: "connect", ownerId: "a".repeat(64) },
        { source: "device", ownerId: "b".repeat(64) },
      ] as const;
      yield* service.recordOwners(owners, "server");
      yield* service.recordOwners(owners, "server");
      assert.deepEqual(
        active.properties.filter((_, index) => active.recorded[index] === "install.owner_observed"),
        [
          { ownerSource: "connect", ownerId: "a".repeat(64), observedBy: "server" },
          { ownerSource: "device", ownerId: "b".repeat(64), observedBy: "server" },
        ],
      );
    }).pipe(Effect.provide(testLayer())),
  );
});

function testLayer(env: Record<string, string> = { SCIENT_ANALYTICS_ENABLED: "true" }) {
  return Layer.mergeAll(
    ManagedPolicy.layerTest(),
    ServerConfig.ServerConfig.layerTest(process.cwd(), { prefix: "scient-analytics-controls-" }),
    ConfigProvider.layer(
      ConfigProvider.fromEnv({
        env,
      }),
    ),
  );
}
