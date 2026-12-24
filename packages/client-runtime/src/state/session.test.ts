import { describe, expect, it } from "@effect/vitest";
import type { AuthSessionState } from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type PreparedConnection,
} from "../connection/model.ts";
import * as EnvironmentRegistry from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import * as RpcHttp from "../rpc/http.ts";
import type { RpcSession } from "../rpc/session.ts";
import {
  createEnvironmentSessionAtoms,
  sessionDeniesScope,
  sessionKeepsScope, // SCIENT-FORK
} from "./session.ts";

const TARGET = new PrimaryConnectionTarget({
  environmentId: EnvironmentId.make("environment-1"),
  label: "Test environment",
  httpBaseUrl: "https://environment.example.test",
  wsBaseUrl: "wss://environment.example.test",
});
const PREPARED: PreparedConnection = {
  environmentId: TARGET.environmentId,
  label: TARGET.label,
  httpBaseUrl: "https://environment.example.test",
  socketUrl: "wss://environment.example.test/ws",
  httpAuthorization: { _tag: "Bearer", token: "bearer-token" },
  target: TARGET,
};
const SESSION = {
  authenticated: true,
  auth: {
    policy: "remote-reachable",
    bootstrapMethods: [],
    sessionMethods: [],
    sessionCookieName: "t3_session",
  },
  scopes: ["orchestration:read"],
} satisfies AuthSessionState;

const rpcSession = (): RpcSession => ({ closed: Effect.never }) as unknown as RpcSession;

const makeHarness = Effect.fn("TestSessionState.makeHarness")(function* (
  reply: (requestNumber: number) => Promise<Response>,
) {
  let requestCount = 0;
  const originChecks = yield* Ref.make(0);
  const transport = yield* SubscriptionRef.make(Option.some(rpcSession()));
  // SCIENT-FORK: tests replace the credential, as pairing again does.
  const prepared = yield* SubscriptionRef.make(Option.some(PREPARED));
  const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
    target: TARGET,
    state: yield* SubscriptionRef.make(AVAILABLE_CONNECTION_STATE),
    session: transport,
    prepared,
    connect: Effect.void,
    disconnect: Effect.void,
    retryNow: Effect.void,
    checkHttpOrigin: Ref.update(originChecks, (count) => count + 1),
  } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"]);
  const followStream: EnvironmentRegistry.EnvironmentRegistry["Service"]["followStream"] = (
    _environmentId,
    stream,
  ) => Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);
  const run: EnvironmentRegistry.EnvironmentRegistry["Service"]["run"] = (_environmentId, effect) =>
    Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);
  const runtime = Atom.runtime(
    Layer.mergeAll(
      Layer.succeed(
        EnvironmentRegistry.EnvironmentRegistry,
        EnvironmentRegistry.EnvironmentRegistry.of({
          followStream,
          run,
        } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]),
      ),
      RpcHttp.layerRemoteHttpClient(async () => reply(++requestCount)),
      // The test's clock, so the retry wait moves with `TestClock.adjust`.
      Layer.succeed(Clock.Clock, yield* Clock.Clock),
    ),
  );
  const registry = yield* Effect.acquireRelease(Effect.sync(AtomRegistry.make), (registry) =>
    Effect.sync(() => registry.dispose()),
  );
  const results = yield* Queue.unbounded<AsyncResult.AsyncResult<AuthSessionState, unknown>>();
  const atom = createEnvironmentSessionAtoms(runtime).sessionStateAtom(TARGET.environmentId);
  const unsubscribe = registry.subscribe(atom, (result) => Queue.offerUnsafe(results, result), {
    immediate: true,
  });
  yield* Effect.addFinalizer(() => Effect.sync(unsubscribe));
  const nextSettled = Effect.fn("TestSessionState.nextSettled")(function* () {
    for (;;) {
      const result = yield* Queue.take(results);
      if (!result.waiting && result._tag !== "Initial") return result;
    }
  });
  // SCIENT-FORK: what the atom shows right now, settled or not.
  const current = () => registry.get(atom);
  return { transport, prepared, originChecks, nextSettled, current };
});

const unreachable = () => Promise.reject(new TypeError("Network request failed"));

describe("environment session state", () => {
  it.effect("fetches permissions again when the connection is re-established", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness((requestNumber) =>
        requestNumber === 1 ? unreachable() : Promise.resolve(Response.json(SESSION)),
      );
      expect((yield* harness.nextSettled())._tag).toBe("Failure");

      yield* SubscriptionRef.set(harness.transport, Option.some(rpcSession()));

      expect(yield* harness.nextSettled()).toMatchObject({ _tag: "Success", value: SESSION });
    }),
  );

  it.effect("retries a failed permission check with backoff that restarts per connection", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness((requestNumber) =>
        requestNumber <= 3 ? unreachable() : Promise.resolve(Response.json(SESSION)),
      );
      expect((yield* harness.nextSettled())._tag).toBe("Failure");

      yield* TestClock.adjust("2 seconds");
      expect((yield* harness.nextSettled())._tag).toBe("Failure");

      yield* SubscriptionRef.set(harness.transport, Option.some(rpcSession()));
      expect((yield* harness.nextSettled())._tag).toBe("Failure");

      yield* TestClock.adjust("2 seconds");
      expect(yield* harness.nextSettled()).toMatchObject({ _tag: "Success", value: SESSION });
    }),
  );

  // "Cannot control" must reflect the host's answer, not a lookup still pending or lost on the network.
  it.effect("denies a scope only once the host has answered without it", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness((requestNumber) => {
        if (requestNumber === 1) return Promise.resolve(Response.json(SESSION));
        if (requestNumber === 2) return unreachable();
        return Promise.resolve(new Response(null, { status: 401 }));
      });
      expect(sessionDeniesScope(AsyncResult.initial(), "orchestration:read")).toBe(false);

      const answered = yield* harness.nextSettled();
      expect(sessionDeniesScope(answered, "orchestration:read")).toBe(false);
      expect(sessionDeniesScope(answered, "orchestration:operate")).toBe(true);
      expect(yield* Ref.get(harness.originChecks)).toBe(0);

      yield* SubscriptionRef.set(harness.transport, Option.some(rpcSession()));
      const networkFailure = yield* harness.nextSettled();
      expect(networkFailure._tag).toBe("Failure");
      expect(sessionDeniesScope(networkFailure, "orchestration:operate")).toBe(false);
      expect(yield* Ref.get(harness.originChecks)).toBe(1);

      yield* SubscriptionRef.set(harness.transport, Option.some(rpcSession()));
      expect(sessionDeniesScope(yield* harness.nextSettled(), "orchestration:read")).toBe(true);
      expect(yield* Ref.get(harness.originChecks)).toBe(1);
    }),
  );

  // SCIENT-FORK:START — a read lost on the network keeps a grant only while the host still stands by it.
  it.effect("keeps a grant through a read lost on the network", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness((requestNumber) =>
        requestNumber === 1 ? Promise.resolve(Response.json(SESSION)) : unreachable(),
      );
      expect(sessionKeepsScope(yield* harness.nextSettled(), "orchestration:read")).toBe(true);

      yield* SubscriptionRef.set(harness.transport, Option.some(rpcSession()));
      const networkFailure = yield* harness.nextSettled();
      expect(networkFailure._tag).toBe("Failure");
      expect(sessionKeepsScope(networkFailure, "orchestration:read")).toBe(true);
    }),
  );

  it.effect("stays denied after a rejection until a read grants the scope again", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness((requestNumber) => {
        if (requestNumber === 1 || requestNumber === 5)
          return Promise.resolve(Response.json(SESSION));
        if (requestNumber === 2) return Promise.resolve(new Response(null, { status: 403 }));
        return unreachable();
      });
      expect(sessionKeepsScope(yield* harness.nextSettled(), "orchestration:read")).toBe(true);

      for (const _read of ["rejected", "lost", "lost again"]) {
        yield* SubscriptionRef.set(harness.transport, Option.some(rpcSession()));
        const result = yield* harness.nextSettled();
        expect(result._tag).toBe("Failure");
        expect(sessionKeepsScope(result, "orchestration:read")).toBe(false);
        expect(AsyncResult.getOrElse(result, () => null)).toBeNull();
      }

      yield* SubscriptionRef.set(harness.transport, Option.some(rpcSession()));
      expect(sessionKeepsScope(yield* harness.nextSettled(), "orchestration:read")).toBe(true);
    }),
  );

  it.effect("does not carry a grant over to a replaced credential", () =>
    Effect.gen(function* () {
      const narrower = { ...SESSION, scopes: [] } satisfies AuthSessionState;
      const harness = yield* makeHarness((requestNumber) => {
        if (requestNumber === 1) return Promise.resolve(Response.json(SESSION));
        if (requestNumber === 3) return Promise.resolve(Response.json(narrower));
        return unreachable();
      });
      expect(sessionKeepsScope(yield* harness.nextSettled(), "orchestration:read")).toBe(true);

      // Paired again with another credential; its first read is lost on the network.
      yield* SubscriptionRef.set(
        harness.prepared,
        Option.some({ ...PREPARED, httpAuthorization: { _tag: "Bearer", token: "paired-again" } }),
      );
      const lost = yield* harness.nextSettled();
      expect(lost._tag).toBe("Failure");
      expect(sessionKeepsScope(lost, "orchestration:read")).toBe(false);

      // The new credential grants less, and a later lost read keeps that answer.
      yield* SubscriptionRef.set(harness.transport, Option.some(rpcSession()));
      expect(sessionKeepsScope(yield* harness.nextSettled(), "orchestration:read")).toBe(false);
      yield* SubscriptionRef.set(harness.transport, Option.some(rpcSession()));
      const lostAgain = yield* harness.nextSettled();
      expect(lostAgain._tag).toBe("Failure");
      expect(AsyncResult.getOrElse(lostAgain, () => null)).toEqual(narrower);
      expect(sessionKeepsScope(lostAgain, "orchestration:read")).toBe(false);
    }),
  );

  it.effect(
    "does not bring back a replaced credential's grant once the connection is cleared",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness((requestNumber) =>
          requestNumber === 1 ? Promise.resolve(Response.json(SESSION)) : unreachable(),
        );
        expect(sessionKeepsScope(yield* harness.nextSettled(), "orchestration:read")).toBe(true);

        // Paired again; the new credential's first read is lost on the network.
        yield* SubscriptionRef.set(
          harness.prepared,
          Option.some({
            ...PREPARED,
            httpAuthorization: { _tag: "Bearer", token: "paired-again" },
          }),
        );
        const lost = yield* harness.nextSettled();
        expect(sessionKeepsScope(lost, "orchestration:read")).toBe(false);

        // Disconnecting clears the prepared connection; the first credential's grant stays gone.
        yield* SubscriptionRef.set(harness.prepared, Option.none());
        yield* Effect.yieldNow;
        const cleared = harness.current();
        expect(sessionKeepsScope(cleared, "orchestration:read")).toBe(false);
        expect(AsyncResult.getOrElse(cleared, () => null)).toBeNull();
      }),
  );
  // SCIENT-FORK:END
});
