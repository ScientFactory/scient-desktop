// oxlint-disable effecttsgo/node-builtin-import -- transport hashes validated PNG bytes and owner tokens.
import * as NodeCrypto from "node:crypto";

import {
  COMPUTE_PROTOCOL_VERSION,
  ComputeRepresentationBundle,
  ComputeSessionGeneration,
  ComputeTransportError,
  ComputeTransportKind,
  computeOutputByteLength,
  encodeComputeProtocolMessage,
  decodeComputeProtocolMessage,
  makeComputeFrameDecoder,
  nextComputeSessionGeneration,
  requireSupportedProtocolVersion,
  type ComputeCapability,
  type ComputeChannel,
  type ComputeInterruptOutcome,
  type ComputeOutput,
  type ComputeRequestId,
  type ComputeRuntimeIdentity,
  type ComputeTransport,
  type ComputeTransportEvent,
  type ComputeTransportOpenRequest,
  type ComputeVariableSnapshot,
} from "@scientfactory/compute";
import {
  DuplexProcessId,
  type DuplexProcessHandle,
  type DuplexProcessPort,
} from "@scientfactory/execution";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as MutableRef from "effect/MutableRef";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import {
  decodeBridgeMessage,
  makeBridgeSequenceTracker,
  validateBridgeSequence,
  type BridgeMessage,
  type DisplayPayload,
  type ErrorPayload,
  type ExecutionCompletePayload,
  type HelloAckPayload,
  type KernelPortsPayload,
  type KernelReadyPayload,
  type TablePayload,
  type VariablesPayload,
  type WarningPayload,
} from "./BridgeProtocol.ts";
import {
  computeRuntimeProblem,
  markComputeFailure,
  spawnProblem,
  type ComputeRuntimeProblem,
} from "../../telemetry/ComputeFailures.ts";
import { inspectComputeStaticImage } from "./ComputeStaticImage.ts";

const DEFAULT_STARTUP_TIMEOUT_MS = 30_000;
const DEFAULT_INTERRUPT_TIMEOUT_MS = 10_000;
const DEFAULT_VARIABLES_TIMEOUT_MS = 10_000;
// The bridge gives the kernel 30 seconds to sort or search a large table.
const DEFAULT_TABLE_TIMEOUT_MS = 35_000;
const DEFAULT_SHUTDOWN_TIMEOUT_MS = 15_000;
const DEFAULT_FINALIZER_SHUTDOWN_MS = 5_000;
const DEFAULT_MAX_EVENT_QUEUE_BYTES = 32 * 1024 * 1024;
/** One start plus the retries it may spend when another process takes a kernel port first. */
const MAX_START_ATTEMPTS = 3;
/**
 * How a kernel reports a port it could not bind: the system's wording, ZeroMQ's on Windows, and
 * Windows' own.
 */
const PORT_TAKEN_PATTERN = /address (?:already )?in use|only one usage of each socket address/iu;
/** The ports an output line names, as in `127.0.0.1:80`, `:80` or `port 80`, but not a time. */
const NAMED_PORT_PATTERN = /(?:\d+\.\d+\.\d+\.\d+|(?<!\d)):(\d{1,5})\b|\bport:?\s+(\d{1,5})\b/giu;
/** How long a Windows bridge that lost a kernel port may take to end by itself. */
const WINDOWS_BRIDGE_EXIT_GRACE = "3 seconds";
const MAX_LOST_REASON_LENGTH = 4096;
const MAX_STDERR_TAIL_BYTES = 64 * 1024;
const MAX_PNG_DECODED_BYTES = 8 * 1024 * 1024;
const MAX_SVG_DECODED_BYTES = 8 * 1024 * 1024;
const decodeRepresentationBundle = Schema.decodeUnknownOption(ComputeRepresentationBundle);

type RichDisplayPayload = Extract<DisplayPayload, { readonly kind: unknown }>;

/**
 * Only the language adapter resolves the bridge path in prepareLaunch. Resolving it again in
 * transport could contradict the supplied executable/argument plan.
 */
export interface ComputeBridgeTransportOptions {
  readonly startupTimeoutMs?: number;
  /**
   * Reserves the private endpoints a Jupyter kernel will bind. The lease must
   * remain protected until the entire bridge process tree is confirmed gone.
   */
  readonly prepareKernelEndpoints?: (request: ComputeTransportOpenRequest) => Effect.Effect<
    {
      readonly ports: KernelPortsPayload;
      readonly handoff: Effect.Effect<void, ComputeTransportError>;
      readonly release: Effect.Effect<void>;
    },
    ComputeTransportError
  >;
  /**
   * Bound unread event bytes and report dropped output. Lifecycle events remain deliverable even
   * above that target, so the budget plus in-flight lifecycle facts is not a strict ceiling.
   */
  readonly maxEventQueueBytes?: number;
}

type OutputEvent = Extract<ComputeTransportEvent, { readonly _tag: "output" }>;

interface WeightedEvent {
  readonly event: ComputeTransportEvent;
  readonly byteLength: number;
}

interface PendingResponse {
  readonly type: BridgeMessage["type"];
  readonly requestId: ComputeRequestId | null;
  readonly generation: ComputeSessionGeneration;
  readonly deferred: Deferred.Deferred<BridgeMessage, ComputeTransportError>;
}

/**
 * Whether a kernel's output says it could not bind a port. `"own"` names one of `ports`;
 * `"unnamed"` names no port, as some kernels do. Another program's port does not count.
 */
function takenPortReport(output: string, ports: KernelPortsPayload): "own" | "unnamed" | null {
  const { ip: _ip, ...numbers } = ports;
  const own = new Set(Object.values(numbers).map(String));
  let unnamed = false;
  for (const line of output.split("\n")) {
    if (!PORT_TAKEN_PATTERN.test(line)) continue;
    const named = Array.from(line.matchAll(NAMED_PORT_PATTERN), (match) => match[1] ?? match[2]!);
    if (named.some((port) => own.has(port))) return "own";
    unnamed ||= named.length === 0;
  }
  return unnamed ? "unnamed" : null;
}

/** The end of `text`, as much as a diagnostic may keep. */
function boundedTail(text: string): string {
  const bytes = Buffer.from(text, "utf8");
  return bytes.byteLength <= MAX_STDERR_TAIL_BYTES
    ? text
    : bytes.subarray(bytes.byteLength - MAX_STDERR_TAIL_BYTES).toString("utf8");
}

/** The kernel could not bind its ports, and it is confirmed gone. */
class KernelPortsTaken extends Schema.TaggedError<KernelPortsTaken>()("KernelPortsTaken", {
  error: ComputeTransportError,
}) {}

function transportError(
  operation: ComputeTransportError["operation"],
  message: string,
  cause?: unknown,
): ComputeTransportError {
  return new ComputeTransportError({
    operation,
    message,
    ...(cause === undefined ? {} : { cause }),
  });
}

/** A start failure marked with why the runtime did not become ready, for telemetry. */
const startProblem = (
  problem: ComputeRuntimeProblem,
  ...error: Parameters<typeof transportError>
): ComputeTransportError => markComputeFailure(transportError(...error), { problem });

function estimateTextBytes(value: string): number {
  return Buffer.byteLength(value, "utf8");
}

function estimateOutputBytes(output: ComputeOutput): number {
  switch (output._tag) {
    case "stream":
      return estimateTextBytes(output.text);
    case "diagnostic":
      return (
        estimateTextBytes(output.diagnostic.errorName) +
        estimateTextBytes(output.diagnostic.message) +
        output.diagnostic.traceback.reduce((total, line) => total + estimateTextBytes(line), 0)
      );
    case "image":
      return 256;
    case "system":
      return output.detail === null ? 64 : 64 + estimateTextBytes(output.detail);
    case "display-data":
    case "execute-result":
    case "display-update":
      // Resource bytes are not carried by this bridge event yet, but counting
      // them here is a conservative bound and keeps the queue safe when the
      // transport gains neutral resource payloads.
      return computeOutputByteLength(output) + 64;
    case "clear-output":
      return 64;
  }
}

function estimateEventBytes(event: ComputeTransportEvent): number {
  switch (event._tag) {
    case "output":
      return (
        estimateOutputBytes(event.output) +
        (event.image?.bytes.byteLength ?? 0) +
        event.resources.reduce((total, resource) => total + resource.bytes.byteLength, 0) +
        64
      );
    case "runtime-error":
      return (
        estimateTextBytes(event.report.name) +
        estimateTextBytes(event.report.value) +
        event.report.traceback.reduce((total, line) => total + estimateTextBytes(line), 0) +
        64
      );
    case "lost":
      return estimateTextBytes(event.reason) + 64;
    default:
      return 256;
  }
}

/**
 * Untrusted but well-framed PNG contents can be invalid, mislabeled, or oversized. Report the lost
 * image without ending the namespace and discarding variables; only protocol-invalid frames are
 * fatal.
 */
// Kernels may wrap base64 into MIME-style lines (IRkernel does) or leave off the padding (Ark does).
const readBase64 = (data: string): Uint8Array | null => {
  const compact = data.replace(/\s+/gu, "");
  return compact.length % 4 !== 1 && /^[A-Za-z0-9+/]*={0,2}$/.test(compact)
    ? new Uint8Array(Buffer.from(compact, "base64"))
    : null;
};

function decodePngPayload(data: string): Uint8Array | string {
  const bytes = readBase64(data);
  if (bytes === null) return "An image output was dropped: its data was not readable base64.";
  if (bytes.byteLength > MAX_PNG_DECODED_BYTES) {
    return "An image output was dropped: it exceeded the decoded byte limit.";
  }
  if (inspectComputeStaticImage("image/png", bytes) === null) {
    return "An image output was dropped: its data was not a PNG.";
  }
  return bytes;
}

function decodeSvgPayload(data: string): Uint8Array | string {
  const bytes = new TextEncoder().encode(data);
  if (bytes.byteLength > MAX_SVG_DECODED_BYTES) {
    return "An image output was dropped: it exceeded the decoded byte limit.";
  }
  if (inspectComputeStaticImage("image/svg+xml", bytes) === null) {
    return "An image output was dropped: its data was not an SVG.";
  }
  return bytes;
}

function decodeBase64Payload(data: string): Uint8Array | string {
  const bytes = readBase64(data);
  if (bytes === null) return "A rich representation was dropped: its data was not readable base64.";
  if (bytes.byteLength > MAX_PNG_DECODED_BYTES) {
    return "A rich representation was dropped: it exceeded the decoded byte limit.";
  }
  return bytes;
}

function materializeRichDisplay(payload: Exclude<RichDisplayPayload, { kind: "clear-output" }>) {
  const representations: Array<{
    mediaType: string;
    data:
      | { _tag: "text"; text: string }
      | { _tag: "json"; json: string }
      | { _tag: "resource"; contentHash: string; byteLength: number };
  }> = [];
  const resources: Array<{
    mediaType: string;
    contentHash: string;
    bytes: Uint8Array;
  }> = [];
  let warning: string | null = null;
  const seenMediaTypes = new Set<string>();

  for (const representation of payload.bundle.representations) {
    if (seenMediaTypes.has(representation.mediaType)) {
      warning = "A duplicate rich representation was dropped.";
      continue;
    }
    seenMediaTypes.add(representation.mediaType);
    if (representation.encoding === "text" && representation.mediaType !== "image/svg+xml") {
      representations.push({
        mediaType: representation.mediaType,
        data: { _tag: "text", text: representation.data },
      });
      continue;
    }
    if (representation.encoding === "json") {
      try {
        JSON.parse(representation.data);
      } catch {
        warning = "A rich JSON representation was dropped because it was invalid.";
        continue;
      }
      representations.push({
        mediaType: representation.mediaType,
        data: { _tag: "json", json: representation.data },
      });
      continue;
    }
    const decoded =
      representation.encoding === "text"
        ? decodeSvgPayload(representation.data)
        : representation.mediaType === "image/png"
          ? decodePngPayload(representation.data)
          : decodeBase64Payload(representation.data);
    if (typeof decoded === "string") {
      warning = decoded;
      continue;
    }
    if (
      representation.mediaType === "image/svg+xml" &&
      inspectComputeStaticImage("image/svg+xml", decoded) === null
    ) {
      warning = "An image output was dropped: its data was not an SVG.";
      continue;
    }
    const contentHash = `sha256:${NodeCrypto.createHash("sha256").update(decoded).digest("hex")}`;
    representations.push({
      mediaType: representation.mediaType,
      data: { _tag: "resource", contentHash, byteLength: decoded.byteLength },
    });
    resources.push({ mediaType: representation.mediaType, contentHash, bytes: decoded });
  }

  let metadataJson = payload.bundle.metadataJson;
  if (metadataJson !== null) {
    try {
      const metadata: unknown = JSON.parse(metadataJson);
      if (metadata === null || typeof metadata !== "object" || Array.isArray(metadata)) {
        metadataJson = null;
        warning = "Invalid rich representation metadata was dropped.";
      }
    } catch {
      metadataJson = null;
      warning = "Invalid rich representation metadata was dropped.";
    }
  }

  const decoded = decodeRepresentationBundle({
    representations,
    metadataJson,
  });
  if (Option.isSome(decoded)) return { bundle: decoded.value, resources, warning };
  return warning ?? "A rich representation was dropped because its bounded bundle was invalid.";
}

function hasCapabilities(
  offered: ReadonlyArray<ComputeCapability>,
  required: ReadonlyArray<ComputeCapability>,
): boolean {
  const available = new Set(offered);
  return required.every((capability) => available.has(capability));
}

function pendingKey(
  type: BridgeMessage["type"],
  requestId: ComputeRequestId | null,
  generation: ComputeSessionGeneration,
): string {
  return `${type}:${requestId ?? ""}:${generation}`;
}

/**
 * A kernel binds its ports itself, so the reservations must be let go shortly before it does, and
 * another process can take one in between. Start again with new ports rather than fail the session.
 * Every attempt shares the one startup deadline.
 */
export function makeComputeBridgeTransport(
  processes: DuplexProcessPort,
  options: ComputeBridgeTransportOptions,
): ComputeTransport {
  const startupTimeoutMs = options.startupTimeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS;
  const bridge = makeBridgeAttempts(processes, options, startupTimeoutMs);
  return {
    open: Effect.fn("ComputeBridgeTransport.open")(function* (request) {
      const deadline = (yield* Clock.currentTimeMillis) + startupTimeoutMs;
      const outOfTime = Clock.currentTimeMillis.pipe(Effect.map((now) => now >= deadline));
      let taken: ComputeTransportError | null = null;
      for (let attempt = 1; ; attempt += 1) {
        const channel = yield* bridge.open(request, deadline).pipe(
          Effect.catchTags({
            KernelPortsTaken: Effect.fnUntraced(function* ({ error }: KernelPortsTaken) {
              if (attempt === MAX_START_ATTEMPTS || (yield* outOfTime)) return yield* error;
              taken = error;
              yield* Effect.logWarning("another process took a kernel port; starting again", {
                sessionId: request.sessionId,
                attempt,
              });
              return null;
            }),
            // A retry cut short by the deadline would hide why the time ran out.
            ComputeTransportError: (error) =>
              outOfTime.pipe(
                Effect.flatMap((late) => Effect.fail(late && taken !== null ? taken : error)),
              ),
          }),
        );
        if (channel !== null) return channel;
      }
    }),
  };
}

function makeBridgeAttempts(
  processes: DuplexProcessPort,
  options: ComputeBridgeTransportOptions,
  startupTimeoutMs: number,
) {
  const maxEventQueueBytes = options.maxEventQueueBytes ?? DEFAULT_MAX_EVENT_QUEUE_BYTES;
  /**
   * Where dropping output stops, as opposed to where it starts.
   *
   * A single threshold would flap: one dequeued event would let one more output
   * through, drop the next, and turn a burst into an alternating stream of
   * output and truncation markers.
   */
  const resumeEventQueueBytes = Math.floor(maxEventQueueBytes / 2);

  return {
    open: Effect.fn("ComputeBridgeTransport.attempt")(function* (
      request: ComputeTransportOpenRequest,
      startupDeadline: number,
    ) {
      const ownerToken = NodeCrypto.randomBytes(32).toString("hex");
      /**
       * Set from the port handoff until the kernel is ready: only then can another program take a
       * port. The bridge's own earlier stderr says nothing about the kernel, so it is not here.
       */
      const kernelStart = MutableRef.make<{
        readonly platform: string;
        readonly stderr: string;
      } | null>(null);
      /** The bridge exited and said that no kernel is left. */
      const kernelGone = MutableRef.make(false);
      const { cleanupOwnedProcess, endpointLease, handle, takenPort } =
        yield* Effect.uninterruptible(
          Effect.gen(function* () {
            const endpointLease = options.prepareKernelEndpoints
              ? yield* options.prepareKernelEndpoints(request)
              : null;
            const takenPort = () => {
              const start = MutableRef.get(kernelStart);
              return start === null || endpointLease === null
                ? null
                : takenPortReport(start.stderr, endpointLease.ports);
            };
            const cleanupGate = yield* Semaphore.make(1);
            const cleanupComplete = MutableRef.make(false);
            const handleRef = MutableRef.make<DuplexProcessHandle | null>(null);

            /**
             * Stops the bridge and learns from its exit code what became of its kernel, which runs in
             * its own process group. Only 0 says that the kernel is gone.
             */
            const stopBridge = Effect.fn("ComputeBridgeTransport.stopBridge")(function* (
              handle: DuplexProcessHandle,
              operation: ComputeTransportError["operation"],
            ) {
              // Windows has no signal that asks the bridge to stop. One whose kernel died of a taken
              // port is about to end by itself, and unlike a killed one it can report on the kernel.
              if (MutableRef.get(kernelStart)?.platform === "win32" && takenPort() !== null) {
                yield* Effect.interruptible(handle.exitCode).pipe(
                  Effect.timeoutOption(WINDOWS_BRIDGE_EXIT_GRACE),
                  Effect.ignore,
                );
              }
              yield* handle.cancelProcessTree.pipe(
                Effect.mapError((cause) =>
                  transportError(
                    operation,
                    "Failed to stop the compute bridge process tree.",
                    cause,
                  ),
                ),
              );
              const exit = yield* Effect.exit(handle.exitCode);
              MutableRef.set(kernelGone, Exit.isSuccess(exit) && exit.value === 0);
            });

            const cleanupOwnedProcess = (
              operation: ComputeTransportError["operation"],
            ): Effect.Effect<void, ComputeTransportError> =>
              Effect.uninterruptible(
                cleanupGate.withPermits(1)(
                  Effect.suspend(() => {
                    if (MutableRef.get(cleanupComplete)) return Effect.void;
                    const handle = MutableRef.get(handleRef);
                    const cleanup =
                      handle === null
                        ? (endpointLease?.release ?? Effect.void)
                        : stopBridge(handle, operation).pipe(
                            Effect.tap(() => endpointLease?.release ?? Effect.void),
                          );
                    return cleanup.pipe(
                      Effect.tap(() =>
                        Effect.sync(() => {
                          MutableRef.set(cleanupComplete, true);
                        }),
                      ),
                    );
                  }),
                ),
              );

            const setup = Effect.gen(function* () {
              // Reserving ports can wait behind other work, and a bridge started now would only be
              // stopped again.
              if ((yield* Clock.currentTimeMillis) >= startupDeadline) {
                return yield* startProblem("start-timeout", "open", "Startup ran out of time.");
              }
              const handle = yield* processes
                .start({
                  processId: DuplexProcessId.make(request.sessionId),
                  executable: request.launch.executable,
                  args: [...request.launch.args],
                  cwd: request.launch.cwd,
                  environment: request.launch.environment,
                  extendEnv: false,
                })
                .pipe(
                  Effect.mapError((cause) =>
                    startProblem(
                      spawnProblem(cause),
                      "open",
                      "Failed to start the bridge process.",
                      cause,
                    ),
                  ),
                );
              MutableRef.set(handleRef, handle);

              // Registered before startup becomes interruptible. If a caller
              // leaves while the protocol handshake is pending, the bridge
              // tree is still stopped before its private ports are unprotected.
              yield* Effect.addFinalizer(() =>
                cleanupOwnedProcess("shutdown").pipe(
                  Effect.tapError((cause) =>
                    Effect.logWarning(
                      "compute process cleanup failed; retaining private endpoint protection",
                      { cause, sessionId: request.sessionId },
                    ),
                  ),
                  // Finalizers cannot expose a typed error, but cleanup failure
                  // must still fail `Scope.close`; the session layer catches
                  // that cause and retains its host reservation.
                  Effect.orDie,
                ),
              );
              return handle;
            });
            const setupExit = yield* Effect.exit(setup);
            if (Exit.isFailure(setupExit)) {
              yield* cleanupOwnedProcess("open").pipe(
                Effect.catch((cause) =>
                  Effect.logWarning(
                    "compute startup cleanup failed; retaining private endpoint protection",
                    { cause, sessionId: request.sessionId },
                  ),
                ),
              );
              return yield* Effect.failCause(setupExit.cause);
            }
            return { cleanupOwnedProcess, endpointLease, handle: setupExit.value, takenPort };
          }),
        );

      const decoder = makeComputeFrameDecoder();
      const inboundSequence = makeBridgeSequenceTracker("bridge-to-server");
      const outboundSequence = MutableRef.make(0);
      const generation = MutableRef.make(request.generation);
      const runtimeIdentity = MutableRef.make<ComputeRuntimeIdentity | null>(null);
      const closed = MutableRef.make(false);
      const lost = MutableRef.make(false);
      const transitioning = MutableRef.make(false);
      const activeRequestId = MutableRef.make<ComputeRequestId | null>(null);
      const inspectingVariables = MutableRef.make(false);
      /**
       * During requested shutdown, stdout close/exit are expected rather than lost-session
       * evidence. Keep that distinction armed until shutdown completion is observed.
       */
      const stopping = MutableRef.make(false);
      const eventBytes = MutableRef.make(0);
      const droppingOutput = MutableRef.make(false);
      const stderrTail = MutableRef.make("");
      const pending = new Map<string, PendingResponse>();
      const commandGate = yield* Semaphore.make(1);
      const shutdownGate = yield* Semaphore.make(1);
      const writeGate = yield* Semaphore.make(1);
      /**
       * A bounded queue would suspend the same reader fiber that delivers interrupt-result, making
       * runaway cells unstoppable. Keep the queue unbounded and shed droppable output by byte
       * budget instead.
       */
      const events = yield* Queue.unbounded<WeightedEvent, ComputeTransportError | Cause.Done>();

      const failPending = (error: ComputeTransportError) =>
        Effect.forEach(pending.values(), (entry) => Deferred.fail(entry.deferred, error), {
          discard: true,
        }).pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              pending.clear();
            }),
          ),
        );

      const offer = (event: ComputeTransportEvent) => {
        const byteLength = estimateEventBytes(event);
        MutableRef.set(eventBytes, MutableRef.get(eventBytes) + byteLength);
        return Queue.offer(events, { event, byteLength }).pipe(Effect.asVoid);
      };

      /**
       * Drop output/diagnostics with a truncation marker under pressure, but always queue lifecycle
       * facts. Losing ready/accepted/completed/restarted/lost can strand consumers forever, so
       * their budget is a target rather than a hard ceiling.
       */
      const emit = (event: ComputeTransportEvent): Effect.Effect<void, ComputeTransportError> =>
        Effect.suspend(() => {
          if (MutableRef.get(closed) || MutableRef.get(lost)) return Effect.void;
          if (event._tag !== "output" && event._tag !== "runtime-error") return offer(event);
          const overBudget =
            MutableRef.get(eventBytes) + estimateEventBytes(event) > maxEventQueueBytes;
          if (!overBudget && !MutableRef.get(droppingOutput)) return offer(event);
          // One marker per episode: repeating it for every dropped chunk would
          // replace the output the user lost with noise about losing it.
          if (MutableRef.get(droppingOutput)) return Effect.void;
          MutableRef.set(droppingOutput, true);
          const sequence = event._tag === "output" ? event.output.sequence : event.sequence;
          const observedAt = event._tag === "output" ? event.output.observedAt : event.observedAt;
          return offer({
            _tag: "output",
            requestId: event.requestId,
            generation: event.generation,
            output: {
              _tag: "system",
              sequence,
              observedAt,
              event: "output-truncated",
              detail: "Output was dropped because the consumer fell behind.",
            },
            image: null,
            resources: [],
          });
        });

      /**
       * Capture exit shape and bridge stderr together before either disappears. Trim the diagnostic
       * tail rather than its newest end so the latest explanation survives.
       */
      const lostReason = (error: ComputeTransportError): string => {
        const tail = MutableRef.get(stderrTail).trim();
        if (tail === "") return error.message.slice(0, MAX_LOST_REASON_LENGTH);
        const budget = MAX_LOST_REASON_LENGTH - error.message.length - 1;
        if (budget <= 0) return error.message.slice(0, MAX_LOST_REASON_LENGTH);
        return `${error.message}\n${tail.slice(Math.max(0, tail.length - budget))}`;
      };

      const lose = (error: ComputeTransportError) =>
        Effect.suspend(() => {
          if (MutableRef.get(lost) || MutableRef.get(closed)) return Effect.void;
          if (MutableRef.get(stopping)) {
            // Suppress lost during requested shutdown, but fail pending replies immediately so
            // shutdown can settle instead of waiting a full timeout on an already-closed bridge.
            return failPending(error).pipe(Effect.ignore);
          }
          MutableRef.set(lost, true);
          const reason = lostReason(error);
          const lostEvent: ComputeTransportEvent = { _tag: "lost", reason };
          const byteLength = estimateEventBytes(lostEvent);
          // A command waiting on the bridge, the startup handshake above all, reports this failure
          // instead of the event stream, so it carries the bridge's stderr too: that is where a
          // kernel that could not start explains why.
          const problem = computeRuntimeProblem(error);
          const answer = transportError(error.operation, reason, error.cause);
          return failPending(
            problem === undefined ? answer : markComputeFailure(answer, { problem }),
          ).pipe(
            Effect.andThen(Queue.offer(events, { event: lostEvent, byteLength })),
            Effect.andThen(Queue.fail(events, error)),
            Effect.andThen(cleanupOwnedProcess("shutdown").pipe(Effect.ignore)),
            Effect.asVoid,
          );
        });

      /**
       * Every failure names the command that was in flight, not the machinery
       * that noticed. A caller deciding whether to retry, restart or give up
       * reads `operation`, and "receive" would tell it only that some reply
       * never came.
       */
      const registerResponse = Effect.fn("ComputeBridgeTransport.registerResponse")(function* (
        operation: ComputeTransportError["operation"],
        type: BridgeMessage["type"],
        requestId: ComputeRequestId | null,
        expectedGeneration: ComputeSessionGeneration,
      ) {
        const key = pendingKey(type, requestId, expectedGeneration);
        if (pending.has(key)) {
          return yield* transportError(operation, `A response waiter already exists for ${type}.`);
        }
        const deferred = yield* Deferred.make<BridgeMessage, ComputeTransportError>();
        pending.set(key, { type, requestId, generation: expectedGeneration, deferred });
        return {
          await: (timeoutMs: number) =>
            Deferred.await(deferred).pipe(
              Effect.timeoutOrElse({
                duration: timeoutMs,
                orElse: () =>
                  Effect.fail(
                    startProblem("start-timeout", operation, `Timed out waiting for ${type}.`),
                  ),
              }),
              Effect.ensuring(
                Effect.sync(() => {
                  pending.delete(key);
                }),
              ),
            ),
          remove: Effect.sync(() => {
            pending.delete(key);
          }),
        };
      });

      const resolveResponse = (message: BridgeMessage) => {
        const key = pendingKey(message.type, message.requestId, message.generation);
        const entry = pending.get(key);
        return entry === undefined
          ? Effect.void
          : Deferred.succeed(entry.deferred, message).pipe(Effect.asVoid);
      };

      const timestamp = DateTime.now.pipe(Effect.map(DateTime.formatIso));

      /** Emit one output of `message`'s request; most outputs carry no image or resources. */
      const emitOutput = (
        message: BridgeMessage,
        output: ComputeOutput,
        attachments: Pick<OutputEvent, "image" | "resources"> = { image: null, resources: [] },
      ) =>
        emit({
          _tag: "output",
          requestId: message.requestId,
          generation: message.generation,
          output,
          ...attachments,
        });

      /** Tell the user part of `message`'s output was not kept, and why. */
      const emitTruncated = (message: BridgeMessage, detail: string) =>
        timestamp.pipe(
          Effect.flatMap((observedAt) =>
            emitOutput(message, {
              _tag: "system",
              sequence: message.sequence,
              observedAt,
              event: "output-truncated",
              detail,
            }),
          ),
        );

      const mapBridgeMessage = Effect.fn("ComputeBridgeTransport.mapBridgeMessage")(function* (
        message: BridgeMessage,
      ) {
        const responseOnly = new Set<BridgeMessage["type"]>([
          "hello-ack",
          "kernel-ready",
          "interrupt-result",
          "variables",
          "table",
          "restarted",
          "shutdown-complete",
        ]);
        if (
          responseOnly.has(message.type) &&
          !pending.has(pendingKey(message.type, message.requestId, message.generation))
        ) {
          return yield* transportError("receive", `Bridge sent unsolicited ${message.type}.`);
        }
        switch (message.type) {
          case "accepted": {
            if (MutableRef.get(activeRequestId) !== message.requestId) {
              return yield* transportError("receive", "Bridge accepted an unknown execution.");
            }
            yield* emit({
              _tag: "accepted",
              requestId: message.requestId!,
              generation: message.generation,
            });
            break;
          }

          case "stream": {
            const payload = message.payload as { stream: "stdout" | "stderr"; text: string };
            yield* emitOutput(message, {
              _tag: "stream",
              sequence: message.sequence,
              observedAt: yield* timestamp,
              stream: payload.stream,
              text: payload.text,
            });
            break;
          }

          case "display": {
            const payload = message.payload as DisplayPayload;
            if ("kind" in payload) {
              if (payload.kind === "clear-output") {
                yield* emitOutput(message, {
                  _tag: "clear-output",
                  sequence: message.sequence,
                  observedAt: yield* timestamp,
                  wait: payload.wait,
                });
                break;
              }
              const materialized = materializeRichDisplay(payload);
              if (typeof materialized === "string") {
                yield* emitTruncated(message, materialized);
                break;
              }
              const common = {
                sequence: message.sequence,
                observedAt: yield* timestamp,
                bundle: materialized.bundle,
              };
              const output =
                payload.kind === "display-data"
                  ? {
                      _tag: "display-data" as const,
                      ...common,
                      displayId: payload.displayId,
                    }
                  : payload.kind === "execute-result"
                    ? {
                        _tag: "execute-result" as const,
                        ...common,
                        executionCount: payload.executionCount,
                      }
                    : {
                        _tag: "display-update" as const,
                        ...common,
                        displayId: payload.displayId,
                      };
              yield* emitOutput(message, output, {
                image: null,
                resources: materialized.resources,
              });
              if (materialized.warning !== null) {
                yield* emitTruncated(message, materialized.warning);
              }
              break;
            }
            if (payload.mediaType === "text/plain") {
              yield* emitOutput(message, {
                _tag: "stream",
                sequence: message.sequence,
                observedAt: yield* timestamp,
                stream: "stdout",
                text: payload.text,
              });
              break;
            }
            const imageBytes =
              payload.mediaType === "image/png"
                ? decodePngPayload(payload.data)
                : decodeSvgPayload(payload.data);
            if (typeof imageBytes === "string") {
              yield* emitTruncated(message, imageBytes);
              break;
            }
            const dimensions =
              payload.mediaType === "image/png"
                ? inspectComputeStaticImage("image/png", imageBytes)
                : null;
            const hash = NodeCrypto.createHash("sha256").update(imageBytes).digest("hex");
            yield* emitOutput(
              message,
              {
                _tag: "image",
                sequence: message.sequence,
                observedAt: yield* timestamp,
                mediaType: payload.mediaType,
                contentHash: `sha256:${hash}`,
                byteLength: imageBytes.byteLength,
                width: dimensions?.width ?? null,
                height: dimensions?.height ?? null,
                origin: { _tag: "runtime-display" },
              },
              { image: { bytes: imageBytes }, resources: [] },
            );
            break;
          }

          case "error": {
            const payload = message.payload as ErrorPayload;
            yield* emit({
              _tag: "runtime-error",
              sequence: message.sequence,
              observedAt: yield* timestamp,
              requestId: message.requestId,
              generation: message.generation,
              report: payload,
            });
            break;
          }

          case "warning": {
            const payload = message.payload as WarningPayload;
            yield* emitOutput(message, {
              _tag: "system",
              sequence: message.sequence,
              observedAt: yield* timestamp,
              event: payload.code,
              detail: payload.detail,
            });
            break;
          }

          case "execution-complete": {
            if (MutableRef.get(activeRequestId) !== message.requestId) {
              return yield* transportError("receive", "Bridge completed an unknown execution.");
            }
            const payload = message.payload as ExecutionCompletePayload;
            yield* emit({
              _tag: "completed",
              sequence: message.sequence,
              observedAt: yield* timestamp,
              requestId: message.requestId!,
              generation: message.generation,
              outcome: payload.outcome,
              ...(typeof payload.executionCount === "number"
                ? { executionCount: payload.executionCount }
                : {}),
              ...(payload.writes === undefined ? {} : { writes: payload.writes }),
            });
            MutableRef.set(activeRequestId, null);
            break;
          }

          case "restarted": {
            // The generation comes from the envelope, which `validateInbound`
            // has already checked advances by exactly one. A copy in the
            // payload would be a second source of truth that could disagree
            // with the one the sequence and identity checks ran against.
            const payload = message.payload as { kernelPid: number | null };
            const previous = MutableRef.get(runtimeIdentity);
            if (previous === null) {
              return yield* transportError(
                "receive",
                "Restart arrived before runtime identity was established.",
              );
            }
            const runtime = { ...previous, runtimeProcessId: payload.kernelPid };
            MutableRef.set(generation, message.generation);
            MutableRef.set(runtimeIdentity, runtime);
            MutableRef.set(transitioning, false);
            yield* emit({ _tag: "restarted", generation: message.generation, runtime });
            break;
          }

          case "fatal": {
            const payload = message.payload as { reason: string };
            return yield* startProblem("kernel-failed", "receive", payload.reason);
          }
        }

        yield* resolveResponse(message);
      });

      const validateInbound = Effect.fn("ComputeBridgeTransport.validateInbound")(function* (
        message: BridgeMessage,
      ) {
        if (message.sessionId !== request.sessionId) {
          return yield* transportError("receive", "Bridge session identity changed.");
        }
        const current = MutableRef.get(generation);
        const expected =
          message.type === "restarted" ? nextComputeSessionGeneration(current) : current;
        if (message.generation !== expected) {
          return yield* transportError(
            "receive",
            `Expected bridge generation ${expected}, received ${message.generation}.`,
          );
        }
        return message;
      });

      const isTransportError = Schema.is(ComputeTransportError);
      const readStdout = Stream.runForEach(handle.stdout, (chunk) =>
        Effect.gen(function* () {
          const frames = yield* decoder.push(chunk);
          for (const frame of frames) {
            const envelope = yield* decodeComputeProtocolMessage(frame);
            yield* requireSupportedProtocolVersion(envelope);
            const bridgeMessage = yield* decodeBridgeMessage(envelope, "bridge-to-server");
            yield* validateBridgeSequence(inboundSequence, bridgeMessage);
            yield* validateInbound(bridgeMessage);
            yield* mapBridgeMessage(bridgeMessage);
          }
        }).pipe(
          Effect.mapError((cause) =>
            isTransportError(cause)
              ? cause
              : transportError("receive", "Bridge protocol failed.", cause),
          ),
        ),
      ).pipe(
        Effect.mapError((cause) =>
          isTransportError(cause)
            ? cause
            : transportError("receive", "Bridge stdout failed.", cause),
        ),
        Effect.andThen(
          decoder.finish.pipe(
            Effect.mapError((cause) =>
              transportError("receive", "Bridge stdout ended with a partial frame.", cause),
            ),
          ),
        ),
        Effect.andThen(
          Effect.suspend(() =>
            MutableRef.get(closed) || MutableRef.get(stopping)
              ? Effect.void
              : Effect.fail(
                  startProblem("start-exited", "receive", "Bridge stdout closed unexpectedly."),
                ),
          ),
        ),
        Effect.catch((error) => lose(error)),
      );
      yield* Effect.forkScoped(readStdout);

      yield* Stream.runForEach(handle.stderr, (chunk) =>
        Effect.suspend(() => {
          const text = new TextDecoder().decode(chunk);
          MutableRef.set(stderrTail, boundedTail(MutableRef.get(stderrTail) + text));
          const start = MutableRef.get(kernelStart);
          if (start === null) return Effect.void;
          MutableRef.set(kernelStart, { ...start, stderr: boundedTail(start.stderr + text) });
          // ipykernel can hang on its way out of this error, waiting to close the ports it did
          // bind. The bridge then sees a live kernel until the startup budget is spent.
          return takenPort() === "own"
            ? lose(
                startProblem(
                  "ports-taken",
                  "handshake",
                  "Another program took a port this kernel needs.",
                ),
              )
            : Effect.void;
        }),
      ).pipe(Effect.ignore, Effect.forkScoped);

      yield* handle.exitCode.pipe(
        Effect.flatMap((code) =>
          Effect.suspend(() =>
            MutableRef.get(closed) || MutableRef.get(stopping)
              ? Effect.void
              : lose(
                  startProblem(
                    "start-exited",
                    "receive",
                    `Bridge process exited unexpectedly with code ${code}.`,
                  ),
                ),
          ),
        ),
        Effect.catch((cause) =>
          Effect.suspend(() =>
            MutableRef.get(closed) || MutableRef.get(stopping)
              ? Effect.void
              : lose(startProblem("start-exited", "receive", "Bridge process terminated.", cause)),
          ),
        ),
        Effect.forkScoped,
      );

      /**
       * Hold writeGate across sequence allocation and the full frame write so bytes and sequence
       * cannot interleave. It is separate from round-trip commandGate, allowing execute to remain
       * atomic without waiting for restart.
       */
      const sendCommand = (
        operation: ComputeTransportError["operation"],
        type: string,
        payload: unknown,
        expectedGeneration: ComputeSessionGeneration,
        requestId: ComputeRequestId | null = null,
      ) =>
        writeGate.withPermits(1)(
          Effect.gen(function* () {
            if (
              MutableRef.get(closed) ||
              MutableRef.get(lost) ||
              (type !== "shutdown" && MutableRef.get(stopping))
            ) {
              return yield* transportError(
                operation,
                "The runtime is stopping or no longer reachable.",
              );
            }
            const sequence = MutableRef.get(outboundSequence);
            MutableRef.set(outboundSequence, sequence + 1);
            const frame = yield* encodeComputeProtocolMessage({
              protocolVersion: COMPUTE_PROTOCOL_VERSION,
              type,
              sessionId: request.sessionId,
              generation: expectedGeneration,
              requestId,
              sequence,
              payload,
            }).pipe(
              Effect.mapError((cause) =>
                transportError(operation, "Failed to encode bridge command.", cause),
              ),
            );
            yield* handle
              .write(frame)
              .pipe(
                Effect.mapError((cause) =>
                  transportError(operation, "Failed to send bridge command.", cause),
                ),
              );
          }),
        );

      const requestResponse = Effect.fn("ComputeBridgeTransport.requestResponse")(function* (
        operation: ComputeTransportError["operation"],
        command: {
          readonly type: string;
          readonly payload: unknown;
          readonly generation: ComputeSessionGeneration;
          readonly requestId?: ComputeRequestId | null;
        },
        response: {
          readonly type: BridgeMessage["type"];
          readonly generation: ComputeSessionGeneration;
          readonly requestId?: ComputeRequestId | null;
        },
        timeoutMs: number,
      ) {
        const waiter = yield* registerResponse(
          operation,
          response.type,
          response.requestId ?? null,
          response.generation,
        );
        yield* sendCommand(
          operation,
          command.type,
          command.payload,
          command.generation,
          command.requestId ?? null,
        ).pipe(Effect.onError(() => waiter.remove));
        return yield* waiter.await(timeoutMs);
      });

      /**
       * Spend one startup deadline across both round trips. Separate full budgets exceed the
       * promised bound; an outer racing timer makes diagnostics nondeterministic. Let the stalled
       * step report the remaining-budget timeout.
       */
      const remainingStartupMs = Clock.currentTimeMillis.pipe(
        Effect.flatMap((now) =>
          now < startupDeadline
            ? Effect.succeed(startupDeadline - now)
            : Effect.fail(startProblem("start-timeout", "handshake", "Startup ran out of time.")),
        ),
      );

      const handshake = commandGate
        .withPermits(1)(
          Effect.gen(function* () {
            const ack = yield* requestResponse(
              "handshake",
              {
                type: "hello",
                generation: request.generation,
                payload: {
                  buildId: "scient-server",
                  frameLimit: 16 * 1024 * 1024,
                  requiredCapabilities: [...request.requiredCapabilities],
                  ownerToken,
                },
              },
              { type: "hello-ack", generation: request.generation },
              yield* remainingStartupMs,
            );
            const ackPayload = ack.payload as HelloAckPayload;
            if (ackPayload.ownerToken !== ownerToken) {
              return yield* startProblem("bridge-mismatch", "handshake", "Owner token mismatch.");
            }
            // On Windows a virtual environment's python.exe is a launcher that starts the real
            // Python, so the two processes differ. The owner token above still proves the peer.
            if (ackPayload.platform !== "win32" && ackPayload.pid !== handle.pid) {
              return yield* startProblem("bridge-mismatch", "handshake", "Bridge PID mismatch.");
            }
            if (!hasCapabilities(ackPayload.capabilities, request.requiredCapabilities)) {
              return yield* startProblem(
                "bridge-mismatch",
                "handshake",
                "Bridge capabilities are incomplete.",
              );
            }

            // The reservations stay bound until the bridge is authenticated.
            // Protection was registered while the ports were reserved, so from this
            // handoff onward the scanner can never race the private protocol.
            if (endpointLease !== null) {
              yield* endpointLease.handoff;
              MutableRef.set(kernelStart, { platform: ackPayload.platform, stderr: "" });
            }

            const ready = yield* requestResponse(
              "handshake",
              {
                type: "start-kernel",
                generation: request.generation,
                payload: {
                  workingDirectory: request.launch.cwd,
                  kernel: request.launch.kernel ?? null,
                  ...(endpointLease === null ? {} : { kernelPorts: endpointLease.ports }),
                },
              },
              { type: "kernel-ready", generation: request.generation },
              yield* remainingStartupMs,
            );
            const payload = ready.payload as KernelReadyPayload;
            if (payload.protocolVersion !== COMPUTE_PROTOCOL_VERSION) {
              return yield* transportError("handshake", "Kernel protocol version mismatch.");
            }
            const expectedLanguage = request.launch.kernel?.language ?? request.languageId;
            // Installed kernels name their language in either case ("Rust", "rust").
            if (payload.languageId.toLowerCase() !== expectedLanguage.toLowerCase()) {
              return yield* transportError(
                "handshake",
                `Expected language '${expectedLanguage}', received '${payload.languageId}'.`,
              );
            }
            if (!hasCapabilities(payload.capabilities, request.requiredCapabilities)) {
              return yield* transportError("handshake", "Kernel capabilities are incomplete.");
            }
            const runtime: ComputeRuntimeIdentity = {
              languageId: request.languageId,
              transportKind: ComputeTransportKind.make(request.transportKind),
              protocolVersion: payload.protocolVersion,
              languageVersion: payload.languageVersion,
              platform: ackPayload.platform,
              transportProcessId: ackPayload.pid,
              runtimeProcessId: payload.kernelPid,
            };
            MutableRef.set(runtimeIdentity, runtime);
            MutableRef.set(kernelStart, null);
            yield* emit({
              _tag: "ready",
              runtime,
              capabilities: payload.capabilities,
              ...(payload.packageEvidence === undefined
                ? {}
                : { packageEvidence: payload.packageEvidence }),
            });
          }),
        )
        .pipe(
          Effect.catch((error) =>
            Effect.exit(cleanupOwnedProcess("handshake")).pipe(
              Effect.flatMap((cleanup) =>
                Effect.fail(
                  Exit.isSuccess(cleanup) && MutableRef.get(kernelGone) && takenPort() !== null
                    ? new KernelPortsTaken({ error })
                    : error,
                ),
              ),
            ),
          ),
        );
      yield* handshake;

      const ensureGeneration = (
        operation: ComputeTransportError["operation"],
        expected: ComputeSessionGeneration,
      ) =>
        Effect.suspend(() => {
          if (MutableRef.get(closed) || MutableRef.get(lost)) {
            return Effect.fail(transportError(operation, "The runtime is no longer reachable."));
          }
          if (operation !== "shutdown" && MutableRef.get(stopping)) {
            return Effect.fail(transportError(operation, "The runtime is stopping."));
          }
          const current = MutableRef.get(generation);
          return expected === current
            ? Effect.void
            : Effect.fail(
                transportError(
                  operation,
                  `The command expected generation ${expected}, but the session is at generation ${current}.`,
                ),
              );
        });

      /**
       * Keep execute outside commandGate: waiting behind restart only delays an inevitable
       * stale-generation refusal. writeGate still orders it atomically against other executions.
       */
      const afterInspections: Effect.Effect<void> = Effect.suspend(() =>
        MutableRef.get(inspectingVariables)
          ? commandGate.withPermits(1)(Effect.void).pipe(Effect.andThen(afterInspections))
          : Effect.void,
      );
      const execute: ComputeChannel["execute"] = (executeRequest) =>
        // Reading variables is brief, so a run waits for it instead of being refused.
        afterInspections.pipe(
          Effect.andThen(
            Effect.suspend(() => {
              if (MutableRef.get(transitioning)) {
                return Effect.fail(
                  transportError("execute", "The runtime is changing generation."),
                );
              }
              if (MutableRef.get(activeRequestId) !== null) {
                return Effect.fail(transportError("execute", "An execution is already active."));
              }
              if (estimateTextBytes(executeRequest.code) > 1024 * 1024) {
                return Effect.fail(
                  transportError("execute", "Execution code exceeds the 1048576 byte limit."),
                );
              }
              MutableRef.set(activeRequestId, executeRequest.requestId);
              return ensureGeneration("execute", executeRequest.expectedGeneration).pipe(
                Effect.andThen(
                  sendCommand(
                    "execute",
                    "execute",
                    {
                      code: executeRequest.code,
                      silent: false,
                      storeHistory: true,
                      ...(executeRequest.sourceContext === undefined
                        ? {}
                        : {
                            sourceContext: executeRequest.sourceContext,
                          }),
                    },
                    executeRequest.expectedGeneration,
                    executeRequest.requestId,
                  ),
                ),
                Effect.tapError(() =>
                  Effect.sync(() => {
                    MutableRef.set(activeRequestId, null);
                  }),
                ),
              );
            }),
          ),
        );

      const interrupt: ComputeChannel["interrupt"] = (interruptRequest) =>
        commandGate.withPermits(1)(
          ensureGeneration("interrupt", interruptRequest.expectedGeneration).pipe(
            Effect.andThen(
              requestResponse(
                "interrupt",
                {
                  type: "interrupt",
                  payload: {},
                  generation: interruptRequest.expectedGeneration,
                  requestId: interruptRequest.requestId,
                },
                {
                  type: "interrupt-result",
                  generation: interruptRequest.expectedGeneration,
                  requestId: interruptRequest.requestId,
                },
                DEFAULT_INTERRUPT_TIMEOUT_MS,
              ),
            ),
            // Rejected/timeout interrupts mean execution survived and may need restart escalation.
            // Return typed outcomes rather than collapsing them into broken-pipe errors.
            Effect.map(
              (message) => (message.payload as { result: ComputeInterruptOutcome }).result,
            ),
          ),
        );

      /**
       * Variables and table reads share one shape: refuse while the runtime is busy or changing
       * generation, and hold `inspectingVariables` for the round trip.
       */
      const inspectNamespace = <A>(
        operation: "variables" | "table",
        inspectRequest: {
          readonly requestId: ComputeRequestId;
          readonly expectedGeneration: ComputeSessionGeneration;
        },
        command: {
          readonly type: "inspect-variables" | "inspect-table";
          readonly payload: unknown;
        },
        timeoutMs: number,
        decode: (message: BridgeMessage) => Effect.Effect<A, ComputeTransportError>,
      ) =>
        commandGate.withPermits(1)(
          Effect.suspend(() => {
            if (MutableRef.get(transitioning)) {
              return Effect.fail(transportError(operation, "The runtime is changing generation."));
            }
            if (MutableRef.get(activeRequestId) !== null) {
              return Effect.fail(transportError(operation, "An execution is already active."));
            }
            MutableRef.set(inspectingVariables, true);
            return ensureGeneration(operation, inspectRequest.expectedGeneration).pipe(
              Effect.andThen(
                requestResponse(
                  operation,
                  {
                    ...command,
                    generation: inspectRequest.expectedGeneration,
                    requestId: inspectRequest.requestId,
                  },
                  {
                    type: operation,
                    generation: inspectRequest.expectedGeneration,
                    requestId: inspectRequest.requestId,
                  },
                  timeoutMs,
                ),
              ),
              Effect.flatMap(decode),
              Effect.ensuring(
                Effect.sync(() => {
                  MutableRef.set(inspectingVariables, false);
                }),
              ),
            );
          }),
        );

      const inspectVariables: ComputeChannel["inspectVariables"] = (variablesRequest) =>
        inspectNamespace(
          "variables",
          variablesRequest,
          { type: "inspect-variables", payload: {} },
          DEFAULT_VARIABLES_TIMEOUT_MS,
          (message) => {
            const payload = message.payload as VariablesPayload;
            return payload.error === null
              ? Effect.succeed({
                  generation: variablesRequest.expectedGeneration,
                  variables: payload.variables,
                  truncated: payload.truncated,
                } satisfies ComputeVariableSnapshot)
              : Effect.fail(transportError("variables", payload.error));
          },
        );

      const inspectTable: ComputeChannel["inspectTable"] = (tableRequest) =>
        inspectNamespace(
          "table",
          tableRequest,
          {
            type: "inspect-table",
            payload: {
              name: tableRequest.name,
              query: tableRequest.query,
              ...(tableRequest.profile === undefined ? {} : { profile: tableRequest.profile }),
            },
          },
          DEFAULT_TABLE_TIMEOUT_MS,
          (message) => {
            const payload = message.payload as TablePayload;
            return payload.table === null
              ? Effect.fail(
                  transportError("table", payload.error ?? "The table could not be read."),
                )
              : Effect.succeed(payload.table);
          },
        );

      const restart: ComputeChannel["restart"] = (restartRequest) =>
        commandGate.withPermits(1)(
          ensureGeneration("restart", restartRequest.expectedGeneration).pipe(
            Effect.andThen(
              Effect.suspend(() =>
                restartRequest.nextGeneration ===
                nextComputeSessionGeneration(restartRequest.expectedGeneration)
                  ? Effect.void
                  : Effect.fail(
                      transportError(
                        "restart",
                        "Restart must advance exactly one session generation.",
                      ),
                    ),
              ),
            ),
            Effect.andThen(
              Effect.sync(() => {
                MutableRef.set(transitioning, true);
              }),
            ),
            Effect.andThen(
              requestResponse(
                "restart",
                {
                  type: "restart",
                  payload: { nextGeneration: restartRequest.nextGeneration },
                  generation: restartRequest.expectedGeneration,
                },
                { type: "restarted", generation: restartRequest.nextGeneration },
                startupTimeoutMs,
              ).pipe(Effect.tapError((error) => lose(error))),
            ),
            Effect.asVoid,
          ),
        );

      const shutdown: ComputeChannel["shutdown"] = (shutdownRequest) =>
        // Shutdown has its own bounded round trip; a slow restart cannot monopolize Stop.
        Effect.suspend(() => {
          if (MutableRef.get(closed)) return Effect.void;
          return ensureGeneration("shutdown", shutdownRequest.expectedGeneration).pipe(
            // Arm shutdown intent before sending: close/exit watchers can run before
            // shutdown-complete arrives. Clear it on round-trip failure so genuine loss reporting
            // resumes.
            Effect.andThen(
              Effect.sync(() => {
                MutableRef.set(stopping, true);
              }),
            ),
            Effect.andThen(
              requestResponse(
                "shutdown",
                {
                  type: "shutdown",
                  payload: {},
                  generation: shutdownRequest.expectedGeneration,
                },
                {
                  type: "shutdown-complete",
                  generation: shutdownRequest.expectedGeneration,
                },
                DEFAULT_SHUTDOWN_TIMEOUT_MS,
              ).pipe(
                // A shutdown without a reply is not clean. Withdraw intent and emit lost while the
                // failure reason is still known, or event consumers could wait forever for terminal
                // evidence.
                Effect.tapError((error) =>
                  Effect.sync(() => {
                    MutableRef.set(stopping, false);
                  }).pipe(Effect.andThen(lose(error))),
                ),
              ),
            ),
            Effect.andThen(
              cleanupOwnedProcess("shutdown").pipe(
                Effect.tapError((error) =>
                  Effect.sync(() => {
                    MutableRef.set(stopping, false);
                  }).pipe(Effect.andThen(lose(error))),
                ),
              ),
            ),
            Effect.andThen(
              Effect.sync(() => {
                MutableRef.set(closed, true);
              }),
            ),
            Effect.andThen(Queue.end(events)),
            Effect.asVoid,
          );
        }).pipe(shutdownGate.withPermits(1));

      yield* Effect.addFinalizer(() =>
        Effect.gen(function* () {
          // Reuse shutdown so protocol-close ordering has one owner. Bound and ignore failed/slow
          // goodbye during scope close, then tear down the process tree.
          if (!MutableRef.get(lost)) {
            yield* shutdown({ expectedGeneration: MutableRef.get(generation) }).pipe(
              Effect.timeoutOrElse({
                duration: DEFAULT_FINALIZER_SHUTDOWN_MS,
                orElse: () => Effect.void,
              }),
              Effect.ignore,
            );
          }
          MutableRef.set(closed, true);
          yield* failPending(transportError("shutdown", "Transport scope closed.")).pipe(
            Effect.ignore,
          );
          yield* Queue.end(events).pipe(Effect.ignore);
          // The spawn ownership finalizer runs after protocol shutdown. Release endpoint/runtime
          // leases only on proven cleanup; propagate failure through Scope.close so the session
          // retains host capacity.
        }),
      );

      const eventStream = Stream.fromQueue(events).pipe(
        Stream.map((weighted) => {
          const remaining = Math.max(0, MutableRef.get(eventBytes) - weighted.byteLength);
          MutableRef.set(eventBytes, remaining);
          if (MutableRef.get(droppingOutput) && remaining <= resumeEventQueueBytes) {
            MutableRef.set(droppingOutput, false);
          }
          return weighted.event;
        }),
      );

      return {
        events: eventStream,
        execute,
        interrupt,
        inspectVariables,
        inspectTable,
        restart,
        shutdown,
      } satisfies ComputeChannel;
    }),
  };
}
