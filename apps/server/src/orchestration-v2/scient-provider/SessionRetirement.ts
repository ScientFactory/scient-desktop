import * as Cause from "effect/Cause";
import * as Schedule from "effect/Schedule";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import type { ProviderSessionId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  ProviderAdapterInterruptError,
  ProviderAdapterInterruptTimeoutError,
  type ProviderAdapterSessionRuntime,
  type ProviderAdapterInterruptInput,
} from "@t3tools/provider-core/server/ProviderAdapter";

type PumpOwner = {
  readonly runtime: ProviderAdapterSessionRuntime;
  readonly eventPump: {
    readonly fiber: Fiber.Fiber<void, never> | undefined;
    readonly ended: boolean;
  };
  readonly eventConsumer?: { readonly dispose: Effect.Effect<void> };
};

export const disposeRetiredEventConsumer = Effect.fn(
  "SessionRetirement.disposeRetiredEventConsumer",
)(function* (entry: PumpOwner) {
  if (!entry.eventConsumer) return;
  if (entry.eventPump.fiber && !entry.eventPump.ended) entry.eventPump.fiber.interruptUnsafe();
  yield* entry.eventConsumer.dispose;
});

/** A shared provider can still own a turn after the session leaves the registry. */
export const interruptBounded = (input: {
  readonly runtime: ProviderAdapterSessionRuntime;
  readonly request: ProviderAdapterInterruptInput;
  readonly interruptTimeoutMs: number;
}) =>
  input.runtime.interruptTurn(input.request).pipe(
    Effect.timeoutOrElse({
      duration: input.interruptTimeoutMs,
      orElse: () =>
        Effect.fail(
          new ProviderAdapterInterruptTimeoutError({
            driver: input.runtime.driver,
            providerThreadId: input.request.providerThread.id,
            providerTurnId: input.request.providerTurnId,
            timeoutMs: input.interruptTimeoutMs,
          }),
        ),
    }),
  );

/** Join this exact sealed pump only after native interruption has released its permits. */
export const interruptAndJoinRetirement = Effect.fn("SessionRetirement.interruptAndJoinRetirement")(
  function* <E, R>(input: {
    readonly runtime: ProviderAdapterSessionRuntime;
    readonly request: ProviderAdapterInterruptInput;
    readonly readEntry: Effect.Effect<PumpOwner | undefined>;
    readonly closeTimeoutMs: number;
    /** Bounds the native interrupt alone; the pump/close join keeps its own bound. */
    readonly interruptTimeoutMs: number;
    readonly joinRetainedClose: () => Effect.Effect<void, E, R>;
  }) {
    const entry = yield* input.readEntry;
    yield* interruptBounded(input);
    if (input.runtime.providerSession.status !== "stopped") return;
    yield* Effect.gen(function* () {
      if (entry?.runtime === input.runtime && entry.eventPump.fiber)
        yield* Fiber.join(entry.eventPump.fiber).pipe(Effect.timeout(input.closeTimeoutMs));
      yield* input.joinRetainedClose();
    }).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderAdapterInterruptError({
            driver: input.runtime.driver,
            providerThreadId: input.request.providerThread.id,
            providerTurnId: input.request.providerTurnId,
            cause,
          }),
      ),
    );
  },
);

/** The session's process holds configuration, such as a model key, that was since replaced. */
export const isReplacementRequested = (runtime: ProviderAdapterSessionRuntime) =>
  runtime.replacementRequested === undefined
    ? Effect.succeed(false)
    : (runtime.checkReplacement ?? Effect.void).pipe(
        Effect.andThen(Deferred.isDone(runtime.replacementRequested)),
      );

/**
 * Opening snapshots cannot make a known-unusable live owner eligible for reuse. An `idle` owner
 * with replaced configuration is retired too, unless its background work still runs.
 */
export const retireUnusableOwner = Effect.fn("SessionRetirement.retireUnusableOwner")(function* <
  E,
  R,
>(
  runtime: ProviderAdapterSessionRuntime,
  retire: (reason: "runtime_error" | "manual_shutdown") => Effect.Effect<void, E, R>,
  idle?: { readonly hasListeningAgentServer: Effect.Effect<boolean> },
) {
  const status = runtime.providerSession.status;
  if (status !== "error" && status !== "stopped") {
    if (!idle) return false;
    if (!(yield* isReplacementRequested(runtime))) {
      if (!runtime.pluginHooksChanged || !(yield* runtime.pluginHooksChanged)) return false;
      if (yield* idle.hasListeningAgentServer) return false;
    }
    if (yield* runtime.hasPendingBackgroundWork ?? Effect.succeed(false)) return false;
  }
  yield* retire(status === "error" ? "runtime_error" : "manual_shutdown");
  return true;
});

/** Keep physical ownership pending even when logical authority retires on timeout. */
export const makeSessionRetirement = <
  Entry extends PumpOwner & {
    readonly scope: Scope.Closeable;
    readonly idleFiber: Fiber.Fiber<unknown, unknown> | null;
    readonly mcpCredentialIdByThread: ReadonlyMap<ThreadId, string>;
    readonly requestEventPermit: Semaphore.Semaphore;
  },
  E,
  Input extends {
    readonly providerSessionId: ProviderSessionId;
    readonly reason: string;
    readonly cancelIdleFiber?: boolean;
    readonly gracefulSubscribers?: boolean;
    readonly detail?: string;
    readonly onFirstRecordsAttempt?: (exit: Exit.Exit<void, E>) => Effect.Effect<void>;
  },
  Released,
>(steps: {
  readonly closeTimeoutMs: number;
  readonly reclaimCredential: (threadId: ThreadId, credentialId: string) => Effect.Effect<void, E>;
  readonly closeScope: (scope: Scope.Closeable) => Effect.Effect<void, E>;
  readonly cancelIdle: (fiber: Fiber.Fiber<unknown, unknown> | null) => Effect.Effect<void, E>;
  /** Ended and failed subscribers run the released-work cleanup after they drain. */
  readonly endSubscribers: (
    entry: Entry,
    input: Input,
    released: Released,
  ) => Effect.Effect<void, E>;
  readonly closeSubscribers: (entry: Entry) => Effect.Effect<void, E>;
  readonly failSubscribers: (
    entry: Entry,
    detail: string,
    input: Input,
    released: Released,
  ) => Effect.Effect<void, E>;
  readonly releaseConsumer: (entry: Entry) => Effect.Effect<void, E>;
  readonly writeSession: (entry: Entry, input: Input) => Effect.Effect<void, E>;
  readonly writeRequests: (entry: Entry, input: Input) => Effect.Effect<void, E>;
  /** Background work the released process left on its threads; it cannot fail. */
  readonly readReleasedWork: (entry: Entry, input: Input) => Effect.Effect<Released>;
  readonly writeReleasedWork: (released: Released, input: Input) => Effect.Effect<void, E>;
}) =>
  Effect.fnUntraced(function* (entry: Entry, input: Input) {
    const retireCredentials = Effect.forEach(
      entry.mcpCredentialIdByThread,
      ([threadId, credentialId]) => steps.reclaimCredential(threadId, credentialId),
      { discard: true },
    );
    // Read as soon as the session left the live map, before its process
    // closes: a replacement with the same id may report work of its own later.
    const releasedWork = yield* steps.readReleasedWork(entry, input);
    // Physical cleanup starts before any idle/subscriber join can park it.
    const physicalClose = yield* steps
      .closeScope(entry.scope)
      .pipe(Effect.exit, Effect.forkDetach({ startImmediately: true }));
    yield* Effect.acquireUseRelease(
      Effect.void,
      () =>
        Effect.gen(function* () {
          if (input.cancelIdleFiber !== false) yield* steps.cancelIdle(entry.idleFiber);
          if (input.gracefulSubscribers === true)
            yield* steps.endSubscribers(entry, input, releasedWork);
          else if (input.reason === "server_shutdown") yield* steps.closeSubscribers(entry);
          else
            yield* steps.failSubscribers(
              entry,
              input.detail ?? `Provider session released: ${input.reason}.`,
              input,
              releasedWork,
            );
          const observed = yield* Fiber.join(physicalClose).pipe(
            Effect.timeoutOption(steps.closeTimeoutMs),
          );
          if (Option.isNone(observed))
            yield* Effect.logWarning("orchestration-v2.provider-session-scope-close-timeout", {
              providerSessionId: input.providerSessionId,
              reason: input.reason,
              timeoutMs: steps.closeTimeoutMs,
            });
          yield* steps.releaseConsumer(entry);
          yield* retireCredentials;
          let firstRecordsAttempt = true;
          const recordAttempt = Effect.all(
            [
              Effect.exit(steps.writeSession(entry, input)),
              Effect.exit(
                steps.writeRequests(entry, input).pipe(entry.requestEventPermit.withPermits(1)),
              ),
              Effect.exit(steps.writeReleasedWork(releasedWork, input)),
            ],
            { concurrency: 1 },
          ).pipe(
            Effect.flatMap((exits) => {
              const failures = exits.filter(Exit.isFailure);
              return failures.length === 0
                ? Effect.void
                : Effect.failCause(
                    failures
                      .slice(1)
                      .reduce(
                        (combined, exit) => Cause.combine(combined, exit.cause),
                        failures[0]!.cause,
                      ),
                  );
            }),
          );
          yield* Effect.suspend(() =>
            Effect.exit(recordAttempt).pipe(
              Effect.tap((exit) => {
                if (!firstRecordsAttempt) return Effect.void;
                firstRecordsAttempt = false;
                return input.onFirstRecordsAttempt?.(exit) ?? Effect.void;
              }),
              Effect.flatMap((exit): Effect.Effect<void, E | Cause.Cause<E>> => {
                if (Exit.isSuccess(exit)) return Effect.void;
                if (Cause.hasInterruptsOnly(exit.cause)) return Effect.failCause(exit.cause);
                return Effect.logWarning(
                  "orchestration-v2.provider-session-release-records-failed",
                  {
                    providerSessionId: input.providerSessionId,
                    cause: exit.cause,
                  },
                ).pipe(Effect.andThen(Effect.fail(exit.cause)));
              }),
              Effect.retry({
                schedule: Schedule.exponential("1 second").pipe(
                  Schedule.modifyDelay(({ duration }) =>
                    Effect.succeed(Duration.min(duration, Duration.seconds(30))),
                  ),
                ),
              }),
              Effect.orDie,
            ),
          );
          // A timeout retires logical authority; this same physical close remains owned.
          const result = Option.isSome(observed)
            ? observed.value
            : yield* Fiber.join(physicalClose);
          if (Option.isNone(observed))
            yield* Effect.logInfo("orchestration-v2.provider-session-scope-close-finished-late", {
              providerSessionId: input.providerSessionId,
              reason: input.reason,
              outcome: result._tag,
            });
          if (Exit.isFailure(result)) return yield* Effect.failCause(result.cause);
        }),
      () =>
        Effect.gen(function* () {
          yield* steps.releaseConsumer(entry);
          // Credential revocation is not confirmation that the process exited.
          yield* retireCredentials;
        }),
    );
  });
