import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { CONNECT_REPORT_TYP } from "@t3tools/contracts/relay";
import * as Crypto from "../../testkit/story/Crypto.ts";
import * as Story from "../../testkit/story/Story.ts";

const owner = Story.User.ref("owner");
const host = Story.Host.ref("studio");
const run = Story.make({ name: "scient-connect-shutdown" });

const link = (generation: number | undefined, user = owner) =>
  Story.do("submit a numbered proof", (state) =>
    Effect.gen(function* () {
      const identity = state.ensureHost(host);
      const proof = yield* Crypto.signLinkProof({
        host: identity,
        nowSeconds: yield* state.nowSeconds,
        challenge: state.lastChallenge!,
        ...(generation ? { connectGeneration: generation } : {}),
      });
      const answer = yield* state.http("POST", "/v1/client/environment-links", {
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${state.ensureUser(user).sessionToken}`,
        },
        body: JSON.stringify({
          proof,
          notificationsEnabled: true,
          liveActivitiesEnabled: true,
          managedTunnelsEnabled: true,
        }),
      });
      if (answer.status === 200 && generation)
        expect(answer.body).toMatchObject({
          connect: { generation, environmentPublicKey: identity.publicKeyPem.trim() },
        });
    }),
  );
const sendReport =
  (through: number, stopped: boolean) =>
  (state: import("../../testkit/story/Runner.ts").StoryState) =>
    Effect.gen(function* () {
      const identity = state.ensureHost(host);
      const now = yield* state.nowSeconds;
      const proof = yield* identity.signJwt(
        {
          iss: `t3-env:${host.id}`,
          aud: Crypto.TEST_RELAY_ISSUER,
          sub: host.id,
          iat: now,
          exp: now + 120,
          jti: Crypto.randomJti(),
          environmentId: host.id,
          environmentPublicKey: identity.publicKeyPem.trim(),
          report: { through, stopped, copy: "pending" },
        },
        { typ: CONNECT_REPORT_TYP },
      );
      return yield* state.http("POST", "/v1/environment/connect-report", {
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ proof }),
      });
    });
const report = (through: number, stopped: boolean) =>
  Story.do("host reports shutdown", (state) => Effect.asVoid(sendReport(through, stopped)(state)));
const check = (progress: string, user = owner) =>
  Story.do("read a former link", (state) =>
    Effect.gen(function* () {
      const res = yield* state.http("POST", "/v1/client/connect-outcome", {
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${state.ensureUser(user).sessionToken}`,
        },
        body: JSON.stringify({
          environmentId: host.id,
          environmentPublicKey: state.ensureHost(host).publicKeyPem.trim(),
          generation: 7,
        }),
      });
      expect(res.body).toMatchObject({ progress });
    }),
  );
it.effect(
  "a signed stop arrives before saved, after losing a link reply, and cannot remove the next tunnel",
  () =>
    run(
      Story.User.startLink(owner),
      link(7),
      Story.status(200),
      Story.User.startLink(owner),
      link(8),
      Story.status(200),
      report(8, true),
      Story.status(200),
      check("stopped"),
      check("unknown", Story.User.ref("other")),
      Story.expect("retired allocation gone", ({ ctx }) => {
        expect(Array.from(ctx.cloudflare.tunnels.values()).filter((t) => !t.deletedAt).length).toBe(
          0,
        );
      }),
      Story.User.startLink(owner),
      link(9),
      Story.status(200),
      report(8, false),
      Story.status(200),
      check("changed"),
      Story.expect("new tunnel survived", ({ ctx }) => {
        expect(Array.from(ctx.cloudflare.tunnels.values()).filter((t) => !t.deletedAt).length).toBe(
          1,
        );
      }),
      Story.User.startLink(owner),
      Story.User.completeLink(owner, host),
      Story.status(400),
    ),
);

it.effect(
  "retirement during provider setup fences the final commit and releases the late allocation",
  () =>
    run(
      Story.User.startLink(owner),
      Story.do("pause at tunnel token delivery", (state) =>
        Effect.sync(() => {
          state.ctx.cloudflare.onTunnelOp = (op) =>
            op === "tunnel.getToken"
              ? Effect.gen(function* () {
                  state.ctx.cloudflare.onTunnelOp = undefined;
                  expect((yield* sendReport(7, false)(state)).status).toBe(200);
                })
              : undefined;
        }),
      ),
      link(7),
      Story.status(400),
      Story.expect("no orphaned tunnel", ({ ctx }) => {
        expect(ctx.cloudflare.onTunnelOp).toBeUndefined();
        expect([...ctx.cloudflare.tunnels.values()].filter((t) => !t.deletedAt)).toHaveLength(0);
      }),
      check("unknown"),
      Story.User.startLink(owner),
      link(7),
      Story.status(400),
      Story.User.startLink(owner),
      link(8),
      Story.status(200),
    ),
);

const other = Story.User.ref("new-owner");
const remove = (generation?: number) =>
  Story.do("remove the observed version", (state) =>
    Effect.gen(function* () {
      const headers = {
        "content-type": "application/json",
        authorization: `Bearer ${state.ensureUser(owner).sessionToken}`,
      };
      if (!generation) {
        const response = yield* state.http("DELETE", `/v1/client/environment-links/${host.id}`, {
          headers,
        });
        expect(response.status).toBe(409);
        return;
      }
      const response = yield* state.http("POST", "/v1/client/remove-observed-link", {
        headers,
        body: JSON.stringify({
          environmentId: host.id,
          environmentPublicKey: state.ensureHost(host).publicKeyPem.trim(),
          generation,
        }),
      });
      expect(response.body).toEqual({ ok: generation === 7 });
    }),
  );
it.effect(
  "legacy and stale deletes cannot remove a numbered link, account removal alone never confirms Off",
  () =>
    run(
      Story.User.startLink(owner),
      link(7),
      Story.status(200),
      remove(),
      remove(6),
      remove(7),
      check("unknown"),
      report(7, true),
      Story.status(200),
      check("stopped"),
    ),
);
it.effect("moving a computer leaves no progress visible to its former owner", () =>
  run(
    Story.User.startLink(owner),
    link(7),
    Story.status(200),
    Story.User.startLink(other),
    link(8, other),
    Story.status(200),
    Story.expect("the former owner's tunnel is gone", ({ ctx }) => {
      expect([...ctx.cloudflare.tunnels.values()].filter((t) => !t.deletedAt)).toHaveLength(1);
    }),
    report(7, true),
    check("unknown"),
    check("changed", other),
    report(8, true),
    check("unknown"),
    check("stopped", other),
  ),
);

it.effect(
  "a legacy retirement reaches the relay but cannot tear down the first numbered link",
  () =>
    run(
      Story.User.startLink(owner),
      link(undefined),
      Story.status(200),
      report(0, true),
      Story.status(200),
      Story.expect("legacy allocation released", ({ ctx }) => {
        expect([...ctx.cloudflare.tunnels.values()].filter((t) => !t.deletedAt)).toHaveLength(0);
      }),
      Story.User.startLink(owner),
      link(1),
      Story.status(200),
      report(0, true),
      Story.status(200),
      Story.expect("numbered allocation survived", ({ ctx }) => {
        expect([...ctx.cloudflare.tunnels.values()].filter((t) => !t.deletedAt)).toHaveLength(1);
      }),
    ),
);
