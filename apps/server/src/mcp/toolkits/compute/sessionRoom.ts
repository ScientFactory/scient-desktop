import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";

import { computeCapacityHeld } from "../../../telemetry/ComputeFailures.ts";

const ROOM_CHECK = Duration.seconds(1);

export const isFull = (error: { readonly reason: string }) => error.reason === "capacity-reached";

/**
 * Whether a slot could free within the wait: work that ends by itself, or an idle session that may
 * be closed by then. Consoles and notebooks wait for a person, so they are not waited for.
 */
function roomMayCome(error: unknown, withinMs: number): boolean {
  const held = computeCapacityHeld(error);
  if (held === undefined) return true;
  if (held.limit > held.idle + held.kept) return true;
  return held.roomInMs !== null && held.roomInMs <= withinMs;
}

/**
 * Starts a session for a snippet, asking again while the host is full and room may still come.
 * `start` is told whether a refusal would be waited out; the last one is the start's outcome.
 */
export const startWhenRoom = Effect.fn("ScientComputeToolkit.startWhenRoom")(function* <
  A,
  E extends { readonly reason: string },
  R,
>(start: (waitsForRoom: boolean) => Effect.Effect<A, E, R>, waitMs: number) {
  const began = yield* Clock.currentTimeMillis;
  const attempt = start(true).pipe(
    Effect.map((session) => ({ session })),
    Effect.catchIf(isFull, (error) => Effect.succeed({ error })),
  );
  let waitedMs = 0;
  while (waitedMs < waitMs) {
    const tried = yield* attempt;
    if ("session" in tried) return { session: tried.session, waitedMs };
    if (!roomMayCome(tried.error, waitMs - waitedMs)) break;
    yield* Effect.sleep(ROOM_CHECK);
    waitedMs = (yield* Clock.currentTimeMillis) - began;
  }
  return { session: yield* start(false), waitedMs };
});

/** A snippet's way on when no slot frees: a clean run has one of its own on a full host. */
export const SCRIPT_INSTEAD =
  "Or save this code as a script and run it with scient_compute_run_file, which has a slot of its own when no other script is using it.";
