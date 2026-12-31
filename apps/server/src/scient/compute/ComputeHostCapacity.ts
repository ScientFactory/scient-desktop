import * as NodeOS from "node:os";
import { ComputeOperationError, type ComputeRequester } from "@scientfactory/compute";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as HostProcess from "@t3tools/shared/HostProcess";

import { computeCapacityHeld, markComputeFailure } from "../../telemetry/ComputeFailures.ts";

const GIB = 1024 ** 3;

/**
 * One slot per 4 GiB of memory. Firmware and graphics keep some of it, so an 8 GB computer reports
 * a little less; up to 1 GiB missing still counts as the size it was sold with.
 */
export const computeHostSlots = (totalBytes: number) =>
  Math.max(1, Math.min(16, Math.floor((totalBytes + GIB) / (4 * GIB))));

export const DEFAULT_COMPUTE_HOST_CAPACITY = computeHostSlots(NodeOS.totalmem());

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

/**
 * Whether a slot could free within the wait: work that ends by itself, or an idle session that may
 * be closed by then. Consoles and notebooks wait for a person, so they are not waited for.
 */
export function roomMayCome(error: unknown, withinMs: number): boolean {
  if (withinMs <= 0) return false;
  const held = computeCapacityHeld(error);
  if (held === undefined || held.working > 0) return true;
  return held.roomInMs !== null && held.roomInMs <= withinMs;
}

/** Open sessions with nothing to do that keep their slots; every other slot is at work. */
export interface ComputeCapacityHeld {
  /** Agent sessions and script tabs, which give way in time. */
  readonly idle: number;
  /** Consoles and notebooks, which only a person closes. */
  readonly kept: number;
}

/** Said to an agent when only recently used agent sessions could give way. */
const recentlyUsed = (roomInMs: number) => {
  const minutes = Math.max(1, Math.ceil(roomInMs / 60_000));
  return `The idle agent sessions were used a few minutes ago, so Scient kept them open. Stop a session you no longer need, or try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`;
};

/** What holds the slots, for an agent, which cannot see the user's own sessions. */
const holders = (working: number, { idle, kept }: ComputeCapacityHeld) =>
  [
    working === 0 ? [] : [`${working} at work`],
    idle === 0 ? [] : [`${idle} idle`],
    kept === 0
      ? []
      : [`${kept} open ${kept === 1 ? "Console or notebook" : "Consoles or notebooks"}`],
  ]
    .flat()
    .join(", ");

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
    /** Sets what ends idle work when the host is full, and what counts the idle work left open. */
    readonly setReclaim: (
      reclaim: ComputeCapacityReclaim,
      held?: Effect.Effect<ComputeCapacityHeld>,
    ) => Effect.Effect<void>;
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
    let countHeld: Effect.Effect<ComputeCapacityHeld> = Effect.succeed({ idle: 0, kept: 0 });
    const full = Effect.fnUntraced(function* (
      { requester = "person", oneRun = false }: ComputeCapacityRequest,
      roomInMs: number | null,
    ) {
      const held = yield* countHeld;
      // The extra slot, which only another clean run can hold, is at work beside the limit.
      const extra = oneRun && oneRunLease !== null ? 1 : 0;
      const working = Math.max(0, limit - held.idle - held.kept) + extra;
      const onlyKept = working === 0 && held.idle === 0;
      const advice =
        roomInMs !== null
          ? recentlyUsed(roomInMs)
          : requester === "agent" && onlyKept
            ? "Scient does not close a Console or notebook by itself. Ask the user to stop one they no longer need."
            : "Stop unused work and try again.";
      const by = requester === "agent" ? ` (${holders(working, held)})` : "";
      return yield* markComputeFailure(
        new ComputeOperationError({
          operation: "start",
          reason: "capacity-reached",
          message: `This host has ${limit + extra} active or starting compute sessions, tests, or batch runs${by}. ${advice}`,
        }),
        { capacity: { limit, working, ...held, roomInMs } },
      );
    });
    const take = Effect.suspend(() => {
      if (leases.size >= limit) return Effect.succeed(null);
      const lease = Symbol();
      leases.add(lease);
      return Effect.succeed(
        Effect.sync(() => {
          leases.delete(lease);
        }),
      );
    });
    const takeOneRun = Effect.suspend(() => {
      if (oneRunLease !== null) return Effect.succeed(null);
      const lease = Symbol();
      oneRunLease = lease;
      return Effect.succeed(
        Effect.sync(() => {
          if (oneRunLease === lease) oneRunLease = null;
        }),
      );
    });
    return ComputeHostCapacity.of({
      acquire: Effect.fn("ComputeHostCapacity.acquire")(function* (
        request: ComputeCapacityRequest = {},
      ) {
        const free = yield* take;
        if (free !== null) return free;
        if (request.oneRun) return (yield* takeOneRun) ?? (yield* full(request, null));
        const room = yield* Effect.suspend(() => reclaim(request.requester ?? "person"));
        if (!room.ended) return yield* full(request, room.roomInMs);
        return (yield* take) ?? (yield* full(request, null));
      }),
      setReclaim: Effect.fn("ComputeHostCapacity.setReclaim")(function* (next, held) {
        yield* Effect.sync(() => {
          reclaim = next;
          if (held !== undefined) countHeld = held;
        });
      }),
    });
  }),
);
