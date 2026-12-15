import type { ProviderInstanceId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Scope from "effect/Scope";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Semaphore from "effect/Semaphore";

interface RunningSession {
  readonly scope: Scope.Scope;
  readonly requestIdleRelease: Deferred.Deferred<void>;
  readonly closed: Deferred.Deferred<void>;
}

// Executions share `room` and an update drains it. A Semaphore lets a smaller request overtake a
// waiting larger one, so an update first holds `turnstile` and new executions queue behind it.
interface InstanceGate {
  readonly turnstile: Semaphore.Semaphore;
  readonly room: Semaphore.Semaphore;
  readonly sessions: Set<RunningSession>;
}

const ROOM_PERMITS = Number.MAX_SAFE_INTEGER;

export class ProviderInstallationGate extends Context.Service<
  ProviderInstallationGate,
  {
    /** Runs provider work once no update of the instance's installation is running or waiting. */
    readonly execute: <A, E, R>(
      instanceId: ProviderInstanceId,
      effect: Effect.Effect<A, E, R>,
      session?: RunningSession,
    ) => Effect.Effect<A, E, R>;
    /** Runs an installation update after the instances' in-flight work, excluding new work. */
    readonly update: <A, E, R>(
      instanceIds: ReadonlyArray<ProviderInstanceId>,
      effect: Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E, R>;
    // SCIENT-FORK:START — a managed runtime switch never makes running or starting work wait.
    /**
     * Excludes the instances' new work until the scope closes. Answers false, holding nothing,
     * when an update holds one of the gates or work is in flight.
     */
    readonly holdIfIdle: (
      instanceIds: ReadonlyArray<ProviderInstanceId>,
    ) => Effect.Effect<boolean, never, Scope.Scope>;
    // SCIENT-FORK:END
  }
>()("t3/provider/ProviderInstallationGate") {}

export const layer = Layer.sync(ProviderInstallationGate, () => {
  // Instances are few and configured, so their gates are kept for the server's lifetime.
  const gates = new Map<ProviderInstanceId, InstanceGate>();
  const gateFor = (instanceId: ProviderInstanceId) =>
    Effect.sync(() => {
      const existing = gates.get(instanceId);
      if (existing) return existing;
      const gate = {
        turnstile: Semaphore.makeUnsafe(1),
        room: Semaphore.makeUnsafe(ROOM_PERMITS),
        sessions: new Set<RunningSession>(),
      };
      gates.set(instanceId, gate);
      return gate;
    });

  const execute = Effect.fn("ProviderInstallationGate.execute")(function* <A, E, R>(
    instanceId: ProviderInstanceId,
    effect: Effect.Effect<A, E, R>,
    session?: RunningSession,
  ) {
    const gate = yield* gateFor(instanceId);
    yield* gate.turnstile.withPermits(1)(Effect.void);
    return yield* gate.room.withPermit(
      session === undefined
        ? effect
        : Effect.gen(function* () {
            gate.sessions.add(session);
            yield* Scope.addFinalizer(
              session.scope,
              Effect.sync(() => gate.sessions.delete(session)),
            );
            return yield* effect;
          }),
    );
  });

  const update = Effect.fn("ProviderInstallationGate.update")(function* <A, E, R>(
    instanceIds: ReadonlyArray<ProviderInstanceId>,
    effect: Effect.Effect<A, E, R>,
  ) {
    // A stable order keeps two updates that share instances from deadlocking.
    const instanceGates = yield* Effect.forEach(Array.from(new Set(instanceIds)).sort(), gateFor);
    // No launch can register another session while all rooms are held. Wake every idle
    // check before waiting, so a busy session doesn't delay teardown of its siblings.
    const drainSessions = Effect.gen(function* () {
      const sessions = instanceGates.flatMap((gate) => [...gate.sessions]);
      for (const session of sessions)
        yield* Deferred.succeed(session.requestIdleRelease, undefined);
      for (const session of sessions) yield* Deferred.await(session.closed);
    });
    const drained = instanceGates.reduceRight(
      (inner, gate) => gate.room.withPermits(ROOM_PERMITS)(inner),
      Effect.andThen(drainSessions, effect),
    );
    return yield* instanceGates.reduceRight(
      (inner, gate) => gate.turnstile.withPermits(1)(inner),
      drained,
    );
  });

  // SCIENT-FORK:START — see the service's `holdIfIdle`.
  const holdIfIdle = Effect.fn("ProviderInstallationGate.holdIfIdle")(function* (
    instanceIds: ReadonlyArray<ProviderInstanceId>,
  ) {
    const instanceGates = yield* Effect.forEach(Array.from(new Set(instanceIds)).sort(), gateFor);
    const taken: Array<Effect.Effect<unknown>> = [];
    const release = Effect.suspend(() => Effect.forEach(taken, (give) => give, { discard: true }));
    // Nothing here waits, so the permits and their finalizer cannot be separated by an interrupt.
    return yield* Effect.uninterruptible(
      Effect.gen(function* () {
        for (const gate of instanceGates) {
          for (const [semaphore, permits] of [
            [gate.turnstile, 1],
            [gate.room, ROOM_PERMITS],
          ] as const) {
            if (!(yield* semaphore.takeIfAvailable(permits))) {
              yield* release;
              return false;
            }
            taken.push(semaphore.release(permits));
          }
        }
        yield* Effect.addFinalizer(() => release);
        return true;
      }),
    );
  });
  // SCIENT-FORK:END

  return ProviderInstallationGate.of({
    execute,
    update,
    // SCIENT-FORK:START
    holdIfIdle,
    // SCIENT-FORK:END
  });
});
