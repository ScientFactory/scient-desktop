// SCIENT-FORK:START link-supersession — whole file.
import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as TestClock from "effect/testing/TestClock";
import { vi } from "vite-plus/test";

import { ManagedEndpointAllocations } from "../src/environments/ManagedEndpointAllocations.ts";
import * as ManagedEndpointProvider from "../src/environments/ManagedEndpointProvider.ts";
import { LinkSupersession } from "../src/environments/LinkSupersession.ts";
import { relayManagedEndpointAllocations } from "../src/persistence/schema.ts";
import * as Story from "../testkit/story/Story.ts";

describe("Connect account supersession", () => {
  const story = Story.make({ name: "link-supersession" });
  const old = Story.User.ref("user_old");
  const next = Story.User.ref("user_next", { email: "owner@example.test" });
  const host = Story.Host.ref("env-switch");

  it.effect("removes only the connected tunnel, DNS and inbox of the superseded identity", () => {
    const otherKey = Story.Host.impostorOf(host);
    const unrelated = Story.User.ref("user_other_key");
    let oldTunnel = "";
    let oldInbox = "";
    return story(
      Story.User.link(unrelated, otherKey),
      Story.User.link(old, host),
      Story.Cloudflare.setConnections(host, 1),
      Story.do("remember the first owner's resources", (state) => {
        oldTunnel = state.getLinkedHost(host).tunnelId!;
        oldInbox = state.getLinkedHost(host).endpointKey!;
      }),
      Story.User.link(next, host),
      Story.User.link(next, host),
      Story.expect("the other key and current owner retain their resources", ({ ctx }) =>
        Effect.gen(function* () {
          const rows = yield* Effect.promise(() =>
            ctx.db.select().from(relayManagedEndpointAllocations),
          );
          expect(rows.map((row) => row.userId).toSorted()).toEqual([next.userId, unrelated.userId]);
          expect(ctx.cloudflare.tunnels.get(oldTunnel)?.deletedAt).toBeTruthy();
          expect(ctx.cloudflare.calls.filter((call) => call.op === "tunnel.disconnect")).toEqual([
            { op: "tunnel.disconnect", target: oldTunnel },
          ]);
          expect(ctx.cloudflare.dnsRecords.size).toBe(2);
          for (const row of rows) {
            expect(ctx.cloudflare.tunnels.get(row.tunnelId!)?.deletedAt).toBeNull();
            expect(ctx.cloudflare.dnsRecords.has(row.dnsRecordId!)).toBe(true);
          }
          expect(ctx.hookInbox.clearedEndpoints).toEqual([oldInbox]);
        }),
      ),
      Story.User.listEnvironments(old),
      Story.ok({ environments: [] }),
      Story.User.listEnvironments(unrelated),
      Story.ok({ environments: [{ environmentId: host.id }] }),
    );
  });

  it.effect("does not unlink, disconnect or clear the inbox of a concurrent relink", () =>
    story(
      Story.User.link(old, host),
      Story.User.startLink(next),
      Story.ok(),
      Story.do("pause after commit until the original account links again", (state) =>
        Effect.gen(function* () {
          const service = yield* state.ctx.run(LinkSupersession);
          const cleanup = service.cleanup;
          const committed = yield* Deferred.make<void>();
          const resume = yield* Deferred.make<void>();
          const spy = vi
            .spyOn(service, "cleanup")
            .mockImplementationOnce((input) =>
              Deferred.succeed(committed, undefined).pipe(
                Effect.andThen(Deferred.await(resume)),
                Effect.andThen(cleanup(input)),
              ),
            );
          const older = yield* Effect.forkChild(Story.User.completeLink(next, host).run(state));
          yield* Deferred.await(committed);
          for (const step of Story.User.link(old, host)) yield* step.run(state);
          yield* Story.Cloudflare.setConnections(host, 1).run(state);
          const current = state.getLinkedHost(host);
          yield* Story.Host.setPreferences(host, { holdWebhooksWhileOffline: true }).run(state);
          yield* Story.Host.respondWith(host, {
            onHook: () => new Response("", { status: 530 }),
          }).run(state);
          yield* Story.Hook.send(host, { body: "for the current owner" }).run(state);
          yield* Story.status(202).run(state);
          const cleared = [...state.ctx.hookInbox.clearedEndpoints];
          yield* Deferred.succeed(resume, undefined);
          yield* Fiber.join(older);
          spy.mockRestore();
          // The older HTTP response also overwrites the story driver's local host record.
          state.setLinkedHost(host, current);
          expect(state.ctx.hookInbox.clearedEndpoints).toEqual(cleared);
          expect(state.ctx.cloudflare.tunnels.get(current.tunnelId!)).toMatchObject({
            connections: 1,
            deletedAt: null,
          });
          expect(
            [...state.ctx.cloudflare.dnsRecords.values()].map((record) => record.name),
          ).toEqual([current.hostname]);
        }),
      ),
      Story.ok(),
      Story.Host.wakeHooks(host),
      Story.ok({ pending: true }),
      Story.User.listEnvironments(old),
      Story.ok({ environments: [{ environmentId: host.id }] }),
      Story.User.listEnvironments(next),
      Story.ok({ environments: [] }),
    ),
  );

  it.effect("lets a connected former tunnel finish disconnecting within the request budget", () =>
    story(
      Story.User.link(old, host),
      Story.Cloudflare.setConnections(host, 1),
      Story.User.startLink(next),
      Story.ok(),
      Story.do("delay each teardown request", (state) =>
        Effect.gen(function* () {
          const tunnel = state.getLinkedHost(host).tunnelId!;
          const started = yield* Deferred.make<void>();
          state.ctx.cloudflare.onDnsOp = (op) =>
            op === "dns.delete"
              ? Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.sleep(700)))
              : undefined;
          state.ctx.cloudflare.onTunnelOp = (_, id) =>
            id === tunnel ? Effect.sleep(700) : undefined;
          const pending = yield* Effect.forkChild(Story.User.completeLink(next, host).run(state));
          yield* Deferred.await(started);
          yield* TestClock.adjust("4 seconds");
          yield* Fiber.join(pending);
          expect(state.ctx.cloudflare.tunnels.get(tunnel)?.deletedAt).toBeTruthy();
        }),
      ),
      Story.ok({ cloudUserId: next.userId }),
    ),
  );

  it.effect("rejects a link when the tunnel is released before commit but its ID remains", () =>
    story(
      Story.User.startLink(old),
      Story.ok(),
      Story.do("release the newly provisioned tunnel", (state) =>
        Effect.gen(function* () {
          const provider = yield* state.ctx.run(ManagedEndpointProvider.ManagedEndpointProvider);
          const provision = provider.provision;
          using _release = vi.spyOn(provider, "provision").mockImplementationOnce((input) =>
            provision(input).pipe(
              Effect.tap(() =>
                provider
                  .release({
                    userId: old.userId,
                    environmentId: host.id,
                    markReleased: true,
                  })
                  .pipe(Effect.orDie),
              ),
            ),
          );
          yield* Story.User.completeLink(old, host).run(state);
        }),
      ),
      Story.status(503, { reason: "managed_endpoint_provisioning_failed" }),
      Story.User.listEnvironments(old),
      Story.ok({ environments: [] }),
    ),
  );

  for (const outcome of ["success", "failure", "timeout", "locked", "replaced"] as const) {
    const firstLink = outcome === "replaced";
    const winnerOwner = firstLink ? old : next;
    it.effect(
      firstLink
        ? "rejects a first link when a second attempt has replaced its tunnel"
        : `rejects a late refresh after an account switch and tunnel deletion ${outcome}`,
      () =>
        story(
          ...(firstLink ? [] : Story.User.link(old, host)),
          Story.advance("1 second"),
          Story.User.startLink(old),
          Story.ok(),
          Story.do("commit a competing link before the paused request", (state) =>
            Effect.gen(function* () {
              const provider = yield* state.ctx.run(
                ManagedEndpointProvider.ManagedEndpointProvider,
              );
              const provision = provider.provision;
              const ready = yield* Deferred.make<void>();
              const resume = yield* Deferred.make<void>();
              using _pause = vi.spyOn(provider, "provision").mockImplementationOnce((input) =>
                provision(input).pipe(
                  Effect.tap(() => Deferred.succeed(ready, undefined)),
                  Effect.tap(() => Deferred.await(resume)),
                ),
              );
              const late = yield* Effect.forkChild(Story.User.completeLink(old, host).run(state));
              yield* Deferred.await(ready);
              if (outcome === "failure") {
                yield* Story.Cloudflare.failTunnelOp("tunnel.delete", { once: true }).run(state);
              }
              if (outcome === "timeout") {
                yield* Story.Cloudflare.slowTunnelOp("tunnel.delete", "10 seconds").run(state);
              }
              const firstInbox =
                outcome === "locked" ? state.getLinkedHost(host).endpointKey : undefined;
              // Model SELECT ... SKIP LOCKED while the old refresh owns the row.
              using _skip =
                outcome === "locked"
                  ? vi
                      .spyOn(yield* state.ctx.run(LinkSupersession), "cleanup")
                      .mockImplementationOnce(() => Effect.void)
                  : undefined;
              const switching = yield* Effect.forkChild(
                Effect.gen(function* () {
                  for (const step of Story.User.link(winnerOwner, host)) yield* step.run(state);
                }),
              );
              const cloud = state.ctx.cloudflare;
              if (outcome === "timeout") {
                yield* Queue.take(cloud.slowTunnelOp!.changes);
                yield* TestClock.adjust("6 seconds");
                cloud.slowTunnelOp = undefined;
              }
              yield* Fiber.join(switching);
              expect(cloud.dnsRecords.size).toBe(outcome === "locked" ? 2 : 1);
              const winner = state.getLinkedHost(host);
              yield* Deferred.succeed(resume, undefined);
              yield* Fiber.join(late);
              expect(cloud.tunnels.get(winner.tunnelId!)?.deletedAt).toBeNull();
              if (outcome === "locked") {
                expect(state.ctx.hookInbox.clearedEndpoints).toEqual([firstInbox]);
              }
              expect(cloud.dnsRecords.size).toBe(1);
            }),
          ),
          firstLink
            ? Story.status(503, { reason: "managed_endpoint_provisioning_failed" })
            : Story.status(400, { reason: "link_removed" }),
          Story.User.listEnvironments(winnerOwner),
          Story.ok({ environments: [{ environmentId: host.id }] }),
          Story.User.listEnvironments(firstLink ? next : old),
          Story.ok({ environments: [] }),
        ),
    );
  }

  for (const scenario of ["idle", "connected", "register", "relink", "publish-only"] as const) {
    const connected = scenario === "connected" || scenario === "publish-only";
    it.effect(
      `cleans up only retired resources when recovery overlaps a link change (${scenario})`,
      () =>
        story(
          Story.User.link(old, host),
          Story.Host.setPreferences(host, { holdWebhooksWhileOffline: true }),
          Story.Host.respondWith(host, { onHook: () => new Response("", { status: 530 }) }),
          Story.Hook.send(host, { body: "before the switch" }),
          Story.status(202),
          Story.Cloudflare.setConnections(host, connected ? 1 : 0),
          Story.do("switch accounts before recovery can enable the tunnel", (state) =>
            Effect.gen(function* () {
              const tunnel = state.getLinkedHost(host).tunnelId!;
              const allocations = yield* state.ctx.run(ManagedEndpointAllocations);
              const enable = allocations.enableRecovery;
              const ready = yield* Deferred.make<void>();
              const resume = yield* Deferred.make<void>();
              using _pause = vi
                .spyOn(allocations, "enableRecovery")
                .mockImplementationOnce((input) =>
                  Deferred.succeed(ready, undefined).pipe(
                    Effect.andThen(Deferred.await(resume)),
                    Effect.andThen(enable(input)),
                  ),
                );
              const request =
                scenario === "register"
                  ? Story.Host.registerRecovery(host, {
                      origin: { localHttpHost: "127.0.0.1", localHttpPort: 4884 },
                    })
                  : Story.Host.recoverTunnel(host, { dnsMissing: true });
              const recovery = yield* Effect.forkChild(request.run(state));
              yield* Deferred.await(ready);
              if (scenario === "publish-only") {
                for (const step of Story.User.link(old, host, { managedTunnelsEnabled: false })) {
                  yield* step.run(state);
                }
                yield* Deferred.succeed(resume, undefined);
                yield* Fiber.join(recovery);
                expect(state.ctx.cloudflare.tunnels.get(tunnel)?.connections).toBe(1);
                expect(state.ctx.hookInbox.clearedEndpoints).toEqual([]);
                return;
              }
              // PGlite has one connection. Model SKIP LOCKED during recovery's provisioning.
              using _skip = vi
                .spyOn(yield* state.ctx.run(LinkSupersession), "cleanup")
                .mockImplementationOnce(() => Effect.void);
              for (const step of Story.User.link(next, host)) yield* step.run(state);
              if (scenario === "relink") {
                // Let recovery resume after the replacement exists but before its link commits.
                const provider = yield* state.ctx.run(
                  ManagedEndpointProvider.ManagedEndpointProvider,
                );
                const provision = provider.provision;
                using _relink = vi.spyOn(provider, "provision").mockImplementationOnce((input) =>
                  provision(input).pipe(
                    Effect.tap(() => Deferred.succeed(resume, undefined)),
                    Effect.tap(() => Fiber.await(recovery)),
                  ),
                );
                for (const step of Story.User.link(old, host)) yield* step.run(state);
                yield* Fiber.join(recovery);
                const replacement = state.getLinkedHost(host).tunnelId!;
                expect(replacement).not.toBe(tunnel);
                expect(state.ctx.cloudflare.tunnels.get(replacement)?.deletedAt).toBeNull();
              } else {
                yield* Deferred.succeed(resume, undefined);
                yield* Fiber.join(recovery);
              }
              expect(state.ctx.cloudflare.tunnels.get(tunnel)?.deletedAt).toBeTruthy();
            }),
          ),
          ...(scenario === "relink" ? [] : [Story.status(401)]),
          ...(scenario === "publish-only" || scenario === "relink"
            ? []
            : Story.User.link(old, host)),
          ...(scenario === "publish-only"
            ? []
            : [Story.Host.wakeHooks(host), Story.ok({ pending: false })]),
        ),
    );
  }

  it.effect("retries DNS and allocation cleanup after the reaper released the tunnel", () =>
    Story.make({
      name: "link-supersession-released",
      config: { legacyManagedEndpointCleanupMode: "enabled" },
    })(
      Story.User.link(old, host),
      Story.do("fail the first DNS deletion", ({ ctx }) =>
        Effect.sync(() => {
          ctx.cloudflare.onDnsOp = (op) =>
            op === "dns.delete"
              ? Effect.fail(
                  new ManagedEndpointProvider.ManagedEndpointDnsClientError({
                    operation: "delete-record",
                    cause: new Error("DNS temporarily unavailable"),
                  }),
                )
              : undefined;
        }),
      ),
      Story.User.link(next, host, { managedTunnelsEnabled: false }),
      Story.Cloudflare.clearFailures(),
      Story.advance("3 days"),
      Story.reap({ deletedLegacy: 1 }),
      Story.expect("the released allocation still has DNS", ({ ctx }) => {
        expect(ctx.cloudflare.dnsRecords.size).toBe(1);
      }),
      Story.User.link(next, host, { managedTunnelsEnabled: false }),
      Story.expect("a subsequent link finishes cleanup", ({ ctx }) =>
        Effect.gen(function* () {
          expect(ctx.cloudflare.dnsRecords.size).toBe(0);
          expect(
            yield* Effect.promise(() => ctx.db.select().from(relayManagedEndpointAllocations)),
          ).toEqual([]);
        }),
      ),
    ),
  );

  it.effect("bounds slow cleanup before the HTTP deadline", () =>
    story(
      Story.User.link(old, host),
      Story.Cloudflare.slowTunnelOp("tunnel.create", "8 seconds"),
      Story.User.startLink(next),
      Story.ok(),
      Story.do("advance past the cleanup budget", (state) =>
        Effect.gen(function* () {
          const slow = state.ctx.cloudflare.slowTunnelOp!;
          const deleting = yield* Deferred.make<void>();
          state.ctx.cloudflare.onTunnelOp = (op) =>
            op === "tunnel.delete"
              ? Deferred.succeed(deleting, undefined).pipe(
                  Effect.andThen(Effect.sleep("15 seconds")),
                )
              : undefined;
          const pending = yield* Effect.forkChild(Story.User.completeLink(next, host).run(state));
          yield* Queue.take(slow.changes);
          yield* TestClock.adjust("8 seconds");
          yield* Deferred.await(deleting);
          yield* TestClock.adjust("2 seconds");
          yield* Fiber.join(pending);
          expect([...state.ctx.cloudflare.tunnels.values()][0]?.deletedAt).toBeNull();
        }),
      ),
      Story.ok({ cloudUserId: next.userId }),
    ),
  );

  it.effect("cleans up after host approval too", () =>
    story(
      Story.User.link(old, host),
      Story.User.exists(next),
      Story.Host.requestEnrollment(host),
      Story.ok(),
      Story.User.approveHostRequest(next, host),
      Story.ok(),
      Story.Host.pollEnrollment(host),
      Story.ok(),
      Story.Host.linkEnrollment(host),
      Story.ok({ cloudUserId: next.userId }),
      Story.expect("only the approved owner's tunnel remains", ({ ctx }) => {
        expect(ctx.cloudflare.dnsRecords.size).toBe(1);
        expect(
          [...ctx.cloudflare.tunnels.values()].filter((t) => t.deletedAt === null),
        ).toHaveLength(1);
      }),
    ),
  );

  it.effect("returns the committed link on teardown failure and retries on a later link", () =>
    story(
      Story.User.link(old, host),
      Story.Cloudflare.failTunnelOp("tunnel.delete", { once: true }),
      Story.User.link(next, host, { managedTunnelsEnabled: false }),
      Story.expect("DNS was removed before the failed tunnel delete", ({ ctx }) => {
        expect(ctx.cloudflare.dnsRecords.size).toBe(0);
        expect([...ctx.cloudflare.tunnels.values()][0]?.deletedAt).toBeNull();
      }),
      Story.User.link(next, host, { managedTunnelsEnabled: false }),
      Story.expect("retry finishes the allocation", ({ ctx }) =>
        Effect.gen(function* () {
          expect([...ctx.cloudflare.tunnels.values()][0]?.deletedAt).toBeTruthy();
          expect(
            yield* Effect.promise(() => ctx.db.select().from(relayManagedEndpointAllocations)),
          ).toEqual([]);
        }),
      ),
    ),
  );
});
// SCIENT-FORK:END link-supersession
