import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { UsageLimitSourceId } from "@t3tools/contracts/usageLimitSourceId";
import * as Layer from "effect/Layer";
import * as ServerConfig from "../config.ts";
import * as Settings from "../serverSettings.ts";
import { UsageLimitSources } from "../usage/UsageLimitSources.ts";
import { ProviderInstanceRegistry } from "./ProviderInstanceRegistry.ts";
import { layer, makePlanner } from "./ExpiringResetWorker.ts";
import { matchesCredit, beginResetDispatch, type ResetAttempt } from "./expiringReset.ts";
import { codexResetCreditsToContract } from "./codexUsageLimits.ts";
import { claudeResetCreditsToContract } from "./claudeResetCredits.ts";

const deadline = Date.parse("2026-12-31T23:59:00.000Z");
const first = {
  creditId: "first",
  expiresAt: "2026-12-31T23:59:00.000Z",
  kind: "codex",
  remaining: 1,
} as const;
const second = { ...first, creditId: "second" };
const file = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  return (yield* Path.Path).join(yield* fs.makeTempDirectoryScoped(), "receipts.json");
});

it.effect(
  "pins retry identity across lost replies, restarts and duplicate routes, and never rolls over to a second credit",
  () =>
    Effect.gen(function* () {
      const path = yield* file;
      const seen: ResetAttempt[] = [];
      const route = {
        accountId: "opaque-account",
        credits: [second, first],
        enabled: Effect.succeed(true),
        redeem: (attempt: ResetAttempt) =>
          Effect.gen(function* () {
            expect(yield* beginResetDispatch(attempt)).toBe(true);
            seen.push(attempt);
            if (seen.length === 1) return yield* Effect.fail("reply lost");
            return "alreadyRedeemed" as const;
          }),
      };
      yield* TestClock.setTime(deadline - 120001);
      const planner = yield* makePlanner(path);
      yield* planner.plan({ ...route, refresh: Effect.void });
      expect((yield* planner.load).map((r) => r.outcome)).toEqual(["scheduled", "scheduled"]);
      yield* TestClock.adjust(1);
      const refreshed = yield* Deferred.make<void>();
      yield* planner.plan({
        ...route,
        refresh: Deferred.succeed(refreshed, undefined).pipe(Effect.asVoid),
      });
      yield* Deferred.await(refreshed);
      yield* planner.plan({ ...route, refresh: Effect.void });
      expect(seen.map((a) => a.credit.creditId)).toEqual(["first"]);
      const restarted = yield* makePlanner(path);
      yield* TestClock.adjust("30 seconds");
      yield* restarted.plan({ ...route, credits: [second], refresh: Effect.void });
      expect((yield* restarted.load).find((r) => r.outcome === "pending")).toBeUndefined();
      const done = yield* Deferred.make<void>();
      yield* restarted.plan({
        ...route,
        refresh: Deferred.succeed(done, undefined).pipe(Effect.asVoid),
      });
      yield* Deferred.await(done);
      yield* TestClock.adjust("30 seconds");
      yield* (yield* makePlanner(path)).plan({ ...route, refresh: Effect.void });
      expect(seen.map((a) => a.credit.creditId)).toEqual(["first", "first"]);
      expect(seen[0]?.requestId).toBe(seen[1]?.requestId);
      expect((yield* restarted.load).map((r) => r.outcome)).toContain("alreadyRedeemed");
      expect(yield* (yield* FileSystem.FileSystem).readFileString(path)).not.toContain(
        route.accountId,
      );
    }).pipe(Effect.provide(Layer.merge(NodeServices.layer, NodeCrypto.layer))),
);

it.effect("checks the switch and exact deadline again at dispatch, including a late wake", () =>
  Effect.gen(function* () {
    let enabled = true;
    const attempt = {
      accountId: "a",
      requestId: "r",
      onDispatch: Effect.void,
      credit: first,
      enabled: Effect.sync(() => enabled),
    };
    yield* TestClock.setTime(deadline - 120001);
    expect(yield* beginResetDispatch(attempt)).toBe(false);
    yield* TestClock.adjust(1);
    expect(yield* beginResetDispatch(attempt)).toBe(true);
    enabled = false;
    expect(yield* beginResetDispatch(attempt)).toBe(false);
    enabled = true;
    yield* TestClock.setTime(deadline - 1);
    expect(yield* beginResetDispatch(attempt)).toBe(true);
    yield* TestClock.adjust(1);
    expect(yield* beginResetDispatch(attempt)).toBe(false);
  }),
);

it("retains exact expiries while excluding unknown, non-expiring, stale and already used grants", () => {
  const c = {
    status: "available",
    resetType: "codexRateLimits",
    expiresAt: deadline / 1000,
    id: "first",
  };
  const mapped = codexResetCreditsToContract({
    availableCount: 3,
    credits: [
      { ...c, id: "later", expiresAt: deadline / 1000 + 60 },
      c,
      { ...c, id: "other", resetType: "unknown", expiresAt: deadline / 1000 - 60 },
      { ...c, id: "old", status: "redeemed" },
      { ...c, id: "forever", expiresAt: null },
    ],
  });
  expect(mapped?.expiring?.map((x) => x.creditId)).toEqual(["first", "later"]);
  expect(mapped?.nextCreditId).toBe("first");
  expect(mapped?.nextExpiresAt).toBe(first.expiresAt);
  const grant = {
    id: "first",
    type: "weekly",
    usable_now: true,
    resets_left: 2,
    ends_at: first.expiresAt,
  };
  const grants = claudeResetCreditsToContract(
    {
      eligible: true,
      next_grant_id: "later",
      grants: [
        { ...grant, id: "later", ends_at: "2027-01-14T18:00:00Z" },
        grant,
        { ...grant, id: "paused", paused: true },
        { ...grant, id: "expired", ends_at: "2026-01-14T18:00:00Z" },
      ],
    },
    deadline - 1000,
  );
  expect(grants?.expiring?.map((x) => x.creditId)).toEqual(["later", "first"]);
  const attempt = {
    credit: { ...first, kind: "weekly" as const, remaining: 2 },
    enabled: Effect.succeed(true),
    accountId: "org",
    requestId: "one",
    onDispatch: Effect.void,
  };
  expect(matchesCredit(attempt, grants)).toBe(true);
  expect(matchesCredit({ ...attempt, credit: { ...attempt.credit, remaining: 1 } }, grants)).toBe(
    false,
  );
});

it.effect(
  "runs without a client on the server scheduler and honors opt-out and re-enable inside the window",
  () =>
    Effect.gen(function* () {
      const settings = yield* Settings.ServerSettingsService;
      const id = UsageLimitSourceId.make("hub");
      const idle = UsageLimitSourceId.make("no-credits");
      const polled: string[] = [];
      yield* settings.updateSettings({
        autoUseExpiringResets: false,
        usageLimitSources: {
          [idle]: {
            kind: "cliproxy",
            url: "https://idle.test",
            managementKey: "test",
            enabled: true,
          },
          [id]: { kind: "cliproxy", url: "https://hub.test", managementKey: "test", enabled: true },
        },
      });
      yield* TestClock.setTime(deadline - 90_000);
      const checkedAt = "2026-12-31T23:57:30.000Z";
      const requests: string[] = [];
      const done = yield* Deferred.make<void>();
      const deps = Layer.mergeAll(
        Layer.mock(ProviderInstanceRegistry)({ listInstances: Effect.succeed([]) }),
        Layer.mock(UsageLimitSources)({
          current: Effect.succeed([
            {
              id: idle,
              kind: "cliproxy",
              label: "idle",
              checkedAt: "2026-12-30T00:00:00.000Z",
              accounts: [],
            },
            {
              id,
              checkedAt,
              kind: "cliproxy",
              label: "hub",
              accounts: [
                {
                  id: "login",
                  driver: ProviderDriverKind.make("codex"),
                  workspaceId: "account-id",
                  usageLimits: {
                    checkedAt,
                    windows: [
                      {
                        id: "week",
                        kind: "weekly",
                        label: "Week",
                        usedPercent: 1,
                        resetsAt: "2026-12-31T23:59:01.000Z",
                      },
                    ],
                    resetCredits: { availableCount: 2, expiring: [first, second] },
                  },
                },
              ],
            },
          ]),
          publishResetActivity: () => Effect.void,
          refreshHub: (source) =>
            Effect.sync(() => {
              polled.push(source);
            }),
          consumeResetCredit: (input, attempt) =>
            Effect.gen(function* () {
              if (!attempt || !(yield* beginResetDispatch(attempt)))
                return { outcome: "noCredit" as const };
              requests.push(input.creditId);
              yield* Deferred.succeed(done, undefined);
              return { outcome: "reset" as const };
            }),
        }),
      );
      yield* Layer.build(layer.pipe(Layer.provide(deps)));
      yield* TestClock.adjust("10 seconds");
      expect(requests).toEqual([]);
      yield* settings.updateSettings({ autoUseExpiringResets: true });
      yield* TestClock.adjust("5 seconds");
      yield* Deferred.await(done);
      expect(requests).toEqual(["first"]);
      expect(polled).toEqual([]);
    }).pipe(
      // Stop the worker and its receipt writer before ServerConfig removes the fixture.
      Effect.scoped,
      Effect.provide(
        Layer.merge(
          Settings.layerTest(),
          ServerConfig.layerTest("fixture", { prefix: "scient-reset-" }),
        ).pipe(Layer.provideMerge(Layer.merge(NodeServices.layer, NodeCrypto.layer))),
      ),
    ),
);

it.effect("recovers a malformed journal and replaces it with a readable schedule", () =>
  Effect.gen(function* () {
    const path = yield* file;
    yield* (yield* FileSystem.FileSystem).writeFileString(path, "[{");
    yield* TestClock.setTime(deadline - 300_000);
    const planner = yield* makePlanner(path);
    yield* planner.plan({
      accountId: "account",
      credits: [first],
      enabled: Effect.succeed(true),
      redeem: () => Effect.die("early redemption"),
      refresh: Effect.void,
    });
    expect((yield* (yield* makePlanner(path)).load).map((r) => r.outcome)).toEqual(["scheduled"]);
  }).pipe(Effect.provide(Layer.merge(NodeServices.layer, NodeCrypto.layer))),
);

it.effect("a refused preflight allows a refreshed Claude count, a provider refusal is final", () =>
  Effect.gen(function* () {
    const path = yield* file;
    yield* TestClock.setTime(deadline - 110_000);
    const sent: number[] = [];
    for (const remaining of [3, 2, 2]) {
      const planner = yield* makePlanner(path);
      const refreshed = yield* Deferred.make<void>();
      yield* planner.plan({
        accountId: "org",
        credits: [{ ...first, kind: "weekly", remaining }],
        enabled: Effect.succeed(true),
        redeem: (attempt) =>
          Effect.gen(function* () {
            if (remaining === 2 && (yield* beginResetDispatch(attempt))) sent.push(remaining);
            return "noCredit" as const;
          }),
        refresh: Deferred.succeed(refreshed, undefined).pipe(Effect.asVoid),
      });
      if ((yield* planner.load).some((r) => r.outcome === "pending"))
        yield* Deferred.await(refreshed);
      expect((yield* planner.load)[0]?.outcome).toBe(remaining === 3 ? "scheduled" : "noCredit");
      yield* TestClock.adjust("30 seconds");
    }
    expect(sent).toEqual([2]);
  }).pipe(Effect.provide(Layer.merge(NodeServices.layer, NodeCrypto.layer))),
);
