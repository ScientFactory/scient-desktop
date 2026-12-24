import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { AuthSessionState } from "@t3tools/contracts/auth";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import * as RemoteEnvironmentAuthorization from "../authorization/service.ts";
import {
  AVAILABLE_CONNECTION_STATE,
  RelayConnectionTarget,
  type PreparedConnection,
} from "../connection/model.ts";
import * as EnvironmentRegistry from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import * as ManagedRelay from "../relay/managedRelay.ts";
import * as RpcHttp from "../rpc/http.ts";
import type { RpcSession } from "../rpc/session.ts";
import { createEnvironmentSessionAtoms, sessionKeepsScope } from "./session.ts";

const TARGET = new RelayConnectionTarget({
  environmentId: EnvironmentId.make("environment-relay"),
  label: "Relay environment",
});
const PREPARED: PreparedConnection = {
  environmentId: TARGET.environmentId,
  label: TARGET.label,
  httpBaseUrl: "https://relay.example.test",
  socketUrl: "wss://relay.example.test/ws",
  httpAuthorization: { _tag: "Dpop", accessToken: "socket-token", expiresAtEpochMs: 0 },
  target: TARGET,
};
const AUTH = {
  policy: "remote-reachable",
  bootstrapMethods: [],
  sessionMethods: [],
  sessionCookieName: "t3_session",
} as const;
const GRANTED = {
  authenticated: true,
  auth: AUTH,
  scopes: ["orchestration:operate"],
} satisfies AuthSessionState;
const UNAUTHENTICATED = { authenticated: false, auth: AUTH } satisfies AuthSessionState;

const rpcSession = (): RpcSession => ({ closed: Effect.never }) as unknown as RpcSession;
const unreachable = () => Promise.reject(new TypeError("Network request failed"));

/** The session state atom on a relay (DPoP) connection whose token renews on rejection. */
const makeRelayHarness = Effect.fn("TestRelaySessionState.makeHarness")(function* (
  reply: (requestNumber: number) => Promise<Response>,
) {
  let requestCount = 0;
  const transport = yield* SubscriptionRef.make(Option.some(rpcSession()));
  const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
    target: TARGET,
    state: yield* SubscriptionRef.make(AVAILABLE_CONNECTION_STATE),
    session: transport,
    prepared: yield* SubscriptionRef.make(Option.some(PREPARED)),
    connect: Effect.void,
    disconnect: Effect.void,
    retryNow: Effect.void,
    checkHttpOrigin: Effect.void,
  } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"]);
  const followStream: EnvironmentRegistry.EnvironmentRegistry["Service"]["followStream"] = (
    _environmentId,
    stream,
  ) => Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);
  const run: EnvironmentRegistry.EnvironmentRegistry["Service"]["run"] = (_environmentId, effect) =>
    Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);
  const remoteAuthorization = RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization.of({
    authorizeBearer: () => Effect.die("Unexpected bearer authorization."),
    authorizeDpop: () => Effect.die("Unexpected socket authorization."),
    authorizeDirectDpop: () => Effect.die("Unexpected socket authorization."),
    authorizeDirectDpopHttp: () => Effect.die("Unexpected direct authorization."),
    authorizeDpopHttp: (input) =>
      Effect.succeed({
        environmentId: TARGET.environmentId,
        label: TARGET.label,
        httpBaseUrl: "https://relay.example.test",
        httpAuthorization: {
          _tag: "Dpop" as const,
          accessToken: input.rejectedAccessToken === undefined ? "http-token" : "renewed-token",
          expiresAtEpochMs: 3_600_000,
        },
      }),
    rememberCheckedDescriptor: () => Effect.void,
    renewDpopBeforeExpiry: () => Effect.die("Unexpected socket renewal."),
  });
  const signer = ManagedRelay.ManagedRelayDpopSigner.of({
    thumbprint: Effect.succeed("test-thumbprint"),
    createProof: () => Effect.succeed("test-proof"),
  });
  const runtime = Atom.runtime(
    Layer.mergeAll(
      Layer.succeed(
        EnvironmentRegistry.EnvironmentRegistry,
        EnvironmentRegistry.EnvironmentRegistry.of({
          followStream,
          run,
        } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]),
      ),
      Layer.succeed(
        RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization,
        remoteAuthorization,
      ),
      Layer.succeed(ManagedRelay.ManagedRelayDpopSigner, signer),
      RpcHttp.layerRemoteHttpClient(async () => reply(++requestCount)),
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
  const nextSettled = Effect.fn("TestRelaySessionState.nextSettled")(function* () {
    for (;;) {
      const result = yield* Queue.take(results);
      if (!result.waiting && result._tag !== "Initial") return result;
    }
  });
  return { transport, nextSettled, requests: () => requestCount };
});

describe("relay session state", () => {
  it.effect(
    "withdraws a grant when the host says unauthenticated, even if renewal is cut off",
    () =>
      Effect.gen(function* () {
        let releaseRenewal: () => void = () => {};
        const renewalStarted = Promise.withResolvers<void>();
        const harness = yield* makeRelayHarness((requestNumber) => {
          if (requestNumber === 1) return Promise.resolve(Response.json(GRANTED));
          if (requestNumber === 2) return Promise.resolve(Response.json(UNAUTHENTICATED));
          if (requestNumber === 3) {
            // The renewed read hangs until the connection drops.
            renewalStarted.resolve();
            return new Promise<Response>((_resolve, reject) => {
              releaseRenewal = () => reject(new TypeError("Connection dropped"));
            });
          }
          return unreachable();
        });
        expect(sessionKeepsScope(yield* harness.nextSettled(), "orchestration:operate")).toBe(true);

        // A re-read: the host says unauthenticated, and the renewal hangs.
        yield* SubscriptionRef.set(harness.transport, Option.some(rpcSession()));
        yield* Effect.promise(() => renewalStarted.promise);

        // The connection drops mid-renewal, then comes back and the next read is lost.
        yield* SubscriptionRef.set(harness.transport, Option.none());
        releaseRenewal();
        yield* SubscriptionRef.set(harness.transport, Option.some(rpcSession()));
        const lost = yield* harness.nextSettled();
        expect(lost._tag).toBe("Failure");
        expect(harness.requests()).toBe(4);
        expect(sessionKeepsScope(lost, "orchestration:operate")).toBe(false);
      }),
  );

  it.effect("keeps a grant through a routine token renewal and a later lost read", () =>
    Effect.gen(function* () {
      const harness = yield* makeRelayHarness((requestNumber) => {
        if (requestNumber === 1) return Promise.resolve(Response.json(GRANTED));
        if (requestNumber === 2) return Promise.resolve(Response.json(UNAUTHENTICATED));
        if (requestNumber === 3) return Promise.resolve(Response.json(GRANTED));
        return unreachable();
      });
      expect(sessionKeepsScope(yield* harness.nextSettled(), "orchestration:operate")).toBe(true);

      // The token expired and renewed; the host grants the scope again.
      yield* SubscriptionRef.set(harness.transport, Option.some(rpcSession()));
      expect(sessionKeepsScope(yield* harness.nextSettled(), "orchestration:operate")).toBe(true);

      yield* SubscriptionRef.set(harness.transport, Option.some(rpcSession()));
      const lost = yield* harness.nextSettled();
      expect(lost._tag).toBe("Failure");
      expect(sessionKeepsScope(lost, "orchestration:operate")).toBe(true);
    }),
  );
});
