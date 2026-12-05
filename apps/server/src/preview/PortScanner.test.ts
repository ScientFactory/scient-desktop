// @effect-diagnostics nodeBuiltinImport:off -- the stop test drives real server processes.
import * as NodeChildProcess from "node:child_process";
import * as NodeNet from "node:net";
import * as Clock from "effect/Clock";
import * as Fiber from "effect/Fiber";
import * as Cause from "effect/Cause";

import { it as effectIt } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  CONFIGURED_LOCAL_SERVER_URLS_MAX_ITEMS,
  PREVIEW_URL_MAX_LENGTH,
  type DiscoveredLocalServer,
} from "@t3tools/contracts";
import * as ProcessGroup from "@t3tools/provider-core/server/processGroup";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PlatformError from "effect/PlatformError";
import * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";
import { expect, vi } from "vite-plus/test";
import { FetchHttpClient } from "effect/http";

import * as OwnedLocalEndpoints from "../localEndpoints/OwnedLocalEndpointRegistry.ts";
import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as ProcessLauncher from "../process/ProcessLauncher.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as PortScanner from "./PortScanner.ts";

vi.mock("@t3tools/provider-core/server/processGroup", { spy: true });

const processProbeFailure: ProcessRunner.ProcessRunner["Service"]["run"] = (input) =>
  Effect.fail(
    new ProcessRunner.ProcessSpawnError({
      command: input.command,
      argumentCount: input.args.length,
      cwd: input.cwd,
      cause: PlatformError.systemError({
        _tag: "NotFound",
        module: "ChildProcess",
        method: "spawn",
        description: "PowerShell is not installed in the test environment",
      }),
    }),
  );

const layerTestProcessRunner = Layer.succeed(ProcessRunner.ProcessRunner, {
  run: processProbeFailure,
});
const TestOwnedLocalEndpointsLive = OwnedLocalEndpoints.layer;

const layerNoProc = FileSystem.layerNoop({});

const layerForeground = Layer.mock(BackgroundPolicy.BackgroundPolicy)({
  shouldRunOpportunisticWork: Effect.succeed(true),
});

const layerScanner = PortScanner.layer.pipe(Layer.provide(layerForeground));

const layerProbeFailure = (
  run: ProcessRunner.ProcessRunner["Service"]["run"],
  fetch: typeof globalThis.fetch = globalThis.fetch,
  fileSystem: Layer.Layer<FileSystem.FileSystem> = layerNoProc,
) =>
  layerScanner.pipe(
    Layer.provide(
      Layer.mergeAll(
        fileSystem,
        Layer.succeed(ProcessRunner.ProcessRunner, { run }),
        Layer.succeed(HostProcess.Platform, "linux"),
        FetchHttpClient.layer.pipe(Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetch))),
        TestOwnedLocalEndpointsLive,
      ),
    ),
  );

const layerTestPortDiscovery = layerScanner.pipe(
  Layer.provide(
    Layer.mergeAll(
      layerNoProc,
      layerTestProcessRunner,
      Layer.succeed(HostProcess.Platform, "win32"),
      FetchHttpClient.layer,
      TestOwnedLocalEndpointsLive,
    ),
  ),
);

const LSOF_TEST_PORT = 43_123;

effectIt.effect("unknown listeners and terminal ownership never authorize protocol probes", () => {
  const requests: string[] = [];
  const layer = makeLsofScannerLayer({
    pid: () => 1234,
    listeners: () => [
      { pid: 1234, port: LSOF_TEST_PORT },
      { pid: 5678, port: 8888 },
    ],
    fetch: ((url: Parameters<typeof globalThis.fetch>[0]) => {
      requests.push(String(url));
      return Promise.resolve(new Response("ok", { headers: { "content-type": "text/html" } }));
    }) as typeof globalThis.fetch,
  });
  return Effect.gen(function* () {
    const scanner = yield* PortScanner.PortDiscovery;
    yield* scanner.registerTerminalProcesses({
      threadId: "test",
      terminalId: "term",
      processIds: [1234],
    });
    for (let i = 0; i < 20; i += 1) expect(yield* scanner.scan()).toEqual([]);
    expect(requests).toEqual([]);
    const explicit = `http://localhost:${LSOF_TEST_PORT}/app`;
    const servers = yield* scanner.scan([explicit]);
    expect(servers[0]?.terminal?.terminalId).toBe("term");
    expect(requests).toEqual([explicit]);
    yield* scanner.unregisterTerminal({ threadId: "test", terminalId: "term" });
    expect(yield* scanner.scan()).toEqual([]);
    expect(requests).toEqual([explicit]);
  }).pipe(Effect.provide(layer));
});

const processOutput = (stdout: string): ProcessRunner.ProcessRunOutput => ({
  stdout,
  stderr: "",
  code: ChildProcessSpawner.ExitCode(0),
  timedOut: false,
  stdoutTruncated: false,
  stderrTruncated: false,
  stdoutInvalidUtf8: false,
  stderrInvalidUtf8: false,
});

const ownedScanner = (processIds: ReadonlyArray<number> = [1234]) =>
  Effect.tap(PortScanner.PortDiscovery, (scanner) =>
    scanner.registerTerminalProcesses({
      threadId: "scanner-thread",
      terminalId: "scanner-terminal",
      processIds,
    }),
  );

effectIt.effect(
  "forgetting a URL discards cached readiness instead of granting future discovery",
  () => {
    const requests: string[] = [];
    const url = `http://localhost:${LSOF_TEST_PORT}/`;
    const layer = makeLsofScannerLayer({
      pid: () => 1234,
      fetch: ((input: Parameters<typeof globalThis.fetch>[0]) => {
        requests.push(String(input));
        return Promise.resolve(new Response("ok", { headers: { "content-type": "text/html" } }));
      }) as typeof globalThis.fetch,
    });
    return Effect.gen(function* () {
      const scanner = yield* PortScanner.PortDiscovery;
      expect(yield* scanner.scan([url])).toHaveLength(1);
      expect(yield* scanner.scan()).toEqual([]);
      expect(requests).toEqual([url]);
      expect(yield* scanner.scan([url])).toHaveLength(1);
      expect(requests).toEqual([url, url]);
    }).pipe(Effect.provide(layer));
  },
);

effectIt.effect("revalidates explicit targets when the listener process changes", () => {
  let pid = 1234;
  const requests: string[] = [];
  const url = `http://localhost:${LSOF_TEST_PORT}/`;
  const layer = makeLsofScannerLayer({
    pid: () => pid,
    fetch: ((input: Parameters<typeof globalThis.fetch>[0]) => {
      requests.push(String(input));
      return Promise.resolve(new Response("ok", { headers: { "content-type": "text/html" } }));
    }) as typeof globalThis.fetch,
  });
  return Effect.gen(function* () {
    const scanner = yield* PortScanner.PortDiscovery;
    yield* scanner.scan([url]);
    pid += 1;
    yield* scanner.scan([url]);
    expect(requests).toEqual([url, url]);
  }).pipe(Effect.provide(layer));
});

const makeLsofScannerLayer = (input: {
  readonly pid: () => number;
  readonly port?: () => number;
  readonly listeners?: () => ReadonlyArray<{ readonly pid: number; readonly port: number }>;
  readonly fetch: typeof globalThis.fetch;
  readonly ownedLocalEndpointsLayer?: Layer.Layer<OwnedLocalEndpoints.OwnedLocalEndpointRegistry>;
  readonly stdout?: () => string;
  readonly backgroundPolicy?: Layer.Layer<BackgroundPolicy.BackgroundPolicy>;
}) =>
  PortScanner.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        input.backgroundPolicy ?? layerForeground,
        layerNoProc,
        Layer.succeed(ProcessRunner.ProcessRunner, {
          run: () =>
            Effect.succeed({
              stdout:
                input.stdout?.() ??
                (
                  input.listeners?.() ?? [
                    { pid: input.pid(), port: input.port?.() ?? LSOF_TEST_PORT },
                  ]
                )
                  .map(({ pid, port }) => `p${pid}\ncnode\nn*:${port}\n`)
                  .join(""),
              stderr: "",
              code: null,
              timedOut: false,
              stdoutTruncated: false,
              stderrTruncated: false,
              stdoutInvalidUtf8: false,
              stderrInvalidUtf8: false,
            }),
        }),
        Layer.succeed(HostProcess.Platform, "linux"),
        FetchHttpClient.layer.pipe(
          Layer.provide(Layer.succeed(FetchHttpClient.Fetch, input.fetch)),
        ),
        input.ownedLocalEndpointsLayer ?? TestOwnedLocalEndpointsLive,
      ),
    ),
  );

const openServer = (
  port: number,
  onConnection: (socket: NodeNet.Socket) => void,
): Effect.Effect<NodeNet.Server | null> =>
  Effect.callback((resume) => {
    const server = NodeNet.createServer(onConnection);
    server.once("error", () => {
      resume(Effect.succeed(null));
    });
    server.listen(port, "127.0.0.1", () => {
      resume(Effect.succeed(server));
    });
    return Effect.sync(() => {
      server.close();
    });
  });

const closeServer = (server: NodeNet.Server): Effect.Effect<void> =>
  Effect.callback((resume) => {
    server.close(() => resume(Effect.void));
  });

const openCommonDevServer = Effect.fn("PortScannerTest.openCommonDevServer")(function* (
  onConnection: (socket: NodeNet.Socket) => void,
) {
  const server = yield* openServer(0, onConnection);
  const address = server?.address();
  if (!server || !address || typeof address === "string") {
    return yield* Effect.die(new Error("Could not open the preview scanner test listener"));
  }
  return { port: address.port, server };
});

const commonDevServer = Effect.acquireRelease(
  openCommonDevServer((socket) => {
    socket.once("data", () => {
      socket.end("HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: 5\r\n\r\nhello");
    });
  }),
  ({ server }) => closeServer(server),
);

/**
 * Integration tests against a real TCP listener. We provide the Windows host
 * platform with a failing listener probe so the tests exercise configured URLs
 * without depending on `lsof` being installed.
 */
effectIt.layer(layerTestPortDiscovery)("PortDiscovery integration (configured URLs)", (it) => {
  it.effect(
    "retain drives an immediate broadcast to subscribers",
    Effect.fn("PortScannerTest.retainBroadcastsImmediately")(function* () {
      const { port } = yield* commonDevServer;
      const received: number[] = [];
      const scanner = yield* PortScanner.PortDiscovery;
      yield* scanner.subscribe(
        { configuredUrls: [`http://127.0.0.1:${port}/`], initialSnapshot: [] },
        (servers) =>
          Effect.sync(() => {
            for (const server of servers) received.push(server.port);
          }),
      );
      yield* scanner.retain;
      expect(received).toEqual([port]);
    }),
  );
});

effectIt.effect("revalidates a successful HTML probe after its cache entry expires", () => {
  let responds = true;
  const requests: string[] = [];
  const fetchFn = ((input: Parameters<typeof globalThis.fetch>[0]) => {
    requests.push(String(input));
    return responds
      ? Promise.resolve(new Response("hello", { headers: { "content-type": "text/html" } }))
      : Promise.reject(new TypeError("not HTTP"));
  }) as typeof globalThis.fetch;
  const layer = makeLsofScannerLayer({ pid: () => 1234, fetch: fetchFn });

  return Effect.gen(function* () {
    const scanner = yield* PortScanner.PortDiscovery;
    expect(yield* scanner.scan([`http://localhost:${LSOF_TEST_PORT}/`])).toHaveLength(1);
    expect(yield* scanner.scan([`http://localhost:${LSOF_TEST_PORT}/`])).toHaveLength(1);
    expect(requests).toEqual([`http://localhost:${LSOF_TEST_PORT}/`]);

    responds = false;
    yield* TestClock.adjust(Duration.seconds(15));
    expect(yield* scanner.scan([`http://localhost:${LSOF_TEST_PORT}/`])).toHaveLength(0);
    expect(requests).toEqual([
      `http://localhost:${LSOF_TEST_PORT}/`,
      `http://localhost:${LSOF_TEST_PORT}/`,
    ]);
  }).pipe(Effect.provide(layer));
});

effectIt.effect("never sends HTTP bytes to a protected internal endpoint", () => {
  const requests: string[] = [];
  let protectedPort = 0;
  const ownedLocalEndpointsLayer = OwnedLocalEndpoints.layer;
  const scannerLayer = makeLsofScannerLayer({
    pid: () => 7_777,
    port: () => protectedPort,
    fetch: ((input: Parameters<typeof globalThis.fetch>[0]) => {
      requests.push(String(input));
      return Promise.resolve(new Response("hello", { headers: { "content-type": "text/html" } }));
    }) as typeof globalThis.fetch,
    ownedLocalEndpointsLayer,
  });
  const layer = Layer.merge(scannerLayer, ownedLocalEndpointsLayer);

  return Effect.gen(function* () {
    const registry = yield* OwnedLocalEndpoints.OwnedLocalEndpointRegistry;
    const lease = yield* registry.reserveProtectedLoopbackTcpPorts({
      owner: "compute-test",
      purpose: "private-protocol",
      count: 1,
    });
    protectedPort = lease.ports[0] ?? 0;
    yield* lease.handoff;

    // Terminal ownership lists a declared listener, but never a protected one.
    const scanner = yield* ownedScanner([7_777]);
    expect(
      yield* scanner.scan([
        `http://localhost:${protectedPort}/`,
        `https://127.0.0.1:${protectedPort}/`,
      ]),
    ).toEqual([]);
    expect(requests).toEqual([]);

    yield* lease.release;
    expect(yield* scanner.scan([`http://localhost:${protectedPort}/`])).toHaveLength(1);
    expect(requests).toEqual([`http://localhost:${protectedPort}/`]);
  }).pipe(Effect.provide(layer));
});

effectIt.effect("still discovers a normal web port owned by the same process", () => {
  const requests: string[] = [];
  let protectedPort = 0;
  const ownedLocalEndpointsLayer = OwnedLocalEndpoints.layer;
  const scannerLayer = makeLsofScannerLayer({
    pid: () => 7_778,
    listeners: () => [
      { pid: 7_778, port: protectedPort },
      { pid: 7_778, port: LSOF_TEST_PORT },
    ],
    fetch: ((input: Parameters<typeof globalThis.fetch>[0]) => {
      requests.push(String(input));
      return Promise.resolve(new Response("hello", { headers: { "content-type": "text/html" } }));
    }) as typeof globalThis.fetch,
    ownedLocalEndpointsLayer,
  });
  const layer = Layer.merge(scannerLayer, ownedLocalEndpointsLayer);

  return Effect.gen(function* () {
    const registry = yield* OwnedLocalEndpoints.OwnedLocalEndpointRegistry;
    const lease = yield* registry.reserveProtectedLoopbackTcpPorts({
      owner: "compute-test",
      purpose: "private-protocol",
      count: 1,
    });
    protectedPort = lease.ports[0] ?? 0;
    yield* lease.handoff;

    const scanner = yield* PortScanner.PortDiscovery;
    expect(
      (yield* scanner.scan([`http://localhost:${LSOF_TEST_PORT}/`])).map(({ port }) => port),
    ).toEqual([LSOF_TEST_PORT]);
    expect(requests).toEqual([`http://localhost:${LSOF_TEST_PORT}/`]);
    yield* lease.release;
  }).pipe(Effect.provide(layer));
});

effectIt.effect("invalidates cached classifications when endpoint ownership changes", () => {
  const requests: string[] = [];
  const ownedLocalEndpointsLayer = OwnedLocalEndpoints.layer;
  const scannerLayer = makeLsofScannerLayer({
    pid: () => 8_888,
    fetch: ((input: Parameters<typeof globalThis.fetch>[0]) => {
      requests.push(String(input));
      return Promise.resolve(new Response("hello", { headers: { "content-type": "text/html" } }));
    }) as typeof globalThis.fetch,
    ownedLocalEndpointsLayer,
  });
  const layer = Layer.merge(scannerLayer, ownedLocalEndpointsLayer);

  return Effect.gen(function* () {
    const scanner = yield* PortScanner.PortDiscovery;
    const registry = yield* OwnedLocalEndpoints.OwnedLocalEndpointRegistry;
    expect(yield* scanner.scan([`http://localhost:${LSOF_TEST_PORT}/`])).toHaveLength(1);
    expect(yield* scanner.scan([`http://localhost:${LSOF_TEST_PORT}/`])).toHaveLength(1);
    expect(requests).toHaveLength(1);

    const lease = yield* registry.reserveProtectedLoopbackTcpPorts({
      owner: "another-service",
      purpose: "private-protocol",
      count: 1,
    });
    expect(yield* scanner.scan([`http://localhost:${LSOF_TEST_PORT}/`])).toHaveLength(1);
    expect(requests).toHaveLength(2);
    yield* lease.release;
  }).pipe(Effect.provide(layer));
});

effectIt.effect("keeps a full configured URL when the discovered server root fails", () => {
  const requests: string[] = [];
  const configuredUrl = `http://localhost:${LSOF_TEST_PORT}/docs`;
  const fetchFn = ((input: Parameters<typeof globalThis.fetch>[0]) => {
    const url = String(input);
    requests.push(url);
    return Promise.resolve(
      url === configuredUrl
        ? new Response("docs", { headers: { "content-type": "text/html" } })
        : new Response("not found", {
            status: 404,
            headers: { "content-type": "text/html" },
          }),
    );
  }) as typeof globalThis.fetch;
  const layer = makeLsofScannerLayer({ pid: () => 1234, fetch: fetchFn });

  return Effect.gen(function* () {
    const scanner = yield* PortScanner.PortDiscovery;
    const servers = yield* scanner.scan([configuredUrl]);
    expect(servers).toHaveLength(1);
    expect(servers[0]?.url).toBe(configuredUrl);
    expect(requests).toContain(configuredUrl);
  }).pipe(Effect.provide(layer));
});

effectIt.effect("probes configured custom ports through a canonical loopback host", () => {
  const customPort = 43_124;
  const configuredUrl = `http://0.0.0.0:${customPort}/docs`;
  const expectedUrl = `http://localhost:${customPort}/docs`;
  const requests: string[] = [];
  const fetchFn = ((input: Parameters<typeof globalThis.fetch>[0]) => {
    requests.push(String(input));
    return Promise.resolve(new Response("docs", { headers: { "content-type": "text/html" } }));
  }) as typeof globalThis.fetch;
  const layer = layerProbeFailure(processProbeFailure, fetchFn);

  return Effect.gen(function* () {
    const scanner = yield* PortScanner.PortDiscovery;
    const servers = yield* scanner.scan([configuredUrl]);
    expect(servers).toHaveLength(1);
    expect(servers[0]?.host).toBe("localhost");
    expect(servers[0]?.port).toBe(customPort);
    expect(servers[0]?.url).toBe(expectedUrl);
    expect(requests).toEqual([expectedUrl]);
  }).pipe(Effect.provide(layer));
});

effectIt.effect("preserves explicit loopback hosts and bounds wildcard rewrites", () => {
  const ipv4Url = "https://127.0.0.1:43125/docs";
  const ipv6Url = "http://[::1]:43126/docs";
  const wildcardPrefix = "http://0.0.0.0/";
  const maximumWildcardUrl = `${wildcardPrefix}${"a".repeat(
    PREVIEW_URL_MAX_LENGTH - wildcardPrefix.length,
  )}`;
  const requests: string[] = [];
  const fetchFn = ((input: Parameters<typeof globalThis.fetch>[0]) => {
    requests.push(String(input));
    return Promise.resolve(new Response("docs", { headers: { "content-type": "text/html" } }));
  }) as typeof globalThis.fetch;
  const layer = layerProbeFailure(processProbeFailure, fetchFn);

  return Effect.gen(function* () {
    const scanner = yield* PortScanner.PortDiscovery;
    const servers = yield* scanner.scan([ipv4Url, ipv6Url, maximumWildcardUrl]);
    expect(servers.map((server) => server.url)).toEqual([ipv4Url, ipv6Url]);
    expect(requests).toEqual([ipv4Url, ipv6Url]);
  }).pipe(Effect.provide(layer));
});

effectIt.effect("polls outside the trace that built the scanner", () =>
  Effect.gen(function* () {
    const owner = yield* Effect.makeSpan("owner");
    const pollTraceIds: Array<string | undefined> = [];
    const run: ProcessRunner.ProcessRunner["Service"]["run"] = () =>
      Effect.option(Effect.currentSpan).pipe(
        Effect.map((span) => {
          pollTraceIds.push(Option.getOrUndefined(span)?.traceId);
          return processOutput(`p1234\ncnode\nn*:${LSOF_TEST_PORT}\n`);
        }),
      );
    const fetchFn = (() =>
      Promise.resolve(new Response("not found", { status: 404 }))) as typeof globalThis.fetch;

    yield* Effect.gen(function* () {
      const scanner = yield* ownedScanner();
      // SCIENT-FORK: discovery reads listeners only for a configured URL.
      yield* scanner.subscribe(
        { configuredUrls: [`http://localhost:${LSOF_TEST_PORT}/`], initialSnapshot: [] },
        () => Effect.void,
      );
      yield* scanner.retain;
      pollTraceIds.length = 0;
      yield* TestClock.adjust(Duration.seconds(6));

      expect(pollTraceIds.length).toBeGreaterThan(0);
      expect(pollTraceIds).not.toContain(owner.traceId);
    }).pipe(
      Effect.scoped,
      Effect.provide(layerProbeFailure(run, fetchFn).pipe(Layer.withParentSpan(owner))),
    );
  }),
);

effectIt.effect("projects configured paths independently for simultaneous subscribers", () => {
  const docsUrl = `http://localhost:${LSOF_TEST_PORT}/docs`;
  const adminUrl = `http://localhost:${LSOF_TEST_PORT}/admin`;
  let ready = true;
  const fetchFn = ((input: Parameters<typeof globalThis.fetch>[0]) => {
    const url = String(input);
    return Promise.resolve(
      ready && (url === docsUrl || url === adminUrl)
        ? new Response("app", { headers: { "content-type": "text/html" } })
        : new Response("not found", { status: 404 }),
    );
  }) as typeof globalThis.fetch;
  const layer = makeLsofScannerLayer({ pid: () => 1234, fetch: fetchFn });

  return Effect.gen(function* () {
    const scanner = yield* ownedScanner();
    const docsSnapshots: ReadonlyArray<DiscoveredLocalServer>[] = [];
    const adminSnapshots: ReadonlyArray<DiscoveredLocalServer>[] = [];
    yield* scanner.subscribe({ configuredUrls: [docsUrl], initialSnapshot: [] }, (servers) =>
      Effect.sync(() => docsSnapshots.push(servers)),
    );
    yield* scanner.subscribe({ configuredUrls: [adminUrl], initialSnapshot: [] }, (servers) =>
      Effect.sync(() => adminSnapshots.push(servers)),
    );
    yield* scanner.retain;

    expect(docsSnapshots.at(-1)?.[0]?.url).toBe(docsUrl);
    expect(adminSnapshots.at(-1)?.[0]?.url).toBe(adminUrl);

    ready = false;
    yield* TestClock.adjust(Duration.seconds(15));
    expect(docsSnapshots.at(-1)?.[0]?.url).toBe(docsUrl);
    expect(adminSnapshots.at(-1)?.[0]?.url).toBe(adminUrl);
  }).pipe(Effect.scoped, Effect.provide(layer));
});

effectIt.effect(
  "keeps each subscriber's candidates when their combined union exceeds the per-client cap",
  () => {
    const firstSubscriberUrls = Array.from(
      { length: CONFIGURED_LOCAL_SERVER_URLS_MAX_ITEMS },
      (_, index) => `http://localhost:${LSOF_TEST_PORT}/app-${index}`,
    );
    const secondSubscriberUrl = `http://localhost:${LSOF_TEST_PORT}/app-${CONFIGURED_LOCAL_SERVER_URLS_MAX_ITEMS}`;
    const fetchFn = ((input: Parameters<typeof globalThis.fetch>[0]) =>
      Promise.resolve(
        String(input) === secondSubscriberUrl
          ? new Response("app", { headers: { "content-type": "text/html" } })
          : new Response("not found", { status: 404 }),
      )) as typeof globalThis.fetch;
    const layer = makeLsofScannerLayer({ pid: () => 1234, fetch: fetchFn });

    return Effect.gen(function* () {
      const scanner = yield* PortScanner.PortDiscovery;
      const secondSnapshots: ReadonlyArray<DiscoveredLocalServer>[] = [];
      yield* scanner.subscribe(
        { configuredUrls: firstSubscriberUrls, initialSnapshot: [] },
        () => Effect.void,
      );
      yield* scanner.subscribe(
        { configuredUrls: [secondSubscriberUrl], initialSnapshot: [] },
        (servers) => Effect.sync(() => secondSnapshots.push(servers)),
      );
      yield* scanner.retain;

      expect(secondSnapshots.at(-1)?.[0]?.url).toBe(secondSubscriberUrl);
    }).pipe(Effect.scoped, Effect.provide(layer));
  },
);

effectIt.effect("stops probing a subscriber's configured paths after its scope closes", () => {
  const docsUrl = `http://localhost:${LSOF_TEST_PORT}/docs`;
  const adminUrl = `http://localhost:${LSOF_TEST_PORT}/admin`;
  const requests: string[] = [];
  const fetchFn = ((input: Parameters<typeof globalThis.fetch>[0]) => {
    const url = String(input);
    requests.push(url);
    return Promise.resolve(
      url === docsUrl || url === adminUrl
        ? new Response("app", { headers: { "content-type": "text/html" } })
        : new Response("not found", { status: 404 }),
    );
  }) as typeof globalThis.fetch;
  const layer = makeLsofScannerLayer({ pid: () => 1234, fetch: fetchFn });

  return Effect.gen(function* () {
    const scanner = yield* PortScanner.PortDiscovery;
    const docsScope = yield* Scope.make();
    yield* scanner
      .subscribe({ configuredUrls: [docsUrl], initialSnapshot: [] }, () => Effect.void)
      .pipe(Effect.provideService(Scope.Scope, docsScope));
    yield* scanner.subscribe(
      { configuredUrls: [adminUrl], initialSnapshot: [] },
      () => Effect.void,
    );
    yield* scanner.retain;
    yield* Scope.close(docsScope, Exit.void);

    requests.length = 0;
    yield* TestClock.adjust(Duration.seconds(15));
    expect(requests).toContain(adminUrl);
    expect(requests).not.toContain(docsUrl);
  }).pipe(Effect.scoped, Effect.provide(layer));
});

effectIt.effect("skips scheduled scans while no client is in the foreground", () => {
  let lsofRuns = 0;
  let foreground = true;
  const layer = makeLsofScannerLayer({
    pid: () => 1234,
    fetch: (() => Promise.resolve(new Response("not found", { status: 404 }))) as typeof fetch,
    stdout: () => {
      lsofRuns += 1;
      return `p1234\ncnode\nn*:${LSOF_TEST_PORT}\n`;
    },
    backgroundPolicy: Layer.mock(BackgroundPolicy.BackgroundPolicy)({
      shouldRunOpportunisticWork: Effect.sync(() => foreground),
    }),
  });

  return Effect.gen(function* () {
    const scanner = yield* PortScanner.PortDiscovery;
    yield* scanner.subscribe(
      { configuredUrls: [`http://localhost:${LSOF_TEST_PORT}/`], initialSnapshot: [] },
      () => Effect.void,
    );
    yield* scanner.retain;
    const afterInitialScan = lsofRuns;
    expect(afterInitialScan).toBeGreaterThan(0);

    foreground = false;
    yield* TestClock.adjust(Duration.seconds(15));
    expect(lsofRuns).toBe(afterInitialScan);

    foreground = true;
    yield* TestClock.adjust(Duration.seconds(3));
    expect(lsofRuns).toBeGreaterThan(afterInitialScan);
  }).pipe(Effect.scoped, Effect.provide(layer));
});

effectIt.effect("uses the current configured fragment when readiness comes from cache", () => {
  const requests: string[] = [];
  const fetchFn = ((input: Parameters<typeof globalThis.fetch>[0]) => {
    requests.push(String(input));
    return Promise.resolve(new Response("docs", { headers: { "content-type": "text/html" } }));
  }) as typeof globalThis.fetch;
  const layer = makeLsofScannerLayer({ pid: () => 1234, fetch: fetchFn });
  const oldUrl = `http://localhost:${LSOF_TEST_PORT}/docs#old`;
  const newUrl = `http://localhost:${LSOF_TEST_PORT}/docs#new`;

  return Effect.gen(function* () {
    const scanner = yield* PortScanner.PortDiscovery;
    expect((yield* scanner.scan([oldUrl]))[0]?.url).toBe(oldUrl);
    const requestCount = requests.length;
    expect((yield* scanner.scan([newUrl]))[0]?.url).toBe(newUrl);
    expect(requests).toHaveLength(requestCount);
  }).pipe(Effect.provide(layer));
});

effectIt.effect("deduplicates an explicit URL without adding discovered-root probes", () => {
  const requests: string[] = [];
  const rootUrl = `http://localhost:${LSOF_TEST_PORT}/`;
  const fetchFn = ((input: Parameters<typeof globalThis.fetch>[0]) => {
    requests.push(String(input));
    return Promise.resolve(new Response("app", { headers: { "content-type": "text/html" } }));
  }) as typeof globalThis.fetch;
  const layer = makeLsofScannerLayer({ pid: () => 1234, fetch: fetchFn });

  return Effect.gen(function* () {
    const scanner = yield* PortScanner.PortDiscovery;
    expect(yield* scanner.scan([rootUrl, rootUrl])).toHaveLength(1);
    expect(requests).toEqual([rootUrl]);

    yield* TestClock.adjust(Duration.seconds(15));
    expect(yield* scanner.scan([rootUrl])).toHaveLength(1);
    expect(requests).toEqual([rootUrl, rootUrl]);
  }).pipe(Effect.provide(layer));
});

effectIt.effect("starts fresh cache entries after the probing batch completes", () =>
  Effect.gen(function* () {
    const baseClock = yield* Clock.Clock;
    const times = [0, 20_000, 20_000, 20_000];
    let timeIndex = 0;
    const currentTimeMillis = () => times[Math.min(timeIndex++, times.length - 1)]!;
    const clock: Clock.Clock = {
      ...baseClock,
      currentTimeMillisUnsafe: currentTimeMillis,
      currentTimeMillis: Effect.sync(currentTimeMillis),
    };
    const requests: string[] = [];
    const fetchFn = ((input: Parameters<typeof globalThis.fetch>[0]) => {
      requests.push(String(input));
      return Promise.resolve(new Response("app", { headers: { "content-type": "text/html" } }));
    }) as typeof globalThis.fetch;
    const layer = makeLsofScannerLayer({ pid: () => 1234, fetch: fetchFn });

    yield* Effect.gen(function* () {
      const scanner = yield* PortScanner.PortDiscovery;
      expect(yield* scanner.scan([`http://localhost:${LSOF_TEST_PORT}/`])).toHaveLength(1);
      expect(yield* scanner.scan([`http://localhost:${LSOF_TEST_PORT}/`])).toHaveLength(1);
      expect(requests).toHaveLength(1);
    }).pipe(Effect.provide(layer), Effect.provideService(Clock.Clock, clock));
  }),
);

effectIt.effect("caches a failed web probe until its bounded cache entry expires", () => {
  let responds = false;
  const requests: string[] = [];
  const fetchFn = ((input: Parameters<typeof globalThis.fetch>[0]) => {
    requests.push(String(input));
    return responds
      ? Promise.resolve(new Response("hello", { headers: { "content-type": "text/html" } }))
      : Promise.reject(new TypeError("not HTTP"));
  }) as typeof globalThis.fetch;
  const layer = makeLsofScannerLayer({ pid: () => 1234, fetch: fetchFn });

  return Effect.gen(function* () {
    const scanner = yield* PortScanner.PortDiscovery;
    expect(yield* scanner.scan([`http://localhost:${LSOF_TEST_PORT}/`])).toHaveLength(0);
    expect(yield* scanner.scan([`http://localhost:${LSOF_TEST_PORT}/`])).toHaveLength(0);
    expect(requests).toHaveLength(1);

    responds = true;
    yield* TestClock.adjust(Duration.seconds(15));
    expect(yield* scanner.scan([`http://localhost:${LSOF_TEST_PORT}/`])).toHaveLength(1);
    expect(requests).toHaveLength(2);
  }).pipe(Effect.provide(layer));
});

effectIt.effect("uses only explicit HTTPS and does not follow redirects while probing", () => {
  const redirects: Array<string | undefined> = [];
  const fetchFn = (async (
    input: Parameters<typeof globalThis.fetch>[0],
    init?: Parameters<typeof globalThis.fetch>[1],
  ) => {
    redirects.push(init?.redirect);
    if (String(input).startsWith("http:")) throw new TypeError("TLS listener");
    return new Response(null, { status: 302, headers: { location: "https://example.com" } });
  }) as typeof globalThis.fetch;
  const layer = makeLsofScannerLayer({ pid: () => 1234, fetch: fetchFn });

  return Effect.gen(function* () {
    const scanner = yield* PortScanner.PortDiscovery;
    const servers = yield* scanner.scan([`https://localhost:${LSOF_TEST_PORT}/`]);
    expect(servers).toHaveLength(1);
    expect(servers[0]?.url).toBe(`https://localhost:${LSOF_TEST_PORT}/`);
    expect(redirects).toEqual(["manual"]);
  }).pipe(Effect.provide(layer));
});

effectIt.effect(
  "probes only a configured HTTPS URL, keeps it for an owned listener when the check fails, and does not follow redirects",
  () => {
    const configuredUrl = `https://localhost:${LSOF_TEST_PORT}/app`;
    const requests: Array<readonly [string, string | undefined]> = [];
    let respond = async () =>
      new Response(null, { status: 302, headers: { location: "https://example.com" } });
    const fetchFn = (async (
      input: Parameters<typeof globalThis.fetch>[0],
      init?: Parameters<typeof globalThis.fetch>[1],
    ) => {
      requests.push([String(input), init?.redirect]);
      return respond();
    }) as typeof globalThis.fetch;
    const layer = makeLsofScannerLayer({ pid: () => 1234, fetch: fetchFn });

    return Effect.gen(function* () {
      const scanner = yield* ownedScanner();
      expect(yield* scanner.scan([configuredUrl])).toMatchObject([
        { pid: 1234, url: configuredUrl },
      ]);

      respond = async () => new Response("unavailable", { status: 503 });
      yield* TestClock.adjust(Duration.seconds(15));
      expect(yield* scanner.scan([configuredUrl])).toMatchObject([
        { pid: 1234, url: configuredUrl },
      ]);

      respond = () => Promise.reject(new TypeError("fetch failed"));
      yield* TestClock.adjust(Duration.seconds(15));
      expect(yield* scanner.scan([configuredUrl])).toMatchObject([
        { pid: 1234, url: configuredUrl },
      ]);
      expect(requests).toEqual(Array.from({ length: 3 }, () => [configuredUrl, "manual"]));
    }).pipe(Effect.provide(layer));
  },
);

effectIt.effect("shared listeners affect ownership metadata, never probe authorization", () => {
  const owned = `p1234\ncnode\nn[::1]:${LSOF_TEST_PORT}\n`;
  const unowned = `p5678\ncrpc\nn127.0.0.1:${LSOF_TEST_PORT}\n`;
  let stdout = unowned;
  const requests: string[] = [];
  const fetchFn = ((input: Parameters<typeof globalThis.fetch>[0]) => {
    requests.push(String(input));
    return Promise.resolve(new Response("app", { headers: { "content-type": "text/html" } }));
  }) as typeof globalThis.fetch;
  const layer = makeLsofScannerLayer({ pid: () => 1234, fetch: fetchFn, stdout: () => stdout });

  return Effect.gen(function* () {
    const scanner = yield* PortScanner.PortDiscovery;
    yield* scanner.registerTerminalProcesses({
      threadId: "scanner-thread",
      terminalId: "scanner-terminal",
      processIds: [1234],
    });
    expect(yield* scanner.scan()).toEqual([]);
    stdout = `${owned}${unowned}`;
    expect(yield* scanner.scan()).toEqual([]);
    expect(requests).toEqual([]);
    const url = `http://localhost:${LSOF_TEST_PORT}/`;
    expect((yield* scanner.scan([url]))[0]?.terminal).toBeNull();
    expect(requests).toEqual([url]);
    yield* scanner.scan();

    stdout = owned;
    expect(yield* scanner.scan()).toEqual([]);
    expect(requests).toEqual([url]);
    expect((yield* scanner.scan([url]))[0]?.terminal?.terminalId).toBe("scanner-terminal");
    expect(requests).toEqual([url, url]);

    yield* scanner.unregisterTerminal({
      threadId: "scanner-thread",
      terminalId: "scanner-terminal",
    });
    expect((yield* scanner.scan([url]))[0]?.terminal).toBeNull();
    expect(requests).toEqual([url, url]);
    expect(yield* scanner.scan()).toEqual([]);
  }).pipe(Effect.provide(layer));
});

effectIt.effect(
  "excludes configured URLs answering with HTTP errors, non-navigation responses, or non-documents",
  () => {
    let pid = 1;
    let makeResponse = () =>
      new Response("not found", { status: 404, headers: { "content-type": "text/html" } });
    const fetchFn = ((_input: Parameters<typeof globalThis.fetch>[0]) =>
      Promise.resolve(makeResponse())) as typeof globalThis.fetch;
    const layer = makeLsofScannerLayer({ pid: () => pid, fetch: fetchFn });
    const configuredUrl = `http://localhost:${LSOF_TEST_PORT}/`;

    return Effect.gen(function* () {
      const scanner = yield* PortScanner.PortDiscovery;
      const scan = () => scanner.scan([configuredUrl]);
      expect(yield* scan()).toHaveLength(0);

      pid += 1;
      makeResponse = () =>
        new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
      expect(yield* scan()).toHaveLength(0);

      pid += 1;
      makeResponse = () =>
        new Response("ready", { status: 200, headers: { "content-type": "text/plain" } });
      expect(yield* scan()).toHaveLength(0);

      pid += 1;
      makeResponse = () => new Response(null, { status: 304, headers: { location: "/cached" } });
      expect(yield* scan()).toHaveLength(0);

      pid += 1;
      makeResponse = () =>
        new Response(null, { status: 204, headers: { "content-type": "text/html" } });
      expect(yield* scan()).toHaveLength(0);

      pid += 1;
      makeResponse = () => new Response(null, { status: 302 });
      expect(yield* scan()).toHaveLength(0);

      pid += 1;
      makeResponse = () =>
        new Response("<html />", {
          status: 200,
          headers: { "content-type": "application/xhtml+xml; charset=utf-8" },
        });
      expect(yield* scan()).toHaveLength(1);
    }).pipe(Effect.provide(layer));
  },
);

effectIt.effect("aborts the declared-protocol probe when it times out", () => {
  const aborted: string[] = [];
  const fetchFn = ((
    input: Parameters<typeof globalThis.fetch>[0],
    init?: Parameters<typeof globalThis.fetch>[1],
  ) =>
    new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      const onAbort = () => {
        aborted.push(String(input));
        reject(new DOMException("Aborted", "AbortError"));
      };
      if (signal?.aborted) {
        onAbort();
      } else {
        signal?.addEventListener("abort", onAbort, { once: true });
      }
    })) as typeof globalThis.fetch;
  const layer = makeLsofScannerLayer({ pid: () => 1234, fetch: fetchFn });

  return Effect.gen(function* () {
    const scanner = yield* PortScanner.PortDiscovery;
    const scanFiber = yield* Effect.forkChild(
      scanner.scan([`http://localhost:${LSOF_TEST_PORT}/`]),
    );
    yield* TestClock.adjust(Duration.seconds(2));
    expect(yield* Fiber.join(scanFiber)).toHaveLength(0);
    expect(aborted).toEqual([`http://localhost:${LSOF_TEST_PORT}/`]);
  }).pipe(Effect.provide(layer));
});

effectIt.effect("does not swallow process probe defects", () =>
  Effect.gen(function* () {
    const defect = new Error("unexpected process probe defect");
    const layer = layerProbeFailure(() => Effect.die(defect));

    const exit = yield* Effect.flatMap(PortScanner.PortDiscovery, (scanner) =>
      scanner.scan([`http://localhost:${LSOF_TEST_PORT}/`]),
    ).pipe(Effect.provide(layer), Effect.exit);

    expect(Exit.isFailure(exit)).toBe(true);
    if (Exit.isFailure(exit)) {
      expect(Cause.hasDies(exit.cause)).toBe(true);
      expect(Cause.squash(exit.cause)).toBe(defect);
    }
  }),
);

const PROC_NET_TCP = `  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode
   0: 0100007F:223D 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 5001 1 0000000000000000 100 0 0 10 0
   1: 00000000:0016 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 5002 1 0000000000000000 100 0 0 10 0
   2: 0100007F:223D 0100007F:C350 01 00000000:00000000 00:00000000 00000000  1000        0 5003 1 0000000000000000 20 4 30 10 -1
   3: 0A00000F:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 5005 1 0000000000000000 100 0 0 10 0
`;
const PROC_NET_TCP6 = `  sl  local_address                         remote_address                        st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode
   0: 00000000000000000000000000000000:0BB9 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 5004 1 0000000000000000 100 0 0 10 0
`;

effectIt.effect("uses Linux /proc listener metadata for explicit URLs when lsof is missing", () => {
  let lsofSpawns = 0;
  const probes: string[] = [];
  const fdWalks: string[] = [];
  const procFiles: Record<string, string> = {
    "/proc/net/tcp": PROC_NET_TCP,
    "/proc/net/tcp6": PROC_NET_TCP6,
    "/proc/4242/comm": "python3\n",
  };
  const procFds: Record<string, Record<string, string>> = {
    "4242": { "0": "/dev/null", "3": "socket:[5001]" },
    "77": { "5": "socket:[9999]" },
  };
  const missing = FileSystem.makeNoop({});
  const fileSystem = FileSystem.layerNoop({
    readFileString: (path) => {
      const content = procFiles[path];
      return content === undefined ? missing.readFileString(path) : Effect.succeed(content);
    },
    readDirectory: (path) => {
      if (path === "/proc") return Effect.succeed(["self", "77", "4242"]);
      const pid = /^\/proc\/(\d+)\/fd$/.exec(path)?.[1];
      const fds = pid === undefined ? undefined : procFds[pid];
      if (pid === undefined || fds === undefined) return missing.readDirectory(path);
      fdWalks.push(pid);
      return Effect.succeed(Object.keys(fds));
    },
    readLink: (path) => {
      const [, pid, fd] = /^\/proc\/(\d+)\/fd\/(\d+)$/.exec(path) ?? [];
      const target = pid && fd ? procFds[pid]?.[fd] : undefined;
      return target === undefined ? missing.readLink(path) : Effect.succeed(target);
    },
  });
  const fetchFn = ((input: Parameters<typeof globalThis.fetch>[0]) => {
    probes.push(String(input));
    return Promise.resolve(new Response("hello", { headers: { "content-type": "text/html" } }));
  }) as typeof globalThis.fetch;
  const layer = layerProbeFailure(
    (input) => {
      lsofSpawns += 1;
      return processProbeFailure(input);
    },
    fetchFn,
    fileSystem,
  );

  return Effect.gen(function* () {
    const scanner = yield* PortScanner.PortDiscovery;
    expect(yield* scanner.scan()).toEqual([]);
    expect(lsofSpawns).toBe(0);
    expect(probes).toEqual([]);

    const explicitUrl = "http://localhost:8765/";
    const first = yield* scanner.scan([explicitUrl]);
    expect(
      first.map(({ port, pid, processName, url }) => ({ port, pid, processName, url })),
    ).toEqual([{ port: 8765, pid: 4242, processName: "python3", url: explicitUrl }]);
    yield* scanner.scan([explicitUrl]);
    // A usable /proc is read before lsof is tried.
    expect(lsofSpawns).toBe(0);
    // Ports 22 and 3001 have no readable owner, so the second scan walks
    // again; it stops at 77, which holds no listener, once nothing is left.
    expect(fdWalks).toEqual(["77", "4242", "77", "4242"]);
    expect(probes).toEqual([explicitUrl]);
    yield* scanner.scan([explicitUrl]);
    yield* scanner.scan([explicitUrl]);
    // Unresolved owners are retried a bounded number of times.
    expect(fdWalks).toEqual(["77", "4242", "77", "4242", "77", "4242"]);
    // Unknown listeners and their HTTP/HTTPS guesses are never probed.
    expect(probes).toEqual([explicitUrl]);
  }).pipe(Effect.provide(layer));
});

effectIt.effect("keeps spawning lsof after a spawn failure that is not a missing command", () => {
  let lsofSpawns = 0;
  const layer = layerProbeFailure((input) => {
    lsofSpawns += 1;
    return Effect.fail(
      new ProcessRunner.ProcessSpawnError({
        command: input.command,
        argumentCount: input.args.length,
        cwd: input.cwd,
        cause: PlatformError.systemError({
          _tag: "Unknown",
          module: "ChildProcess",
          method: "spawn",
          description: "EAGAIN",
        }),
      }),
    );
  });
  return Effect.gen(function* () {
    const scanner = yield* PortScanner.PortDiscovery;
    const explicitUrl = `http://localhost:${LSOF_TEST_PORT}/`;
    yield* scanner.scan([explicitUrl]);
    yield* scanner.scan([explicitUrl]);
    expect(lsofSpawns).toBe(2);
  }).pipe(Effect.provide(layer));
});

effectIt.effect("does not swallow process probe interruption", () =>
  Effect.gen(function* () {
    const layer = layerProbeFailure(() => Effect.interrupt);

    const exit = yield* Effect.flatMap(PortScanner.PortDiscovery, (scanner) =>
      scanner.scan([`http://localhost:${LSOF_TEST_PORT}/`]),
    ).pipe(Effect.provide(layer), Effect.exit);

    expect(Exit.isFailure(exit)).toBe(true);
    if (Exit.isFailure(exit)) {
      expect(Cause.hasInterruptsOnly(exit.cause)).toBe(true);
    }
  }),
);

effectIt.effect.each(["linux", "darwin"] as const)(
  "skips idle listener scans on %s and resumes when candidates exist",
  (platform) => {
    let processCalls = 0;
    const layer = layerScanner.pipe(
      Layer.provide(
        Layer.mergeAll(
          layerNoProc,
          // SCIENT-FORK: idle scans use the same protected endpoint registry.
          TestOwnedLocalEndpointsLive,
          Layer.succeed(HostProcess.Platform, platform),
          Layer.succeed(ProcessRunner.ProcessRunner, {
            run: () => {
              processCalls += 1;
              return Effect.succeed({
                stdout: `p1234\ncnode\nn*:${LSOF_TEST_PORT}\n`,
                stderr: "",
                code: ChildProcessSpawner.ExitCode(0),
                timedOut: false,
                stdoutTruncated: false,
                stderrTruncated: false,
                stdoutInvalidUtf8: false,
                stderrInvalidUtf8: false,
              });
            },
          }),
          FetchHttpClient.layer.pipe(
            Layer.provide(
              Layer.succeed(
                FetchHttpClient.Fetch,
                // SCIENT-FORK: Scient's DOM types add `fetch.preconnect`.
                ((_input: Parameters<typeof globalThis.fetch>[0]) =>
                  Promise.resolve(
                    new Response("hello", { headers: { "content-type": "text/html" } }),
                  )) as typeof globalThis.fetch,
              ),
            ),
          ),
        ),
      ),
    );
    return Effect.gen(function* () {
      const scanner = yield* PortScanner.PortDiscovery;
      yield* scanner.retain;
      yield* TestClock.adjust("9 seconds");
      expect(yield* scanner.scan()).toEqual([]);
      expect(processCalls).toBe(0);

      yield* scanner.registerTerminalProcesses({
        threadId: "scanner-thread",
        terminalId: "scanner-terminal",
        processIds: [1234],
      });
      // SCIENT-FORK: terminal ownership supplies metadata, never URL authority.
      expect(yield* scanner.scan()).toEqual([]);
      expect(processCalls).toBe(0);

      yield* scanner.unregisterTerminal({
        threadId: "scanner-thread",
        terminalId: "scanner-terminal",
      });
      yield* TestClock.adjust("9 seconds");
      expect(yield* scanner.scan()).toEqual([]);
      expect(processCalls).toBe(0);

      expect(yield* scanner.scan([`http://localhost:${LSOF_TEST_PORT}/docs`])).toMatchObject([
        { port: LSOF_TEST_PORT, url: `http://localhost:${LSOF_TEST_PORT}/docs` },
      ]);
      // The first listener read also looks for agent servers; macOS reads environments with ps.
      expect(processCalls).toBe(platform === "darwin" ? 2 : 1);
    }).pipe(Effect.provide(layer));
  },
);

effectIt.effect(
  "parses Windows netstat listeners, names them via tasklist with retry, and skips spawns when idle",
  () => {
    const spawnedArgs: Array<ReadonlyArray<string>> = [];
    let tasklistCalls = 0;
    const fetchFn = ((_input: Parameters<typeof globalThis.fetch>[0]) =>
      Promise.resolve(
        new Response("hello", { headers: { "content-type": "text/html" } }),
      )) as typeof globalThis.fetch;
    const layer = layerScanner.pipe(
      Layer.provide(
        Layer.mergeAll(
          layerNoProc,
          Layer.succeed(ProcessRunner.ProcessRunner, {
            run: (input) => {
              spawnedArgs.push(input.args);
              const isIpv6 = input.args.includes("tcpv6");
              const isTasklist = input.command.endsWith(String.raw`\System32\tasklist.exe`);
              const failTasklist = isTasklist && tasklistCalls++ === 0;
              return Effect.succeed({
                stdout: isTasklist
                  ? '"node.exe","1234","Console","1","93,164 K"\r\n'
                  : isIpv6
                    ? "  TCP    [::1]:43123            [::]:0                 ABHÖREN         1234\r\n  TCP    [::1]:43123            [::1]:52000            HERGESTELLT     1234\r\n"
                    : "  TCP    127.0.0.1:5173         0.0.0.0:0              LISTENING       1234\r\n  TCP    127.0.0.1:5173         127.0.0.1:60123        ESTABLISHED     9999\r\n",
                stderr: "",
                code: failTasklist ? ChildProcessSpawner.ExitCode(1) : null,
                timedOut: false,
                stdoutTruncated: false,
                stderrTruncated: false,
                stdoutInvalidUtf8: false,
                stderrInvalidUtf8: false,
              });
            },
          }),
          Layer.succeed(HostProcess.Platform, "win32"),
          FetchHttpClient.layer.pipe(Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetchFn))),
          TestOwnedLocalEndpointsLive,
        ),
      ),
    );

    return Effect.gen(function* () {
      const scanner = yield* PortScanner.PortDiscovery;
      const urls = ["http://localhost:5173/", "http://[::1]:43123/"];
      expect(yield* scanner.scan()).toEqual([]);
      expect(spawnedArgs).toHaveLength(0);

      yield* scanner.registerTerminalProcesses({
        threadId: "scanner-thread",
        terminalId: "scanner-terminal",
        processIds: [1234],
      });
      const summarize = (
        servers: ReadonlyArray<{
          readonly port: number;
          readonly pid: number | null;
          readonly processName: string | null;
        }>,
      ) =>
        servers.map((entry) => ({
          port: entry.port,
          pid: entry.pid,
          processName: entry.processName,
        }));
      expect(summarize(yield* scanner.scan(urls))).toEqual([
        { port: 5173, pid: 1234, processName: null },
        { port: 43123, pid: 1234, processName: null },
      ]);
      expect(spawnedArgs).toEqual([
        ["-ano", "-p", "tcp"],
        ["-ano", "-p", "tcpv6"],
        ["/FO", "CSV", "/NH", "/FI", "PID eq 1234"],
      ]);

      expect(summarize(yield* scanner.scan(urls))).toEqual([
        { port: 5173, pid: 1234, processName: "node" },
        { port: 43123, pid: 1234, processName: "node" },
      ]);
      yield* scanner.scan(urls);
      expect(tasklistCalls).toBe(2);

      yield* TestClock.adjust(Duration.seconds(61));
      yield* scanner.scan(urls);
      expect(tasklistCalls).toBe(3);
    }).pipe(Effect.provide(layer));
  },
);

effectIt.effect(
  "prefers Linux /proc over installed lsof, and bounds repeated socket owner lookups",
  () => {
    let lsofSpawns = 0;
    const fdWalks: string[] = [];
    const procFiles: Record<string, string> = {
      "/proc/net/tcp":
        PROC_NET_TCP +
        PROC_NET_TCP.split("\n")[1]!
          .replace("0100007F:223D", "0101007F:1388")
          .replace("5001", "5007"),
      "/proc/net/tcp6": PROC_NET_TCP6,
      "/proc/4242/comm": "python3\n",
    };
    const procFds: Record<string, Record<string, string>> = {
      "4242": {
        "0": "/dev/null",
        "3": "socket:[5001]",
        "4": "socket:[5004]",
        "5": "socket:[5007]",
      },
      "77": { "5": "socket:[9999]" },
    };
    const missing = FileSystem.makeNoop({});
    const fileSystem = FileSystem.layerNoop({
      readFileString: (path) => {
        const content = procFiles[path];
        return content === undefined ? missing.readFileString(path) : Effect.succeed(content);
      },
      readDirectory: (path) => {
        if (path === "/proc") return Effect.succeed(["self", "77", "4242"]);
        const pid = /^\/proc\/(\d+)\/fd$/.exec(path)?.[1];
        const fds = pid === undefined ? undefined : procFds[pid];
        if (pid === undefined || fds === undefined) return missing.readDirectory(path);
        fdWalks.push(pid);
        return Effect.succeed(Object.keys(fds));
      },
      readLink: (path) => {
        const [, pid, fd] = /^\/proc\/(\d+)\/fd\/(\d+)$/.exec(path) ?? [];
        const target = pid && fd ? procFds[pid]?.[fd] : undefined;
        return target === undefined ? missing.readLink(path) : Effect.succeed(target);
      },
    });
    const requests: string[] = [];
    const fetchFn = ((input: Parameters<typeof globalThis.fetch>[0]) => {
      requests.push(String(input));
      return Promise.resolve(new Response("hello", { headers: { "content-type": "text/html" } }));
    }) as typeof globalThis.fetch;
    const layer = layerProbeFailure(
      () => {
        lsofSpawns += 1;
        return Effect.succeed(processOutput("p4242\ncpython3\nn*:3001\nn*:8765\n"));
      },
      fetchFn,
      fileSystem,
    );

    return Effect.gen(function* () {
      const scanner = yield* ownedScanner([4242]);
      // SCIENT-FORK: Scient lists only declared URLs, so each scan names both servers and the
      // checks read terminal ownership.
      const urls = ["http://localhost:3001/", "http://localhost:8765/"];
      const first = (yield* scanner.scan(urls)).filter(({ terminal }) => terminal != null);
      expect(
        first.map(({ port, pid, processName, url }) => ({ port, pid, processName, url })),
      ).toEqual([
        { port: 3001, pid: 4242, processName: "python3", url: "http://localhost:3001/" },
        { port: 8765, pid: 4242, processName: "python3", url: "http://localhost:8765/" },
      ]);
      yield* scanner.scan(urls);
      expect(lsofSpawns).toBe(0);
      expect(fdWalks).toEqual(["77", "4242", "77", "4242"]);
      yield* scanner.scan(urls);
      yield* scanner.scan(urls);
      expect(fdWalks).toEqual(["77", "4242", "77", "4242", "77", "4242"]);
      procFds["77"]!["6"] = "socket:[5006]";
      procFiles["/proc/net/tcp6"] =
        PROC_NET_TCP6 + PROC_NET_TCP.split("\n")[1]!.replace("5001", "5006");
      expect(
        (yield* scanner.scan(urls))
          .filter(({ terminal }) => terminal != null)
          .map(({ port }) => port),
      ).toEqual([3001]);
      const walksAfterCollision = fdWalks.length;
      procFiles["/proc/net/tcp"] = PROC_NET_TCP.split("\n")[0]!;
      procFiles["/proc/net/tcp6"] = PROC_NET_TCP6.split("\n")[0]!;
      expect((yield* scanner.scan(urls)).filter(({ terminal }) => terminal != null)).toEqual([]);
      expect(lsofSpawns).toBe(0);
      expect(fdWalks).toHaveLength(walksAfterCollision);
      // SCIENT-FORK: only the declared URLs are ever probed.
      expect(requests.filter((url) => !urls.some((declared) => url.startsWith(declared)))).toEqual(
        [],
      );

      procFiles["/proc/net/tcp"] = PROC_NET_TCP;
      procFiles["/proc/net/tcp6"] = PROC_NET_TCP6;
      expect(
        (yield* scanner.scan(urls))
          .filter(({ terminal }) => terminal != null)
          .map(({ pid }) => pid),
      ).toEqual([4242, 4242]);
      yield* scanner.retain.pipe(Effect.scoped);
      procFds["77"] = procFds["4242"]!;
      delete procFds["4242"];
      procFiles["/proc/77/comm"] = "python3\n";
      yield* scanner.registerTerminalProcesses({
        threadId: "scanner-thread",
        terminalId: "scanner-terminal",
        processIds: [77],
      });
      expect(
        (yield* scanner.scan(urls))
          .filter(({ terminal }) => terminal != null)
          .map(({ port, pid }) => ({ port, pid })),
      ).toEqual([
        { port: 3001, pid: 77 },
        { port: 8765, pid: 77 },
      ]);
    }).pipe(Effect.provide(layer));
  },
);

effectIt.effect.each([
  { mode: "missing", fallback: true },
  { mode: "denied", fallback: true },
  { mode: "invalid", fallback: true },
  { mode: "fd-unavailable", fallback: true },
  { mode: "fd-budget", fallback: true },
  { mode: "fd-budget-no-lsof", fallback: true },
  { mode: "ipv6-denied", fallback: true },
  { mode: "ipv6-absent", fallback: false },
  { mode: "empty", fallback: false },
  { mode: "darwin", fallback: true },
] as const)("uses lsof only if Linux /proc is unusable: $mode", ({ mode, fallback }) => {
  let lsofSpawns = 0;
  let procWalks = 0;
  const missing = FileSystem.makeNoop({});
  const layer = layerScanner.pipe(
    Layer.provide(
      Layer.mergeAll(
        FileSystem.layerNoop({
          readFileString: (path) => {
            if (!path.startsWith("/proc/net/tcp") || mode === "missing") {
              return missing.readFileString(path);
            }
            if (mode === "denied" || (mode === "ipv6-denied" && path.endsWith("tcp6"))) {
              return Effect.fail(
                PlatformError.systemError({
                  _tag: "PermissionDenied",
                  module: "FileSystem",
                  method: "readFileString",
                }),
              );
            }
            if (mode === "ipv6-absent" && path.endsWith("tcp6")) {
              return missing.readFileString(path);
            }
            if (mode === "invalid") return Effect.succeed("unusable table");
            return Effect.succeed(
              mode === "fd-unavailable" || mode.startsWith("fd-budget")
                ? PROC_NET_TCP
                : PROC_NET_TCP.split("\n")[0]!,
            );
          },
          readDirectory: (path) => {
            if (!mode.startsWith("fd-budget")) return missing.readDirectory(path);
            if (path === "/proc") procWalks += 1;
            if (mode === "fd-budget-no-lsof") {
              if (path === "/proc") return Effect.succeed(["1234", "9999"]);
              if (path === "/proc/1234/fd") return Effect.succeed(["3"]);
            }
            return Effect.succeed(
              path === "/proc"
                ? ["1", "1234"]
                : Array.from({ length: 50_000 }, (_, i) => String(i)),
            );
          },
          readLink: (path) =>
            mode === "fd-budget-no-lsof" && path === "/proc/1234/fd/3"
              ? Effect.succeed("socket:[5001]")
              : mode.startsWith("fd-budget")
                ? Effect.succeed("/dev/null")
                : missing.readLink(path),
        }),
        Layer.succeed(ProcessRunner.ProcessRunner, {
          run: (input) => {
            lsofSpawns += 1;
            if (mode === "fd-budget-no-lsof") return processProbeFailure(input);
            return Effect.succeed(processOutput(`p1234\ncnode\nn*:${LSOF_TEST_PORT}\n`));
          },
        }),
        Layer.succeed(HostProcess.Platform, mode === "darwin" ? "darwin" : "linux"),
        FetchHttpClient.layer.pipe(
          Layer.provide(
            Layer.succeed(FetchHttpClient.Fetch, (() =>
              Promise.resolve(
                new Response("hello", { headers: { "content-type": "text/html" } }),
              )) as typeof globalThis.fetch),
          ),
        ),
        // SCIENT-FORK: Scient's scanner reports only endpoints its owned registry knows.
        TestOwnedLocalEndpointsLive,
      ),
    ),
  );
  return Effect.gen(function* () {
    const scanner = yield* ownedScanner();
    // SCIENT-FORK: Scient lists only declared URLs.
    const urls = [`http://localhost:${LSOF_TEST_PORT}/`, "http://localhost:8765/"];
    expect(
      (yield* scanner.scan(urls)).filter(({ pid }) => pid !== null).map(({ port }) => port),
    ).toEqual(mode === "fd-budget-no-lsof" ? [8765] : fallback ? [LSOF_TEST_PORT] : []);
    if (mode === "fd-budget-no-lsof") {
      for (let i = 0; i < 3; i += 1) {
        expect(
          (yield* scanner.scan(urls)).filter(({ pid }) => pid !== null).map(({ port }) => port),
        ).toEqual([8765]);
      }
      expect(procWalks).toBe(4);
    }
    expect(lsofSpawns).toBe(fallback ? 1 : 0);
  }).pipe(Effect.provide(layer));
});

effectIt.effect("ignores a partial Windows netstat snapshot when one query exits nonzero", () => {
  let ipv6Fails = true;
  const requests: string[] = [];
  const fetchFn = ((input: Parameters<typeof globalThis.fetch>[0]) => {
    requests.push(String(input));
    return Promise.resolve(new Response("hello", { headers: { "content-type": "text/html" } }));
  }) as typeof globalThis.fetch;
  const layer = layerScanner.pipe(
    Layer.provide(
      Layer.mergeAll(
        layerNoProc,
        Layer.succeed(ProcessRunner.ProcessRunner, {
          run: (input) => {
            if (input.command === String.raw`C:\Windows\System32\tasklist.exe`) {
              return Effect.succeed(
                processOutput('"node.exe","1234","Console","1","50,000 K"\r\n'),
              );
            }
            const isIpv6 = input.args.includes("tcpv6");
            return Effect.succeed({
              stdout: isIpv6
                ? ""
                : "  TCP    127.0.0.1:5173         0.0.0.0:0              LISTENING       1234\r\n",
              stderr: "",
              code: isIpv6 && ipv6Fails ? ChildProcessSpawner.ExitCode(1) : null,
              timedOut: false,
              stdoutTruncated: false,
              stderrTruncated: false,
              stdoutInvalidUtf8: false,
              stderrInvalidUtf8: false,
            });
          },
        }),
        Layer.succeed(HostProcess.Platform, "win32"),
        Layer.succeed(HostProcess.Environment, {}),
        FetchHttpClient.layer.pipe(Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetchFn))),
        TestOwnedLocalEndpointsLive,
      ),
    ),
  );

  return Effect.gen(function* () {
    const scanner = yield* PortScanner.PortDiscovery;
    yield* scanner.registerTerminalProcesses({
      threadId: "scanner-thread",
      terminalId: "scanner-terminal",
      processIds: [1234],
    });
    // The partial snapshot is dropped: the explicit URL keeps no listener metadata.
    const url = "http://localhost:5173/";
    const [server] = yield* scanner.scan([url]);
    expect(server?.pid).toBeNull();
    ipv6Fails = false;
    expect(yield* scanner.scan([url])).toMatchObject([
      { port: 5173, pid: 1234, processName: "node", url },
    ]);
    expect(requests).toEqual([url, url]);
  }).pipe(Effect.provide(layer));
});

effectIt.effect("rechecks the socket owner before stopping a Linux server without lsof", () => {
  let holder = "4242";
  const missing = FileSystem.makeNoop({});
  const layer = layerProbeFailure(
    (input) =>
      input.command === "lsof"
        ? processProbeFailure(input)
        : Effect.succeed(processOutput("4242 1 4300\n5000 1 5300\n")),
    Object.assign(
      () => Promise.resolve(new Response("app", { headers: { "content-type": "text/html" } })),
      { preconnect: () => undefined },
    ),
    FileSystem.layerNoop({
      readFileString: (path) => {
        if (path === "/proc/net/tcp") {
          return Effect.succeed(PROC_NET_TCP.split("\n").slice(0, 2).join("\n"));
        }
        if (/^\/proc\/(4242|5000)\/comm$/.test(path)) return Effect.succeed("node\n");
        if (/^\/proc\/(4242|5000)\/environ$/.test(path)) {
          return Effect.succeed(`${PortScanner.AGENT_THREAD_ENV}=thread-agent\0`);
        }
        return missing.readFileString(path);
      },
      readDirectory: (path) => {
        if (path === "/proc") return Effect.succeed(["4242", "5000"]);
        if (/^\/proc\/(4242|5000)\/fd$/.test(path)) {
          return Effect.succeed(path === `/proc/${holder}/fd` ? ["3"] : []);
        }
        return missing.readDirectory(path);
      },
      readLink: (path) =>
        path === `/proc/${holder}/fd/3` ? Effect.succeed("socket:[5001]") : missing.readLink(path),
    }),
  );

  return Effect.gen(function* () {
    const signal = vi.spyOn(ProcessGroup, "signalProcessGroup").mockImplementation(() => {
      throw Object.assign(new Error("No such process"), { code: "ESRCH" });
    });
    yield* Effect.addFinalizer(() => Effect.sync(() => signal.mockRestore()));
    const scanner = yield* PortScanner.PortDiscovery;
    // SCIENT-FORK:START explicit-url-authority — stop lists only servers a subscriber's URLs show.
    const configuredUrls = ["http://localhost:8765/"];
    yield* scanner.subscribe({ configuredUrls, initialSnapshot: [] }, () => Effect.void);
    // SCIENT-FORK:END explicit-url-authority
    expect(yield* scanner.scan(configuredUrls)).toMatchObject([{ pid: 4242, port: 8765 }]);

    // The socket outlives its original holder. Its old pid now belongs to another agent job.
    holder = "5000";
    const result = yield* scanner
      .stopServer({ pid: 4242, port: 8765 })
      .pipe(Effect.match({ onFailure: (error) => error.reason, onSuccess: () => null }));
    expect(signal).not.toHaveBeenCalled();
    expect(result).toBe("not-found");
    expect(yield* scanner.scan(configuredUrls)).toMatchObject([{ pid: 5000, port: 8765 }]);
    yield* scanner.stopServer({ pid: 5000, port: 8765 });
    expect(signal).toHaveBeenCalledExactlyOnceWith(5300, "SIGTERM");
  }).pipe(Effect.provide(layer));
});

effectIt.effect.each(["linux", "darwin", "win32"] as const)(
  "reads no listeners on %s while T3CODE_PORT_DISCOVERY=0, and still probes configured URLs",
  (platform) => {
    const configuredUrl = `http://localhost:${LSOF_TEST_PORT}/docs`;
    const commands: string[] = [];
    const fileReads: string[] = [];
    const requests: string[] = [];
    const missing = FileSystem.makeNoop({});
    const layer = layerScanner.pipe(
      Layer.provide(
        Layer.mergeAll(
          FileSystem.layerNoop({
            readFileString: (path) => {
              fileReads.push(path);
              return missing.readFileString(path);
            },
            readDirectory: (path) => {
              fileReads.push(path);
              return missing.readDirectory(path);
            },
          }),
          Layer.succeed(ProcessRunner.ProcessRunner, {
            run: (input) => {
              commands.push(input.command);
              return Effect.succeed(processOutput(`p1234\ncnode\nn*:${LSOF_TEST_PORT}\n`));
            },
          }),
          Layer.succeed(HostProcess.Platform, platform),
          Layer.succeed(HostProcess.Environment, { T3CODE_PORT_DISCOVERY: "0" }),
          TestOwnedLocalEndpointsLive,
          FetchHttpClient.layer.pipe(
            Layer.provide(
              Layer.succeed(FetchHttpClient.Fetch, ((
                input: Parameters<typeof globalThis.fetch>[0],
              ) => {
                requests.push(String(input));
                return Promise.resolve(
                  new Response("docs", { headers: { "content-type": "text/html" } }),
                );
              }) as typeof globalThis.fetch),
            ),
          ),
        ),
      ),
    );

    return Effect.gen(function* () {
      const scanner = yield* ownedScanner();
      scanner.trackAgent();
      expect(yield* scanner.scan()).toEqual([]);
      expect(yield* scanner.scan([configuredUrl])).toMatchObject([
        { port: LSOF_TEST_PORT, pid: null, terminal: null, url: configuredUrl },
      ]);
      expect(requests).toEqual([configuredUrl]);
      expect(commands).toEqual([]);
      expect(fileReads).toEqual([]);
    }).pipe(Effect.provide(layer));
  },
);

effectIt.effect.each(["linux", "darwin"] as const)(
  "skips the DevTools port of a browser an agent's tool launched on %s",
  (platform) => {
    const appPort = 43_126;
    const devToolsPort = 43_127;
    const agentEnvironment = `PATH=/usr/bin\0${PortScanner.AGENT_THREAD_ENV}=thread-agent\0`;
    const procFiles: Record<string, string> = {
      "/proc/4242/environ": agentEnvironment,
      "/proc/4242/cmdline": "node\0server.js\0",
      "/proc/6000/environ": agentEnvironment,
      "/proc/6000/cmdline": "/opt/google/chrome/chrome\0--remote-debugging-port=0\0about:blank\0",
    };
    const missing = FileSystem.makeNoop({});
    const layer = layerScanner.pipe(
      Layer.provide(
        Layer.mergeAll(
          FileSystem.layerNoop({
            readFileString: (path) => {
              const content = procFiles[path];
              return content === undefined ? missing.readFileString(path) : Effect.succeed(content);
            },
          }),
          Layer.succeed(ProcessRunner.ProcessRunner, {
            run: (input) =>
              Effect.succeed(
                processOutput(
                  input.command === "lsof"
                    ? `p4242\ncnode\nn127.0.0.1:${appPort}\np6000\ncchrome\nn127.0.0.1:${devToolsPort}\n`
                    : `  4242 1 node server.js PATH=/usr/bin ${PortScanner.AGENT_THREAD_ENV}=thread-agent\n` +
                        `  6000 1 /opt/google/chrome/chrome --remote-debugging-port=0 about:blank PATH=/usr/bin ${PortScanner.AGENT_THREAD_ENV}=thread-agent\n`,
                ),
              ),
          }),
          Layer.succeed(HostProcess.Platform, platform),
          TestOwnedLocalEndpointsLive,
          FetchHttpClient.layer.pipe(
            Layer.provide(Layer.succeed(FetchHttpClient.Fetch, () => Promise.reject(new Error()))),
          ),
        ),
      ),
    );

    return Effect.gen(function* () {
      const scanner = yield* PortScanner.PortDiscovery;
      // SCIENT-FORK: Scient lists only declared URLs.
      const urls = [`http://localhost:${appPort}/`, `http://localhost:${devToolsPort}/`];
      expect(yield* scanner.scan(urls)).toMatchObject([
        { port: appPort, pid: 4242, agent: { threadId: "thread-agent" } },
      ]);
    }).pipe(Effect.provide(layer));
  },
);

effectIt.effect.each(["linux", "darwin"] as const)(
  "attributes listeners to the agent thread in their environment on %s, after the agent exits",
  (platform) => {
    const agentPort = 43_124;
    const otherPort = 43_125;
    // The agent CLI has the thread in its environment too; its own port is not a server.
    const agentListener =
      `p4242\ncnode\nn127.0.0.1:${agentPort}\n` + `p4300\ncagy\nn127.0.0.1:43126\n`;
    const otherListener = `p5000\ncpostgres\nn127.0.0.1:${otherPort}\n`;
    let lsofStdout = otherListener;
    let lsofFails = false;
    let environmentFails = false;
    let lsofCalls = 0;
    let environmentReads = 0;
    const requests: string[] = [];
    const missing = FileSystem.makeNoop({});
    const procEnviron: Record<string, string> = {
      "/proc/4242/environ": `PATH=/usr/bin\0${PortScanner.AGENT_THREAD_ENV}=thread-agent\0`,
      "/proc/5000/environ": "PATH=/usr/bin\0",
    };
    const procAgent: Record<string, string> = {
      "/proc/4242/stat": "4242 (node) S 4300 4300 4300 0",
      "/proc/4300/environ": `${PortScanner.AGENT_THREAD_ENV}=thread-agent\0`,
      "/proc/4300/stat": `4300 (agy acp) S ${process.pid} 4300 4300 0`,
    };
    const layer = layerScanner.pipe(
      Layer.provide(
        Layer.mergeAll(
          FileSystem.layerNoop({
            readFileString: (path) => {
              const agent = procAgent[path];
              if (agent !== undefined) return Effect.succeed(agent);
              const content = procEnviron[path];
              if (content === undefined) return missing.readFileString(path);
              environmentReads += 1;
              return Effect.succeed(content);
            },
          }),
          Layer.succeed(ProcessRunner.ProcessRunner, {
            run: (input) => {
              if (input.command === "lsof") {
                lsofCalls += 1;
                return lsofFails
                  ? Effect.fail(
                      new ProcessRunner.ProcessTimeoutError({
                        command: input.command,
                        argumentCount: input.args.length,
                        cwd: input.cwd,
                        timeoutMs: 5_000,
                      }),
                    )
                  : Effect.succeed(processOutput(lsofStdout));
              }
              // In its agent CLI's process group, so stop refuses it without signaling anything.
              if (input.args[0] === "-A") {
                return Effect.succeed(processOutput(`4242 4300 4300\n4300 ${process.pid} 4300\n`));
              }
              if (environmentFails) {
                return Effect.fail(
                  new ProcessRunner.ProcessTimeoutError({
                    command: input.command,
                    argumentCount: input.args.length,
                    timeoutMs: 5_000,
                  }),
                );
              }
              environmentReads += 1;
              return Effect.succeed(
                processOutput(
                  `  4242 4300 node server.js PATH=/usr/bin ${PortScanner.AGENT_THREAD_ENV}=thread-agent HOME=/Users/dev\n` +
                    `  4300 ${process.pid} agy acp ${PortScanner.AGENT_THREAD_ENV}=thread-agent\n` +
                    "  5000     1 postgres -D /data PATH=/usr/bin\n",
                ),
              );
            },
          }),
          Layer.succeed(HostProcess.Platform, platform),
          // SCIENT-FORK: listener scans consult the protected endpoint registry.
          TestOwnedLocalEndpointsLive,
          FetchHttpClient.layer.pipe(
            Layer.provide(
              Layer.succeed(
                FetchHttpClient.Fetch,
                Object.assign(
                  (input: string | Request | URL) => {
                    requests.push(String(input));
                    return Promise.resolve(
                      new Response("app", { headers: { "content-type": "text/html" } }),
                    );
                  },
                  { preconnect: () => undefined },
                ),
              ),
            ),
          ),
        ),
      ),
    );

    return Effect.gen(function* () {
      const scanner = yield* PortScanner.PortDiscovery;
      // SCIENT-FORK:START explicit-url-authority — only configured URLs are read, probed, or stopped.
      const configuredUrls = [`http://localhost:${agentPort}/`];
      const scanAgents = scanner
        .scan(configuredUrls)
        .pipe(Effect.map((servers) => servers.map((server) => server.agent ?? null)));
      yield* scanner.subscribe({ configuredUrls, initialSnapshot: [] }, () => Effect.void);
      expect(yield* scanner.scan()).toEqual([]);
      expect(lsofCalls).toBe(0);
      // SCIENT-FORK:END explicit-url-authority

      // The agent exits before any client looks, and the first read fails; its server is still
      // found.
      lsofStdout = `${agentListener}${otherListener}`;
      scanner.trackAgent()();
      lsofFails = true;
      expect(yield* scanAgents).toEqual([null]);
      lsofFails = false;
      if (platform === "darwin") {
        environmentFails = true;
        expect(yield* scanAgents).toEqual([null]);
        environmentFails = false;
      }
      expect(yield* scanner.scan(configuredUrls)).toMatchObject([
        { port: agentPort, pid: 4242, terminal: null, agent: { threadId: "thread-agent" } },
      ]);
      expect(new Set(requests)).toEqual(new Set(configuredUrls));

      expect(yield* scanner.scan(configuredUrls)).toHaveLength(1);
      // SCIENT-FORK: no startup listener read, so macOS has run ps once rather than twice.
      const attributedReads = platform === "darwin" ? 1 : 2;
      expect(environmentReads).toBe(attributedReads);

      // Stop reads its target's environment again rather than trust the cache, and still finds it.
      const stop = yield* Effect.flip(scanner.stopServer({ pid: 4242, port: agentPort }));
      expect(stop.reason).toBe("shared-group");
      expect(environmentReads).toBe(attributedReads + 1);

      lsofStdout = otherListener;
      expect(yield* scanAgents).toEqual([null]);
      const lsofCallsAfterExit = lsofCalls;
      expect(yield* scanner.scan()).toEqual([]);
      expect(lsofCalls).toBe(lsofCallsAfterExit);
    }).pipe(Effect.provide(layer));
  },
);

effectIt.effect("stops only a job's own process group", () =>
  Effect.sync(() => {
    const serverPid = 100;
    const launcherPid = 150;
    const rows = [
      { pid: 10, ppid: 1, pgid: 10 }, // `vp run dev`, whose job holds this server
      { pid: 20, ppid: 10, pgid: 10 }, // the web dev server in the same job
      { pid: serverPid, ppid: 10, pgid: 10 },
      { pid: launcherPid, ppid: serverPid, pgid: 10 }, // Linux ProcessLauncher worker
      { pid: 200, ppid: serverPid, pgid: 200 }, // direct agent CLI
      { pid: 210, ppid: 200, pgid: 200 }, // a server it spawned without a group of its own
      { pid: 250, ppid: launcherPid, pgid: 250 }, // launcher-spawned agent CLI (e.g. agy acp)
      { pid: 260, ppid: 250, pgid: 250 }, // a server in the launcher-spawned agent CLI's group
      { pid: 270, ppid: 250, pgid: 270 }, // a job started by the launcher-spawned agent CLI
      { pid: 300, ppid: 200, pgid: 300 }, // agent tool shell
      { pid: 400, ppid: 300, pgid: 400 }, // `npm run dev &`
      { pid: 401, ppid: 400, pgid: 400 },
      { pid: 500, ppid: serverPid, pgid: 500 }, // terminal shell
      { pid: 600, ppid: 500, pgid: 600 }, // terminal job
    ];
    const table = new Map(rows.map((row) => [row.pid, row]));
    expect(PortScanner.stoppableProcessGroup(table, 401, serverPid, launcherPid)).toBe(400);
    expect(PortScanner.stoppableProcessGroup(table, 600, serverPid, launcherPid)).toBe(600);
    expect(PortScanner.stoppableProcessGroup(table, 270, serverPid, launcherPid)).toBe(270);
    for (const pid of [20, 150, 210, 250, 260, 500, 999]) {
      expect(PortScanner.stoppableProcessGroup(table, pid, serverPid, launcherPid)).toBeNull();
    }
    // The tool shell is the command; its `npm run dev &` job only inherited the name.
    const variables = new Map([
      [200, new Map<string, string>()],
      [300, new Map([["COMMAND", "a"]])],
      [400, new Map([["COMMAND", "a"]])],
    ]);
    expect([...PortScanner.agentCommandsInGroup(variables, table.get(300)!)]).toEqual([
      ["COMMAND", "a"],
    ]);
    expect(PortScanner.agentCommandsInGroup(variables, table.get(400)!).size).toBe(0);
    expect(PortScanner.agentCommandsInGroup(variables, table.get(600)!).size).toBe(0);
  }),
);

effectIt.effect(
  "excludes Linux agent CLIs spawned through ProcessLauncher (including after restarts) while keeping their dev servers",
  () => {
    // Keep fake processes distinct from the worker PID PortDiscovery reads.
    const serverPid = process.pid;
    let launcherPid = serverPid + 1;
    const firstAgentPid = serverPid + 2;
    const claudePid = serverPid + 3;
    const firstDevPid = serverPid + 4;
    const restartedLauncherPid = serverPid + 5;
    const restartedAgentPid = serverPid + 6;
    const restartedDevPid = serverPid + 7;
    const firstDevPort = 43_201;
    const secondDevPort = 43_202;
    let lsofStdout =
      `p${firstAgentPid}\ncagy\nn127.0.0.1:43200\n` +
      `p${claudePid}\ncclaude\nn127.0.0.1:43199\n` +
      `p${firstDevPid}\ncnode\nn127.0.0.1:${firstDevPort}\n`;
    const procFiles: Record<string, string> = {
      [`/proc/${firstAgentPid}/environ`]: `${PortScanner.AGENT_THREAD_ENV}=thread-agy\0`,
      [`/proc/${firstAgentPid}/stat`]: `${firstAgentPid} (agy) S ${launcherPid} ${firstAgentPid} ${firstAgentPid} 0`,
      [`/proc/${claudePid}/environ`]: `${PortScanner.AGENT_THREAD_ENV}=thread-claude\0`,
      [`/proc/${claudePid}/stat`]: `${claudePid} (claude) S ${serverPid} ${claudePid} ${claudePid} 0`,
      [`/proc/${firstDevPid}/environ`]: `${PortScanner.AGENT_THREAD_ENV}=thread-agy\0`,
      [`/proc/${firstDevPid}/stat`]: `${firstDevPid} (node) S ${firstAgentPid} ${firstAgentPid} ${firstAgentPid} 0`,
    };
    const missing = FileSystem.makeNoop({});
    const layer = layerScanner.pipe(
      Layer.provide(
        Layer.mergeAll(
          FileSystem.layerNoop({
            readFileString: (path) => {
              const content = procFiles[path];
              return content === undefined ? missing.readFileString(path) : Effect.succeed(content);
            },
          }),
          Layer.succeed(ProcessRunner.ProcessRunner, {
            run: (input) =>
              input.command === "lsof"
                ? Effect.succeed(processOutput(lsofStdout))
                : Effect.succeed(
                    processOutput(
                      `${launcherPid} ${serverPid} ${serverPid}\n` +
                        `${firstAgentPid} ${launcherPid} ${firstAgentPid}\n` +
                        `${firstDevPid} ${firstAgentPid} ${firstAgentPid}\n`,
                    ),
                  ),
          }),
          Layer.succeed(ProcessLauncher.ProcessLauncher, {
            currentPid: Effect.sync(() => launcherPid),
          }),
          Layer.succeed(HostProcess.Platform, "linux"),
          // SCIENT-FORK: listener scans consult the protected endpoint registry.
          TestOwnedLocalEndpointsLive,
          FetchHttpClient.layer.pipe(
            Layer.provide(Layer.succeed(FetchHttpClient.Fetch, () => Promise.reject(new Error()))),
          ),
        ),
      ),
    );

    return Effect.gen(function* () {
      const scanner = yield* PortScanner.PortDiscovery;
      // SCIENT-FORK:START explicit-url-authority — only declared URLs are listed or stopped.
      const urls = [43_199, 43_200, firstDevPort].map((port) => `http://localhost:${port}/`);
      yield* scanner.subscribe({ configuredUrls: urls, initialSnapshot: [] }, () => Effect.void);
      expect(yield* scanner.scan(urls)).toMatchObject([
        { port: firstDevPort, pid: firstDevPid, agent: { threadId: "thread-agy" } },
      ]);
      // SCIENT-FORK:END explicit-url-authority

      // Refuses to stop a server sharing the ProcessLauncher-spawned agent CLI's process group.
      const stop = yield* Effect.flip(scanner.stopServer({ pid: firstDevPid, port: firstDevPort }));
      expect(stop.reason).toBe("shared-group");

      // After ProcessLauncher restarts with a new helper PID, new agent CLIs are still excluded.
      launcherPid = restartedLauncherPid;
      procFiles[`/proc/${restartedAgentPid}/environ`] =
        `${PortScanner.AGENT_THREAD_ENV}=thread-agy-2\0`;
      procFiles[`/proc/${restartedAgentPid}/stat`] =
        `${restartedAgentPid} (agy) S ${launcherPid} ${restartedAgentPid} ${restartedAgentPid} 0`;
      procFiles[`/proc/${restartedDevPid}/environ`] =
        `${PortScanner.AGENT_THREAD_ENV}=thread-agy-2\0`;
      procFiles[`/proc/${restartedDevPid}/stat`] =
        `${restartedDevPid} (node) S ${restartedAgentPid} ${restartedDevPid} ${restartedDevPid} 0`;
      lsofStdout = `p${restartedAgentPid}\ncagy\nn127.0.0.1:43210\np${restartedDevPid}\ncnode\nn127.0.0.1:${secondDevPort}\n`;

      // SCIENT-FORK: Scient lists only declared URLs.
      const secondUrls = [43_210, secondDevPort].map((port) => `http://localhost:${port}/`);
      expect(yield* scanner.scan(secondUrls)).toMatchObject([
        { port: secondDevPort, pid: restartedDevPid, agent: { threadId: "thread-agy-2" } },
      ]);
    }).pipe(Effect.provide(layer));
  },
);

effectIt.effect.each([
  {
    case: "its parent's arguments",
    leader: { command: "node server.js", env: "COMMAND=cmd-a" },
    parent: { command: "/bin/bash -c set -m; COMMAND=cmd-a node server.js & wait", env: "" },
    stops: ["cmd-a"],
  },
  {
    case: "its own arguments",
    leader: { command: "node server.js COMMAND=cmd-a", env: "" },
    parent: { command: "/bin/bash -c node server.js & wait", env: "" },
    stops: [],
  },
])("on macOS, a stop names the command in the leader's environment, not $case", (scenario) => {
  const port = 43_127;
  // macOS `ps -E` prints the environment after the arguments; plain `ps` prints only the arguments.
  const command = (row: { command: string; env: string }, withEnvironment: boolean) =>
    withEnvironment
      ? `${row.command} PATH=/usr/bin ${PortScanner.AGENT_THREAD_ENV}=thread-a ${row.env}`.trim()
      : row.command;
  const layer = layerScanner.pipe(
    Layer.provide(
      Layer.mergeAll(
        layerNoProc,
        Layer.succeed(ProcessRunner.ProcessRunner, {
          run: (input) => {
            if (input.command === "lsof") {
              return Effect.succeed(processOutput(`p4242\ncnode\nn127.0.0.1:${port}\n`));
            }
            if (input.args[0] === "-A") {
              return Effect.succeed(
                processOutput(`4242 4300 4242\n4300 4200 4300\n4200 ${process.pid} 4200\n`),
              );
            }
            const withEnvironment = input.args.includes("-E");
            const withParent = input.args.includes("pid=,ppid=,command=");
            return Effect.succeed(
              processOutput(
                `  4242${withParent ? " 4300" : ""} ${command(scenario.leader, withEnvironment)}\n` +
                  `  4300${withParent ? " 4200" : ""} ${command(scenario.parent, withEnvironment)}\n`,
              ),
            );
          },
        }),
        Layer.succeed(HostProcess.Platform, "darwin"),
        // SCIENT-FORK: listener scans consult the protected endpoint registry.
        TestOwnedLocalEndpointsLive,
        FetchHttpClient.layer,
      ),
    ),
  );

  return Effect.gen(function* () {
    const signal = vi.spyOn(ProcessGroup, "signalProcessGroup").mockImplementation(() => {
      throw Object.assign(new Error("No such process"), { code: "ESRCH" });
    });
    yield* Effect.addFinalizer(() => Effect.sync(() => signal.mockRestore()));
    const scanner = yield* PortScanner.PortDiscovery;
    scanner.trackAgent();
    const stops: string[] = [];
    yield* scanner.watchAgentCommandStops({
      variable: "COMMAND",
      onStop: (stopped) => Effect.sync(() => stops.push(stopped)),
      onStopAbandoned: () => Effect.void,
    });
    // SCIENT-FORK:START explicit-url-authority — only declared URLs are listed or stopped.
    const configuredUrls = [`http://localhost:${port}/`];
    yield* scanner.subscribe({ configuredUrls, initialSnapshot: [] }, () => Effect.void);
    expect(yield* scanner.scan(configuredUrls)).toMatchObject([
      { pid: 4242, agent: { threadId: "thread-a" } },
    ]);
    // SCIENT-FORK:END explicit-url-authority
    yield* scanner.stopServer({ pid: 4242, port });
    expect(signal).toHaveBeenCalledExactlyOnceWith(4242, "SIGTERM");
    expect(stops).toEqual(scenario.stops);
  }).pipe(Effect.scoped, Effect.provide(layer));
});

// SCIENT-FORK:START macos-unreadable-environment — offered upstream.
effectIt.effect(
  "on macOS, a stop names no command when the leader's parent has no readable environment",
  () => {
    const port = 43_128;
    // `ps -E` appends no environment to `/bin/bash`, a platform binary, so the parent is
    // unreadable and cannot rule out that the leader inherited the name from it.
    const layer = layerScanner.pipe(
      Layer.provide(
        Layer.mergeAll(
          layerNoProc,
          Layer.succeed(ProcessRunner.ProcessRunner, {
            run: (input) => {
              if (input.command === "lsof") {
                return Effect.succeed(processOutput(`p4242\ncnode\nn127.0.0.1:${port}\n`));
              }
              if (input.args[0] === "-A") {
                return Effect.succeed(
                  processOutput(`4242 4300 4242\n4300 4200 4300\n4200 ${process.pid} 4200\n`),
                );
              }
              const withEnvironment = input.args.includes("-E");
              const withParent = input.args.includes("pid=,ppid=,command=");
              const environment = ` PATH=/usr/bin ${PortScanner.AGENT_THREAD_ENV}=thread-a COMMAND=cmd-a`;
              return Effect.succeed(
                processOutput(
                  `  4242${withParent ? " 4300" : ""} node server.js${withEnvironment ? environment : ""}\n` +
                    `  4300${withParent ? " 4200" : ""} /bin/bash -c COMMAND=cmd-a node server.js & wait\n`,
                ),
              );
            },
          }),
          Layer.succeed(HostProcess.Platform, "darwin"),
          TestOwnedLocalEndpointsLive,
          FetchHttpClient.layer,
        ),
      ),
    );

    return Effect.gen(function* () {
      const signal = vi.spyOn(ProcessGroup, "signalProcessGroup").mockImplementation(() => {
        throw Object.assign(new Error("No such process"), { code: "ESRCH" });
      });
      yield* Effect.addFinalizer(() => Effect.sync(() => signal.mockRestore()));
      const scanner = yield* PortScanner.PortDiscovery;
      scanner.trackAgent();
      const stops: string[] = [];
      yield* scanner.watchAgentCommandStops({
        variable: "COMMAND",
        onStop: (stopped) => Effect.sync(() => stops.push(stopped)),
        onStopAbandoned: () => Effect.void,
      });
      const configuredUrls = [`http://localhost:${port}/`];
      yield* scanner.subscribe({ configuredUrls, initialSnapshot: [] }, () => Effect.void);
      expect(yield* scanner.scan(configuredUrls)).toMatchObject([
        { pid: 4242, agent: { threadId: "thread-a" } },
      ]);
      yield* scanner.stopServer({ pid: 4242, port });
      expect(signal).toHaveBeenCalledExactlyOnceWith(4242, "SIGTERM");
      expect(stops).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(layer));
  },
);
// SCIENT-FORK:END macos-unreadable-environment

const AGENT_SERVER_SCRIPT = `
const server = require("node:http").createServer((_, response) => {
  response.writeHead(200, { "content-type": "text/html" });
  response.end("<html></html>");
});
server.listen(0, "127.0.0.1", () => {
  process.stdout.write(process.pid + " " + server.address().port + "\\n");
});
`;

const AGENT_COMMAND_ENV = "T3CODE_TEST_AGENT_COMMAND";

// SCIENT-FORK:START macos-unreadable-environment — offered upstream.
// The CLI starts the command as a group leader and names it there. Both are node, whose
// environment macOS shows; it hides a platform binary's, such as bash's.
const AGENT_CLI_SCRIPT = `
require("node:child_process").spawn(process.execPath, ["-e", process.argv[1]], {
  detached: true,
  env: { ...process.env, ${AGENT_COMMAND_ENV}: "command-live" },
  stdio: ["ignore", "inherit", "ignore"],
}).once("exit", () => process.exit());
`;

/**
 * A real HTML server with an agent's environment, started the way an agent CLI starts a command:
 * detached, in a group of its own that it leads, named in its environment.
 * Release kills only the pids it started.
 */
const agentServer = () =>
  Effect.acquireRelease(
    Effect.callback<{
      readonly child: NodeChildProcess.ChildProcess;
      readonly pid: number;
      readonly port: number;
      readonly exited: Promise<void>;
    }>((resume) => {
      const env = { ...process.env, [PortScanner.AGENT_THREAD_ENV]: "thread-live" };
      const child = NodeChildProcess.spawn(
        process.execPath,
        ["-e", AGENT_CLI_SCRIPT, AGENT_SERVER_SCRIPT],
        { detached: true, env, stdio: ["ignore", "pipe", "ignore"] },
      );
      // SCIENT-FORK:END macos-unreadable-environment
      const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
      child.once("error", (error) => resume(Effect.die(error)));
      child.stdout?.once("data", (chunk) => {
        const [pid, port] = String(chunk).trim().split(" ").map(Number);
        resume(Effect.succeed({ child, pid: pid!, port: port!, exited }));
      });
    }),
    ({ child, pid }) =>
      Effect.sync(() => {
        for (const target of [pid, child.pid]) {
          try {
            if (target !== undefined) process.kill(target, "SIGKILL");
          } catch {}
        }
      }),
  );

const isRunning = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

effectIt.live.skipIf(HostProcess.Platform.defaultValue() === "win32")(
  "stops an agent's server through its job's group, and only a listed server",
  () =>
    Effect.gen(function* () {
      const scanner = yield* PortScanner.PortDiscovery;
      yield* Effect.acquireRelease(Effect.sync(scanner.trackAgent), (release) =>
        Effect.sync(release),
      );
      const job = yield* agentServer();
      // SCIENT-FORK:START explicit-url-authority — stop lists only servers a subscriber's URLs show.
      const configuredUrls = [`http://127.0.0.1:${job.port}/`];
      yield* scanner.subscribe({ configuredUrls, initialSnapshot: [] }, () => Effect.void);
      // SCIENT-FORK:END explicit-url-authority
      const stops: Array<readonly [string, boolean]> = [];
      yield* scanner.watchAgentCommandStops({
        variable: AGENT_COMMAND_ENV,
        onStop: (command) => Effect.sync(() => stops.push([command, isRunning(job.pid)])),
        onStopAbandoned: () => Effect.die("the signal reached the job"),
      });

      expect(yield* scanner.scan(configuredUrls)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            pid: job.pid,
            port: job.port,
            agent: { threadId: "thread-live" },
          }),
        ]),
      );

      const unlisted = yield* Effect.flip(scanner.stopServer({ pid: process.pid, port: job.port }));
      expect(unlisted.reason).toBe("not-found");
      expect(stops).toEqual([]);

      yield* scanner.stopServer({ pid: job.pid, port: job.port });
      expect(stops).toEqual([["command-live", true]]);
      // SCIENT-FORK: macos-unreadable-environment — the CLI exits once its command has.
      yield* Effect.promise(() => job.exited);
      expect(isRunning(job.pid)).toBe(false);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        layerScanner.pipe(
          Layer.provide(ProcessRunner.layer),
          Layer.provide(
            Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer, TestOwnedLocalEndpointsLive),
          ),
        ),
      ),
    ),
);
