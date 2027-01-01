import * as NodeOS from "node:os";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, expect, it } from "@effect/vitest";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ProviderRuntimeSummary } from "@t3tools/contracts/providerLifecycle";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../../config.ts";
import { ProcessRunner } from "../../processRunner.ts";
import { ProviderRegistry } from "../../provider/ProviderRegistry.ts";
import { AnalyticsService } from "../../telemetry/AnalyticsService.ts";
import { ProviderRuntimeManager, type ProviderRuntimeOutcome } from "./ProviderRuntimeManager.ts";
import { make, parseMeteredOutput } from "./ScientAgentBackgroundRuntime.ts";

import {
  backgroundRuntimeAction,
  recordAfterUserChange,
  ScientAgentRuntimePolicy,
} from "./ScientAgentRuntimePolicy.ts";

const INSTANCE = ProviderInstanceId.make("scient");

function scientAgent(runtime: Partial<ProviderRuntimeSummary> = {}): ServerProvider {
  return {
    instanceId: INSTANCE,
    driver: ProviderDriverKind.make("scient"),
    enabled: true,
    installed: false,
    version: null,
    status: "error",
    auth: { status: "unknown" },
    checkedAt: "2026-11-13T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    connection: {
      methods: [],
      canDisconnect: false,
      operation: null,
      runtime: {
        source: "missing",
        supportTier: "fully_assisted",
        target: "darwin-arm64",
        actions: ["install"],
        managedVersion: null,
        previousManagedVersion: null,
        qualifiedVersion: "0.1.6",
        operation: null,
        message: "Not installed.",
        ...runtime,
      },
    },
  };
}

describe("backgroundRuntimeAction", () => {
  it("installs a missing agent and updates a Scient-managed one", () => {
    assert.deepStrictEqual(backgroundRuntimeAction(scientAgent(), {}), {
      kind: "start",
      action: "install",
      version: "0.1.6",
    });
    const managed = scientAgent({
      source: "scient_managed",
      actions: ["update", "remove"],
      managedVersion: "0.1.5",
      availableManagedVersion: "0.1.6",
    });
    assert.deepStrictEqual(backgroundRuntimeAction(managed, {}), {
      kind: "start",
      action: "update",
      version: "0.1.6",
    });
    // A system or custom copy belongs to the user.
    assert.strictEqual(
      backgroundRuntimeAction(scientAgent({ source: "system", actions: ["install"] }), {}).kind,
      "wait",
    );
  });

  it("respects the user's Remove or Cancel, and gives up on a release after five failures", () => {
    assert.strictEqual(backgroundRuntimeAction(scientAgent(), { userStopped: true }).kind, "wait");
    const managed = scientAgent({
      source: "scient_managed",
      actions: ["update"],
      availableManagedVersion: "0.1.6",
    });
    assert.strictEqual(backgroundRuntimeAction(managed, { skippedVersion: "0.1.6" }).kind, "wait");
    assert.strictEqual(backgroundRuntimeAction(managed, { skippedVersion: "0.1.5" }).kind, "start");
    assert.strictEqual(
      backgroundRuntimeAction(scientAgent(), { failures: { version: "0.1.6", count: 5 } }).kind,
      "wait",
    );
    assert.strictEqual(
      backgroundRuntimeAction(scientAgent(), { failures: { version: "0.1.5", count: 5 } }).kind,
      "start",
    );
    assert.deepStrictEqual(
      backgroundRuntimeAction(
        scientAgent({
          pendingRecovery: {
            requestId: "reviewed",
            action: "install",
            nextRetryAt: "2026-11-16T02:00:00.000Z",
          },
        }),
        {},
      ),
      { kind: "wait", reason: "requested-recovery" },
    );
  });
});

describe("recordAfterUserChange", () => {
  it("keeps the user's Remove and Cancel, and lets their own install hand back", () => {
    const apply = (action: "install" | "update" | "remove", status: "succeeded" | "cancelled") =>
      recordAfterUserChange(
        { action, status },
        "0.1.6",
      )?.({ failures: { version: "0.1.5", count: 2 } });
    expect(apply("remove", "succeeded")).toMatchObject({ userStopped: true });
    expect(apply("install", "cancelled")).toMatchObject({ userStopped: true });
    expect(apply("update", "cancelled")).toMatchObject({ skippedVersion: "0.1.6" });
    expect(
      recordAfterUserChange(
        { action: "update", status: "succeeded" },
        null,
      )?.({
        userStopped: true,
        skippedVersion: "0.1.6",
      }),
    ).toEqual({});
    expect(recordAfterUserChange({ action: "repair", status: "cancelled" }, "0.1.6")?.({})).toEqual(
      {
        userStopped: true,
        skippedVersion: "0.1.6",
      },
    );
    expect(recordAfterUserChange({ action: "repair", status: "failed" }, "0.1.6")).toBeUndefined();
  });
});

describe("parseMeteredOutput", () => {
  it("reads Windows' connection cost and NetworkManager's connected devices", () => {
    assert.isTrue(parseMeteredOutput("win32", "Fixed\r\n"));
    assert.isTrue(parseMeteredOutput("win32", "Variable"));
    assert.isFalse(parseMeteredOutput("win32", "Unrestricted"));
    assert.isFalse(parseMeteredOutput("win32", ""));
    const nmcli = (state: string, metered: string) =>
      `GENERAL.STATE:${state}\nGENERAL.METERED:${metered}\n\nGENERAL.STATE:10 (unmanaged)\nGENERAL.METERED:unknown\n`;
    assert.isTrue(parseMeteredOutput("linux", nmcli("100 (connected)", "yes (guessed)")));
    assert.isFalse(parseMeteredOutput("linux", nmcli("100 (connected)", "no")));
    assert.isFalse(parseMeteredOutput("linux", nmcli("30 (disconnected)", "yes")));
  });
});

describe("ScientAgentBackgroundRuntime", () => {
  // The record lives in memory, so the loop's only wait is the clock.
  const harness = (outcomes: ReadonlyArray<ProviderRuntimeOutcome>) =>
    Effect.gen(function* () {
      const record = yield* SubscriptionRef.make<string | null>(null);
      const queue = [...outcomes];
      yield* make().pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.mock(ProviderRegistry)({
              getProviders: Effect.succeed([scientAgent()]),
              streamChanges: Stream.never,
            }),
            Layer.mock(ProviderRuntimeManager)({
              plan: () =>
                Effect.succeed({
                  instanceId: INSTANCE,
                  action: "install",
                  target: "darwin-arm64",
                  version: "0.1.6",
                  downloadBytes: 100,
                  sourceLabel: "Scient Agent release",
                  catalogRevision: "reviewed:1",
                  message: "Install.",
                }),
              startInBackground: () => Effect.succeed(queue.shift() ?? "succeeded"),
            }),
            Layer.mock(ProcessRunner)({}),
            Layer.mock(AnalyticsService)({}),
            Layer.succeed(
              ScientAgentRuntimePolicy,
              ScientAgentRuntimePolicy.of({
                read: SubscriptionRef.get(record).pipe(
                  Effect.map((text) => JSON.parse(text ?? "{}")),
                ),
                update: (change) =>
                  SubscriptionRef.modify(record, (text) => {
                    const before = JSON.parse(text ?? "{}");
                    return [before, JSON.stringify(change(before))];
                  }),
              }),
            ),
          ),
        ),
        Effect.provideServiceEffect(
          ServerConfig.ServerConfig,
          ServerConfig.ServerConfig.pipe(
            Effect.map((config) => ({ ...config, mode: "desktop" as const })),
          ),
        ),
        Effect.provide(ServerConfig.layerTest(NodeOS.tmpdir(), { prefix: "scient-background-" })),
        Effect.provideService(HostProcess.Platform, "darwin"),
      );
      const awaitValue = <A>(
        ref: SubscriptionRef.SubscriptionRef<A>,
        done: (value: A) => boolean,
      ) => SubscriptionRef.changes(ref).pipe(Stream.filter(done), Stream.runHead, Effect.asVoid);
      return { record, awaitValue };
    });

  it.effect("remembers that the user cancelled a background install", () =>
    Effect.gen(function* () {
      const { record, awaitValue } = yield* harness(["cancelled"]);
      yield* TestClock.adjust("60 seconds");
      yield* awaitValue(record, (text) => text !== null);
      assert.deepStrictEqual(JSON.parse((yield* SubscriptionRef.get(record))!), {
        userStopped: true,
      });
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
