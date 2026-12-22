/**
 * macOS's name lookups can stop working while the network and the DNS servers do, which stops every
 * agent and download. See docs/internals/provider-lifecycle.md.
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
/** A second name, so a computer or network that refuses only the first is left as it is. */
const CONTROL_HOST = "example.com";
const CHECK_INTERVAL = "1 minute";
/** Longer than a working lookup takes, on a slow network too. */
const SYSTEM_ANSWER_WAIT = "3 seconds";
/** Before the second look, so a network that is just coming up is not taken for a stuck service. */
const CONFIRM_DELAY = "5 seconds";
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

/** Looks names up with the system in a process of its own, started by its first lookup. */
const isolatedSystemLookup = Effect.gen(function* () {
  const host = yield* Effect.all({
    executable: HostProcess.ExecutablePath,
    isExecutable: HostProcess.IsExecutable,
    environment: HostProcess.Environment,
    platform: HostProcess.Platform,
  });
  return (
    (yield* PeerNameLookup.Resolver) ??
    (yield* Effect.acquireRelease(
      Effect.sync(() => PeerNameLookup.makeWorkerResolver(host)),
      (resolver) => Effect.sync(resolver.close),
    ))
  );
});

/**
 * Answers once the system's lookup is stuck: it hangs or fails here, then for two names in
 * `isolated`, while the DNS servers answer.
 */
export const awaitStuckLookup = Effect.fn("NameLookupFallback.awaitStuckLookup")(function* (
  isolated: PeerNameLookup.PeerNameResolver,
) {
  const { system, direct } = yield* Lookups;
  const answers = (lookup: () => Promise<Addresses>) =>
    Effect.promise(() =>
      lookup().then(
        (addresses) => addresses.length > 0,
        () => false,
      ),
    );
  const answersInTime = (lookup: () => Promise<Addresses>) =>
    answers(lookup).pipe(
      Effect.timeoutOrElse({ duration: SYSTEM_ANSWER_WAIT, orElse: () => Effect.succeed(false) }),
    );
  // A stuck lookup cannot be cancelled and holds one of Node's few threads, so one at a time.
  let running: Promise<Addresses> | undefined;
  const lookupHere = () =>
    (running ??= system(WATCHED_HOST).finally(() => {
      running = undefined;
    }));
  while (true) {
    if (!(yield* answersInTime(lookupHere))) {
      yield* Effect.sleep(CONFIRM_DELAY);
      // Two slow names are enough to hold up every lookup in this process, so look outside it.
      const outside = yield* Effect.forEach(
        [WATCHED_HOST, CONTROL_HOST],
        (host) => answersInTime(() => isolated.lookup(host, { all: true })),
        { concurrency: "unbounded" },
      );
      if (!outside.includes(true) && (yield* answers(() => direct(WATCHED_HOST)))) return;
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

/** Looks names up both ways for the rest of the scope. Answers whether agents now do too. */
export const activate = Effect.fn("NameLookupFallback.activate")(function* (
  isolated: PeerNameLookup.PeerNameResolver,
) {
  const { direct } = yield* Lookups;
  const clock = yield* Clock.clockWith(Effect.succeed);
  const lookup = makeFallbackLookup({
    system: PeerNameLookup.make(isolated, () => clock.currentTimeMillisUnsafe()).lookup,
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
    const isolated = yield* isolatedSystemLookup;
    yield* awaitStuckLookup(isolated).pipe(
      Effect.andThen(
        Effect.logWarning(
          "macOS is not answering name lookups but the DNS servers are; looking names up directly",
        ),
      ),
      Effect.andThen(activate(isolated)),
      Effect.flatMap((agentsChanged) => (agentsChanged ? rebuildWhenIdle() : Effect.void)),
      Effect.catchCause((cause) => Effect.logError("direct name lookup could not start", cause)),
      Effect.forkScoped,
    );
  }),
);
