import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";

import { roomMayCome } from "../../../scient/compute/ComputeHostCapacity.ts";

const ROOM_CHECK_MS = 1_000;

/** Elapsed time that a correction of the computer's clock cannot stretch. */
const monotonicMs = Effect.map(Clock.monotonicTimeNanos, (nanos) => Number(nanos) / 1e6);

export const isFull = (error: { readonly reason: string }) => error.reason === "capacity-reached";

/**
 * How long one call may still wait. Waiting for a slot spends it, whatever the call retries, so
 * its run gets what is left and the call never takes longer than it was asked to.
 */
export interface CallWait {
  leftMs: number;
}
export const callWait = (waitSeconds: number): CallWait => ({ leftMs: waitSeconds * 1_000 });

/**
 * Starts a session, asking again while the host is full and room may still come. `start` hears how
 * long its caller would still wait: a refusal it would wait out is not the start's outcome. Each
 * attempt stands alone, so a lock it takes is free in between.
 */
export const startWhenRoom = Effect.fn("ScientComputeToolkit.startWhenRoom")(function* <
  A,
  E extends { readonly reason: string },
  R,
>(start: (waitsForRoomMs: number) => Effect.Effect<A, E, R>, wait: CallWait) {
  for (;;) {
    const began = yield* monotonicMs;
    const tried = yield* start(wait.leftMs).pipe(
      Effect.map((started) => ({ started })),
      Effect.catchIf(isFull, (error) => Effect.succeed({ error })),
    );
    if ("started" in tried) return tried.started;
    if (!roomMayCome(tried.error, wait.leftMs)) return yield* Effect.fail(tried.error);
    const asking = (yield* monotonicMs) - began;
    yield* Effect.sleep(Math.max(0, Math.min(ROOM_CHECK_MS, wait.leftMs - asking)));
    wait.leftMs = Math.max(0, wait.leftMs - ((yield* monotonicMs) - began));
  }
});

/** A snippet's way on when no slot frees: a clean run has one of its own on a full host. */
export const SCRIPT_INSTEAD =
  "Or save this code as a script and run it with scient_compute_run_file, which has a slot of its own when no other script is using it.";
