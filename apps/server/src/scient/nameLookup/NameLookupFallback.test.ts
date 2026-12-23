// oxlint-disable effecttsgo/node-builtin-import -- the tests open real tunnels between local sockets.
import * as NodeDns from "node:dns";
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";
import * as NodeUtil from "node:util";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  ProviderDriverKind,
  type ProviderInstanceEnvironment,
  ProviderInstanceId,
} from "@t3tools/contracts";
import { mergeProviderInstanceEnvironment } from "@t3tools/provider-core/server/instanceEnvironment";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import { ProviderSessionManagerV2 } from "../../orchestration-v2/ProviderSessionManager.ts";
import { agentProcessEnvironment } from "../../provider/agentProcessEnvironment.ts";
import * as ProviderInstallationGate from "../../provider/ProviderInstallationGate.ts";
import { ProviderInstanceRegistry } from "../../provider/ProviderInstanceRegistry.ts";
import { ProviderRegistry } from "../../provider/ProviderRegistry.ts";
import type { ScientProviderInstance } from "../../provider/ScientProviderInstance.ts";
import { makeProviderRegistryMock } from "../../provider/testUtils/providerRegistryMock.ts";
import { ProviderActivity } from "../providerLifecycle/ProviderActivity.ts";
import * as ProviderLifecycleCoordinator from "../providerLifecycle/ProviderLifecycleCoordinator.ts";
import { resolveLocalLaunch } from "../extensions/connectors/LocalConnectorLaunch.ts";
import { startConnectProxy } from "./connectProxy.ts";
import * as AnalyticsService from "../../telemetry/AnalyticsService.ts";
import type { Addresses } from "./fallbackLookup.ts";
import * as NameLookupFallback from "./NameLookupFallback.ts";

const LOOPBACK: Addresses = [{ address: "127.0.0.1", family: 4 }];
type Lookup = (host: string) => Promise<Addresses>;
const answered: Lookup = () => Promise.resolve(LOOPBACK);
const failed: Lookup = () => Promise.reject(Object.assign(new Error("no"), { code: "ENOTFOUND" }));
const silent: Lookup = () => new Promise<Addresses>(() => {});
const noProcess: Lookup = () =>
  Promise.reject(Object.assign(new Error("ended"), { code: "EAI_AGAIN", workerEnded: true }));

/** One turn of the event loop, in which the settled lookup promises above reach the watcher. */
const settle = Effect.callback<void>((resume) => void setImmediate(() => resume(Effect.void)));
const pass = (duration: "100 millis" | "3 seconds" | "5 seconds" | "1 minute") =>
  settle.pipe(Effect.andThen(TestClock.adjust(duration)), Effect.andThen(settle));

const watch = (lookups: { readonly here: Lookup; readonly outside: Lookup; direct: Lookup }) =>
  NameLookupFallback.awaitStuckLookup(lookups.outside).pipe(
    Effect.provideService(NameLookupFallback.Lookups, lookups),
    Effect.forkScoped,
  );

it.effect("finds a system lookup that hangs or fails while the DNS servers answer", () =>
  Effect.gen(function* () {
    const hanging = yield* watch({ here: silent, outside: silent, direct: answered });
    const failing = yield* watch({ here: failed, outside: failed, direct: answered });
    yield* pass("3 seconds");
    expect(hanging.pollUnsafe()).toBeUndefined();
    expect(failing.pollUnsafe()).toBeUndefined();
    yield* pass("5 seconds");
    yield* pass("3 seconds");
    yield* Fiber.join(hanging);
    yield* Fiber.join(failing);
  }),
);

it.effect("changes nothing when the system answers at all, or nothing shows that it is stuck", () =>
  Effect.gen(function* () {
    let asked = 0;
    const slow = Promise.withResolvers<Addresses>();
    const watching = [
      yield* watch({ here: answered, outside: silent, direct: answered }),
      // Slower than the wait, but it answers before the second look has ended.
      yield* watch({
        here: () => slow.promise,
        outside: silent,
        direct: answered,
      }),
      // This computer refuses the watched name and no other.
      yield* watch({
        here: failed,
        outside: (host) => (host === "github.com" ? failed(host) : answered(host)),
        direct: answered,
      }),
      // Other slow names hold this process's lookup threads; the system itself answers.
      yield* watch({
        here: (host) => {
          asked++;
          return silent(host);
        },
        outside: answered,
        direct: answered,
      }),
      yield* watch({ here: failed, outside: noProcess, direct: answered }),
      yield* watch({ here: silent, outside: silent, direct: failed }),
    ];
    yield* pass("3 seconds");
    yield* pass("100 millis");
    slow.resolve(LOOPBACK);
    for (let minute = 0; minute < 3; minute++) {
      yield* pass("5 seconds");
      yield* pass("3 seconds");
      yield* pass("1 minute");
      yield* pass("3 seconds");
    }
    for (const fiber of watching) expect(fiber.pollUnsafe()).toBeUndefined();
    // The first lookup never ended, so no other joined it.
    expect(asked).toBe(1);
  }),
);

it.effect("stops once the system answers both names again", () =>
  Effect.gen(function* () {
    let works = false;
    const recovery = yield* NameLookupFallback.awaitWorkingLookup((host) =>
      works || host === "example.com" ? answered(host) : silent(host),
    ).pipe(Effect.forkScoped);
    yield* pass("1 minute");
    yield* pass("3 seconds");
    expect(recovery.pollUnsafe()).toBeUndefined();
    works = true;
    yield* pass("1 minute");
    yield* Fiber.join(recovery);
  }),
);

/** On a computer whose system lookup never answers and whose DNS servers know one name. */
const onStuckComputer = <A, E, R>(environment: NodeJS.ProcessEnv, effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.provideService(HostProcess.Environment, environment),
    Effect.provideService(NameLookupFallback.Lookups, {
      here: silent,
      direct: (host) => (host === "provider.example" ? answered(host) : failed(host)),
    }),
    Effect.scoped,
    Effect.provide(FetchHttpClient.layer),
  );

const proxyServer = Effect.acquireRelease(
  Effect.promise(() => startConnectProxy()),
  (proxy) => Effect.sync(proxy.close),
);

const localServer = Effect.acquireRelease(
  Effect.promise(async () => {
    const server = NodeHttp.createServer((_request, response) => response.end("reached"));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    return { server, port: (server.address() as NodeNet.AddressInfo).port };
  }),
  ({ server }) => Effect.sync(() => server.close()),
);

/** Asks the proxy for a tunnel to `target`, then sends one request through it. */
const throughProxy = (origin: string, target: string) =>
  Effect.promise(
    () =>
      new Promise<string>((resolve, reject) => {
        const socket = NodeNet.connect(Number(new URL(origin).port), "127.0.0.1");
        let received = "";
        socket.on("error", reject);
        socket.on("end", () => resolve(received));
        socket.on("data", (chunk) => {
          if (received === "" && String(chunk).startsWith("HTTP/1.1 200"))
            socket.write("GET / HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n");
          received += String(chunk);
        });
        socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`);
      }),
  );

it.live("connects the server and its tunnels by the DNS servers' answers, until it ends", () =>
  Effect.gen(function* () {
    const { port } = yield* localServer;
    const { origin } = yield* proxyServer;
    const systemLookup = NodeDns.lookup;
    yield* onStuckComputer(
      {},
      Effect.gen(function* () {
        expect(yield* NameLookupFallback.useFallback(silent, origin)).toBe(true);
        const page = yield* HttpClient.get(`http://provider.example:${port}/`);
        expect(yield* page.text).toBe("reached");
        // As callers without options, and through `util.promisify`, use it.
        const promised = yield* Effect.promise(() =>
          NodeUtil.promisify(NodeDns.lookup)("provider.example"),
        );
        expect(promised).toEqual({ address: "127.0.0.1", family: 4 });
        expect(yield* throughProxy(origin, `provider.example:${port}`)).toMatch(/reached$/u);
      }),
    );
    expect(NodeDns.lookup).toBe(systemLookup);
    // Agents started before the system recovered still go through the proxy.
    expect(yield* throughProxy(origin, `127.0.0.1:${port}`)).toMatch(/reached$/u);
  }).pipe(Effect.scoped),
);

it.live("answers a tunnel to an unreachable server with an error", () =>
  Effect.gen(function* () {
    const { origin } = yield* proxyServer;
    const { port, server } = yield* localServer;
    server.close();
    expect(yield* throughProxy(origin, `127.0.0.1:${port}`)).toMatch(/^HTTP\/1\.1 502/u);
  }).pipe(Effect.scoped),
);

const ORIGIN = "http://127.0.0.1:12345";
/** An agent's proxies as each of the two builders of agent environments sets them. */
const proxiesOf = (
  instanceEnvironment: ProviderInstanceEnvironment,
  baseEnv: NodeJS.ProcessEnv = {},
) =>
  Effect.gen(function* () {
    const environments = [
      yield* mergeProviderInstanceEnvironment(instanceEnvironment, baseEnv),
      agentProcessEnvironment({ baseEnv, instanceEnvironment, platform: "darwin" }),
    ];
    return environments.map((environment) =>
      Object.fromEntries(
        Object.entries(environment).filter(([name]) => /^(https|all)_proxy$/iu.test(name)),
      ),
    );
  });
const variable = (name: string, value: string) => ({ name, value, sensitive: false });

it.effect("gives agents the proxy while lookups are stuck, and never over the user's own", () =>
  onStuckComputer(
    {},
    Effect.gen(function* () {
      const both = (proxies: Record<string, string>) => [proxies, proxies];
      const ours = both({ HTTPS_PROXY: ORIGIN, https_proxy: ORIGIN });
      expect(yield* proxiesOf([])).toEqual(both({}));
      yield* Effect.gen(function* () {
        yield* NameLookupFallback.useFallback(silent, ORIGIN);
        expect(yield* proxiesOf([])).toEqual(ours);
        for (const name of ["HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"]) {
          const own = both({ [name]: "http://corp.example:3128" });
          const configured = [variable(name, "http://corp.example:3128")];
          expect(yield* proxiesOf(configured)).toEqual(own);
          // Built from an environment that already had this proxy.
          expect(yield* proxiesOf(configured, ours[0])).toEqual(own);
        }
        // Turned off on purpose for this provider.
        expect(yield* proxiesOf([variable("HTTPS_PROXY", "")])).toEqual(both({ HTTPS_PROXY: "" }));
      }).pipe(Effect.scoped);
      expect(yield* proxiesOf([], ours[0])).toEqual(both({}));
    }),
  ),
);

it.effect("gives local connectors the proxy, and never over one set for the connector", () =>
  onStuckComputer(
    {},
    Effect.gen(function* () {
      const environmentOf = (environment: Record<string, string>) =>
        resolveLocalLaunch(
          { runtime: "system", command: process.execPath, args: [], environment },
          {},
          "/",
        ).pipe(Effect.map((launch) => launch.environment));
      yield* NameLookupFallback.useFallback(silent, ORIGIN);
      expect(yield* environmentOf({})).toMatchObject({ HTTPS_PROXY: ORIGIN, https_proxy: ORIGIN });
      const own = yield* environmentOf({ HTTPS_PROXY: "http://corp.example:3128" });
      expect(own).toMatchObject({ HTTPS_PROXY: "http://corp.example:3128" });
      expect(own).not.toHaveProperty("https_proxy");
      expect(own).not.toHaveProperty("NODE_USE_ENV_PROXY");
      const exclusions = yield* environmentOf({ NO_PROXY: "internal.example" });
      expect(exclusions.no_proxy).toMatch(/^internal\.example,/u);
      expect(exclusions.NO_PROXY).toBe(exclusions.no_proxy);
    }),
  ).pipe(Effect.provideService(HostProcess.Platform, "darwin"), Effect.provide(NodeServices.layer)),
);

it.effect("leaves agents alone when the computer has a proxy", () =>
  onStuckComputer(
    { https_proxy: "http://corp.example:3128" },
    Effect.gen(function* () {
      expect(yield* NameLookupFallback.useFallback(silent, ORIGIN)).toBe(false);
      expect(yield* proxiesOf([])).toEqual([{}, {}]);
    }),
  ),
);

it.effect("restarts providers one at a time, each once nothing has run on it for a while", () =>
  Effect.gen(function* () {
    const instance = (id: string, enabled = true) =>
      ({
        instanceId: ProviderInstanceId.make(id),
        driverKind: ProviderDriverKind.make(id),
        enabled,
      }) as ScientProviderInstance;
    const live = [
      instance("codex"),
      instance("droid"),
      instance("claudeAgent"),
      instance("off", false),
    ];
    const busy = new Set(["claudeAgent"]);
    const reloaded: Array<string> = [];
    const codexReload = yield* Deferred.make<void>();
    const layer = Layer.mergeAll(
      Layer.succeed(ProviderInstanceRegistry, {
        listInstances: Effect.sync(() => [...live]),
      } as unknown as ProviderInstanceRegistry["Service"]),
      Layer.succeed(ProviderRegistry, {
        ...makeProviderRegistryMock([]),
        reloadInstance: (id) =>
          Effect.gen(function* () {
            if (id === "codex") yield* Deferred.await(codexReload);
            reloaded.push(id);
            live[live.findIndex(({ instanceId }) => instanceId === id)] = instance(id);
            return [];
          }),
      }),
      Layer.succeed(ProviderSessionManagerV2, {
        closeIdleInstance: () => Effect.succeed(true),
      } as unknown as ProviderSessionManagerV2["Service"]),
      Layer.succeed(ProviderActivity, {
        isBusy: (driver) => Effect.sync(() => busy.has(driver)),
      }),
      ProviderInstallationGate.layer,
      ProviderLifecycleCoordinator.layer,
      NodeServices.layer,
    );
    yield* Effect.gen(function* () {
      const gate = yield* ProviderInstallationGate.ProviderInstallationGate;
      const fiber = yield* NameLookupFallback.rebuildWhenIdle(() => true).pipe(Effect.forkScoped);
      yield* TestClock.adjust("30 seconds");
      // Work on another provider starts while a slow one restarts.
      yield* gate.execute(ProviderInstanceId.make("droid"), Effect.void);
      expect(reloaded).toEqual([]);

      yield* Deferred.succeed(codexReload, undefined);
      yield* TestClock.adjust("1 minute");
      expect(reloaded).toEqual(["codex", "droid"]);
      busy.clear();
      yield* TestClock.adjust("5 seconds");
      expect(reloaded).toEqual(["codex", "droid"]);
      yield* TestClock.adjust("5 seconds");
      yield* Fiber.join(fiber);
      expect(reloaded).toEqual(["codex", "droid", "claudeAgent"]);

      // A rebuild that waited for its turn until the system had recovered does nothing.
      yield* NameLookupFallback.rebuildWhenIdle(() => false);
      expect(reloaded).toHaveLength(3);
      // The next time, all again: a provider may have started an agent without the proxy since.
      yield* NameLookupFallback.rebuildWhenIdle(() => true);
      expect(reloaded).toHaveLength(6);
    }).pipe(Effect.scoped, Effect.provide(layer));
  }),
);

it.effect.each([
  { agentsSwitched: true, environment: {} },
  { agentsSwitched: false, environment: { https_proxy: "http://corp.example:3128" } },
])(
  "reports lookups that get stuck and recover (agents switched: $agentsSwitched)",
  ({ agentsSwitched, environment }) =>
    Effect.gen(function* () {
      const reports: Array<readonly [string, unknown]> = [];
      let system = silent;
      const services = Layer.mergeAll(
        Layer.succeed(ProviderInstanceRegistry, {
          listInstances: Effect.succeed([]),
        } as unknown as ProviderInstanceRegistry["Service"]),
        Layer.succeed(ProviderRegistry, makeProviderRegistryMock([])),
        Layer.succeed(ProviderSessionManagerV2, {} as ProviderSessionManagerV2["Service"]),
        Layer.succeed(ProviderActivity, {} as ProviderActivity["Service"]),
        Layer.succeed(AnalyticsService.AnalyticsService, {
          record: (event: string, properties?: unknown) => {
            reports.push([event, properties]);
            // A report that breaks must not stop the fallback.
            return Effect.die("no analytics");
          },
        } as unknown as AnalyticsService.AnalyticsService["Service"]),
        ProviderInstallationGate.layer,
        ProviderLifecycleCoordinator.layer,
        NodeServices.layer,
      );
      yield* Effect.gen(function* () {
        yield* NameLookupFallback.keepAnswering(
          (host) => system(host),
          Effect.succeed({ origin: ORIGIN }),
        ).pipe(Effect.forkScoped);
        for (const wait of ["3 seconds", "5 seconds", "3 seconds"] as const) yield* pass(wait);
        const stuck = ["app.name_lookup.stuck", { agentsSwitched }] as const;
        expect(reports).toEqual([stuck]);
        yield* pass("1 minute");
        yield* pass("3 seconds");
        expect(reports).toHaveLength(1);

        system = answered;
        yield* pass("1 minute");
        const recovered = ["app.name_lookup.recovered", { agentsSwitched, durationMs: 123_000 }];
        expect(reports).toEqual([stuck, recovered]);

        system = silent;
        yield* pass("1 minute");
        for (const wait of ["3 seconds", "5 seconds", "3 seconds"] as const) yield* pass(wait);
        expect(reports).toEqual([stuck, recovered, stuck]);
      }).pipe(
        Effect.scoped,
        Effect.provide(services),
        Effect.provideService(HostProcess.Environment, environment),
        Effect.provideService(NameLookupFallback.Lookups, {
          here: (host) => system(host),
          direct: answered,
        }),
      );
    }),
);
