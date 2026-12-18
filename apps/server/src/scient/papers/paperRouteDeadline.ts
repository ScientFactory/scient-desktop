import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

/** Longest one route of one paper may take, so a stalled publisher can't hold up the rest. */
export const ROUTE_DEADLINE_MS = 90_000;
/** Longest a person may have to finish a sign-in a paper route hands them privately. */
export const HANDOFF_WAIT_MS = 180_000;

/**
 * The running route's clock. A sign-in that shows its person a private handoff asks for their
 * time here first, so the route deadline can't end the handoff before they finish.
 *
 * Kept free of Accounts imports: the sign-in code calls it from inside a paper's route.
 */
interface RouteDeadline {
  readonly pause: Effect.Effect<void>;
  readonly extend: (waitMs: number) => Effect.Effect<number>;
}

const PaperRouteDeadline = Context.Reference<RouteDeadline | undefined>(
  "scient/papers/RouteDeadline",
  { defaultValue: () => undefined },
);

/** Release the paper worker for a code or push check, including unattended waits. */
export const paperSignInWaiting = Effect.flatMap(
  PaperRouteDeadline,
  (deadline) => deadline?.pause ?? Effect.void,
);

/**
 * Called by a paper's sign-in as it shows the person a handoff. Returns how long the handoff may
 * wait for them, at most `HANDOFF_WAIT_MS`; 0 means the route can't wait, so show no handoff.
 * Outside a paper route there is no route deadline to move, so the cap alone applies.
 */
export const paperHandoffShown = (waitMs: number = HANDOFF_WAIT_MS) =>
  Effect.flatMap(PaperRouteDeadline, (deadline) =>
    deadline === undefined
      ? Effect.succeed(Math.min(Math.max(waitMs, 0), HANDOFF_WAIT_MS))
      : deadline
          .extend(waitMs)
          .pipe(Effect.tap((granted) => (granted > 0 ? deadline.pause : Effect.void))),
  );

/**
 * Runs one route under its deadline: `None` once it passes. With `mayWait`, a handoff extends it
 * to the person's wait plus a fresh route's time to finish, never past one absolute bound.
 */
export const withRouteDeadline = Effect.fn("Papers.withRouteDeadline")(function* <A, E, R>(
  route: Effect.Effect<A, E, R>,
  mayWait: boolean,
  routeMs: number = ROUTE_DEADLINE_MS,
  pause: Effect.Effect<void> = Effect.void,
) {
  const start = yield* Clock.currentTimeMillis;
  const latest = start + routeMs + HANDOFF_WAIT_MS + routeMs;
  let until = start + routeMs;
  const deadline: RouteDeadline = {
    pause,
    extend: (waitMs) =>
      Effect.map(Clock.currentTimeMillis, (now) => {
        if (!mayWait || now >= until) return 0;
        const granted = Math.min(Math.max(waitMs, 0), HANDOFF_WAIT_MS, latest - routeMs - now);
        if (granted <= 0) return 0;
        until = Math.max(until, now + granted + routeMs);
        return granted;
      }),
  };
  const passes = Effect.gen(function* () {
    while (true) {
      const left = until - (yield* Clock.currentTimeMillis);
      if (left <= 0) return Option.none<A>();
      yield* Effect.sleep(left);
    }
  });
  return yield* route.pipe(
    Effect.provideService(PaperRouteDeadline, deadline),
    Effect.asSome,
    Effect.raceFirst(passes),
  );
});
