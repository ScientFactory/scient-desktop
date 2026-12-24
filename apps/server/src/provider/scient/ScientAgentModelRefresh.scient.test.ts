import { describe, expect, it } from "@effect/vitest";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import { makeManagedServerProvider } from "@t3tools/provider-core/server/managedProvider";
import { makeManualOnlyProviderMaintenanceCapabilities } from "@t3tools/provider-core/server/maintenanceResolver";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import { ForceNativeModelRefresh } from "../OmpProvider.ts";
import { makeScientAgentModelRefresh } from "./ScientAgentModelRefresh.ts";
const hostLayer = Layer.succeed(
  ProviderHost.ProviderHost,
  ProviderHost.ProviderHost.of({
    compatibility: () => Effect.undefined,
    awaitServerReady: Effect.never,
    paths: {
      cwd: process.cwd(),
      baseDir: "/t3",
      stateDir: "/t3/userdata",
      providerStatusCacheDir: "/t3/caches",
      attachmentsDir: "/t3/userdata/attachments",
    },
    settings: {
      get: Effect.succeed(DEFAULT_SERVER_SETTINGS),
      withSnapshot: (use) => use(DEFAULT_SERVER_SETTINGS),
      changes: Stream.empty,
      subscribe: Effect.succeed(Stream.empty),
    },
    shouldRunBackgroundWork: () => Effect.succeed(true),
    resolveAttachmentPath: () => null,
    credentials: () => Effect.die("unused"),
  }),
);

const instanceId = ProviderInstanceId.make("scient");
const driver = ProviderDriverKind.make("scient");
const base: ServerProvider = {
  instanceId,
  driver,
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "unknown" },
  checkedAt: "2026-12-22T12:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
  modelFreshness: { lastSuccessAt: "2026-12-22T12:00:00.000Z", pending: false, error: null },
};

describe("Agent refresh through the managed snapshot", () => {
  it.effect(
    "serializes passive and explicit discovery, preserves force and pending, dedupes repeated clicks",
    () =>
      Effect.gen(function* () {
        const passiveStarted = yield* Deferred.make<void>();
        const explicitStarted = yield* Deferred.make<void>();
        const passiveRelease = yield* Deferred.make<void>();
        const explicitRelease = yield* Deferred.make<void>();
        const calls: boolean[] = [];
        let armed = false;
        const snapshot = yield* makeManagedServerProvider({
          resolveMaintenance: () =>
            Effect.succeed(
              makeManualOnlyProviderMaintenanceCapabilities({
                provider: driver,
                packageName: null,
              }),
            ),
          getSettings: Effect.succeed({}),
          streamSettings: Stream.empty,
          haveSettingsChanged: () => false,
          initialSnapshot: () => Effect.succeed(base),
          refreshOnInterval: false,
          checkProvider: Effect.gen(function* () {
            const force = yield* ForceNativeModelRefresh;
            if (armed) {
              calls.push(force);
              yield* Deferred.succeed(force ? explicitStarted : passiveStarted, undefined);
              yield* Deferred.await(force ? explicitRelease : passiveRelease);
            }
            return base;
          }),
        });
        yield* snapshot.refresh;
        const owner = yield* makeScientAgentModelRefresh(snapshot, instanceId);
        const pendingEvents: boolean[] = [];
        yield* owner.snapshot.streamChanges.pipe(
          Stream.map((provider) => provider.modelFreshness?.pending ?? false),
          Stream.changes,
          Stream.runForEach((pending) =>
            Effect.sync(() => {
              pendingEvents.push(pending);
            }),
          ),
          Effect.forkChild,
        );
        yield* Effect.yieldNow;
        armed = true;
        const passive = yield* owner.refreshModels({ force: false }).pipe(Effect.forkChild);
        yield* Deferred.await(passiveStarted);
        const explicit = yield* owner.refreshModels().pipe(Effect.forkChild);
        const secondClick = yield* owner.refreshModels().pipe(Effect.forkChild);
        yield* Effect.yieldNow;
        yield* Deferred.succeed(passiveRelease, undefined);
        yield* Deferred.await(explicitStarted);
        expect((yield* owner.snapshot.getSnapshot).modelFreshness?.pending).toBe(true);
        expect(calls).toEqual([false, true]);
        yield* Deferred.succeed(explicitRelease, undefined);
        yield* Fiber.join(passive);
        yield* Fiber.join(explicit);
        yield* Fiber.join(secondClick);
        expect(calls).toEqual([false, true]);
        expect((yield* owner.snapshot.getSnapshot).modelFreshness?.pending).toBe(false);
        yield* Effect.yieldNow;
        expect(pendingEvents).toEqual([true, false]);
        yield* owner.refreshModels();
        expect(calls).toEqual([false, true, true]);
      }).pipe(Effect.provide(hostLayer), Effect.scoped),
  );
  it.effect("completes legacy and empty capable refreshes before checking the next provider", () =>
    Effect.gen(function* () {
      const tested: string[] = [];
      for (const [name, freshness] of [
        ["legacy", { supported: false, lastSuccessAt: null, pending: false, error: null }],
        ["empty", { supported: true, lastSuccessAt: null, pending: false, error: null }],
      ] as const) {
        const snapshot = { ...base, modelFreshness: freshness };
        const owner = yield* makeScientAgentModelRefresh(
          {
            getSnapshot: Effect.succeed(snapshot),
            refresh: Effect.succeed(snapshot),
            streamChanges: Stream.empty,
            resolveMaintenance: () =>
              Effect.succeed(
                makeManualOnlyProviderMaintenanceCapabilities({
                  provider: driver,
                  packageName: null,
                }),
              ),
            applyUsageLimits: () => Effect.void,
          },
          instanceId,
        );
        yield* owner.refreshModels();
        tested.push(name);
      }
      tested.push("next-provider");
      expect(tested).toEqual(["legacy", "empty", "next-provider"]);
    }).pipe(Effect.scoped),
  );
  it.effect(
    "retains last success and reports failure when the whole same-instance probe fails",
    () =>
      Effect.gen(function* () {
        const value = yield* Ref.make(base);
        const owner = yield* makeScientAgentModelRefresh(
          {
            getSnapshot: Ref.get(value),
            refresh: Ref.get(value),
            streamChanges: Stream.empty,
            resolveMaintenance: () =>
              Effect.succeed(
                makeManualOnlyProviderMaintenanceCapabilities({
                  provider: driver,
                  packageName: null,
                }),
              ),
            applyUsageLimits: () => Effect.void,
          },
          instanceId,
        );
        yield* owner.snapshot.getSnapshot;
        const { modelFreshness: _freshness, ...withoutFreshness } = base;
        yield* Ref.set(value, { ...withoutFreshness, status: "error", version: null });
        const error = yield* owner.refreshModels().pipe(Effect.flip);
        expect(error.detail).toContain("Could not refresh");
        expect((yield* owner.snapshot.getSnapshot).modelFreshness?.lastSuccessAt).toBe(
          base.modelFreshness?.lastSuccessAt,
        );
        expect((yield* owner.snapshot.getSnapshot).modelFreshness?.error).toContain(
          "Could not refresh",
        );
        // Without an executable there is nothing to refresh, so a global refresh must not fail.
        yield* Ref.set(value, {
          ...withoutFreshness,
          status: "error",
          version: null,
          installed: false,
        });
        yield* owner.refreshModels();
      }).pipe(Effect.scoped),
  );
});
