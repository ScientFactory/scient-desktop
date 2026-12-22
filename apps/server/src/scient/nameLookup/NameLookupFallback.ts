/**
 * macOS's name lookup service can stop answering while the network and the DNS servers work, which
 * stops every agent and download. See docs/internals/provider-lifecycle.md.
 */
import * as NodeDns from "node:dns";
import * as NodeModule from "node:module";

import type { ProviderInstanceId } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { ProviderSessionManagerV2 } from "../../orchestration-v2/ProviderSessionManager.ts";
import * as PeerNameLookup from "../../peer/PeerNameLookup.ts";
import { exemptLoopbackFromProxy } from "../../provider/agentProcessEnvironment.ts";
import { ProviderInstallationGate } from "../../provider/ProviderInstallationGate.ts";
import { ProviderInstanceRegistry } from "../../provider/ProviderInstanceRegistry.ts";
import { ProviderRegistry } from "../../provider/ProviderRegistry.ts";
import { ProviderActivity } from "../providerLifecycle/ProviderActivity.ts";
import { ProviderLifecycleCoordinator } from "../providerLifecycle/ProviderLifecycleCoordinator.ts";
import { startConnectProxy } from "./connectProxy.ts";
import { type Addresses, askConfiguredServers, makeFallbackLookup } from "./fallbackLookup.ts";

/** Where Scient and most agents are downloaded from. */
const WATCHED_HOST = "github.com";
const CHECK_INTERVAL = "1 minute";
/** Longer than a working lookup takes, on a slow network too. */
const SYSTEM_ANSWER_WAIT = "3 seconds";
/** A second look, so a network that is only just coming up is not taken for a stuck service. */
const CONFIRM_DELAY = "2 seconds";
const IDLE_POLL_INTERVAL = "5 seconds";
/** What the system gets to answer first once it is known to stall; most answers take far less. */
const SYSTEM_HEAD_START_MS = 500;

const PROXY_VARIABLES = ["HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"] as const;

/** The two ways to look a name up. Tests replace them. */
export const Lookups = Context.Reference<{
  readonly system: (host: string) => Promise<Addresses>;
  readonly direct: (host: string) => Promise<Addresses>;
}>("t3/scient/nameLookup/NameLookupFallback/Lookups", {
  defaultValue: () => ({
    system: (host) => NodeDns.promises.lookup(host, { all: true }),
    direct: askConfiguredServers,
  }),
});

/** Answers once the system's lookup is stuck: it has not answered twice, and the servers have. */
export const awaitStuckLookup = Effect.gen(function* () {
  const { system, direct } = yield* Lookups;
  // A stuck lookup cannot be cancelled and holds one of Node's threads, so there is only ever one.
  let running: Promise<boolean> | undefined;
  const systemAnswers = Effect.suspend(() => {
    running ??= system(WATCHED_HOST)
      .then(
        () => true,
        () => false,
      )
      .finally(() => {
        running = undefined;
      });
    const current = running;
    return Effect.promise(() => current);
  }).pipe(
    Effect.timeoutOrElse({ duration: SYSTEM_ANSWER_WAIT, orElse: () => Effect.succeed(false) }),
  );
  const serversAnswer = Effect.promise(() =>
    direct(WATCHED_HOST).then(
      (addresses) => addresses.length > 0,
      () => false,
    ),
  );
  const isStuck = systemAnswers.pipe(
    Effect.flatMap((answered) => (answered ? Effect.succeed(false) : serversAnswer)),
  );
  while (true) {
    if (yield* isStuck) {
      yield* Effect.sleep(CONFIRM_DELAY);
      if (yield* isStuck) return;
    }
    yield* Effect.sleep(CHECK_INTERVAL);
  }
});

/** Replaces the lookup Node's sockets use in this process, until the scope closes. */
const replaceNodeLookup = (lookup: Parameters<typeof makeFallbackLookup>[0]["system"]) =>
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
      dns.lookup = Object.assign(replacement, original) as typeof NodeDns.lookup;
      NodeModule.syncBuiltinESMExports();
      return () => {
        dns.lookup = original;
        NodeModule.syncBuiltinESMExports();
      };
    }),
    (restore) => Effect.sync(restore),
  );

/** Points agents started from here on at the proxy, unless the user has one of their own. */
const pointAgentsAt = Effect.fnUntraced(function* (origin: string) {
  const environment = yield* HostProcess.Environment;
  const platform = yield* HostProcess.Platform;
  if (PROXY_VARIABLES.some((name) => environment[name])) return false;
  environment.HTTPS_PROXY = origin;
  environment.https_proxy = origin;
  // Agents on Node read the variables above only when asked to.
  environment.NODE_USE_ENV_PROXY ??= "1";
  exemptLoopbackFromProxy(environment, platform);
  return true;
});

/**
 * Drivers copy the environment when they are built, so the ones built before are rebuilt, each as
 * soon as nothing runs on it. One that was rebuilt meanwhile already has the new environment.
 */
export const rebuildWhenIdle = Effect.fn("NameLookupFallback.rebuildWhenIdle")(function* () {
  const instances = yield* ProviderInstanceRegistry;
  const providers = yield* ProviderRegistry;
  const gate = yield* ProviderInstallationGate;
  const sessions = yield* ProviderSessionManagerV2;
  const activity = yield* ProviderActivity;
  const coordinator = yield* ProviderLifecycleCoordinator;

  const tryRebuild = Effect.fnUntraced(function* (instanceId: ProviderInstanceId) {
    const instance = (yield* instances.listInstances).find(
      (live) => live.instanceId === instanceId,
    );
    if (instance === undefined) return true;
    const operationId = `name-lookup-${instanceId}`;
    const reserved = yield* coordinator.reserve({
      instanceId,
      provider: instance.driverKind,
      reservation: { operationId, kind: "runtime" },
    });
    if (!reserved) return false;
    return yield* Effect.gen(function* () {
      if (!(yield* gate.holdIfIdle([instanceId]))) return false;
      if (yield* activity.isBusy(instance.driverKind)) return false;
      if (!(yield* sessions.closeIdleInstance(instanceId))) return false;
      yield* providers.reloadInstance(instanceId);
      return true;
    }).pipe(
      Effect.scoped,
      Effect.ensuring(coordinator.release({ operationId })),
      Effect.catch((error) =>
        Effect.logWarning("provider could not be restarted with direct name lookup", {
          instanceId,
          error: error.message,
        }).pipe(Effect.as(false)),
      ),
    );
  });

  const before = (yield* instances.listInstances).filter((instance) => instance.enabled);
  yield* Effect.forEach(
    before,
    (instance) =>
      Effect.gen(function* () {
        while (true) {
          const live = (yield* instances.listInstances).includes(instance);
          if (!live || (yield* tryRebuild(instance.instanceId))) return;
          yield* Effect.sleep(IDLE_POLL_INTERVAL);
        }
      }),
    { concurrency: "unbounded", discard: true },
  );
});

/** Looks names up both ways for the rest of the scope. */
export const activate = Effect.fn("NameLookupFallback.activate")(function* () {
  const { direct } = yield* Lookups;
  const clock = yield* Clock.clockWith(Effect.succeed);
  const host = yield* Effect.all({
    executable: HostProcess.ExecutablePath,
    isExecutable: HostProcess.IsExecutable,
    environment: HostProcess.Environment,
    platform: HostProcess.Platform,
  });
  // Stuck system lookups wait in their own process, not on this one's few threads.
  const system =
    (yield* PeerNameLookup.Resolver) ??
    (yield* Effect.acquireRelease(
      Effect.sync(() => PeerNameLookup.makeWorkerResolver(host)),
      (resolver) => Effect.sync(resolver.close),
    ));
  const names = PeerNameLookup.make(system, () => clock.currentTimeMillisUnsafe());
  const lookup = makeFallbackLookup({
    system: names.lookup,
    direct,
    headStartMs: SYSTEM_HEAD_START_MS,
  });
  yield* replaceNodeLookup(lookup);
  const proxy = yield* Effect.acquireRelease(
    Effect.promise(() => startConnectProxy(lookup)),
    (started) => Effect.sync(started.close),
  );
  return yield* pointAgentsAt(proxy.origin);
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    if ((yield* HostProcess.Platform) !== "darwin") return;
    yield* awaitStuckLookup.pipe(
      Effect.andThen(
        Effect.logWarning(
          "macOS is not answering name lookups but the DNS servers are; looking names up directly",
        ),
      ),
      Effect.andThen(activate()),
      Effect.flatMap((agentsChanged) => (agentsChanged ? rebuildWhenIdle() : Effect.void)),
      Effect.catchCause((cause) => Effect.logError("direct name lookup could not start", cause)),
      Effect.forkScoped,
    );
  }),
);
