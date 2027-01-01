import { describe, expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { computeCapacityHeld } from "../../telemetry/ComputeFailures.ts";
import {
  ComputeHostCapacity,
  computeHostSlots,
  DEFAULT_COMPUTE_HOST_CAPACITY,
  layer,
  roomMayCome,
} from "./ComputeHostCapacity.ts";

describe("compute host capacity", () => {
  // What computers sold with this much memory report once firmware and graphics took theirs.
  it.each([
    [3.9, 1],
    [5.9, 1],
    [7.4, 2],
    [7.9, 2],
    [8, 2],
    [15.88, 4],
    [16, 4],
    [31.7, 8],
    [128, 16],
  ])("a computer reporting %d GiB has %d slots", (gib, slots) => {
    expect(computeHostSlots(gib * 1024 ** 3)).toBe(slots);
  });

  it.effect("tells an agent, not a person, what holds a slot only the user can free", () =>
    Effect.gen(function* () {
      const capacity = yield* ComputeHostCapacity;
      const held = yield* capacity.acquire();
      yield* capacity.setReclaim(
        () => Effect.succeed({ ended: false, roomInMs: null }),
        Effect.succeed({ idle: 0, kept: 1 }),
      );
      const agent = yield* capacity
        .acquire({ requester: "agent" })
        .pipe(Effect.asVoid, Effect.flip);
      expect(agent.message).toBe(
        "This host has 1 active or starting compute sessions, tests, or batch runs (1 open Console or notebook). Scient does not close a Console or notebook by itself. Ask the user to stop one they no longer need.",
      );
      expect(computeCapacityHeld(agent)).toEqual({
        limit: 1,
        working: 0,
        idle: 0,
        kept: 1,
        roomInMs: null,
      });
      expect((yield* capacity.acquire().pipe(Effect.asVoid, Effect.flip)).message).toBe(
        "This host has 1 active or starting compute sessions, tests, or batch runs. Stop unused work and try again.",
      );
      // A second script waits for the one in the extra slot, whatever the user keeps open.
      const script = { requester: "agent", oneRun: true } as const;
      const running = yield* capacity.acquire(script);
      const second = yield* capacity.acquire(script).pipe(Effect.asVoid, Effect.flip);
      expect(second.message).toBe(
        "This host has 2 active or starting compute sessions, tests, or batch runs (1 at work, 1 open Console or notebook). Stop unused work and try again.",
      );
      expect([roomMayCome(second, 1_000), roomMayCome(second, 0)]).toEqual([true, false]);
      expect(roomMayCome(agent, 1_000)).toBe(false);
      yield* running;
      yield* held;
    }).pipe(
      Effect.provide(layer),
      Effect.provideService(HostProcess.Environment, { SCIENT_COMPUTE_MAX_LIVE_SESSIONS: "1" }),
    ),
  );

  // regression: 1fa3aeca96 fix(compute): unify host capacity and recover constrained fresh runs
  it.effect("bounds concurrent admissions to 2 and recovers without double release", () => {
    const limit = 2;
    return Effect.gen(function* () {
      const capacity = yield* ComputeHostCapacity;
      const results = yield* Effect.all(
        Array.from({ length: 40 }, () => capacity.acquire().pipe(Effect.result)),
        { concurrency: "unbounded" },
      );
      const admitted = results.filter((result) => result._tag === "Success");
      expect(admitted).toHaveLength(limit);
      for (const result of admitted) {
        yield* result.success;
        yield* result.success;
      }
      const replacements = yield* Effect.all(
        Array.from({ length: limit }, () => capacity.acquire()),
        { concurrency: "unbounded" },
      );
      const rejected = yield* capacity.acquire().pipe(Effect.result);
      expect(rejected._tag).toBe("Failure");
      if (rejected._tag === "Failure") expect(rejected.failure.reason).toBe("capacity-reached");
      yield* Effect.all(replacements);
    }).pipe(
      Effect.provide(layer),
      Effect.provideService(HostProcess.Environment, {
        SCIENT_COMPUTE_MAX_LIVE_SESSIONS: String(limit),
      }),
    );
  });

  it.effect("asks for room when full, and takes the slot that frees", () =>
    Effect.gen(function* () {
      const capacity = yield* ComputeHostCapacity;
      const held = yield* capacity.acquire();
      const asked: Array<string> = [];
      yield* capacity.setReclaim((requester) =>
        Effect.sync(() => asked.push(requester)).pipe(
          Effect.andThen(held),
          Effect.as({ ended: true as const }),
        ),
      );
      const release = yield* capacity.acquire({ requester: "agent" });
      expect(asked).toEqual(["agent"]);
      yield* release;
    }).pipe(
      Effect.provide(layer),
      Effect.provideService(HostProcess.Environment, { SCIENT_COMPUTE_MAX_LIVE_SESSIONS: "1" }),
    ),
  );

  it.effect("gives an agent's one run a slot of its own, and never ends a session for it", () =>
    Effect.gen(function* () {
      const capacity = yield* ComputeHostCapacity;
      yield* capacity.setReclaim(() => Effect.die("A clean run closed someone's session."));
      const run = { requester: "agent", oneRun: true } as const;
      const session = yield* capacity.acquire();
      const first = yield* capacity.acquire(run);
      const second = yield* capacity.acquire(run).pipe(Effect.result);
      expect(second._tag === "Failure" && second.failure.reason).toBe("capacity-reached");
      yield* first;
      yield* first;
      const next = yield* capacity.acquire(run);
      yield* session;
      // A free ordinary slot is used first, so the extra one stays for a full host.
      const ordinary = yield* capacity.acquire(run);
      yield* capacity.setReclaim(() => Effect.succeed({ ended: false, roomInMs: null }));
      const person = yield* capacity.acquire().pipe(Effect.result);
      expect(person._tag).toBe("Failure");
      yield* ordinary;
      yield* next;
    }).pipe(
      Effect.provide(layer),
      Effect.provideService(HostProcess.Environment, { SCIENT_COMPUTE_MAX_LIVE_SESSIONS: "1" }),
    ),
  );

  it.effect("says when room will be possible if every idle agent session was just used", () =>
    Effect.gen(function* () {
      const capacity = yield* ComputeHostCapacity;
      const held = yield* capacity.acquire();
      yield* capacity.setReclaim(() => Effect.succeed({ ended: false, roomInMs: 61_000 }));
      const refused = yield* capacity.acquire({ requester: "agent" }).pipe(Effect.result);
      expect(refused._tag === "Failure" && refused.failure.message).toMatch(
        /^This host has 1 active .* try again in 2 minutes\.$/u,
      );
      yield* held;
    }).pipe(
      Effect.provide(layer),
      Effect.provideService(HostProcess.Environment, { SCIENT_COMPUTE_MAX_LIVE_SESSIONS: "1" }),
    ),
  );

  it.effect("still refuses when nothing can be ended", () =>
    Effect.gen(function* () {
      const capacity = yield* ComputeHostCapacity;
      const held = yield* capacity.acquire();
      yield* capacity.setReclaim(() => Effect.succeed({ ended: false, roomInMs: null }));
      const next = yield* capacity.acquire().pipe(Effect.result);
      expect(next._tag === "Failure" && next.failure.reason).toBe("capacity-reached");
      yield* held;
    }).pipe(
      Effect.provide(layer),
      Effect.provideService(HostProcess.Environment, { SCIENT_COMPUTE_MAX_LIVE_SESSIONS: "1" }),
    ),
  );

  it.effect(
    "shares the configured ceiling across independently composed session and batch services",
    () => {
      class Sessions extends Context.Service<Sessions, ComputeHostCapacity["Service"]>()(
        "t3/scient/compute/ComputeHostCapacity.test/Sessions",
      ) {}
      class Batch extends Context.Service<Batch, ComputeHostCapacity["Service"]>()(
        "t3/scient/compute/ComputeHostCapacity.test/Batch",
      ) {}
      const sessions = Layer.effect(Sessions, ComputeHostCapacity).pipe(Layer.provide(layer));
      const batch = Layer.effect(Batch, ComputeHostCapacity).pipe(Layer.provide(layer));
      return Effect.gen(function* () {
        const sessionCapacity = yield* Sessions;
        const batchCapacity = yield* Batch;
        const release = yield* sessionCapacity.acquire();
        const rejected = yield* batchCapacity.acquire().pipe(Effect.result);
        expect(rejected._tag).toBe("Failure");
        yield* release;
        const releaseBatch = yield* batchCapacity.acquire();
        expect((yield* sessionCapacity.acquire().pipe(Effect.result))._tag).toBe("Failure");
        yield* releaseBatch;
      }).pipe(
        Effect.provide(Layer.merge(sessions, batch)),
        Effect.provideService(HostProcess.Environment, { SCIENT_COMPUTE_MAX_LIVE_SESSIONS: "1" }),
      );
    },
  );

  it.effect.each(
    [undefined, "invalid"].map((value) => ({
      caseTitle: `uses the default budget for invalid configuration ${String(value)}`,
      value,
    })),
  )("$caseTitle", ({ value }) =>
    Effect.gen(function* () {
      const capacity = yield* ComputeHostCapacity;
      const releases = yield* Effect.all(
        Array.from({ length: DEFAULT_COMPUTE_HOST_CAPACITY }, () => capacity.acquire()),
      );
      expect((yield* capacity.acquire().pipe(Effect.result))._tag).toBe("Failure");
      yield* Effect.all(releases);
    }).pipe(
      Effect.provide(layer),
      Effect.provideService(HostProcess.Environment, { SCIENT_COMPUTE_MAX_LIVE_SESSIONS: value }),
    ),
  );
});
