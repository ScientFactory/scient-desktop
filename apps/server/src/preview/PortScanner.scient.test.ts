import { it as effectIt } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import { expect } from "vite-plus/test";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

import * as OwnedLocalEndpoints from "../localEndpoints/OwnedLocalEndpointRegistry.ts";
import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as PortScanner from "./PortScanner.ts";

// Scient probes only URLs a viewer declared, never an unknown or protected listener.

const TestOwnedLocalEndpointsLive = OwnedLocalEndpoints.layer;
const layerNoProc = FileSystem.layerNoop({});
const layerForeground = Layer.mock(BackgroundPolicy.BackgroundPolicy)({
  shouldRunOpportunisticWork: Effect.succeed(true),
});
const layerScanner = PortScanner.layer.pipe(Layer.provide(layerForeground));
const LSOF_TEST_PORT = 43_123;

const ownedScanner = (processIds: ReadonlyArray<number> = [1234]) =>
  Effect.tap(PortScanner.PortDiscovery, (scanner) =>
    scanner.registerTerminalProcesses({
      threadId: "scanner-thread",
      terminalId: "scanner-terminal",
      processIds,
    }),
  );

const makeLsofScannerLayer = (input: {
  readonly pid: () => number;
  readonly port?: () => number;
  readonly listeners?: () => ReadonlyArray<{ readonly pid: number; readonly port: number }>;
  readonly fetch: typeof globalThis.fetch;
  readonly ownedLocalEndpointsLayer?: Layer.Layer<OwnedLocalEndpoints.OwnedLocalEndpointRegistry>;
}) =>
  PortScanner.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        layerForeground,
        layerNoProc,
        Layer.succeed(ProcessRunner.ProcessRunner, {
          run: () =>
            Effect.succeed({
              stdout: (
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
