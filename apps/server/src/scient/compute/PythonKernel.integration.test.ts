// oxlint-disable effecttsgo/node-builtin-import -- gated integration test uses an explicitly selected Python.
import * as NodeProcess from "node:process";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { DuplexProcessId, type DuplexProcessError } from "@scientfactory/execution";
import {
  ComputeLanguageId,
  ComputeRequestId,
  ComputeSessionId,
  ComputeTransportKind,
  INITIAL_COMPUTE_SESSION_GENERATION,
  nextComputeSessionGeneration,
  type ComputeChannel,
  type ComputeExecuteSourceContext,
  type ComputeRuntimeProfile,
  type ComputeTransportEvent,
} from "@scientfactory/compute";
import { describe, expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as OwnedLocalEndpoints from "../../localEndpoints/OwnedLocalEndpointRegistry.ts";
import { DuplexProcess, layer as duplexProcessLayer } from "../execution/LocalDuplexProcess.ts";
import { processExists } from "../execution/LocalProcessTestSupport.ts";
import { makeComputeBridgeTransport } from "./ComputeBridgeTransport.ts";
import { buildLaunchPlan } from "./PythonRuntimeAdapter.ts";

// The shared observer layer excludes test services: native processes and their
// original deadlines use the real clock, not an unadvanced TestClock.
const TEST_PYTHON = NodeProcess.env.SCIENT_TEST_PYTHON;
const here = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
const bridgePath = NodePath.join(here, "bridge", "scient_compute_bridge.py");
const Live = Layer.merge(
  duplexProcessLayer.pipe(Layer.provideMerge(NodeServices.layer)),
  OwnedLocalEndpoints.layer,
);

class ProcessObservers extends Context.Service<
  ProcessObservers,
  {
    readonly observe: (pid: number) => Effect.Effect<void, DuplexProcessError>;
    readonly awaitGone: (pid: number) => Effect.Effect<void, DuplexProcessError>;
  }
>()("t3/scient/compute/PythonKernel.integration.test/ProcessObservers") {}

const processObserversLayer = Layer.effect(
  ProcessObservers,
  Effect.gen(function* () {
    const processes = yield* DuplexProcess;
    const observerScope = yield* Effect.scope;
    const exits = new Map<number, Effect.Effect<number, DuplexProcessError>>();
    const observe = Effect.fn("test.PythonKernel.observeProcess")(function* (pid: number) {
      if (!processExists(pid)) return;
      if (!TEST_PYTHON) return yield* Effect.die("SCIENT_TEST_PYTHON is not set.");
      const observer = yield* processes
        .start({
          processId: DuplexProcessId.make(`kernel-observer-${pid}`),
          executable: TEST_PYTHON,
          args: [
            "-I",
            "-S",
            NodePath.join(here, "PythonKernel.process-disappearance.py"),
            String(pid),
          ],
          cwd: here,
          environment: Object.fromEntries(
            [
              "PATH",
              "HOME",
              "USERPROFILE",
              "TMPDIR",
              "TMP",
              "TEMP",
              "SYSTEMROOT",
              "WINDIR",
            ].flatMap((key) =>
              NodeProcess.env[key] === undefined ? [] : [[key, NodeProcess.env[key]!]],
            ),
          ),
          extendEnv: false,
        })
        .pipe(Scope.provide(observerScope));
      const receipt = yield* observer.stdout.pipe(
        Stream.decodeText(),
        Stream.splitLines,
        Stream.runHead,
      );
      if (Option.isSome(receipt) && receipt.value === "gone") {
        expect(processExists(pid)).toBe(false);
        return;
      }
      expect(Option.getOrUndefined(receipt)).toBe("ready");
      exits.set(pid, observer.exitCode);
    });
    const awaitGone = Effect.fn("test.PythonKernel.awaitObservedProcess")(function* (pid: number) {
      if (!processExists(pid)) {
        exits.delete(pid);
        return;
      }
      const exit = exits.get(pid);
      if (!exit)
        return yield* Effect.die(`Process ${pid} has no pre-armed disappearance observer.`);
      expect(yield* exit).toBe(0);
      expect(processExists(pid)).toBe(false);
      exits.delete(pid);
    });
    return ProcessObservers.of({ observe, awaitGone });
  }),
).pipe(Layer.provide(duplexProcessLayer.pipe(Layer.provideMerge(NodeServices.layer))));

const sessionId = ComputeSessionId.make("python-integration-session");
const python = ComputeLanguageId.make("python");
const transportKind = ComputeTransportKind.make("jupyter-bridge");
type ReadyEvent = Extract<ComputeTransportEvent, { readonly _tag: "ready" }>;
interface IntegrationHarness {
  readonly channel: ComputeChannel;
  readonly events: Queue.Dequeue<ComputeTransportEvent>;
  readonly ready: ReadyEvent;
}

function outputText(event: ComputeTransportEvent): string | null {
  if (event._tag !== "output") return null;
  if (event.output._tag === "stream") return event.output.text;
  if (event.output._tag !== "display-data" && event.output._tag !== "execute-result") return null;
  const plain = event.output.bundle.representations.find(
    (representation) => representation.mediaType === "text/plain",
  );
  return plain?.data._tag === "text" ? plain.data.text : null;
}

function richResource(event: ComputeTransportEvent, mediaType: "image/png" | "image/svg+xml") {
  if (
    event._tag !== "output" ||
    (event.output._tag !== "display-data" && event.output._tag !== "execute-result")
  ) {
    return null;
  }
  const representation = event.output.bundle.representations.find(
    (candidate) => candidate.mediaType === mediaType && candidate.data._tag === "resource",
  );
  if (representation?.data._tag !== "resource") return null;
  const contentHash = representation.data.contentHash;
  const resource = event.resources.find((candidate) => candidate.contentHash === contentHash);
  return resource ?? null;
}

function hostEnvironment(): Record<string, string> {
  return Object.fromEntries(
    Object.entries(NodeProcess.env).flatMap(([key, value]) =>
      value === undefined ? [] : [[key, value]],
    ),
  );
}

/**
 * Kernel cleanup is asynchronous, including ipykernel's parent poller after bridge death. Wait for
 * process disappearance; an immediate liveness check tests scheduling rather than cleanup behavior.
 */
const awaitProcessGone = (pid: number, within = "10 seconds" as const) =>
  ProcessObservers.use((observers) => observers.awaitGone(pid)).pipe(
    Effect.timeoutOrElse({
      duration: within,
      orElse: () => Effect.sync(() => expect(processExists(pid)).toBe(false)),
    }),
  );

const takeMatching = (
  queue: Queue.Dequeue<ComputeTransportEvent>,
  predicate: (event: ComputeTransportEvent) => boolean,
): Effect.Effect<ComputeTransportEvent> =>
  Effect.gen(function* () {
    for (;;) {
      const event = yield* Queue.take(queue);
      if (predicate(event)) return event;
    }
  });

const integration = Effect.fn("PythonKernel.integration")(function* (
  kernelArgv?: ReadonlyArray<string>,
) {
  if (!TEST_PYTHON) return yield* Effect.die("SCIENT_TEST_PYTHON is not set.");
  const processes = yield* DuplexProcess;
  const ownedLocalEndpoints = yield* OwnedLocalEndpoints.OwnedLocalEndpointRegistry;
  const transport = makeComputeBridgeTransport(processes, {
    prepareKernelEndpoints: () =>
      ownedLocalEndpoints
        .reserveProtectedLoopbackTcpPorts({
          owner: `compute-test/${sessionId}`,
          purpose: "jupyter-kernel-channels",
          count: 5,
        })
        .pipe(
          Effect.orDie,
          Effect.map((lease) => {
            const [shell, iopub, stdin, heartbeat, control] = lease.ports as [
              number,
              number,
              number,
              number,
              number,
            ];
            return {
              ports: { ip: "127.0.0.1" as const, shell, iopub, stdin, heartbeat, control },
              handoff: lease.handoff.pipe(Effect.orDie),
              release: lease.release,
            };
          }),
        ),
  });
  const profile: ComputeRuntimeProfile = {
    languageId: python,
    source: "configured",
    executable: TEST_PYTHON,
    languageVersion: "unknown",
    architecture: null,
    displayName: "Python (integration)",
  };
  // Through the adapter rather than hand-built: a launch plan that skipped
  // `buildLaunchPlan` would also skip the environment policy, and then this
  // test would be proving the bridge works under conditions production never
  // gives it.
  const launch = buildLaunchPlan(
    { profile, cwd: here, environment: hostEnvironment() },
    bridgePath,
  );
  const channel = yield* transport.open({
    sessionId,
    generation: INITIAL_COMPUTE_SESSION_GENERATION,
    languageId: python,
    transportKind,
    launch:
      kernelArgv === undefined
        ? launch
        : {
            ...launch,
            kernel: {
              argv: kernelArgv,
              language: "python",
              interruptMode: "signal",
              variablesExpression: null,
              pythonFeatures: true,
            },
          },
    requiredCapabilities: ["execute", "interrupt", "restart", "shutdown"],
  });
  const events = yield* Queue.unbounded<ComputeTransportEvent>();
  yield* channel.events.pipe(
    Stream.runForEach((event) => Queue.offer(events, event)),
    Effect.ignore,
    Effect.forkScoped,
  );
  const ready = yield* takeMatching(events, (event) => event._tag === "ready");
  if (ready._tag !== "ready") return yield* Effect.die("Expected ready event.");
  const observers = yield* ProcessObservers;
  for (const pid of [ready.runtime.transportProcessId, ready.runtime.runtimeProcessId]) {
    if (pid !== null) yield* observers.observe(pid);
  }
  return { channel, events, ready };
});

const execute = Effect.fn("PythonKernel.execute")(function* (
  harness: IntegrationHarness,
  id: string,
  code: string,
  generation = INITIAL_COMPUTE_SESSION_GENERATION,
  sourceContext?: ComputeExecuteSourceContext,
) {
  const requestId = ComputeRequestId.make(id);
  NodeProcess.stderr.write(`real-kernel send: ${id}\n`);
  yield* harness.channel.execute({
    requestId,
    expectedGeneration: generation,
    code,
    ...(sourceContext === undefined ? {} : { sourceContext }),
  });
  NodeProcess.stderr.write(`real-kernel sent: ${id}\n`);
  const observed: ComputeTransportEvent[] = [];
  for (;;) {
    const event = yield* Queue.take(harness.events);
    NodeProcess.stderr.write(`real-kernel event: ${event._tag}\n`);
    if (event._tag === "output") {
      NodeProcess.stderr.write(`real-kernel output: ${event.output._tag}\n`);
    }
    observed.push(event);
    if (event._tag === "completed" && event.requestId === requestId) {
      return observed;
    }
  }
});

describe.runIf(Boolean(TEST_PYTHON))("Python kernel integration", () => {
  it.layer(processObserversLayer, { excludeTestServices: true })((it) => {
    it.effect(
      "executes statefully, maps output and PNG, interrupts, restarts, and shuts down",
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            const harness = yield* integration();
            expect(harness.ready.runtime.languageId).toBe("python");
            expect(harness.ready.capabilities).toContain("variables");
            const bridgePid = harness.ready.runtime.transportProcessId!;
            const firstKernelPid = harness.ready.runtime.runtimeProcessId!;
            expect(processExists(bridgePid)).toBe(true);
            expect(processExists(firstKernelPid)).toBe(true);

            const arithmetic = yield* execute(harness, "arithmetic", "1 + 1");
            yield* Effect.logInfo("real-kernel: arithmetic complete");
            expect(arithmetic.some((event) => outputText(event)?.includes("2") === true)).toBe(
              true,
            );

            const stateWrite = yield* execute(harness, "state-write", "answer = 41");
            expect(stateWrite.at(-1)).toMatchObject({
              _tag: "completed",
              outcome: "succeeded",
              executionCount: 2,
            });
            const stateRead = yield* execute(harness, "state-read", "answer + 1");
            yield* Effect.logInfo("real-kernel: state retention complete");
            expect(stateRead.some((event) => outputText(event)?.includes("42") === true)).toBe(
              true,
            );

            const variables = yield* harness.channel.inspectVariables({
              requestId: ComputeRequestId.make("variables-after-state"),
              expectedGeneration: INITIAL_COMPUTE_SESSION_GENERATION,
            });
            expect(variables.variables).toEqual(
              expect.arrayContaining([
                expect.objectContaining({ name: "answer", typeName: "int", preview: "41" }),
              ]),
            );

            const streamsAndError = yield* execute(
              harness,
              "streams-error",
              "import sys\nprint('stdout-marker')\nprint('stderr-marker', file=sys.stderr)\nraise ValueError('failure-marker')",
            );
            yield* Effect.logInfo("real-kernel: streams and error complete");
            expect(
              streamsAndError.some(
                (event) =>
                  event._tag === "output" &&
                  event.output._tag === "stream" &&
                  event.output.stream === "stdout" &&
                  event.output.text.includes("stdout-marker"),
              ),
            ).toBe(true);
            expect(
              streamsAndError.some(
                (event) =>
                  event._tag === "output" &&
                  event.output._tag === "stream" &&
                  event.output.stream === "stderr" &&
                  event.output.text.includes("stderr-marker"),
              ),
            ).toBe(true);
            expect(
              streamsAndError.some(
                (event) =>
                  event._tag === "runtime-error" && event.report.value.includes("failure-marker"),
              ),
            ).toBe(true);

            const figure = yield* execute(
              harness,
              "figure",
              "import matplotlib.pyplot as plt\nplt.plot([1, 2], [3, 4])\nplt.show()",
            );
            yield* Effect.logInfo("real-kernel: figure complete");
            const image = figure.map((event) => richResource(event, "image/png")).find(Boolean);
            expect(image?.bytes.byteLength).toBeGreaterThan(100);

            const svgFigure = yield* execute(
              harness,
              "svg-figure",
              [
                "class InlineSvg:",
                "    def _repr_svg_(self):",
                '        return \'<svg xmlns="http://www.w3.org/2000/svg"><circle r="2"/></svg>\'',
                "display(InlineSvg())",
              ].join("\n"),
            );
            yield* Effect.logInfo("real-kernel: SVG figure complete");
            const svgImage = svgFigure
              .map((event) => richResource(event, "image/svg+xml"))
              .find(Boolean);
            expect(new TextDecoder().decode(svgImage?.bytes)).toContain("<svg");

            const loopId = ComputeRequestId.make("interrupt-loop");
            NodeProcess.stderr.write("real-kernel send: interrupt-loop\n");
            yield* harness.channel.execute({
              requestId: loopId,
              expectedGeneration: INITIAL_COMPUTE_SESSION_GENERATION,
              code: "while True:\n    pass",
            });
            yield* takeMatching(
              harness.events,
              (event) => event._tag === "accepted" && event.requestId === loopId,
            );
            NodeProcess.stderr.write("real-kernel accepted: interrupt-loop\n");
            yield* harness.channel.interrupt({
              requestId: loopId,
              expectedGeneration: INITIAL_COMPUTE_SESSION_GENERATION,
            });
            NodeProcess.stderr.write("real-kernel interrupt acknowledged\n");
            const interrupted = yield* takeMatching(
              harness.events,
              (event) => event._tag === "completed" && event.requestId === loopId,
            );
            yield* Effect.logInfo("real-kernel: interrupt complete");
            expect(interrupted).toMatchObject({ _tag: "completed", outcome: "cancelled" });

            const nextGeneration = nextComputeSessionGeneration(INITIAL_COMPUTE_SESSION_GENERATION);
            yield* harness.channel.restart({
              expectedGeneration: INITIAL_COMPUTE_SESSION_GENERATION,
              nextGeneration,
            });
            const restarted = yield* takeMatching(
              harness.events,
              (event) => event._tag === "restarted",
            );
            yield* Effect.logInfo("real-kernel: restart complete");
            expect(restarted._tag).toBe("restarted");
            if (restarted._tag === "restarted") {
              expect(restarted.runtime.runtimeProcessId).not.toBe(firstKernelPid);
              if (restarted.runtime.runtimeProcessId !== null) {
                yield* ProcessObservers.use((observers) =>
                  observers.observe(restarted.runtime.runtimeProcessId!),
                );
              }
            }
            expect(processExists(firstKernelPid)).toBe(false);

            const cleared = yield* execute(harness, "state-cleared", "answer", nextGeneration);
            yield* Effect.logInfo("real-kernel: cleared-state check complete");
            expect(
              cleared.some(
                (event) => event._tag === "runtime-error" && event.report.name === "NameError",
              ),
            ).toBe(true);

            const tableAfterRestart = yield* execute(
              harness,
              "table-after-restart",
              "import pandas as pd\nfrom IPython.display import display\ndisplay(pd.DataFrame({'answer': [42]}))",
              nextGeneration,
            );
            expect(
              tableAfterRestart.some(
                (event) =>
                  event._tag === "output" &&
                  event.output._tag === "display-data" &&
                  event.output.bundle.representations.some(
                    (item) => item.mediaType === "application/vnd.dataresource+json",
                  ),
              ),
            ).toBe(true);

            yield* harness.channel.shutdown({ expectedGeneration: nextGeneration });
            yield* Effect.logInfo("real-kernel: shutdown complete");
            yield* awaitProcessGone(bridgePid);
            if (restarted._tag === "restarted" && restarted.runtime.runtimeProcessId !== null) {
              yield* awaitProcessGone(restarted.runtime.runtimeProcessId);
            }
          }),
        ).pipe(Effect.provide(Live), Effect.timeout("90 seconds")),
    );

    it.effect("reports bridge loss and removes its kernel process", () =>
      Effect.gen(function* () {
        const result = yield* Effect.scoped(
          Effect.gen(function* () {
            const harness = yield* integration();
            const bridgePid = harness.ready.runtime.transportProcessId!;
            const kernelPid = harness.ready.runtime.runtimeProcessId!;
            NodeProcess.stderr.write(`real-kernel crash: ${bridgePid}/${kernelPid}\n`);
            NodeProcess.kill(bridgePid, "SIGKILL");
            const lost = yield* takeMatching(harness.events, (event) => event._tag === "lost");
            NodeProcess.stderr.write("real-kernel lost received\n");
            expect(lost._tag).toBe("lost");
            return { bridgePid, kernelPid };
          }),
        ).pipe(Effect.provide(Live), Effect.timeout("30 seconds"));

        yield* awaitProcessGone(result.bridgePid);
        yield* awaitProcessGone(result.kernelPid);
      }),
    );

    it.effect("kills a kernel that hung on a taken port before starting another", () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const directory = yield* fs.makeTempDirectoryScoped({ prefix: "scient-hung-kernel-" });
          const pidFile = NodePath.join(directory, "pid");
          const start = yield* Effect.exit(
            integration([
              TEST_PYTHON!,
              NodePath.join(here, "PythonKernel.hung-first-start.py"),
              pidFile,
            ]),
          );
          const hungPid = Number(yield* fs.readFileString(pidFile));
          expect(hungPid).toBeGreaterThan(0);
          expect(processExists(hungPid)).toBe(false);
          // Windows can only kill a bridge that waits for a hung kernel, and a killed bridge
          // cannot confirm the kernel is gone. The start then fails instead of trying again.
          if (NodeProcess.platform === "win32") {
            expect(Exit.isFailure(start)).toBe(true);
            return;
          }
          const harness = yield* start;
          expect(hungPid).not.toBe(harness.ready.runtime.runtimeProcessId);
          const events = yield* execute(harness, "after-hung-start", "6 * 7");
          expect(events.at(-1)).toMatchObject({ _tag: "completed", outcome: "succeeded" });
          yield* harness.channel.shutdown({
            expectedGeneration: INITIAL_COMPUTE_SESSION_GENERATION,
          });
        }),
      ).pipe(Effect.provide(Live), Effect.timeout("60 seconds")),
    );

    it.effect("survives a grandchild writing straight to the bridge's stdout", () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* integration();
          // A `subprocess.run` inherits file descriptor 1.  If that descriptor
          // were still the protocol stream, these bytes would land inside a frame
          // and every later message would be unreadable -- so the real assertion
          // here is that the two executions after it still work.
          const corrupting = yield* execute(
            harness,
            "raw-fd-write",
            "import subprocess, sys\nsubprocess.run([sys.executable, '-c', \"import os; os.write(1, b'RAWSUB')\"])\nprint('after-subprocess')",
          );
          expect(corrupting.at(-1)).toMatchObject({ _tag: "completed", outcome: "succeeded" });

          const afterwards = yield* execute(harness, "after-raw-fd", "7 * 6");
          expect(afterwards.some((event) => outputText(event)?.includes("42") === true)).toBe(true);

          yield* harness.channel.shutdown({
            expectedGeneration: INITIAL_COMPUTE_SESSION_GENERATION,
          });
        }),
      ).pipe(Effect.provide(Live), Effect.timeout("60 seconds")),
    );
  });
});
