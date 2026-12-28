import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  ProviderReplayEntry,
  type ProviderReplayTranscript,
  type ProviderReplayEntry as ProviderReplayEntryType,
} from "@t3tools/contracts/orchestrationV2";
import {
  ProviderInstanceId,
  type ResolvedProviderInstanceEnvironment,
} from "@t3tools/contracts/providerInstance";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Random from "effect/Random";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ServerConfig from "../../config.ts";
import type { ProviderReplayGate } from "@t3tools/provider-testing/replayGate";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { mergeProviderInstanceEnvironment } from "@t3tools/provider-core/server/instanceEnvironment";
import { makeScientPiAdapterV2 } from "./ScientPiAdapter.testkit.ts";
import { ProviderAdapterDriverCreateError } from "@t3tools/provider-core/server/adapterDriver";
import * as ProviderAdapterRegistry from "../ProviderAdapterRegistry.ts";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import {
  makeReplayServerConfig,
  type OrchestratorV2ProviderReplayHarness,
} from "../../../testkit/ProviderReplayHarness.ts";
import { PI_PROVIDER } from "@t3tools/provider-pi/server";
import { piInstanceStateRoot } from "@t3tools/provider-pi/testing";
import {
  PiReplaySessionBinding,
  reconcilePiBoundLaunchProtocol,
  registerPiReplayFixtureEvidence,
} from "./PiReplaySessionBinding.testkit.ts";

export const PI_RPC_REPLAY_PROTOCOL = "pi.rpc-jsonl";
export const PI_REPLAY_ANY = "<any>";

const PiRpcReplayTranscript = Schema.Struct({
  provider: Schema.Literal(PI_PROVIDER),
  protocol: Schema.Literal(PI_RPC_REPLAY_PROTOCOL),
  version: Schema.String,
  scenario: Schema.String,
  metadata: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  entries: Schema.Array(ProviderReplayEntry),
});
type PiRpcReplayTranscript = typeof PiRpcReplayTranscript.Type;
const decodePiRpcReplayTranscript = Schema.decodeUnknownEffect(PiRpcReplayTranscript);

class PiReplayTranscriptDecodeError extends Schema.TaggedError<PiReplayTranscriptDecodeError>()(
  "PiReplayTranscriptDecodeError",
  {
    driver: Schema.optional(Schema.String),
    protocol: Schema.optional(Schema.String),
    scenario: Schema.optional(Schema.String),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to decode Pi RPC replay transcript for scenario ${this.scenario ?? "<unknown>"}.`;
  }
}

const isPiReplayTranscriptDecodeError = Schema.is(PiReplayTranscriptDecodeError);

class PiReplayMismatchError extends Schema.TaggedError<PiReplayMismatchError>()(
  "PiReplayMismatchError",
  {
    scenario: Schema.String,
    cursor: Schema.Number,
    process: Schema.Number,
    label: Schema.optional(Schema.String),
    actualType: Schema.optional(Schema.String),
    expected: Schema.Unknown,
    actual: Schema.Unknown,
  },
) {
  override get message(): string {
    return `Pi replay frame mismatch at cursor ${this.cursor} (expected ${this.label ?? "<none>"}, received ${this.actualType ?? "<untyped>"} from process ${this.process}) in scenario ${this.scenario}.`;
  }
}

class PiReplayIncompleteError extends Schema.TaggedError<PiReplayIncompleteError>()(
  "PiReplayIncompleteError",
  {
    scenario: Schema.String,
    cursor: Schema.Number,
    remaining: Schema.Number,
    nextLabel: Schema.optional(Schema.String),
  },
) {
  override get message(): string {
    return `Pi replay ended with ${this.remaining} unconsumed entries at cursor ${this.cursor} (next ${this.nextLabel ?? "<none>"}) in scenario ${this.scenario}.`;
  }
}

function entryLabel(entry: ProviderReplayEntryType | undefined): string | undefined {
  if (entry === undefined) return undefined;
  return entry.type === "runtime_exit" ? "runtime_exit" : (entry.label ?? entry.type);
}

const PiOrchestratorReplayHarnessError = Schema.Union([
  PiReplayTranscriptDecodeError,
  ProviderAdapterDriverCreateError,
]);
type PiOrchestratorReplayHarnessError = typeof PiOrchestratorReplayHarnessError.Type;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function replayValueMatches(expected: unknown, actual: unknown): boolean {
  if (expected === PI_REPLAY_ANY) return true;
  if (Array.isArray(expected)) {
    return (
      Array.isArray(actual) &&
      expected.length === actual.length &&
      expected.every((entry, index) => replayValueMatches(entry, actual[index]))
    );
  }
  if (isRecord(expected)) {
    if (!isRecord(actual)) return false;
    const keys = new Set([...Object.keys(expected), ...Object.keys(actual)]);
    return [...keys].every((key) => replayValueMatches(expected[key], actual[key]));
  }
  return Object.is(expected, actual);
}

const ADAPTER_REQUEST_ID = /^t3-(?:prompt-)?\d+$/u;

function adapterRequestId(frame: unknown): string | undefined {
  const id = isRecord(frame) ? frame.id : undefined;
  return typeof id === "string" && ADAPTER_REQUEST_ID.test(id) ? id : undefined;
}

/** Rebind adapter request ids without pinning counters; provider ids that responses must echo stay exact. */
function withRequestId(expected: unknown, actual: unknown): unknown {
  const actualId = adapterRequestId(actual);
  return isRecord(expected) &&
    actualId !== undefined &&
    (adapterRequestId(expected) !== undefined ||
      (expected.type === "prompt" && expected.id === undefined))
    ? { ...expected, id: actualId }
    : expected;
}

function startsTurn(entry: ProviderReplayEntryType): boolean {
  if (entry.type !== "expect_outbound") return false;
  const type = isRecord(entry.frame) ? entry.frame.type : undefined;
  return type === "prompt" || type === "compact" || type === "process_start";
}

function processStartFrame(command: ChildProcess.Command) {
  const args = ChildProcess.isStandardCommand(command) ? command.args : [];
  return { type: "process_start", args: [...args] };
}

function entryProcess(entry: ProviderReplayEntryType): number {
  const label = entry.type === "runtime_exit" ? undefined : entry.label;
  const match = label === undefined ? null : /@p(\d+)$/u.exec(label);
  return match === null ? 1 : Number(match[1]);
}

function recordLabel(frame: unknown, process: number): string | undefined {
  const base = !isRecord(frame)
    ? undefined
    : frame.type === "response" && typeof frame.command === "string"
      ? `response:${frame.command}`
      : typeof frame.type === "string"
        ? frame.type
        : undefined;
  if (base === undefined || process === 1) return base;
  return `${base}@p${process}`;
}

const decodeJsonLine = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const encodeJsonLine = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

function makeLineSplitter() {
  let buffer = "";
  const decoder = new TextDecoder();
  return (chunk: Uint8Array): ReadonlyArray<string> => {
    buffer += decoder.decode(chunk, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    return lines.map((line) => line.replace(/\r$/u, "")).filter((line) => line.length > 0);
  };
}

interface PiReplayProcess {
  readonly ordinal: number;
  readonly stdout: Queue.Queue<Uint8Array, Cause.Done>;
  readonly ids: Map<string, string>;
  open: boolean;
}

/** Adapter fibers can reorder stdin writes; hold matches within the turn until reached, and fail unmatched writes. */
class PiReplayController {
  private cursor = 0;
  private failure: unknown = null;
  private readonly consumed = new Set<number>();
  private readonly held: Array<{ readonly process: PiReplayProcess; readonly actual: unknown }> =
    [];
  private readonly processes: Array<PiReplayProcess> = [];
  private transcript: PiRpcReplayTranscript;
  private readonly bindings: PiReplaySessionBinding;

  private readonly releasedGates = new Set<number>();
  private readonly replayGate: ProviderReplayGate | undefined;
  constructor(
    transcript: PiRpcReplayTranscript,
    stateRoot: string,
    replayGate?: ProviderReplayGate,
  ) {
    this.replayGate = replayGate;
    this.transcript = transcript;
    this.bindings = new PiReplaySessionBinding(transcript.entries, stateRoot);
  }

  prepareSpawn(command: ChildProcess.Command) {
    if (!ChildProcess.isStandardCommand(command) || command.options.cwd === undefined)
      throw new Error("Pi replay requires a standard command with captured cwd.");
    const prepared = this.bindings.bind({
      ordinal: this.processes.length + 1,
      args: command.args.map(String),
      cwd: command.options.cwd,
    });
    this.transcript = { ...this.transcript, entries: prepared.entries };
    return prepared.headers;
  }

  spawn(
    command: ChildProcess.Command,
    stdout: Queue.Queue<Uint8Array, Cause.Done>,
  ): PiReplayProcess {
    const process: PiReplayProcess = {
      ordinal: this.processes.length + 1,
      stdout,
      ids: new Map(),
      open: true,
    };
    this.processes.push(process);
    this.receive(process, processStartFrame(command));
    return process;
  }

  receive(process: PiReplayProcess, actual: unknown): void {
    if (this.failure !== null) return;
    const entries = this.transcript.entries;
    let possible = false;
    for (let index = this.cursor; index < entries.length && !possible; index += 1) {
      const entry = entries[index]!;
      const pending = entry.type === "expect_outbound" && !this.consumed.has(index);
      possible =
        pending &&
        entryProcess(entry) === process.ordinal &&
        replayValueMatches(withRequestId(entry.frame, actual), actual);
      if (!possible && pending && startsTurn(entry)) break;
    }
    if (!possible) {
      const expected = entries[this.cursor];
      const label = entryLabel(expected);
      const actualType = isRecord(actual) ? actual.type : undefined;
      this.fail(
        new PiReplayMismatchError({
          scenario: this.transcript.scenario,
          cursor: this.cursor,
          process: process.ordinal,
          ...(label === undefined ? {} : { label }),
          ...(typeof actualType === "string" ? { actualType } : {}),
          expected: expected ?? null,
          actual,
        }),
      );
      return;
    }
    this.held.push({ process, actual });
    this.advance();
  }

  close(process: PiReplayProcess): void {
    process.open = false;
    Queue.endUnsafe(process.stdout);
  }

  assertComplete(): void {
    if (this.failure !== null) throw this.failure;
    if (this.cursor !== this.transcript.entries.length || this.held.length > 0) {
      const nextLabel = entryLabel(this.transcript.entries[this.cursor]);
      throw new PiReplayIncompleteError({
        scenario: this.transcript.scenario,
        cursor: this.cursor,
        remaining: this.transcript.entries.length - this.cursor,
        ...(nextLabel === undefined ? {} : { nextLabel }),
      });
    }
  }

  private advance(): void {
    let progressed = true;
    while (progressed && this.failure === null) {
      progressed = this.drainInbound();
      for (const [heldIndex, write] of this.held.entries()) {
        if (this.consumePending(write.process, write.actual)) {
          this.held.splice(heldIndex, 1);
          progressed = true;
          break;
        }
      }
    }
  }

  private consumePending(process: PiReplayProcess, actual: unknown): boolean {
    const entries = this.transcript.entries;
    for (let index = this.cursor; index < entries.length; index += 1) {
      const entry = entries[index]!;
      if (entry.type !== "expect_outbound") return false;
      if (this.consumed.has(index) || entryProcess(entry) !== process.ordinal) continue;
      if (!replayValueMatches(withRequestId(entry.frame, actual), actual)) continue;
      const recordedId = adapterRequestId(entry.frame);
      const actualId = adapterRequestId(actual);
      if (recordedId !== undefined && actualId !== undefined) {
        process.ids.set(recordedId, actualId);
      }
      this.consumed.add(index);
      while (this.consumed.has(this.cursor)) this.cursor += 1;
      return true;
    }
    return false;
  }

  private drainInbound(): boolean {
    let emitted = false;
    while (this.failure === null) {
      const entry = this.transcript.entries[this.cursor];
      if (entry?.type === "runtime_exit") {
        this.cursor += 1;
        emitted = true;
        const process = this.processes.at(-1);
        if (process !== undefined) this.close(process);
        continue;
      }
      if (entry?.type !== "emit_inbound") return emitted;
      const process = this.processes[entryProcess(entry) - 1];
      if (process === undefined) return emitted;
      const label = entryLabel(entry);
      if (this.replayGate !== undefined && !this.releasedGates.has(this.cursor)) {
        const gateIndex = this.cursor;
        const released = this.replayGate.beforeEmit(label);
        // Only gated labels are marked reached; the rest emit now.
        if (label !== undefined && this.replayGate.hasReached(label)) {
          void released.then(() => {
            this.releasedGates.add(gateIndex);
            this.advance();
          });
          return emitted;
        }
      }
      this.cursor += 1;
      emitted = true;
      if (!process.open) continue;
      const frame = entry.frame;
      const recordedId = isRecord(frame) ? frame.id : undefined;
      const reboundId = typeof recordedId === "string" ? process.ids.get(recordedId) : undefined;
      const rebound =
        isRecord(frame) && reboundId !== undefined ? { ...frame, id: reboundId } : frame;
      Queue.offerUnsafe(process.stdout, new TextEncoder().encode(`${encodeJsonLine(rebound)}\n`));
    }
    return emitted;
  }

  private fail(cause: unknown): void {
    if (this.failure !== null) return;
    this.failure = cause;
    for (const process of this.processes) Queue.endUnsafe(process.stdout);
  }
}

/** Deliberately outside the valid pid range so PiRpc's group kill never lands. */
const REPLAY_PID = 999_999_999;

function makePiReplaySpawner(
  controller: PiReplayController,
  fs: FileSystem.FileSystem,
): ChildProcessSpawner.ChildProcessSpawner["Service"] {
  return ChildProcessSpawner.make((command) =>
    Effect.gen(function* () {
      const headers = yield* Effect.sync(() => controller.prepareSpawn(command));
      // The transcript-backed process simulates Pi's private session header write,
      // so the unchanged production reopen validator still reads actual owned files.
      for (const header of headers) {
        const exists = yield* fs.exists(header.file);
        if (exists) {
          const real = yield* fs.realPath(header.file);
          const stat = yield* fs.stat(header.file);
          if (real !== header.file || stat.type !== "File")
            throw new Error("Pi replay session file is not an owned regular file.");
        }
        const existing = exists ? yield* fs.readFileString(header.file) : undefined;
        if (existing !== undefined && existing.length > 0) {
          const firstLine = existing.split("\n")[0]!;
          const actual: unknown = decodeJsonLine(firstLine);
          if (
            !isRecord(actual) ||
            actual.type !== "session" ||
            actual.id !== header.id ||
            actual.cwd !== header.cwd
          )
            throw new Error("Pi replay cannot overwrite another session header.");
        } else {
          yield* fs.writeFileString(
            header.file,
            `${encodeJsonLine({ type: "session", version: 3, id: header.id, cwd: header.cwd })}\n`,
            { flag: exists ? "w" : "wx", mode: 0o600 },
          );
        }
      }
      const process = controller.spawn(command, yield* Queue.unbounded<Uint8Array, Cause.Done>());
      yield* Effect.addFinalizer(() => Effect.sync(() => controller.close(process)));
      const split = makeLineSplitter();
      return ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(REPLAY_PID),
        exitCode: Effect.never,
        exitStatus: Effect.never,
        isRunning: Effect.succeed(true),
        kill: () => Effect.void,
        unref: Effect.succeed(Effect.void),
        stdin: Sink.forEach((chunk: Uint8Array) =>
          Effect.sync(() => {
            for (const line of split(chunk)) controller.receive(process, decodeJsonLine(line));
          }),
        ),
        stdout: Stream.fromQueue(process.stdout),
        stderr: Stream.empty,
        all: Stream.empty,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      });
    }),
  );
}

export function layer<E, R>(input: {
  readonly scenario: string;
  readonly spawner: Layer.Layer<ChildProcessSpawner.ChildProcessSpawner, E, R>;
  readonly binaryPath: string;
  readonly launchArgs: string;
  readonly environment?: ResolvedProviderInstanceEnvironment;
}) {
  // SCIENT-FORK:START Pi replay registry uses the Scient Pi composition
  const layerServerConfig = Layer.effect(
    ServerConfig.ServerConfig,
    makeReplayServerConfig(input.scenario).pipe(Effect.orDie),
  ).pipe(Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));
  return ProviderAdapterRegistry.layerFromAdaptersEffect(
    Effect.gen(function* () {
      const hostEnvironment = yield* HostProcess.Environment;
      const adapter = yield* makeScientPiAdapterV2({
        instanceId: ProviderInstanceId.make(PI_PROVIDER),
        settings: {
          enabled: true,
          binaryPath: input.binaryPath,
          launchArgs: input.launchArgs,
          customModels: [],
        },
        environment: yield* mergeProviderInstanceEnvironment(input.environment, hostEnvironment),
      });
      return [adapter];
    }).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderAdapterDriverCreateError({
            driver: PI_PROVIDER,
            instanceId: ProviderInstanceId.make(PI_PROVIDER),
            detail: "Failed to create Pi adapter.",
            cause,
          }),
      ),
    ),
    // SCIENT-FORK:END
  ).pipe(
    Layer.provide(input.spawner),
    Layer.provide(
      Layer.mergeAll(
        TestProviderHost.layer().pipe(
          Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
        layerServerConfig,
        NodeServices.layer,
        NodeCrypto.layer,
        IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layerSecureRandom)),
      ),
    ),
  );
}

function metadataString(transcript: PiRpcReplayTranscript, key: string): string {
  const value = transcript.metadata?.[key];
  return typeof value === "string" ? value : "";
}

export const PiOrchestratorReplayHarness: OrchestratorV2ProviderReplayHarness<
  PiRpcReplayTranscript,
  PiOrchestratorReplayHarnessError
> = {
  driver: PI_PROVIDER,
  decodeTranscript: (transcript: ProviderReplayTranscript) =>
    decodePiRpcReplayTranscript(transcript).pipe(
      Effect.flatMap((decoded) =>
        Effect.try({
          try: () => {
            const current = reconcilePiBoundLaunchProtocol(decoded);
            return {
              ...decoded,
              entries: current.entries,
              metadata: {
                ...decoded.metadata,
                currentProtocolAdaptation: {
                  description:
                    "Pinned historical reopened switch_session request/reply retained here, not executed. Current --session launch plus correlated get_state confirms the independently declared same session before prompting.",
                  historicalRPCFrames: current.historicalRPCFrames,
                },
                ...(![
                  "multi_turn",
                  "pi_late_extension_output",
                  "pi_compaction",
                  "provider_thread_resume",
                  "message_steering",
                  "thread_rollback",
                  "thread_rollback_after_stop",
                ].includes(decoded.scenario)
                  ? {}
                  : {
                      fixtureSchedule:
                        "Pinned statistics/entries pairs reordered; explicit synthetic read-only replies for concurrent compaction probes and confirming idle states copy recorded same-session snapshots. Steering adds an explicit synthetic streaming identity preflight with recorded identity/selection. No new vendor observation.",
                    }),
                ...(decoded.scenario !== "simple"
                  ? {}
                  : {
                      settleConfirmation:
                        "Synthetic read-only confirming-state pair copied from pinned recorded idle state; statistics/entries pairs reordered without altering native frames. Not newly recorded vendor evidence.",
                    }),
              },
            };
          },
          catch: (cause) =>
            new PiReplayTranscriptDecodeError({
              driver: transcript.provider,
              protocol: transcript.protocol,
              scenario: transcript.scenario,
              cause,
            }),
        }),
      ),
      Effect.mapError((cause) =>
        isPiReplayTranscriptDecodeError(cause)
          ? cause
          : new PiReplayTranscriptDecodeError({
              driver: transcript.provider,
              protocol: transcript.protocol,
              scenario: transcript.scenario,
              cause,
            }),
      ),
    ),
  makeProviderAdapterRegistryLayer: (transcript, options) => {
    const registry = layer({
      scenario: transcript.scenario,
      binaryPath: "pi",
      launchArgs: metadataString(transcript, "launchArgs"),
      spawner: Layer.effect(
        ChildProcessSpawner.ChildProcessSpawner,
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const host = yield* ProviderHost.ProviderHost;
          const declaredRoot = yield* piInstanceStateRoot({
            stateDir: host.paths.stateDir,
            instanceId: PI_PROVIDER,
          });
          yield* fs.makeDirectory(declaredRoot, { recursive: true, mode: 0o700 });
          const root = yield* fs.realPath(declaredRoot);
          const evidence = registerPiReplayFixtureEvidence(transcript, root);
          const controller = new PiReplayController(
            { ...transcript, entries: evidence.entries },
            root,
            options?.replayGate,
          );
          yield* Effect.addFinalizer(() => Effect.sync(() => controller.assertComplete()));
          return makePiRecordingSpawner(makePiReplaySpawner(controller, fs), evidence.observed);
        }).pipe(
          Effect.mapError(
            (cause) =>
              new ProviderAdapterDriverCreateError({
                driver: PI_PROVIDER,
                instanceId: ProviderInstanceId.make(PI_PROVIDER),
                detail: "Failed to prepare private Pi replay session files.",
                cause,
              }),
          ),
        ),
      ),
    });
    // Only fresh native file entropy is controlled. The driver still allocates
    // the file, performs real header validation and consumes strict RPC frames.
    return Layer.effect(
      ProviderAdapterRegistry.ProviderAdapterRegistryV2,
      Effect.map(ProviderAdapterRegistry.ProviderAdapterRegistryV2, (original) => ({
        ...original,
        get: (instanceId) =>
          original.get(instanceId).pipe(
            Effect.map((adapter) => ({
              ...adapter,
              openSession: (input) =>
                Effect.gen(function* () {
                  const fallback = yield* Random.Random;
                  let bytes = 0;
                  return yield* adapter.openSession(input).pipe(
                    Effect.provideService(Random.Random, {
                      nextIntUnsafe: () => fallback.nextIntUnsafe(),
                      nextDoubleUnsafe: () =>
                        input.initialNativeThreadId === undefined && bytes++ < 16
                          ? 0
                          : fallback.nextDoubleUnsafe(),
                    }),
                  );
                }),
            })),
          ),
      })),
    ).pipe(Layer.provide(registry));
  },
};

export function makePiRecordingSpawner(
  live: ChildProcessSpawner.ChildProcessSpawner["Service"],
  entries: Array<ProviderReplayEntryType>,
): ChildProcessSpawner.ChildProcessSpawner["Service"] {
  let spawned = 0;
  return ChildProcessSpawner.make((command) =>
    Effect.gen(function* () {
      const handle = yield* live.spawn(command);
      const process = ++spawned;
      const record = (type: "expect_outbound" | "emit_inbound", frame: unknown) => {
        const label = recordLabel(frame, process);
        entries.push({ type, ...(label === undefined ? {} : { label }), frame });
      };
      const recordLines = (
        type: "expect_outbound" | "emit_inbound",
        lines: ReadonlyArray<string>,
      ) => {
        for (const line of lines) {
          try {
            record(type, decodeJsonLine(line));
          } catch {
            // PiRpc drops non-JSON stdout lines, so the transcript does too.
          }
        }
      };
      record("expect_outbound", processStartFrame(command));
      const splitIn = makeLineSplitter();
      const splitOut = makeLineSplitter();
      return ChildProcessSpawner.makeHandle({
        ...handle,
        stdin: handle.stdin.pipe(
          Sink.mapInput((chunk: Uint8Array) => {
            recordLines("expect_outbound", splitIn(chunk));
            return chunk;
          }),
        ),
        stdout: handle.stdout.pipe(
          Stream.tap((chunk) => Effect.sync(() => recordLines("emit_inbound", splitOut(chunk)))),
        ),
      });
    }),
  );
}
