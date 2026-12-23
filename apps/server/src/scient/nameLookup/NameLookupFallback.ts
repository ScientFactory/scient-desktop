/**
 * macOS's name lookups can stop working while the network and the DNS servers do, which stops every
 * agent and download. See docs/internals/provider-lifecycle.md.
 */
import * as NodeDns from "node:dns";
import * as NodeModule from "node:module";
import type * as NodeNet from "node:net";

import { hasOwnProxy, setNameLookupProxy } from "@t3tools/provider-core/server/nameLookupProxy";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";

import { ProviderSessionManagerV2 } from "../../orchestration-v2/ProviderSessionManager.ts";
import * as PeerNameLookup from "../../peer/PeerNameLookup.ts";
import { ProviderInstallationGate } from "../../provider/ProviderInstallationGate.ts";
import { ProviderInstanceRegistry } from "../../provider/ProviderInstanceRegistry.ts";
import { ProviderRegistry } from "../../provider/ProviderRegistry.ts";
import type { ScientProviderInstance } from "../../provider/ScientProviderInstance.ts";
import * as AnalyticsService from "../../telemetry/AnalyticsService.ts";
import { ProviderActivity } from "../providerLifecycle/ProviderActivity.ts";
import { ProviderLifecycleCoordinator } from "../providerLifecycle/ProviderLifecycleCoordinator.ts";
import { startConnectProxy } from "./connectProxy.ts";
import {
  type Addresses,
  askConfiguredServers,
  makeFallbackLookup,
  makeSystemLookup,
  type SystemLookup,
} from "./fallbackLookup.ts";

/** Where Scient and most agents are downloaded from. */
const WATCHED_HOST = "github.com";
/** A second name, so a computer or network that refuses only the first is left as it is. */
const CONTROL_HOST = "example.com";
const CHECK_INTERVAL = "1 minute";
/** Longer than a working lookup takes, on a slow network too. */
const SYSTEM_ANSWER_WAIT = "3 seconds";
/** Before the second look, so a network that is just coming up is not taken for a stuck service. */
const CONFIRM_DELAY = "5 seconds";
/** When a system lookup counts as lost. macOS itself gives up after about this long. */
const SYSTEM_LOOKUP_LIMIT_MS = 30_000;
/** What the system gets to answer first while it is known to be stuck, for names only it knows. */
const SYSTEM_HEAD_START_MS = 1_000;
const IDLE_POLL_INTERVAL = "5 seconds";
/** A provider whose rebuild takes longer accepts new work again. */
const REBUILD_HOLD_LIMIT = Duration.minutes(2);

/** The ways to look a name up. Tests replace them. */
export const Lookups = Context.Reference<{
  /** The system's, in this process. */
  readonly here: (host: string) => Promise<Addresses>;
  /** The computer's DNS servers, without the system. */
  readonly direct: (host: string) => Promise<Addresses>;
}>("t3/scient/nameLookup/NameLookupFallback/Lookups", {
  defaultValue: () => ({
    here: (host) => NodeDns.promises.lookup(host, { all: true }),
    direct: askConfiguredServers,
  }),
});

/** A lookup under way; `outcome` appears when it ends, however late. */
const observe = (lookup: Promise<Addresses>) => {
  const seen: { outcome?: "answered" | "failed" | "unknown"; readonly ended: Promise<void> } = {
    ended: lookup.then(
      (addresses) => {
        seen.outcome = addresses.length > 0 ? "answered" : "failed";
      },
      (error: { readonly workerEnded?: boolean }) => {
        // A lookup process that could not run says nothing about the system.
        seen.outcome = error.workerEnded ? "unknown" : "failed";
      },
    ),
  };
  return seen;
};

const waitFor = (lookups: ReadonlyArray<ReturnType<typeof observe>>) =>
  Effect.forEach(lookups, ({ ended }) => Effect.promise(() => ended), {
    concurrency: "unbounded",
    discard: true,
  }).pipe(Effect.timeoutOption(SYSTEM_ANSWER_WAIT));

const lookOutside = Effect.fnUntraced(function* (system: SystemLookup) {
  const outside = [WATCHED_HOST, CONTROL_HOST].map((host) => observe(system(host, {})));
  yield* waitFor(outside);
  return outside;
});

/**
 * Answers once the system's lookup is stuck: it hangs or fails here, then for two names outside
 * this process, while the DNS servers answer. Any answer from it before the end, even a slow one,
 * means it works.
 */
export const awaitStuckLookup = Effect.fn("NameLookupFallback.awaitStuckLookup")(function* (
  system: SystemLookup,
) {
  const { here, direct } = yield* Lookups;
  let first: ReturnType<typeof observe> | undefined;
  while (true) {
    // A stuck lookup cannot be cancelled and holds one of Node's few threads, so one at a time.
    if (first === undefined || first.outcome !== undefined) first = observe(here(WATCHED_HOST));
    yield* waitFor([first]);
    if (first.outcome !== "answered") {
      yield* Effect.sleep(CONFIRM_DELAY);
      // Two slow names are enough to hold up every lookup in this process, so look outside it.
      const outside = yield* lookOutside(system);
      const servers = observe(direct(WATCHED_HOST));
      yield* Effect.promise(() => servers.ended);
      const works = [first, ...outside].some(
        ({ outcome }) => outcome === "answered" || outcome === "unknown",
      );
      if (!works && servers.outcome === "answered") return;
    }
    yield* Effect.sleep(CHECK_INTERVAL);
  }
});

/** Answers once the system finds both names again without delay. */
export const awaitWorkingLookup = Effect.fn("NameLookupFallback.awaitWorkingLookup")(function* (
  system: SystemLookup,
) {
  while (true) {
    yield* Effect.sleep(CHECK_INTERVAL);
    const outside = yield* lookOutside(system);
    if (outside.every(({ outcome }) => outcome === "answered")) return;
  }
});

/** Replaces the lookup Node's sockets use in this process, until the scope closes. */
const replaceNodeLookup = (lookup: NodeNet.LookupFunction) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      // Sockets read the CommonJS export; ES imports of it follow after the sync.
      const dns = NodeModule.createRequire(import.meta.url)("node:dns") as {
        lookup: typeof NodeDns.lookup;
      };
      const original = dns.lookup;
      const replacement = (host: string, ...rest: ReadonlyArray<unknown>) => {
        const callback = rest.at(-1) as Parameters<typeof lookup>[2];
        const given = rest.length > 1 ? rest[0] : {};
        lookup(host, typeof given === "number" ? { family: given } : (given ?? {}), callback);
      };
      // Its hidden properties tell `util.promisify` to answer with the address and family.
      dns.lookup = Object.defineProperties(
        replacement,
        Object.getOwnPropertyDescriptors(original),
      ) as typeof NodeDns.lookup;
      NodeModule.syncBuiltinESMExports();
      return () => {
        dns.lookup = original;
        NodeModule.syncBuiltinESMExports();
      };
    }),
    (restore) => Effect.sync(restore),
  );

/**
 * Until the scope closes, this process looks names up both ways and agents started from here on
 * go through `proxyOrigin`. Answers false when they keep the proxy the user gave the computer.
 */
export const useFallback = Effect.fn("NameLookupFallback.useFallback")(function* (
  system: SystemLookup,
  proxyOrigin: string,
) {
  const { direct } = yield* Lookups;
  yield* replaceNodeLookup(
    makeFallbackLookup({ system, direct, headStartMs: SYSTEM_HEAD_START_MS }),
  );
  if (hasOwnProxy(yield* HostProcess.Environment)) return false;
  yield* Effect.acquireRelease(
    Effect.sync(() => setNameLookupProxy({ origin: proxyOrigin, active: true })),
    // Agents already started keep using the proxy, which looks names up as this process does.
    () => Effect.sync(() => setNameLookupProxy({ origin: proxyOrigin, active: false })),
  );
  return true;
});

/**
 * Drivers copy the environment when they are built, so the ones built before are rebuilt, one at a
 * time and each only while nothing runs on it. Stops between two of them once they are no longer
 * `wanted`.
 */
export const rebuildWhenIdle = Effect.fn("NameLookupFallback.rebuildWhenIdle")(function* (
  wanted: () => boolean,
) {
  const instances = yield* ProviderInstanceRegistry;
  const providers = yield* ProviderRegistry;
  const gate = yield* ProviderInstallationGate;
  const sessions = yield* ProviderSessionManagerV2;
  const activity = yield* ProviderActivity;
  const coordinator = yield* ProviderLifecycleCoordinator;

  const tryRebuild = Effect.fnUntraced(function* ({
    instanceId,
    driverKind,
  }: ScientProviderInstance) {
    const operationId = `name-lookup-${instanceId}`;
    const reserved = yield* coordinator.reserve({
      instanceId,
      provider: driverKind,
      reservation: { operationId, kind: "runtime" },
    });
    if (!reserved) return false;
    const hold = yield* Scope.make();
    return yield* Effect.gen(function* () {
      if (!(yield* gate.holdIfIdle([instanceId]).pipe(Scope.provide(hold)))) return false;
      if (yield* activity.isBusy(driverKind)) return false;
      if (!(yield* sessions.closeIdleInstance(instanceId))) return false;
      yield* Effect.sleep(REBUILD_HOLD_LIMIT).pipe(
        Effect.andThen(Scope.close(hold, Exit.void)),
        Effect.forkScoped,
      );
      yield* providers.reloadInstance(instanceId);
      return true;
    }).pipe(
      Effect.scoped,
      Effect.ensuring(Scope.close(hold, Exit.void)),
      Effect.ensuring(coordinator.release({ operationId })),
      Effect.catch((error) =>
        Effect.logWarning("provider could not be restarted with direct name lookup", {
          instanceId,
          error: error.message,
        }).pipe(Effect.as(false)),
      ),
    );
  });

  const waiting = new Set((yield* instances.listInstances).filter(({ enabled }) => enabled));
  // Between two turns a provider looks idle for a moment, so one that was busy must stay idle.
  const busyBefore = new Set<ScientProviderInstance>();
  while (waiting.size > 0) {
    for (const instance of waiting) {
      if (!wanted()) return;
      if (!(yield* instances.listInstances).includes(instance)) {
        // Rebuilt meanwhile, with the new environment, or removed.
        waiting.delete(instance);
      } else if (yield* activity.isBusy(instance.driverKind)) {
        busyBefore.add(instance);
      } else if (!busyBefore.delete(instance) && (yield* tryRebuild(instance))) {
        waiting.delete(instance);
      }
    }
    if (waiting.size > 0) yield* Effect.sleep(IDLE_POLL_INTERVAL);
  }
});

/**
 * Keeps names answered for as long as the server runs, and reports each time the system's lookup
 * gets stuck and works again.
 */
export const keepAnswering = Effect.fn("NameLookupFallback.keepAnswering")(function* <E, R>(
  system: SystemLookup,
  openProxy: Effect.Effect<{ readonly origin: string }, E, R>,
) {
  const analytics = yield* AnalyticsService.AnalyticsService;
  // A report must never stop the fallback.
  const report = (event: string, properties: Readonly<Record<string, unknown>>) =>
    analytics.record(event, properties).pipe(Effect.ignoreCause());
  // Kept for the rest of the run once needed: agents remember its address.
  let proxy: { readonly origin: string } | undefined;
  const scope = yield* Effect.scope;
  // A slow rebuild outlives a recovery, so the next time waits for it: one at a time, always.
  const rebuilds = yield* Semaphore.make(1);
  let activation = 0;
  while (true) {
    yield* awaitStuckLookup(system);
    yield* Effect.logWarning(
      "macOS is not answering name lookups but the DNS servers are; looking names up directly",
    );
    const stuckAt = yield* Clock.currentTimeMillis;
    const { origin } = (proxy ??= yield* openProxy);
    const current = ++activation;
    const agentsSwitched = yield* Effect.gen(function* () {
      const switched = yield* useFallback(system, origin);
      if (switched) {
        // In the server's scope: a recovery must not interrupt a provider halfway through.
        yield* rebuildWhenIdle(() => activation === current).pipe(
          rebuilds.withPermit,
          Effect.forkIn(scope),
        );
      }
      yield* report("app.name_lookup.stuck", { agentsSwitched: switched });
      yield* awaitWorkingLookup(system);
      return switched;
    }).pipe(Effect.scoped);
    activation++;
    yield* Effect.logInfo("macOS answers name lookups again");
    yield* report("app.name_lookup.recovered", {
      agentsSwitched,
      durationMs: (yield* Clock.currentTimeMillis) - stuckAt,
    });
  }
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    if ((yield* HostProcess.Platform) !== "darwin") return;
    const host = yield* Effect.all({
      executable: HostProcess.ExecutablePath,
      isExecutable: HostProcess.IsExecutable,
      environment: HostProcess.Environment,
      platform: HostProcess.Platform,
    });
    const worker = yield* Effect.acquireRelease(
      Effect.sync(() => PeerNameLookup.makeWorkerResolver(host)),
      (started) => Effect.sync(started.close),
    );
    const openProxy = Effect.acquireRelease(
      Effect.promise(() => startConnectProxy()),
      (started) => Effect.sync(started.close),
    );
    yield* keepAnswering(makeSystemLookup(worker, SYSTEM_LOOKUP_LIMIT_MS), openProxy).pipe(
      Effect.catchCause((cause) => Effect.logError("direct name lookup stopped", cause)),
      Effect.forkScoped,
    );
  }),
);
