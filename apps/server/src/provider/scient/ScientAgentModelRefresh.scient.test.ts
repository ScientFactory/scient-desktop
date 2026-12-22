import { describe, expect, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import { makeManagedServerProvider } from "@t3tools/provider-core/server/managedProvider";
import { makeManualOnlyProviderMaintenanceCapabilities } from "@t3tools/provider-core/server/maintenanceResolver";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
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
        armed = true;
        const passive = yield* owner.refreshModels({ force: false }).pipe(Effect.forkChild);
        yield* Deferred.await(passiveStarted);
        const explicit = yield* owner.refreshModels().pipe(Effect.forkChild);
        const secondClick = yield* owner.refreshModels().pipe(Effect.forkChild);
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
      }).pipe(Effect.provide(hostLayer), Effect.scoped),
  );
});
