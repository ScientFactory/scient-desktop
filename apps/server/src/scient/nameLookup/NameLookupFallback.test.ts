// oxlint-disable effecttsgo/node-builtin-import -- the tests open real tunnels between local sockets.
import * as NodeDns from "node:dns";
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";
import * as NodeUtil from "node:util";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as TestClock from "effect/testing/TestClock";

import { ProviderSessionManagerV2 } from "../../orchestration-v2/ProviderSessionManager.ts";
import type * as PeerNameLookup from "../../peer/PeerNameLookup.ts";
import * as ProviderInstallationGate from "../../provider/ProviderInstallationGate.ts";
import { ProviderInstanceRegistry } from "../../provider/ProviderInstanceRegistry.ts";
import { ProviderRegistry } from "../../provider/ProviderRegistry.ts";
import { makeProviderRegistryMock } from "../../provider/testUtils/providerRegistryMock.ts";
import type { ScientProviderInstance } from "../../provider/ScientProviderInstance.ts";
import { ProviderActivity } from "../providerLifecycle/ProviderActivity.ts";
import * as ProviderLifecycleCoordinator from "../providerLifecycle/ProviderLifecycleCoordinator.ts";
import type { Addresses } from "./fallbackLookup.ts";
import * as NameLookupFallback from "./NameLookupFallback.ts";

const LOOPBACK: Addresses = [{ address: "127.0.0.1", family: 4 }];
const answered = () => Promise.resolve(LOOPBACK);
const failed = () => Promise.reject(Object.assign(new Error("no"), { code: "ENOTFOUND" }));
const silent = () => new Promise<Addresses>(() => {});

const watch = (lookups: {
  readonly system: () => Promise<Addresses>;
  readonly isolated: (host: string) => Promise<Addresses>;
  readonly direct: () => Promise<Addresses>;
}) =>
  NameLookupFallback.awaitStuckLookup({ lookup: lookups.isolated, concurrent: 4 }).pipe(
    Effect.provideService(NameLookupFallback.Lookups, lookups),
    Effect.forkScoped,
  );
/** One turn of the event loop, in which the settled lookup promises above reach the watcher. */
const settle = Effect.callback<void>((resume) => void setImmediate(() => resume(Effect.void)));
const pass = (duration: "3 seconds" | "5 seconds" | "1 minute") =>
  settle.pipe(Effect.andThen(TestClock.adjust(duration)), Effect.andThen(settle));

it.effect("finds a system lookup that hangs or fails while the DNS servers answer", () =>
  Effect.gen(function* () {
    const hanging = yield* watch({ system: silent, isolated: silent, direct: answered });
    const failing = yield* watch({ system: failed, isolated: failed, direct: answered });
    yield* pass("3 seconds");
    expect(hanging.pollUnsafe()).toBeUndefined();
    expect(failing.pollUnsafe()).toBeUndefined();
    yield* pass("5 seconds");
    yield* pass("3 seconds");
    yield* Fiber.join(hanging);
    yield* Fiber.join(failing);
  }),
);

it.effect("changes nothing while lookups work, are held up, are refused or have no network", () =>
  Effect.gen(function* () {
    let asked = 0;
    const watching = [
      yield* watch({ system: answered, isolated: silent, direct: answered }),
      // This computer refuses the watched name and no other.
      yield* watch({
        system: failed,
        isolated: (host) => (host === "github.com" ? failed() : answered()),
        direct: answered,
      }),
      // Other slow names hold this process's lookup threads; the system itself answers.
      yield* watch({ system: () => (asked++, silent()), isolated: answered, direct: answered }),
      yield* watch({ system: silent, isolated: silent, direct: failed }),
    ];
    for (let minute = 0; minute < 3; minute++) {
      yield* pass("3 seconds");
      yield* pass("5 seconds");
      yield* pass("3 seconds");
      yield* pass("1 minute");
    }
    for (const fiber of watching) expect(fiber.pollUnsafe()).toBeUndefined();
    // The first lookup never settled, so no other joined it.
    expect(asked).toBe(1);
  }),
);

const STUCK: PeerNameLookup.PeerNameResolver = { lookup: silent, concurrent: 4 };

/** `activate` on a computer whose system lookup never answers and whose servers know loopback. */
const withFallback = <A, E, R>(environment: NodeJS.ProcessEnv, effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.provideService(HostProcess.Environment, environment),
    Effect.provideService(NameLookupFallback.Lookups, {
      system: silent,
      direct: (host) => (host === "provider.example" ? answered() : failed()),
    }),
    Effect.scoped,
    Effect.provide(FetchHttpClient.layer),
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

it.live("connects the server and its agents by the DNS servers' answers, until it stops", () => {
  const environment: NodeJS.ProcessEnv = { NO_PROXY: "corp.example" };
  return Effect.gen(function* () {
    const { port } = yield* localServer;
    const systemLookup = NodeDns.lookup;
    yield* withFallback(
      environment,
      Effect.gen(function* () {
        expect(yield* NameLookupFallback.activate(STUCK)).toBe(true);
        const page = yield* HttpClient.get(`http://provider.example:${port}/`);
        expect(yield* page.text).toBe("reached");

        // As callers without options, and through `util.promisify`, use it.
        const promised = yield* Effect.promise(() =>
          NodeUtil.promisify(NodeDns.lookup)("provider.example"),
        );
        expect(promised).toEqual({ address: "127.0.0.1", family: 4 });

        const proxy = environment.HTTPS_PROXY!;
        expect(environment.https_proxy).toBe(proxy);
        expect(environment.NO_PROXY).toBe("corp.example,127.0.0.1,localhost,::1");
        expect(yield* throughProxy(proxy, `provider.example:${port}`)).toMatch(/reached$/u);
        expect(yield* throughProxy(proxy, `127.0.0.1:${port}`)).toMatch(/reached$/u);
      }),
    );
    expect(NodeDns.lookup).toBe(systemLookup);
  }).pipe(Effect.scoped);
});

it.live("answers a tunnel to an unreachable server with an error", () => {
  const environment: NodeJS.ProcessEnv = {};
  return withFallback(
    environment,
    Effect.gen(function* () {
      yield* NameLookupFallback.activate(STUCK);
      const { port, server } = yield* localServer;
      server.close();
      const answer = yield* throughProxy(environment.HTTPS_PROXY!, `provider.example:${port}`);
      expect(answer).toMatch(/^HTTP\/1\.1 502/u);
    }),
  );
});

it.live("leaves a proxy the user set alone", () => {
  const environment: NodeJS.ProcessEnv = { https_proxy: "http://proxy.corp.example:3128" };
  return withFallback(
    environment,
    Effect.gen(function* () {
      expect(yield* NameLookupFallback.activate(STUCK)).toBe(false);
      expect(environment).toEqual({ https_proxy: "http://proxy.corp.example:3128" });
    }),
  );
});

it.effect("restarts each provider with the new environment once nothing runs on it", () =>
  Effect.gen(function* () {
    const instance = (id: string, enabled = true) =>
      ({
        instanceId: ProviderInstanceId.make(id),
        driverKind: ProviderDriverKind.make(id),
        enabled,
      }) as ScientProviderInstance;
    const live = [instance("codex"), instance("claudeAgent"), instance("off", false)];
    const busy = new Set(["claudeAgent"]);
    const reloaded: Array<string> = [];
    const layer = Layer.mergeAll(
      Layer.succeed(ProviderInstanceRegistry, {
        listInstances: Effect.sync(() => [...live]),
      } as unknown as ProviderInstanceRegistry["Service"]),
      Layer.succeed(ProviderRegistry, {
        ...makeProviderRegistryMock([]),
        reloadInstance: (id) => Effect.sync(() => (reloaded.push(id), [])),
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
    const fiber = yield* NameLookupFallback.rebuildWhenIdle().pipe(
      Effect.provide(layer),
      Effect.forkScoped,
    );
    yield* TestClock.adjust("1 minute");
    expect(reloaded).toEqual(["codex"]);
    busy.clear();
    yield* TestClock.adjust("5 seconds");
    yield* Fiber.join(fiber);
    expect(reloaded).toEqual(["codex", "claudeAgent"]);
  }),
);
