// @effect-diagnostics nodeBuiltinImport:off -- admission is budgeted for the execution host.
import * as NodeOS from "node:os";
import { ComputeOperationError } from "@scientfactory/compute";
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
export type ComputeCapacityRequester = "person" | "agent";

/** Ends idle work to make room for the requester. It answers whether anything ended. */
export type ComputeCapacityReclaim = (
  requester: ComputeCapacityRequester,
) => Effect.Effect<boolean>;

/**
 * A small host admission counter shared by session and native batch execution.
 * It does not schedule work or own processes. The caller releases its lease only
 * after its process scope closes, never merely because a result is terminal.
 */
export class ComputeHostCapacity extends Context.Service<
  ComputeHostCapacity,
  {
    readonly acquire: (
      requester?: ComputeCapacityRequester,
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
    let reclaim: ComputeCapacityReclaim = () => Effect.succeed(false);
    const take = Effect.suspend(() => {
      if (leases.size >= limit)
        return Effect.fail(
          new ComputeOperationError({
            operation: "start",
            reason: "capacity-reached",
            message: `This host has ${limit} active or starting compute sessions, tests, or batch runs. Stop unused work and try again.`,
          }),
        );
      const lease = Symbol();
      leases.add(lease);
      return Effect.succeed(
        Effect.sync(() => {
          leases.delete(lease);
        }),
      );
    });
    return ComputeHostCapacity.of({
      acquire: Effect.fn("ComputeHostCapacity.acquire")(function* (
        requester: ComputeCapacityRequester = "person",
      ) {
        return yield* take.pipe(
          Effect.catch((full) =>
            Effect.suspend(() => reclaim(requester)).pipe(
              Effect.flatMap((ended) => (ended ? take : Effect.fail(full))),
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
