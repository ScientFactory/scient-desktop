import * as NodeOS from "node:os";
import { ComputeOperationError, type ComputeRequester } from "@scientfactory/compute";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as HostProcess from "@t3tools/shared/HostProcess";

export const DEFAULT_COMPUTE_HOST_CAPACITY = Math.max(
  1,
  Math.min(16, Math.floor(NodeOS.totalmem() / (4 * 1024 ** 3))),
);

/**
 * Who is asking for room. A person's explicit action outranks an agent's idle session; an agent
 * never takes the session another agent is still working in. Unknown callers count as a person.
 */
type ComputeCapacityRequester = ComputeRequester;

export interface ComputeCapacityRequest {
  readonly requester?: ComputeCapacityRequester | undefined;
  /**
   * An agent's one run of a saved script. It never ends a session, which would lose variables; on a
   * full host it may use one slot of its own, so a small computer can still run it.
   */
  readonly oneRun?: boolean | undefined;
}

/** Whether room was made, or how long until an idle agent session has been unused long enough. */
export type ComputeCapacityReclaimed =
  | { readonly ended: true }
  | { readonly ended: false; readonly roomInMs: number | null };

/** Ends idle work to make room for the requester. */
export type ComputeCapacityReclaim = (
  requester: ComputeCapacityRequester,
) => Effect.Effect<ComputeCapacityReclaimed>;

/** Said to an agent when only recently used agent sessions could give way. */
const recentlyUsed = (roomInMs: number) => {
  const minutes = Math.max(1, Math.ceil(roomInMs / 60_000));
  return `The idle agent sessions were used a few minutes ago, so Scient kept them open. Stop a session you no longer need, or try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`;
};

/**
 * A small host admission counter shared by session and native batch execution.
 * It does not schedule work or own processes. The caller releases its lease only
 * after its process scope closes, never merely because a result is terminal.
 */
export class ComputeHostCapacity extends Context.Service<
  ComputeHostCapacity,
  {
    readonly acquire: (
      request?: ComputeCapacityRequest,
    ) => Effect.Effect<Effect.Effect<void>, ComputeOperationError>;
    /** Sets what ends idle work when the host is full. */
    readonly setReclaim: (reclaim: ComputeCapacityReclaim) => Effect.Effect<void>;
  }
>()("t3/scient/compute/ComputeHostCapacity") {}

export const layer = Layer.effect(
  ComputeHostCapacity,
  Effect.gen(function* () {
    const environment = yield* HostProcess.Environment;
    // Resolve once per host service, never at the individual transport's admission.
    const limit = Option.getOrElse(
      Schema.decodeUnknownOption(
        Schema.NumberFromString.check(
          Schema.isInt(),
          Schema.isGreaterThan(0),
          Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
        ),
      )(environment.SCIENT_COMPUTE_MAX_LIVE_SESSIONS),
      () => DEFAULT_COMPUTE_HOST_CAPACITY,
    );
    const leases = new Set<symbol>();
    let oneRunLease: symbol | null = null;
    let reclaim: ComputeCapacityReclaim = () => Effect.succeed({ ended: false, roomInMs: null });
    const full = (advice: string) =>
      new ComputeOperationError({
        operation: "start",
        reason: "capacity-reached",
        message: `This host has ${limit} active or starting compute sessions, tests, or batch runs. ${advice}`,
      });
    const take = Effect.suspend(() => {
      if (leases.size >= limit) return Effect.fail(full("Stop unused work and try again."));
      const lease = Symbol();
      leases.add(lease);
      return Effect.succeed(
        Effect.sync(() => {
          leases.delete(lease);
        }),
      );
    });
    const takeOneRun = (refused: ComputeOperationError) =>
      Effect.suspend(() => {
        if (oneRunLease !== null) return Effect.fail(refused);
        const lease = Symbol();
        oneRunLease = lease;
        return Effect.succeed(
          Effect.sync(() => {
            if (oneRunLease === lease) oneRunLease = null;
          }),
        );
      });
    return ComputeHostCapacity.of({
      acquire: Effect.fn("ComputeHostCapacity.acquire")(function* ({
        requester = "person",
        oneRun = false,
      }: ComputeCapacityRequest = {}) {
        if (oneRun) return yield* take.pipe(Effect.catch(takeOneRun));
        return yield* take.pipe(
          Effect.catch((refused) =>
            Effect.suspend(() => reclaim(requester)).pipe(
              Effect.flatMap((room) =>
                room.ended
                  ? take
                  : Effect.fail(
                      room.roomInMs === null ? refused : full(recentlyUsed(room.roomInMs)),
                    ),
              ),
            ),
          ),
        );
      }),
      setReclaim: Effect.fn("ComputeHostCapacity.setReclaim")(function* (next) {
        yield* Effect.sync(() => {
          reclaim = next;
        });
      }),
    });
  }),
);
