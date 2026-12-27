import { describe, expect, it } from "@effect/vitest";
import {
  COMPUTE_PROTOCOL_VERSION,
  ComputeLanguageId,
  ComputeRequestId,
  ComputeSessionId,
  ComputeTransportKind,
  INITIAL_COMPUTE_SESSION_GENERATION,
  decodeComputeProtocolMessage,
  encodeComputeProtocolMessage,
  makeComputeFrameDecoder,
  nextComputeSessionGeneration,
  type ComputeChannel,
  type ComputeProtocolMessage,
  type ComputeSessionGeneration,
  type ComputeTransportEvent,
} from "@scientfactory/compute";
import {
  DuplexProcessError,
  type DuplexProcessHandle,
  type DuplexProcessPort,
} from "@scientfactory/execution";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import {
  makeComputeBridgeTransport,
  type ComputeBridgeTransportOptions,
} from "./ComputeBridgeTransport.ts";

// A bridge that never runs

const BRIDGE_PID = 4242;
const KERNEL_PID = 4243;
const sessionId = ComputeSessionId.make("transport-unit-session");
const python = ComputeLanguageId.make("python");
const transportKind = ComputeTransportKind.make("jupyter-bridge");
const capabilities = ["execute", "interrupt", "restart", "shutdown", "variables"] as const;

/** What a real bridge would answer, expressed as a pure function of the command. */
type Responder = (command: ComputeProtocolMessage) => ReadonlyArray<
  Pick<ComputeProtocolMessage, "type" | "payload"> & {
    readonly generation?: ComputeSessionGeneration;
    readonly requestId?: string | null;
  }
>;

interface FakeBridge {
  readonly port: DuplexProcessPort;
  readonly sent: () => ReadonlyArray<ComputeProtocolMessage>;
  /** Speaks one message on the bridge's behalf, minting the next sequence. */
  readonly say: (
    message: Pick<ComputeProtocolMessage, "type" | "payload"> & {
      readonly generation?: ComputeSessionGeneration;
      readonly requestId?: string | null;
    },
  ) => Effect.Effect<void>;
  readonly sayRaw: (bytes: Uint8Array) => Effect.Effect<void>;
  readonly writeStderr: (text: string) => Effect.Effect<void>;
  readonly endStdout: Effect.Effect<void>;
  readonly exitWith: (code: number) => Effect.Effect<void>;
  readonly cancels: () => number;
  /** The code the bridge exits with once cancelled. */
  readonly exitOnCancel: (code: number) => void;
  readonly failCancellation: () => void;
  readonly stallCancellation: () => void;
  readonly cancellationStarted: Effect.Effect<void>;
  readonly restartReceived: Effect.Effect<void>;
  readonly startKernelReceived: Effect.Effect<void>;
  readonly allowCancellation: Effect.Effect<void>;
  readonly respond: (responder: Responder) => void;
}

/**
 * The default answers, which are the ones a healthy bridge gives.
 *
 * A test that cares about a specific reply replaces this rather than scripting
 * every message: the interesting part of a case should be the only unusual
 * thing in it.
 */
const healthyResponder =
  (ownerTokenOf: (command: ComputeProtocolMessage) => string): Responder =>
  (command) => {
    switch (command.type) {
      case "hello":
        return [
          {
            type: "hello-ack",
            payload: {
              ownerToken: ownerTokenOf(command),
              pid: BRIDGE_PID,
              platform: "darwin",
              capabilities: [...capabilities],
            },
          },
        ];
      case "start-kernel":
        return [
          {
            type: "kernel-ready",
            payload: {
              kernelPid: KERNEL_PID,
              languageId: "python",
              languageVersion: "3.12.0",
              protocolVersion: COMPUTE_PROTOCOL_VERSION,
              capabilities: [...capabilities],
            },
          },
        ];
      case "execute":
        return [{ type: "accepted", payload: {}, requestId: command.requestId }];
      case "interrupt":
        return [
          {
            type: "interrupt-result",
            payload: { result: "interrupted" },
            requestId: command.requestId,
          },
        ];
      case "inspect-variables":
        return [
          {
            type: "variables",
            payload: {
              variables: [
                {
                  name: "answer",
                  typeName: "int",
                  shape: null,
                  size: null,
                  preview: "42",
                },
              ],
              truncated: false,
              error: null,
            },
            requestId: command.requestId,
          },
        ];
      case "restart":
        return [
          {
            type: "restarted",
            payload: { kernelPid: KERNEL_PID + 1 },
            generation: (command.payload as { nextGeneration: ComputeSessionGeneration })
              .nextGeneration,
          },
        ];
      case "shutdown":
        return [{ type: "shutdown-complete", payload: {} }];
      default:
        return [];
    }
  };

const makeFakeBridge = Effect.fn("makeFakeBridge")(function* () {
  const stdout = yield* Queue.unbounded<Uint8Array, DuplexProcessError | Cause.Done>();
  const stderr = yield* Queue.unbounded<Uint8Array, DuplexProcessError | Cause.Done>();
  const exited = yield* Deferred.make<number, DuplexProcessError>();
  const cancellationStarted = yield* Deferred.make<void>();
  const restartReceived = yield* Deferred.make<void>();
  const startKernelReceived = yield* Deferred.make<void>();
  const cancellationAllowed = yield* Deferred.make<void>();
  const received: ComputeProtocolMessage[] = [];
  const inboundDecoder = makeComputeFrameDecoder();
  let outboundSequence = 0;
  let cancels = 0;
  let cancellationFails = false;
  let cancellationExitCode = 0;
  let cancellationStalled = false;
  let responder: Responder = healthyResponder(
    (command) => (command.payload as { ownerToken: string }).ownerToken,
  );

  const say: FakeBridge["say"] = (message) =>
    Effect.gen(function* () {
      const frame = yield* encodeComputeProtocolMessage({
        protocolVersion: COMPUTE_PROTOCOL_VERSION,
        type: message.type,
        sessionId,
        generation: message.generation ?? INITIAL_COMPUTE_SESSION_GENERATION,
        requestId:
          message.requestId === undefined
            ? null
            : message.requestId === null
              ? null
              : ComputeRequestId.make(message.requestId),
        sequence: outboundSequence++,
        payload: message.payload,
      }).pipe(Effect.orDie);
      yield* Queue.offer(stdout, frame);
    });

  const handle: DuplexProcessHandle = {
    pid: BRIDGE_PID,
    stdout: Stream.fromQueue(stdout),
    stderr: Stream.fromQueue(stderr),
    write: (bytes) =>
      Effect.gen(function* () {
        const frames = yield* inboundDecoder.push(bytes).pipe(Effect.orDie);
        for (const frame of frames) {
          const command = yield* decodeComputeProtocolMessage(frame).pipe(Effect.orDie);
          received.push(command);
          if (command.type === "restart") yield* Deferred.succeed(restartReceived, undefined);
          if (command.type === "start-kernel") {
            yield* Deferred.succeed(startKernelReceived, undefined);
          }
          for (const reply of responder(command)) {
            yield* say({ generation: command.generation, ...reply });
          }
        }
      }),
    exitCode: Deferred.await(exited),
    cancelProcessTree: Effect.gen(function* () {
      cancels += 1;
      yield* Deferred.succeed(cancellationStarted, undefined);
      if (cancellationStalled) yield* Deferred.await(cancellationAllowed);
      if (cancellationFails) {
        return yield* new DuplexProcessError({
          operation: "cancel",
          message: "simulated cleanup failure",
        });
      }
      yield* Deferred.succeed(exited, cancellationExitCode);
    }),
  };

  return {
    port: { start: () => Effect.succeed(handle) },
    sent: () => received,
    say,
    sayRaw: (bytes) => Queue.offer(stdout, bytes).pipe(Effect.asVoid),
    writeStderr: (text) => Queue.offer(stderr, new TextEncoder().encode(text)).pipe(Effect.asVoid),
    endStdout: Queue.end(stdout).pipe(Effect.asVoid),
    exitWith: (code) => Deferred.succeed(exited, code).pipe(Effect.asVoid),
    cancels: () => cancels,
    exitOnCancel: (code) => {
      cancellationExitCode = code;
    },
    failCancellation: () => {
      cancellationFails = true;
    },
    stallCancellation: () => {
      cancellationStalled = true;
    },
    cancellationStarted: Deferred.await(cancellationStarted),
    restartReceived: Deferred.await(restartReceived),
    startKernelReceived: Deferred.await(startKernelReceived),
    allowCancellation: Deferred.succeed(cancellationAllowed, undefined).pipe(Effect.asVoid),
    respond: (next) => {
      responder = next;
    },
  } satisfies FakeBridge;
});

const openChannel = Effect.fn("openChannel")(function* (
  bridge: Pick<FakeBridge, "port">,
  options: ComputeBridgeTransportOptions = {},
) {
  const transport = makeComputeBridgeTransport(bridge.port, {
    startupTimeoutMs: 2_000,
    ...options,
  });
  return yield* transport.open({
    sessionId,
    generation: INITIAL_COMPUTE_SESSION_GENERATION,
    languageId: python,
    transportKind,
    launch: {
      executable: "/usr/bin/python3",
      args: ["-I", "-u", "/app/bridge.py"],
      cwd: "/project",
      environment: {},
    },
    requiredCapabilities: [...capabilities],
  });
});

/** Reads events one at a time without ending the stream. */
const makeReader = Effect.fn("makeReader")(function* (channel: ComputeChannel) {
  const queue = yield* Queue.unbounded<ComputeTransportEvent>();
  yield* channel.events.pipe(
    Stream.runForEach((event) => Queue.offer(queue, event)),
    Effect.ignore,
    Effect.forkScoped,
  );
  return {
    next: Queue.take(queue),
    until: (tag: ComputeTransportEvent["_tag"]) =>
      Effect.gen(function* () {
        const seen: ComputeTransportEvent[] = [];
        for (;;) {
          const event = yield* Queue.take(queue);
          seen.push(event);
          if (event._tag === tag) return seen;
        }
      }),
  };
});

const harness = Effect.fn("harness")(function* () {
  const bridge = yield* makeFakeBridge();
  const channel = yield* openChannel(bridge);
  const reader = yield* makeReader(channel);
  return { bridge, channel, reader };
});

function pngBytes(width: number, height: number, padding = 0): Uint8Array {
  const bytes = new Uint8Array(24 + padding);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const view = new DataView(bytes.buffer);
  view.setUint32(8, 13, false);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  view.setUint32(16, width, false);
  view.setUint32(20, height, false);
  return bytes;
}

const request = (id: string) => ComputeRequestId.make(id);

describe("jupyter bridge handshake", () => {
  it.effect("greets, starts a kernel by interpreter, and reports the runtime", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const bridge = yield* makeFakeBridge();
        const channel = yield* openChannel(bridge);
        const reader = yield* makeReader(channel);
        const ready = yield* reader.next;

        expect(ready._tag).toBe("ready");
        if (ready._tag !== "ready") return;
        expect(ready.runtime.languageId).toBe("python");
        expect(ready.runtime.transportProcessId).toBe(BRIDGE_PID);
        expect(ready.runtime.runtimeProcessId).toBe(KERNEL_PID);
        expect(ready.capabilities).toEqual([...capabilities]);

        const sent = bridge.sent();
        expect(sent.map((message) => message.type)).toEqual(["hello", "start-kernel"]);
        expect(sent.map((message) => message.sequence)).toEqual([0, 1]);
        expect(sent[1]?.payload).toEqual({ workingDirectory: "/project", kernel: null });
      }),
    ),
  );

  it.effect(
    "hands host-reserved kernel endpoints to the bridge and releases them after cleanup",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const bridge = yield* makeFakeBridge();
          let handoffs = 0;
          let releases = 0;
          const ports = {
            ip: "127.0.0.1" as const,
            shell: 41_001,
            iopub: 41_002,
            stdin: 41_003,
            heartbeat: 41_004,
            control: 41_005,
          };
          const channel = yield* openChannel(bridge, {
            prepareKernelEndpoints: () =>
              Effect.succeed({
                ports,
                handoff: Effect.sync(() => {
                  handoffs += 1;
                }),
                release: Effect.sync(() => {
                  releases += 1;
                }),
              }),
          });

          expect(handoffs).toBe(1);
          expect(releases).toBe(0);
          expect(bridge.sent().find((message) => message.type === "start-kernel")?.payload).toEqual(
            {
              workingDirectory: "/project",
              kernel: null,
              kernelPorts: ports,
            },
          );

          yield* channel.shutdown({ expectedGeneration: INITIAL_COMPUTE_SESSION_GENERATION });
          expect(releases).toBe(1);
        }),
      ),
  );

  it.effect("cleans process ownership when opening is interrupted during process startup", () =>
    Effect.gen(function* () {
      const bridge = yield* makeFakeBridge();
      const startEntered = yield* Deferred.make<void>();
      const allowStart = yield* Deferred.make<void>();
      let releases = 0;
      const slowBridge: FakeBridge = {
        ...bridge,
        port: {
          start: () =>
            Deferred.succeed(startEntered, undefined).pipe(
              Effect.andThen(Deferred.await(allowStart)),
              Effect.andThen(bridge.port.start()),
            ),
        },
      };
      const opening = yield* Effect.scoped(
        openChannel(slowBridge, {
          prepareKernelEndpoints: () =>
            Effect.succeed({
              ports: {
                ip: "127.0.0.1" as const,
                shell: 41_101,
                iopub: 41_102,
                stdin: 41_103,
                heartbeat: 41_104,
                control: 41_105,
              },
              handoff: Effect.void,
              release: Effect.sync(() => {
                releases += 1;
              }),
            }),
        }),
      ).pipe(Effect.forkChild);

      yield* Deferred.await(startEntered);
      const interrupting = yield* Fiber.interrupt(opening).pipe(Effect.forkChild);
      yield* Deferred.succeed(allowStart, undefined);
      yield* Fiber.join(interrupting);

      expect(bridge.cancels()).toBe(1);
      expect(releases).toBe(1);
    }),
  );

  it.effect("retains endpoint protection when process-tree cleanup is unconfirmed", () =>
    Effect.gen(function* () {
      const bridge = yield* makeFakeBridge();
      bridge.failCancellation();
      let releases = 0;
      const scopeExit = yield* Effect.exit(
        Effect.scoped(
          Effect.gen(function* () {
            const channel = yield* openChannel(bridge, {
              prepareKernelEndpoints: () =>
                Effect.succeed({
                  ports: {
                    ip: "127.0.0.1" as const,
                    shell: 42_001,
                    iopub: 42_002,
                    stdin: 42_003,
                    heartbeat: 42_004,
                    control: 42_005,
                  },
                  handoff: Effect.void,
                  release: Effect.sync(() => {
                    releases += 1;
                  }),
                }),
            });
            const shutdownExit = yield* Effect.exit(
              channel.shutdown({ expectedGeneration: INITIAL_COMPUTE_SESSION_GENERATION }),
            );
            expect(shutdownExit._tag).toBe("Failure");
          }),
        ),
      );
      expect(scopeExit._tag).toBe("Failure");
      expect(bridge.cancels()).toBeGreaterThan(0);
      expect(releases).toBe(0);
    }),
  );

  it.effect("gives up on a bridge that never says hello", () =>
    Effect.gen(function* () {
      const bridge = yield* makeFakeBridge();
      // Silence, which is what a wedged interpreter looks like from here: the
      // process is up, the pipe is open, and nothing is ever going to arrive.
      // Only a deadline distinguishes that from a slow start.
      bridge.respond(() => []);
      const opening = yield* Effect.scoped(openChannel(bridge)).pipe(Effect.flip, Effect.forkChild);
      yield* TestClock.adjust("2 seconds");
      const failure = yield* Fiber.join(opening);
      expect(failure.operation).toBe("handshake");
      expect(failure.message).toContain("Timed out waiting for hello-ack.");
      // A bridge that will not talk still has to be taken down, or every failed
      // start would leak an interpreter.
      expect(bridge.cancels()).toBeGreaterThan(0);
    }),
  );

  it.effect("says why a kernel that died while starting could not start", () =>
    Effect.gen(function* () {
      const bridge = yield* makeFakeBridge();
      const healthy = healthyResponder(
        (command) => (command.payload as { ownerToken: string }).ownerToken,
      );
      bridge.respond((command) => (command.type === "start-kernel" ? [] : healthy(command)));
      const opening = yield* Effect.scoped(openChannel(bridge)).pipe(Effect.flip, Effect.forkChild);
      yield* bridge.startKernelReceived;
      // The kernel inherits the bridge's stderr, so its import error lands there; the bridge
      // then reports the dead kernel and exits.
      yield* bridge.writeStderr("ImportError: DLL load failed while importing _zmq\n");
      // The stderr pump is a separate fibre; let it land before the failure.
      yield* Effect.yieldNow;
      yield* bridge.say({
        type: "fatal",
        payload: { reason: "Protocol error: Kernel died before replying to kernel_info" },
      });
      const failure = yield* Fiber.join(opening);
      expect(failure.message).toContain("Kernel died before replying");
      expect(failure.message).toContain("DLL load failed while importing _zmq");
    }),
  );

  const portTaken = (port: number) =>
    `zmq.error.ZMQError: Address already in use (addr='tcp://127.0.0.1:${port}')\n`;

  /** Opens a session whose first `takenAttempts` kernels find a port taken, and die or hang. */
  const startWithTakenPorts = Effect.fn("startWithTakenPorts")(function* (
    takenAttempts: number,
    options: {
      readonly hangs?: boolean;
      readonly platform?: string;
      readonly startupTimeoutMs?: number;
      readonly prepare?: (bridge: FakeBridge) => Effect.Effect<void>;
      readonly report?: (port: number) => string;
      readonly onReserve?: (lease: number) => Effect.Effect<void>;
      readonly onHandoff?: (bridge: FakeBridge) => Effect.Effect<void>;
    } = {},
  ) {
    const healthy = healthyResponder(
      (command) => (command.payload as { ownerToken: string }).ownerToken,
    );
    const bridges: FakeBridge[] = [];
    const events: string[] = [];
    let leases = 0;
    const exit = yield* Effect.exit(
      Effect.scoped(
        openChannel(
          {
            port: {
              start: () =>
                Effect.gen(function* () {
                  const bridge = yield* makeFakeBridge();
                  bridges.push(bridge);
                  if (options.prepare) yield* options.prepare(bridge);
                  const loses = bridges.length <= takenAttempts;
                  bridge.respond((command) =>
                    loses && command.type === "start-kernel"
                      ? []
                      : healthy(command).map((reply) =>
                          reply.type === "hello-ack" && options.platform !== undefined
                            ? {
                                ...reply,
                                payload: {
                                  ...(reply.payload as object),
                                  platform: options.platform,
                                },
                              }
                            : reply,
                        ),
                  );
                  if (loses) {
                    const port = 43_000 + bridges.length * 10 + 2;
                    yield* Effect.gen(function* () {
                      yield* bridge.startKernelReceived;
                      yield* bridge.writeStderr((options.report ?? portTaken)(port));
                      if (options.hangs) return;
                      // The stderr pump is a separate fibre; let it land before the failure.
                      yield* Effect.yieldNow;
                      yield* bridge.say({
                        type: "fatal",
                        payload: { reason: "Kernel died before replying to kernel_info" },
                      });
                      yield* bridge.exitWith(0);
                    }).pipe(Effect.forkScoped);
                  }
                  return yield* bridge.port.start();
                }),
            },
          },
          {
            startupTimeoutMs: options.startupTimeoutMs ?? 2_000,
            prepareKernelEndpoints: () =>
              Effect.gen(function* () {
                const lease = ++leases;
                const first = 43_000 + lease * 10;
                events.push(`reserve ${lease}`);
                if (options.onReserve) yield* options.onReserve(lease);
                return {
                  ports: {
                    ip: "127.0.0.1" as const,
                    shell: first,
                    iopub: first + 1,
                    stdin: first + 2,
                    heartbeat: first + 3,
                    control: first + 4,
                  },
                  handoff: Effect.suspend(
                    () => options.onHandoff?.(bridges.at(-1)!) ?? Effect.void,
                  ),
                  release: Effect.sync(() => {
                    events.push(`release ${lease}`);
                  }),
                };
              }),
          },
        ),
      ),
    );
    return { bridges, events, exit };
  });

  it.effect("starts again with new ports when another process took one", () =>
    Effect.gen(function* () {
      const { bridges, events, exit } = yield* startWithTakenPorts(1);
      expect(Exit.isSuccess(exit)).toBe(true);
      expect(events).toEqual(["reserve 1", "release 1", "reserve 2", "release 2"]);
      expect(bridges[0]!.cancels()).toBe(1);
      const start = bridges[1]!.sent().find((message) => message.type === "start-kernel");
      expect(start?.payload).toMatchObject({ kernelPorts: { shell: 43_020 } });
    }),
  );

  it.effect("starts again at once when the kernel hangs instead of dying of a taken port", () =>
    Effect.gen(function* () {
      // The test clock never moves: waiting for the startup deadline would hang here.
      const { bridges, exit } = yield* startWithTakenPorts(1, { hangs: true });
      expect(Exit.isSuccess(exit)).toBe(true);
      expect(bridges).toHaveLength(2);
      expect(bridges[0]!.cancels()).toBe(1);
    }),
  );

  it.effect("reports the taken port when every attempt loses one", () =>
    Effect.gen(function* () {
      const { bridges, exit } = yield* startWithTakenPorts(Number.POSITIVE_INFINITY);
      expect(bridges).toHaveLength(3);
      expect(Exit.isFailure(exit) && Cause.pretty(exit.cause)).toContain("Address already in use");
    }),
  );

  it.effect("does not start another kernel when the bridge could not be stopped", () =>
    Effect.gen(function* () {
      const { bridges, events, exit } = yield* startWithTakenPorts(1, {
        prepare: (bridge) => Effect.sync(() => bridge.failCancellation()),
      });
      expect(Exit.isFailure(exit)).toBe(true);
      expect(bridges).toHaveLength(1);
      expect(events).toEqual(["reserve 1"]);
    }),
  );

  it.effect("does not start another kernel when the bridge was killed before it could report", () =>
    Effect.gen(function* () {
      const { bridges, events, exit } = yield* startWithTakenPorts(1, {
        hangs: true,
        prepare: (bridge) => Effect.sync(() => bridge.exitOnCancel(1)),
      });
      expect(Exit.isFailure(exit)).toBe(true);
      expect(bridges).toHaveLength(1);
      expect(events).toEqual(["reserve 1", "release 1"]);
    }),
  );

  it.effect("lets a Windows bridge end by itself, so it can report on its kernel", () =>
    Effect.gen(function* () {
      const { bridges, exit } = yield* startWithTakenPorts(1, {
        platform: "win32",
        // What a bridge that was force-stopped first would exit with.
        prepare: (bridge) => Effect.sync(() => bridge.exitOnCancel(1)),
      });
      expect(Exit.isSuccess(exit)).toBe(true);
      expect(bridges).toHaveLength(2);
    }),
  );

  it.effect("does not start another kernel when a Windows bridge had to be killed", () =>
    Effect.gen(function* () {
      const opened = yield* Deferred.make<FakeBridge>();
      const starting = yield* startWithTakenPorts(1, {
        hangs: true,
        platform: "win32",
        startupTimeoutMs: 30_000,
        prepare: (bridge) => {
          bridge.exitOnCancel(1);
          return Deferred.succeed(opened, bridge).pipe(Effect.asVoid);
        },
      }).pipe(Effect.forkChild);
      const hung = yield* Deferred.await(opened);
      yield* hung.startKernelReceived;
      yield* TestClock.adjust("2 seconds");
      expect(hung.cancels()).toBe(0);
      yield* TestClock.adjust("1 second");
      const { bridges, exit } = yield* Fiber.join(starting);
      expect(Exit.isFailure(exit)).toBe(true);
      expect(bridges).toHaveLength(1);
    }),
  );

  it.effect("starts again when the kernel does not name the port it lost", () =>
    Effect.gen(function* () {
      const { bridges, exit } = yield* startWithTakenPorts(1, {
        report: () => "bind: Address already in use\n",
      });
      expect(Exit.isSuccess(exit)).toBe(true);
      expect(bridges).toHaveLength(2);
    }),
  );

  it.effect.each([
    portTaken(443),
    portTaken(8888),
    "listen tcp :8888: bind: address already in use\n",
  ])("does not start again over another program's port: %s", (report) =>
    Effect.gen(function* () {
      const { bridges, exit } = yield* startWithTakenPorts(1, { report: () => report });
      expect(Exit.isFailure(exit)).toBe(true);
      expect(bridges).toHaveLength(1);
    }),
  );

  it.effect("does not blame the kernel for what the bridge said before it had its ports", () =>
    Effect.gen(function* () {
      const { bridges, exit } = yield* startWithTakenPorts(1, {
        // The stderr pump is a separate fibre; let it land before the ports change hands.
        onHandoff: (bridge) =>
          bridge
            .writeStderr("bind: Address already in use\n")
            .pipe(Effect.andThen(Effect.yieldNow)),
        report: () => "ImportError: DLL load failed while importing _zmq\n",
      });
      expect(Exit.isFailure(exit)).toBe(true);
      expect(bridges).toHaveLength(1);
    }),
  );

  it.effect("does not start again once the startup deadline has passed", () =>
    Effect.gen(function* () {
      const opened = yield* Deferred.make<FakeBridge>();
      const starting = yield* startWithTakenPorts(1, {
        prepare: (bridge) => {
          bridge.stallCancellation();
          return Deferred.succeed(opened, bridge).pipe(Effect.asVoid);
        },
      }).pipe(Effect.forkChild);
      const stalled = yield* Deferred.await(opened);
      yield* stalled.cancellationStarted;
      yield* TestClock.adjust("2 seconds");
      yield* stalled.allowCancellation;
      const { bridges, exit } = yield* Fiber.join(starting);
      expect(bridges).toHaveLength(1);
      expect(Exit.isFailure(exit) && Cause.pretty(exit.cause)).toContain("Address already in use");
    }),
  );

  it.effect("does not start a bridge when reserving new ports used up the time", () =>
    Effect.gen(function* () {
      const { bridges, events, exit } = yield* startWithTakenPorts(1, {
        onReserve: (lease) => (lease === 1 ? Effect.void : TestClock.adjust("2 seconds")),
      });
      expect(bridges).toHaveLength(1);
      expect(events).toEqual(["reserve 1", "release 1", "reserve 2", "release 2"]);
      expect(Exit.isFailure(exit) && Cause.pretty(exit.cause)).toContain("Address already in use");
    }),
  );

  it.effect("refuses a bridge that cannot echo the owner token", () =>
    Effect.gen(function* () {
      const bridge = yield* makeFakeBridge();
      bridge.respond(healthyResponder(() => "not-the-token"));
      const failure = yield* Effect.flip(Effect.scoped(openChannel(bridge)));
      expect(failure.operation).toBe("handshake");
      expect(failure.message).toContain("Owner token");
    }),
  );

  it.effect("refuses a kernel speaking another language", () =>
    Effect.gen(function* () {
      const bridge = yield* makeFakeBridge();
      const healthy = healthyResponder(
        (command) => (command.payload as { ownerToken: string }).ownerToken,
      );
      bridge.respond((command) =>
        command.type === "start-kernel"
          ? [
              {
                type: "kernel-ready",
                payload: {
                  kernelPid: KERNEL_PID,
                  languageId: "r",
                  languageVersion: "4.3.0",
                  protocolVersion: COMPUTE_PROTOCOL_VERSION,
                  capabilities: [...capabilities],
                },
              },
            ]
          : healthy(command),
      );
      const failure = yield* Effect.flip(Effect.scoped(openChannel(bridge)));
      expect(failure.message).toContain("received 'r'");
    }),
  );

  it.effect("refuses a kernel missing a required capability", () =>
    Effect.gen(function* () {
      const bridge = yield* makeFakeBridge();
      const healthy = healthyResponder(
        (command) => (command.payload as { ownerToken: string }).ownerToken,
      );
      bridge.respond((command) =>
        command.type === "start-kernel"
          ? [
              {
                type: "kernel-ready",
                payload: {
                  kernelPid: KERNEL_PID,
                  languageId: "python",
                  languageVersion: "3.12.0",
                  protocolVersion: COMPUTE_PROTOCOL_VERSION,
                  capabilities: ["execute"],
                },
              },
            ]
          : healthy(command),
      );
      const failure = yield* Effect.flip(Effect.scoped(openChannel(bridge)));
      expect(failure.message).toContain("capabilities are incomplete");
    }),
  );
});

describe("jupyter bridge output mapping", () => {
  it.effect("maps a stream message to ordered output", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { bridge, channel, reader } = yield* harness();
        yield* reader.next;
        yield* channel.execute({
          requestId: request("run-1"),
          expectedGeneration: INITIAL_COMPUTE_SESSION_GENERATION,
          code: "print('hi')",
        });
        yield* bridge.say({
          type: "stream",
          payload: { stream: "stdout", text: "hi\n" },
          requestId: "run-1",
        });
        yield* bridge.say({
          type: "execution-complete",
          payload: { outcome: "succeeded", executionCount: 3 },
          requestId: "run-1",
        });

        const seen = yield* reader.until("completed");
        expect(seen.map((event) => event._tag)).toEqual(["accepted", "output", "completed"]);
        const output = seen[1];
        if (output?._tag !== "output" || output.output._tag !== "stream") {
          throw new Error("Expected a stream output.");
        }
        expect(output.output.text).toBe("hi\n");
        expect(output.output.stream).toBe("stdout");
        expect(seen[2]).toMatchObject({ _tag: "completed", executionCount: 3 });
      }),
    ),
  );

  it.effect("hands the kernel's record of written files to the completed event", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { bridge, channel, reader } = yield* harness();
        yield* reader.next;
        yield* channel.execute({
          requestId: request("run-1"),
          expectedGeneration: INITIAL_COMPUTE_SESSION_GENERATION,
          code: "savefig('out/a.png')",
        });
        const writes = { paths: ["/project/out/a.png"] };
        yield* bridge.say({
          type: "execution-complete",
          payload: { outcome: "succeeded", writes },
          requestId: "run-1",
        });
        const completed = (yield* reader.until("completed")).at(-1);
        expect(completed).toMatchObject({ _tag: "completed", writes });
      }),
    ),
  );

  it.effect("hashes and measures a PNG, and carries its bytes once", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { bridge, reader } = yield* harness();
        yield* reader.next;
        const bytes = pngBytes(120, 90);
        yield* bridge.say({
          type: "display",
          payload: { mediaType: "image/png", data: Buffer.from(bytes).toString("base64") },
          requestId: null,
        });
        const event = yield* reader.next;
        if (event._tag !== "output" || event.output._tag !== "image") {
          throw new Error("Expected an image output.");
        }
        expect(event.output.width).toBe(120);
        expect(event.output.height).toBe(90);
        expect(event.output.byteLength).toBe(bytes.byteLength);
        expect(event.output.contentHash.startsWith("sha256:")).toBe(true);
        expect(event.image?.bytes.byteLength).toBe(bytes.byteLength);
      }),
    ),
  );

  it.effect("hashes and carries a static SVG without inventing raster dimensions", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { bridge, reader } = yield* harness();
        yield* reader.next;
        const source = '<svg xmlns="http://www.w3.org/2000/svg" width="12"><circle r="2"/></svg>';
        const bytes = new TextEncoder().encode(source);
        yield* bridge.say({
          type: "display",
          payload: { mediaType: "image/svg+xml", data: source },
          requestId: null,
        });
        const event = yield* reader.next;
        if (event._tag !== "output" || event.output._tag !== "image") {
          throw new Error("Expected an image output.");
        }
        expect(event.output).toMatchObject({
          mediaType: "image/svg+xml",
          byteLength: bytes.byteLength,
          width: null,
          height: null,
        });
        expect(event.output.contentHash.startsWith("sha256:")).toBe(true);
        expect(event.image?.bytes).toEqual(bytes);
      }),
    ),
  );

  it.effect("reads an image with no base64 padding, however its length falls", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { bridge, reader } = yield* harness();
        yield* reader.next;
        for (const extra of [0, 1, 2]) {
          const bytes = new Uint8Array([...pngBytes(12, 9), ...new Array<number>(extra).fill(0)]);
          yield* bridge.say({
            type: "display",
            payload: {
              kind: "display-data",
              bundle: {
                representations: [
                  {
                    mediaType: "image/png",
                    encoding: "base64",
                    data: Buffer.from(bytes).toString("base64").replace(/=+$/u, ""),
                  },
                ],
                metadataJson: null,
              },
              displayId: null,
            },
            requestId: "run-1",
          });
          const event = yield* reader.next;
          if (event._tag !== "output") throw new Error("Expected output.");
          expect(event.resources[0]?.bytes).toEqual(bytes);
        }
      }),
    ),
  );

  it.effect("materializes a complete rich bundle with resource bytes and display identity", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { bridge, reader } = yield* harness();
        yield* reader.next;
        const bytes = pngBytes(12, 9);
        yield* bridge.say({
          type: "display",
          payload: {
            kind: "display-data",
            bundle: {
              representations: [
                { mediaType: "text/plain", encoding: "text", data: "fallback" },
                {
                  mediaType: "application/vnd.plotly.v1+json",
                  encoding: "json",
                  data: '{"data":[]}',
                },
                {
                  mediaType: "image/png",
                  encoding: "base64",
                  // IRkernel wraps base64 into MIME-style lines.
                  data: Buffer.from(bytes)
                    .toString("base64")
                    .replace(/.{1,76}/gu, "$&\n"),
                },
              ],
              metadataJson: '{"image/png":{"width":12}}',
            },
            displayId: "display-1",
          },
          requestId: "run-1",
        });
        const event = yield* reader.next;
        if (event._tag !== "output" || event.output._tag !== "display-data") {
          throw new Error("Expected rich display data.");
        }
        expect(event.output.displayId).toBe("display-1");
        expect(event.output.bundle.representations.map(({ mediaType }) => mediaType)).toEqual([
          "text/plain",
          "application/vnd.plotly.v1+json",
          "image/png",
        ]);
        expect(event.resources).toHaveLength(1);
        expect(event.resources[0]?.bytes).toEqual(bytes);
        expect(event.image).toBeNull();
      }),
    ),
  );

  it.effect("keeps valid alternatives when malformed rich data is isolated", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { bridge, reader } = yield* harness();
        yield* reader.next;
        yield* bridge.say({
          type: "display",
          payload: {
            kind: "display-data",
            bundle: {
              representations: [
                { mediaType: "text/plain", encoding: "text", data: "fallback" },
                { mediaType: "application/json", encoding: "json", data: "not-json" },
                { mediaType: "text/plain", encoding: "text", data: "duplicate" },
              ],
              metadataJson: "[]",
            },
            displayId: null,
          },
          requestId: "run-1",
        });
        const event = yield* reader.next;
        if (event._tag !== "output" || event.output._tag !== "display-data") {
          throw new Error("Expected the valid rich display alternative.");
        }
        expect(event.output.bundle).toEqual({
          representations: [{ mediaType: "text/plain", data: { _tag: "text", text: "fallback" } }],
          metadataJson: null,
        });
        const warning = yield* reader.next;
        expect(warning).toMatchObject({
          _tag: "output",
          output: { _tag: "system", event: "output-truncated" },
        });
      }),
    ),
  );

  it.effect("maps updates and delayed clears into ordered durable facts", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { bridge, reader } = yield* harness();
        yield* reader.next;
        yield* bridge.say({
          type: "display",
          payload: {
            kind: "display-update",
            bundle: {
              representations: [{ mediaType: "text/plain", encoding: "text", data: "new" }],
              metadataJson: null,
            },
            displayId: "display-1",
          },
          requestId: "run-1",
        });
        yield* bridge.say({
          type: "display",
          payload: { kind: "clear-output", wait: true },
          requestId: "run-1",
        });
        expect((yield* reader.next)._tag).toBe("output");
        const clear = yield* reader.next;
        expect(clear).toMatchObject({
          _tag: "output",
          output: { _tag: "clear-output", wait: true },
          resources: [],
        });
      }),
    ),
  );

  it.effect("drops a payload labelled as SVG when it has no SVG root", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { bridge, reader } = yield* harness();
        yield* reader.next;
        yield* bridge.say({
          type: "display",
          payload: { mediaType: "image/svg+xml", data: "plain text" },
          requestId: null,
        });
        const dropped = yield* reader.next;
        if (dropped._tag !== "output" || dropped.output._tag !== "system") {
          throw new Error("Expected a system output.");
        }
        expect(dropped.output).toMatchObject({
          event: "output-truncated",
          detail: "An image output was dropped: its data was not an SVG.",
        });
        expect(dropped.image).toBeNull();
      }),
    ),
  );

  it.effect("drops an image it cannot trust and keeps the session running", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { bridge, reader } = yield* harness();
        yield* reader.next;
        // The first is what a `_repr_png_` returning prose looks like on the
        // wire; the second is what a JPEG mislabelled `image/png` looks like.
        // Both are frames the protocol accepts carrying contents we will not
        // render, and neither is worth a user's whole namespace.
        for (const data of ["not base64!!", Buffer.from("plainly not a png").toString("base64")]) {
          yield* bridge.say({
            type: "display",
            payload: { mediaType: "image/png", data },
            requestId: null,
          });
          const dropped = yield* reader.next;
          if (dropped._tag !== "output" || dropped.output._tag !== "system") {
            throw new Error("Expected a system output.");
          }
          expect(dropped.output.event).toBe("output-truncated");
          expect(dropped.output.detail).toContain("An image output was dropped");
          expect(dropped.image).toBeNull();
        }
        // Same session, same channel, and still able to carry the next figure.
        const bytes = pngBytes(4, 4);
        yield* bridge.say({
          type: "display",
          payload: { mediaType: "image/png", data: Buffer.from(bytes).toString("base64") },
          requestId: null,
        });
        const event = yield* reader.next;
        if (event._tag !== "output" || event.output._tag !== "image") {
          throw new Error("Expected an image output.");
        }
        expect(event.image?.bytes.byteLength).toBe(bytes.byteLength);
      }),
    ),
  );

  it.effect("carries a runtime error at the point in the stream where it happened", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { bridge, reader } = yield* harness();
        yield* reader.next;
        yield* bridge.say({
          type: "error",
          payload: { name: "ZeroDivisionError", value: "division by zero", traceback: ["line"] },
          requestId: "run-1",
        });
        const event = yield* reader.next;
        if (event._tag !== "runtime-error") throw new Error("Expected a runtime error.");
        expect(event.report.name).toBe("ZeroDivisionError");
        // The sequence is the bridge's, not the transport's: it is what puts the
        // diagnostic a language adapter derives from this back in order. The
        // bridge has already spoken hello-ack and kernel-ready.
        expect(event.sequence).toBe(2);
        expect(Number.isNaN(Date.parse(event.observedAt))).toBe(false);
      }),
    ),
  );
});

describe("jupyter bridge commands", () => {
  it.effect("runs after a variables read instead of refusing the run", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { bridge, channel, reader } = yield* harness();
        yield* reader.next;
        const read = yield* channel
          .inspectVariables({
            requestId: request("variables-2"),
            expectedGeneration: INITIAL_COMPUTE_SESSION_GENERATION,
          })
          .pipe(Effect.forkChild);
        yield* Effect.yieldNow;
        yield* channel.execute({
          requestId: request("run-after-read"),
          expectedGeneration: INITIAL_COMPUTE_SESSION_GENERATION,
          code: "1 + 1",
        });
        yield* Fiber.join(read);
        expect(bridge.sent().map((command) => command.type)).toEqual(
          expect.arrayContaining(["inspect-variables", "execute"]),
        );
      }),
    ),
  );

  it.effect("keeps an optional inspection failure out of the event stream", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const bridge = yield* makeFakeBridge();
        const healthy = healthyResponder(
          (command) => (command.payload as { ownerToken: string }).ownerToken,
        );
        bridge.respond((command) =>
          command.type === "inspect-variables"
            ? [
                {
                  type: "variables",
                  payload: {
                    variables: [],
                    truncated: false,
                    error: "The namespace could not be inspected.",
                  },
                  requestId: command.requestId,
                },
              ]
            : healthy(command),
        );
        const channel = yield* openChannel(bridge);
        const reader = yield* makeReader(channel);
        yield* reader.next;
        const failure = yield* Effect.flip(
          channel.inspectVariables({
            requestId: request("variables-1"),
            expectedGeneration: INITIAL_COMPUTE_SESSION_GENERATION,
          }),
        );
        expect(failure.operation).toBe("variables");
        expect(failure.message).toContain("could not be inspected");

        yield* channel.execute({
          requestId: request("run-after-inspection"),
          expectedGeneration: INITIAL_COMPUTE_SESSION_GENERATION,
          code: "pass",
        });
        expect(bridge.sent().at(-1)?.type).toBe("execute");
      }),
    ),
  );

  it.effect("refuses concurrent executions before they reach the bridge", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { bridge, channel, reader } = yield* harness();
        yield* reader.next;
        yield* channel.execute({
          requestId: request("run-1"),
          expectedGeneration: INITIAL_COMPUTE_SESSION_GENERATION,
          code: "pass",
        });
        const failure = yield* Effect.flip(
          channel.execute({
            requestId: request("run-2"),
            expectedGeneration: INITIAL_COMPUTE_SESSION_GENERATION,
            code: "pass",
          }),
        );
        expect(failure.message).toContain("already active");
        expect(bridge.sent().filter((message) => message.type === "execute")).toHaveLength(1);
      }),
    ),
  );

  it.effect("refuses a command from a generation the session has left", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { bridge, channel, reader } = yield* harness();
        yield* reader.next;
        const stale = nextComputeSessionGeneration(INITIAL_COMPUTE_SESSION_GENERATION);
        const failure = yield* Effect.flip(
          channel.execute({ requestId: request("run-1"), expectedGeneration: stale, code: "pass" }),
        );
        expect(failure.operation).toBe("execute");
        expect(failure.message).toContain("expected generation");
        expect(bridge.sent()).toHaveLength(2);
      }),
    ),
  );

  it.effect("reports every interrupt outcome as an answer", () =>
    Effect.forEach(["interrupted", "terminal", "rejected", "timeout"] as const, (result) =>
      Effect.scoped(
        Effect.gen(function* () {
          const bridge = yield* makeFakeBridge();
          const healthy = healthyResponder(
            (command) => (command.payload as { ownerToken: string }).ownerToken,
          );
          bridge.respond((command) =>
            command.type === "interrupt"
              ? [
                  {
                    type: "interrupt-result",
                    payload: { result },
                    requestId: command.requestId,
                  },
                ]
              : healthy(command),
          );
          const channel = yield* openChannel(bridge);
          const outcome = yield* channel.interrupt({
            requestId: request("run-1"),
            expectedGeneration: INITIAL_COMPUTE_SESSION_GENERATION,
          });
          expect(outcome).toBe(result);
        }),
      ),
    ),
  );

  it.effect("advances the generation from the envelope on restart", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { channel, reader } = yield* harness();
        yield* reader.next;
        const next = nextComputeSessionGeneration(INITIAL_COMPUTE_SESSION_GENERATION);
        yield* channel.restart({
          expectedGeneration: INITIAL_COMPUTE_SESSION_GENERATION,
          nextGeneration: next,
        });
        const event = yield* reader.next;
        if (event._tag !== "restarted") throw new Error("Expected a restart.");
        expect(event.generation).toBe(next);
        expect(event.runtime.runtimeProcessId).toBe(KERNEL_PID + 1);

        // The session is now at the new generation, so the old one is refused
        // and the new one is accepted.
        const failure = yield* Effect.flip(
          channel.execute({
            requestId: request("run-1"),
            expectedGeneration: INITIAL_COMPUTE_SESSION_GENERATION,
            code: "pass",
          }),
        );
        expect(failure.message).toContain("generation");
        yield* channel.execute({
          requestId: request("run-2"),
          expectedGeneration: next,
          code: "pass",
        });
      }),
    ),
  );

  it.effect("refuses execution while a restart is in flight", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const bridge = yield* makeFakeBridge();
        const healthy = healthyResponder(
          (command) => (command.payload as { ownerToken: string }).ownerToken,
        );
        bridge.respond((command) => (command.type === "restart" ? [] : healthy(command)));
        const channel = yield* openChannel(bridge);
        const reader = yield* makeReader(channel);
        yield* reader.next;
        const next = nextComputeSessionGeneration(INITIAL_COMPUTE_SESSION_GENERATION);
        const restarting = yield* channel
          .restart({
            expectedGeneration: INITIAL_COMPUTE_SESSION_GENERATION,
            nextGeneration: next,
          })
          .pipe(Effect.forkChild);
        yield* bridge.restartReceived;

        const failure = yield* Effect.flip(
          channel.execute({
            requestId: request("run-1"),
            expectedGeneration: INITIAL_COMPUTE_SESSION_GENERATION,
            code: "pass",
          }),
        );
        expect(failure.message).toContain("changing generation");
        expect(bridge.sent().filter((message) => message.type === "execute")).toHaveLength(0);

        yield* bridge.say({
          type: "restarted",
          payload: { kernelPid: KERNEL_PID + 1 },
          generation: next,
        });
        yield* Fiber.join(restarting);
      }),
    ),
  );

  it.effect("treats an unsolicited restart acknowledgement as protocol loss", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { bridge, reader } = yield* harness();
        yield* reader.next;
        yield* bridge.say({
          type: "restarted",
          payload: { kernelPid: KERNEL_PID + 1 },
          generation: nextComputeSessionGeneration(INITIAL_COMPUTE_SESSION_GENERATION),
        });
        const event = yield* reader.next;
        expect(event._tag).toBe("lost");
        if (event._tag === "lost") expect(event.reason).toContain("unsolicited restarted");
      }),
    ),
  );

  it.effect("sends exactly one shutdown despite a stalled restart and repeated Stop", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const bridge = yield* makeFakeBridge();
        const healthy = healthyResponder(
          (command) => (command.payload as { ownerToken: string }).ownerToken,
        );
        bridge.respond((command) => (command.type === "restart" ? [] : healthy(command)));
        const channel = yield* openChannel(bridge);
        const restarting = yield* channel
          .restart({
            expectedGeneration: INITIAL_COMPUTE_SESSION_GENERATION,
            nextGeneration: nextComputeSessionGeneration(INITIAL_COMPUTE_SESSION_GENERATION),
          })
          .pipe(Effect.exit, Effect.forkChild);
        yield* bridge.restartReceived;
        yield* Effect.all(
          [
            channel.shutdown({ expectedGeneration: INITIAL_COMPUTE_SESSION_GENERATION }),
            channel.shutdown({ expectedGeneration: INITIAL_COMPUTE_SESSION_GENERATION }),
          ],
          { concurrency: "unbounded" },
        );
        expect(bridge.sent().filter((command) => command.type === "shutdown")).toHaveLength(1);
        yield* Effect.flip(
          channel.execute({
            requestId: request("late-execute"),
            expectedGeneration: INITIAL_COMPUTE_SESSION_GENERATION,
            code: "pass",
          }),
        );
        expect(bridge.sent().filter((command) => command.type === "execute")).toHaveLength(0);
        yield* Fiber.interrupt(restarting);
      }),
    ),
  );
});

describe("jupyter bridge loss", () => {
  it.effect("reports a fatal message as the reason the session was lost", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { bridge, reader } = yield* harness();
        yield* reader.next;
        yield* bridge.say({ type: "fatal", payload: { reason: "The kernel process exited." } });
        const event = yield* reader.next;
        if (event._tag !== "lost") throw new Error("Expected loss.");
        expect(event.reason).toContain("The kernel process exited.");
      }),
    ),
  );

  it.effect("keeps the bridge's own diagnostics in the reason", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { bridge, reader } = yield* harness();
        yield* reader.next;
        yield* bridge.writeStderr("Traceback: ipykernel is not installed\n");
        // The stderr pump is a separate fibre; let it land before the loss.
        yield* Effect.yieldNow;
        yield* bridge.endStdout;
        const event = yield* reader.next;
        if (event._tag !== "lost") throw new Error("Expected loss.");
        expect(event.reason).toContain("closed unexpectedly");
        expect(event.reason).toContain("ipykernel is not installed");
      }),
    ),
  );

  it.effect("finishes loss cleanup when its owning scope closes concurrently", () =>
    Effect.gen(function* () {
      const bridge = yield* makeFakeBridge();
      bridge.stallCancellation();
      let releases = 0;
      const ownerScope = yield* Scope.make("sequential");
      const channel = yield* openChannel(bridge, {
        prepareKernelEndpoints: () =>
          Effect.succeed({
            ports: {
              ip: "127.0.0.1" as const,
              shell: 43_001,
              iopub: 43_002,
              stdin: 43_003,
              heartbeat: 43_004,
              control: 43_005,
            },
            handoff: Effect.void,
            release: Effect.sync(() => {
              releases += 1;
            }),
          }),
      }).pipe(Scope.provide(ownerScope));
      const reader = yield* makeReader(channel);
      yield* reader.next;

      yield* bridge.exitWith(9);
      const event = yield* reader.next;
      expect(event._tag).toBe("lost");
      yield* bridge.cancellationStarted;

      const closing = yield* Scope.close(ownerScope, Exit.void).pipe(Effect.exit, Effect.forkChild);
      yield* Effect.yieldNow;
      yield* bridge.allowCancellation;
      const closeExit = yield* Fiber.join(closing);

      expect(Exit.isSuccess(closeExit)).toBe(true);
      expect(bridge.cancels()).toBe(1);
      expect(releases).toBe(1);
    }),
  );

  it.effect("fails a command in flight when the session is lost", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const bridge = yield* makeFakeBridge();
        const healthy = healthyResponder(
          (command) => (command.payload as { ownerToken: string }).ownerToken,
        );
        bridge.respond((command) => (command.type === "interrupt" ? [] : healthy(command)));
        const channel = yield* openChannel(bridge);
        const interrupting = yield* Effect.forkChild(
          channel.interrupt({
            requestId: request("run-1"),
            expectedGeneration: INITIAL_COMPUTE_SESSION_GENERATION,
          }),
        );
        yield* Effect.yieldNow;
        yield* bridge.exitWith(1);
        const failure = yield* Effect.flip(Fiber.join(interrupting));
        expect(failure.operation).toBe("receive");
      }),
    ),
  );

  it.effect("says nothing about loss for a shutdown it asked for", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const bridge = yield* makeFakeBridge();
        const healthy = healthyResponder(
          (command) => (command.payload as { ownerToken: string }).ownerToken,
        );
        // A real bridge answers and then goes away, which is exactly the shape
        // that would otherwise be read as a runtime that vanished.
        bridge.respond((command) =>
          command.type === "shutdown"
            ? [{ type: "shutdown-complete", payload: {} }]
            : healthy(command),
        );
        const channel = yield* openChannel(bridge);
        const collected = yield* Effect.forkChild(Stream.runCollect(channel.events));
        yield* channel.shutdown({ expectedGeneration: INITIAL_COMPUTE_SESSION_GENERATION });
        yield* bridge.endStdout;
        yield* bridge.exitWith(0);
        const events = yield* Fiber.join(collected);
        expect([...events].map((event) => event._tag)).toEqual(["ready"]);
        expect(bridge.cancels()).toBeGreaterThan(0);
      }),
    ),
  );

  it.effect("reports loss when a shutdown it asked for does not complete", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const bridge = yield* makeFakeBridge();
        const healthy = healthyResponder(
          (command) => (command.payload as { ownerToken: string }).ownerToken,
        );
        // Answering a goodbye with a fatal is the bridge saying it cannot leave
        // cleanly.  The shutdown must not sit out its timeout waiting for a
        // reply that is never coming, and the session must not be left looking
        // alive to whoever is reading its events.
        bridge.respond((command) =>
          command.type === "shutdown"
            ? [{ type: "fatal", payload: { reason: "The kernel would not stop." } }]
            : healthy(command),
        );
        const channel = yield* openChannel(bridge);
        const reader = yield* makeReader(channel);
        yield* reader.next;
        const failure = yield* Effect.flip(
          channel.shutdown({ expectedGeneration: INITIAL_COMPUTE_SESSION_GENERATION }),
        );
        expect(failure.message).toContain("would not stop");
        const event = yield* reader.next;
        if (event._tag !== "lost") throw new Error("Expected loss.");
        expect(event.reason).toContain("would not stop");
      }),
    ),
  );

  it.effect("asks the bridge to leave when its scope closes", () =>
    Effect.gen(function* () {
      const bridge = yield* makeFakeBridge();
      yield* Effect.scoped(
        Effect.gen(function* () {
          const channel = yield* openChannel(bridge);
          const reader = yield* makeReader(channel);
          yield* reader.next;
        }),
      );
      expect(bridge.sent().map((message) => message.type)).toEqual([
        "hello",
        "start-kernel",
        "shutdown",
      ]);
      expect(bridge.cancels()).toBeGreaterThan(0);
    }),
  );
});

describe("jupyter bridge back-pressure", () => {
  it.effect("drops output rather than lifecycle events, and says so once", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const bridge = yield* makeFakeBridge();
        // A budget small enough that a single chunk of output cannot fit in it,
        // so the decision to drop does not depend on how the reader and the
        // protocol fibre happen to interleave.
        const channel = yield* openChannel(bridge, { maxEventQueueBytes: 1024 });
        yield* channel.execute({
          requestId: request("run-1"),
          expectedGeneration: INITIAL_COMPUTE_SESSION_GENERATION,
          code: "pass",
        });
        const tooBig = "x".repeat(2_000);
        for (const text of [tooBig, tooBig, tooBig]) {
          yield* bridge.say({
            type: "stream",
            payload: { stream: "stdout", text },
            requestId: "run-1",
          });
        }
        yield* bridge.say({
          type: "execution-complete",
          payload: { outcome: "succeeded" },
          requestId: "run-1",
        });

        const reader = yield* makeReader(channel);
        const seen = yield* reader.until("completed");
        const truncations = seen.filter(
          (event) =>
            event._tag === "output" &&
            event.output._tag === "system" &&
            event.output.event === "output-truncated",
        );
        // One marker for the episode, not one per dropped chunk: the point is to
        // tell the user output is missing, not to replace it with noise.
        expect(truncations).toHaveLength(1);
        expect(
          seen.filter((event) => event._tag === "output" && event.output._tag === "stream"),
        ).toHaveLength(0);
        // The lifecycle event still arrives. A consumer that missed it would
        // wait forever for an execution that already finished.
        expect(seen.at(-1)?._tag).toBe("completed");

        // Once the consumer has caught up, output flows again: the marker
        // describes an episode, not a permanent state.
        yield* bridge.say({
          type: "stream",
          payload: { stream: "stdout", text: "back" },
          requestId: "run-1",
        });
        const resumed = yield* reader.next;
        if (resumed._tag !== "output" || resumed.output._tag !== "stream") {
          throw new Error("Expected output to resume.");
        }
        expect(resumed.output.text).toBe("back");
      }),
    ),
  );

  it.effect("keeps every lifecycle event under a budget nothing fits in", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const bridge = yield* makeFakeBridge();
        const channel = yield* openChannel(bridge, { maxEventQueueBytes: 1 });
        yield* channel.execute({
          requestId: request("run-1"),
          expectedGeneration: INITIAL_COMPUTE_SESSION_GENERATION,
          code: "pass",
        });
        yield* bridge.say({
          type: "stream",
          payload: { stream: "stdout", text: "dropped" },
          requestId: "run-1",
        });
        yield* bridge.say({
          type: "execution-complete",
          payload: { outcome: "failed" },
          requestId: "run-1",
        });
        yield* bridge.say({ type: "fatal", payload: { reason: "gone" } });

        const reader = yield* makeReader(channel);
        const seen = yield* reader.until("lost");
        expect(seen.map((event) => event._tag)).toEqual([
          "ready",
          "accepted",
          "output",
          "completed",
          "lost",
        ]);
      }),
    ),
  );
});
