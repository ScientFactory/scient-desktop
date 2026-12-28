import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import type { ScientConnectHostStatus } from "@t3tools/contracts/scient/connectHost";
import * as RelayClient from "@t3tools/shared/relayClient";
import * as TestClock from "effect/testing/TestClock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Journal from "./ConnectJournal.ts";
import * as Stream from "effect/Stream";
import * as HttpServer from "effect/http/HttpServer";
import * as NetAddress from "effect/net/NetAddress";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as CloudLink from "../../cloud/CloudLink.ts";
import { RelayRequestError } from "../../cloud/relayResponse.ts";
import * as ServerConfig from "../../config.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import { make, SCIENT_CONNECT_OFF_SECRET } from "./ScientConnectHost.ts";

/** A fake computer: tokens are `token-<account>`, and links wait on `gate` when one is set. */
function makeComputer() {
  const secrets = new Map<string, Uint8Array>();
  const computer = {
    linkedAccount: null as string | null,
    links: [] as Array<string>,
    gate: null as Deferred.Deferred<void> | null,
    fail: [] as Array<RelayRequestError>,
    secretWritesFail: false,
    reports: [] as unknown[],
    unlinkCount: 0,
  };
  const store: ServerSecretStore.ServerSecretStore["Service"] = {
    get: (name) => Effect.sync(() => Option.fromNullishOr(secrets.get(name))),
    set: (name, value) =>
      computer.secretWritesFail
        ? Effect.fail(
            new ServerSecretStore.SecretStorePersistError({
              resource: name,
              cause: new Error("disk full"),
            }),
          )
        : Effect.sync(() => void secrets.set(name, value)),
    create: (name, value) => Effect.sync(() => void secrets.set(name, value)),
    getOrCreateRandom: () => Effect.die("unused"),
    remove: (name) => Effect.sync(() => void secrets.delete(name)),
  };
  const layer = Layer.mergeAll(
    Layer.succeed(ServerSecretStore.ServerSecretStore, store),
    Layer.effect(
      ServerConfig.ServerConfig,
      ServerConfig.ServerConfig.pipe(
        Effect.map((config) => ServerConfig.ServerConfig.of({ ...config, mode: "desktop" })),
      ),
    ).pipe(
      Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "scient-connect-host-" })),
      Layer.provide(NodeServices.layer),
    ),
    ManagedPolicy.layerTest(),
    Layer.mock(HttpServer.HttpServer)({
      address: NetAddress.inetAddressFromIpStringUnsafe("127.0.0.1", 3773),
    }),
    Layer.mock(RelayClient.RelayClient)({
      resolve: Effect.succeed({
        status: "available",
        executablePath: "/tools/cloudflared",
        source: "managed",
        version: RelayClient.CLOUDFLARED_VERSION,
      }),
    }),
    Layer.mock(CloudLink.CloudLink)({
      linkState: () =>
        Effect.sync(() => ({
          linked: computer.linkedAccount !== null,
          cloudUserId: computer.linkedAccount,
          relayUrl: null,
          relayIssuer: null,
          managedTunnelActive: computer.linkedAccount !== null,
          publishAgentActivity: false,
        })),
      reportConnect: (report) =>
        Effect.sync(() => {
          computer.reports.push(report);
        }),
      unlink: () =>
        Effect.sync(() => {
          computer.unlinkCount++;
          computer.linkedAccount = null;
          return { ok: true, endpointRuntimeStatus: { status: "disabled" } } as const;
        }),
      linkWithAccessToken: ({ accessToken, stillWanted }) =>
        Effect.gen(function* () {
          computer.links.push(accessToken);
          if (computer.gate !== null) yield* Deferred.await(computer.gate);
          const failure = computer.fail.shift();
          if (failure !== undefined) return yield* failure;
          if (!(yield* stillWanted)) return "abandoned" as const;
          computer.linkedAccount = accessToken.replace("token-", "");
          return "linked" as const;
        }),
    }),
  );
  return { computer, secrets, layer, store };
}

const untilStatus =
  (predicate: (status: ScientConnectHostStatus) => boolean) =>
  (status: Stream.Stream<ScientConnectHostStatus>) =>
    status.pipe(Stream.filter(predicate), Stream.runHead, Effect.map(Option.getOrThrow));

const lend = (accountId: string, turnOn = false) => ({
  accountId,
  token: `token-${accountId}`,
  turnOn,
});

describe("ScientConnectHost", () => {
  const identity = {
    relay: "https://relay.test",
    environmentId: "studio",
    environmentPublicKey: "studio-key",
  };
  const installed = { environmentPublicKey: identity.environmentPublicKey, generation: 7 };
  const active = { ...Journal.empty, identity, issued: 7, installed };

  it.effect(
    "retires an unanswered setup, rejects stale admission and shares one stop across two phones",
    () => {
      const { computer, store, layer } = makeComputer();
      return Effect.gen(function* () {
        computer.linkedAccount = "A";
        yield* Journal.save(store, active);
        const host = yield* make({ cloudConfigured: true });
        yield* untilStatus((s) => s.phase === "connected")(host.status);
        const next = yield* Journal.reserve(store, identity, "A", 7, active);
        expect(next).toBe(8);
        const late = { ...installed, generation: next };
        yield* Effect.flip(host.turnOff({ expected: late }));
        expect(computer.unlinkCount).toBe(0);
        const both = yield* Effect.all(
          [host.turnOff({ expected: installed }), host.turnOff({ expected: installed })],
          { concurrency: 2 },
        );
        expect(both.every((s) => s.off)).toBe(true);
        yield* untilStatus((s) => s.reported === true && s.shutdown === "stopped")(host.status);
        expect(computer.unlinkCount).toBe(1);
        expect(computer.reports.at(-1)).toMatchObject({
          through: 8,
          stopped: true,
          copy: "stopped",
        });
        yield* Effect.flip(Journal.install(store, identity.relay, "A", late));
        yield* host.authorize(lend("A", true));
        yield* Effect.flip(host.turnOff({ expected: installed }));
        expect(computer.unlinkCount).toBe(1);
      }).pipe(Effect.scoped, Effect.provide(layer));
    },
  );

  it.effect("resumes the signed report after a crash following credential removal", () => {
    const { computer, store, layer } = makeComputer();
    return Effect.gen(function* () {
      const pending = Journal.beginOff(active);
      yield* Journal.save(store, {
        ...pending,
        installed: null,
        cleanup: { ...pending.cleanup!, stopped: true, paused: true, copy: "stopped" },
      });
      const host = yield* make({ cloudConfigured: true });
      yield* untilStatus((s) => s.reported === true)(host.status);
      expect(computer.reports).toEqual([{ through: 7, copy: "stopped", stopped: true }]);
      expect(computer.unlinkCount).toBe(0);
      expect(yield* Journal.blocked(store)).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(layer));
  });

  it.effect(
    "blocks new uploads before copy settings change while an admitted upload drains",
    () => {
      const { store } = makeComputer();
      return Effect.gen(function* () {
        const gate = yield* Deferred.make<void>();
        const started = yield* Deferred.make<void>();
        const inFlight = yield* Effect.forkChild(
          Journal.upload(
            store,
            Deferred.succeed(started, undefined).pipe(Effect.andThen(Deferred.await(gate))),
          ),
        );
        yield* Deferred.await(started);
        yield* Journal.save(store, Journal.beginOff(active));
        expect(Journal.drained(store)).toBe(false);
        expect(Option.isNone(yield* Journal.upload(store, Effect.die("late upload")))).toBe(true);
        yield* Deferred.succeed(gate, undefined);
        yield* Fiber.join(inFlight);
        expect(Journal.drained(store)).toBe(true);
      });
    },
  );

  it.effect(
    "a restored computer needs explicit local consent to advance past the relay maximum",
    () => {
      const { store, layer } = makeComputer();
      return Effect.gen(function* () {
        yield* Journal.save(store, active);
        yield* Effect.flip(Journal.reserve(store, identity, "A", 8, active));
        const host = yield* make({ cloudConfigured: true });
        yield* untilStatus((s) => s.phase === "needs-authorization")(host.status);
        yield* host.authorize(lend("A", true));
        expect(yield* Journal.reserve(store, identity, "A", 8, active)).toBe(9);
        yield* Effect.flip(
          Journal.install(store, identity.relay, "another", { ...installed, generation: 9 }),
        );
        yield* Journal.install(store, identity.relay, "A", { ...installed, generation: 9 });
        expect((yield* Journal.read(store))?.installed?.generation).toBe(9);
      }).pipe(Effect.scoped, Effect.provide(layer));
    },
  );
  it.effect("a CLI-owned connector ignores a leftover legacy desktop marker", () => {
    const { store } = makeComputer();
    return Effect.gen(function* () {
      yield* store.set(Journal.legacyOff, new Uint8Array([1]));
      expect(yield* Journal.blocked(store)).toBe(true);
      expect(yield* Journal.copyBlocked(store)).toBe(true);
      yield* store.set("cloud-cli-desired-link", new Uint8Array([1]));
      expect(yield* Journal.blocked(store)).toBe(false);
      expect(yield* Journal.copyBlocked(store)).toBe(false);
    });
  });
  it.effect("links once a window lends a sign-in, then leaves a connected computer alone", () => {
    const { computer, layer } = makeComputer();
    return Effect.gen(function* () {
      const host = yield* make({ cloudConfigured: true });
      yield* untilStatus((status) => status.phase === "needs-authorization")(host.status);
      const status = yield* host.authorize(lend("A"));
      expect(status).toMatchObject({ phase: "connected", linkedAccountId: "A" });
      yield* host.authorize(lend("A"));
      expect(computer.links).toEqual(["token-A"]);
    }).pipe(Effect.scoped, Effect.provide(layer));
  });

  it.effect("Off holds: a link in progress never applies, and only Turn on links again", () => {
    const { computer, secrets, layer } = makeComputer();
    return Effect.gen(function* () {
      const host = yield* make({ cloudConfigured: true });
      yield* untilStatus((status) => status.phase === "needs-authorization")(host.status);
      computer.gate = yield* Deferred.make<void>();
      const pending = yield* Effect.forkChild(host.authorize(lend("A")));
      yield* untilStatus((status) => status.phase === "linking")(host.status);
      const off = yield* host.turnOff({});
      yield* Deferred.succeed(computer.gate, undefined);
      yield* Fiber.await(pending);
      expect(off).toMatchObject({ off: true, phase: "idle" });
      expect(computer.linkedAccount).toBeNull();
      expect(secrets.has(SCIENT_CONNECT_OFF_SECRET)).toBe(true);

      computer.gate = null;
      yield* host.authorize(lend("A"));
      expect(computer.linkedAccount).toBeNull();
      const on = yield* host.authorize(lend("A", true));
      expect(on).toMatchObject({ off: false, phase: "connected", linkedAccountId: "A" });
      expect(secrets.has(SCIENT_CONNECT_OFF_SECRET)).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(layer));
  });

  it.effect("moves the computer to the account that signs in, even mid-setup", () => {
    const { computer, layer } = makeComputer();
    return Effect.gen(function* () {
      const host = yield* make({ cloudConfigured: true });
      yield* untilStatus((status) => status.phase === "needs-authorization")(host.status);
      computer.gate = yield* Deferred.make<void>();
      const first = yield* Effect.forkChild(host.authorize(lend("A")));
      yield* untilStatus((status) => status.phase === "linking")(host.status);
      computer.gate = null;
      const moved = yield* host.authorize(lend("B"));
      yield* Fiber.await(first);
      expect(moved).toMatchObject({ phase: "connected", linkedAccountId: "B" });
      expect(computer.linkedAccount).toBe("B");

      const back = yield* host.authorize(lend("A"));
      expect(back).toMatchObject({ phase: "connected", linkedAccountId: "A" });
    }).pipe(Effect.scoped, Effect.provide(layer));
  });

  it.effect("waits for the person at the account's computer limit", () => {
    const { computer, layer } = makeComputer();
    return Effect.gen(function* () {
      const host = yield* make({ cloudConfigured: true });
      yield* untilStatus((status) => status.phase === "needs-authorization")(host.status);
      computer.fail.push(
        new RelayRequestError({ rejection: "forbidden", description: "limit", linkLimit: 3 }),
      );
      const blocked = yield* host.authorize(lend("A"));
      expect(blocked).toMatchObject({
        phase: "blocked",
        block: { reason: "limit", maxTunnels: 3 },
      });
      yield* host.authorize(lend("A"));
      expect(computer.links).toHaveLength(1);
      // Another account signing in starts over without the person retrying.
      const other = yield* host.authorize(lend("B"));
      expect(other).toMatchObject({ phase: "connected", linkedAccountId: "B" });
    }).pipe(Effect.scoped, Effect.provide(layer));
  });

  it.effect("says when Off could not be saved, and still turns it off now", () => {
    const { computer, layer } = makeComputer();
    return Effect.gen(function* () {
      const host = yield* make({ cloudConfigured: true });
      yield* untilStatus((status) => status.phase === "needs-authorization")(host.status);
      yield* host.authorize(lend("A"));
      computer.secretWritesFail = true;
      const off = yield* Effect.flip(host.turnOff({}));
      expect(off._tag).toBe("ScientConnectHostSaveError");
      expect(computer.linkedAccount).toBeNull();
      yield* host.authorize(lend("A"));
      expect(computer.linkedAccount).toBeNull();
    }).pipe(Effect.scoped, Effect.provide(layer));
  });

  it.effect("stops locally if the journal becomes unreadable", () => {
    const { computer, layer, store, secrets } = makeComputer();
    return Effect.gen(function* () {
      computer.linkedAccount = "A";
      yield* Journal.save(store, active);
      const host = yield* make({ cloudConfigured: true });
      yield* untilStatus((s) => s.phase === "connected")(host.status);
      secrets.set("scient-connect-decisions-v1", new Uint8Array([0]));
      expect((yield* Effect.flip(host.turnOff({ expected: installed })))._tag).toBe(
        "ScientConnectHostSaveError",
      );
      expect(computer.linkedAccount).toBeNull();
      expect(yield* Journal.copyBlocked(store)).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(layer));
  });
  it.effect("reports a migrated unnumbered Off with no authority over numbered links", () => {
    const { computer, layer, store } = makeComputer();
    return Effect.gen(function* () {
      computer.linkedAccount = "A";
      yield* store.set(Journal.legacyOff, new Uint8Array([1]));
      const host = yield* make({ cloudConfigured: true });
      yield* untilStatus((s) => s.reported === true && s.shutdown === "stopped")(host.status);
      expect(computer.reports.at(-1)).toMatchObject({ through: 0, stopped: true });
    }).pipe(Effect.scoped, Effect.provide(layer));
  });
  it.effect("the drain deadline starts at Off, even for a long-running upload", () =>
    Effect.gen(function* () {
      const { store } = makeComputer();
      const upload = yield* Effect.forkChild(Journal.upload(store, Effect.never));
      yield* TestClock.adjust("120 seconds");
      expect(Journal.drained(store)).toBe(false);
      Journal.beginDrain(store);
      yield* TestClock.adjust("90 seconds");
      expect(Option.isNone(yield* Fiber.join(upload))).toBe(true);
      expect(Journal.drained(store)).toBe(true);
    }),
  );
  it.effect("leaves servers that are not the desktop app's own alone", () => {
    const { computer, layer } = makeComputer();
    return Effect.gen(function* () {
      const host = yield* make({ cloudConfigured: false });
      const status = yield* host.authorize(lend("A", true));
      expect(status.managed).toBe(false);
      expect(computer.links).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(layer));
  });
});
