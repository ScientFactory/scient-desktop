import {
  isUnconfiguredDefaultInstanceEnabled,
  resolveProviderInstanceEnabled,
  type ServerSettings,
} from "@t3tools/contracts/settings";
import type { ProviderConsumeResetCreditOutcome } from "@t3tools/contracts/providerUsageLimits";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import type { ResetActivity } from "@t3tools/contracts/server";
import * as Semaphore from "effect/Semaphore";
import { ServerConfig } from "../config.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import { UsageLimitSources } from "../usage/UsageLimitSources.ts";
import { ProviderInstanceRegistry } from "./ProviderInstanceRegistry.ts";
import { creditRedeemRequestId, type ExpiringReset, type ResetAttempt } from "./expiringReset.ts";
import type { ScientProviderInstance } from "./ScientProviderInstance.ts";

const nowMs = DateTime.now.pipe(Effect.map(DateTime.toEpochMillis));
const Receipt = Schema.Struct({
  requestId: Schema.String,
  group: Schema.String,
  kind: Schema.String,
  remaining: Schema.Number,
  expires: Schema.Number,
  updated: Schema.Number,
  outcome: Schema.Literals([
    "scheduled",
    "pending",
    "unknown",
    "reset",
    "alreadyRedeemed",
    "noCredit",
    "nothingToReset",
  ]),
});
type Receipt = typeof Receipt.Type;
const History = Schema.fromJsonString(Schema.Array(Receipt));
const readHistory = Schema.decodeUnknownEffect(History);
const encodeHistory = Schema.encodeEffect(History);

interface Route<E, F> {
  readonly accountId: string;
  readonly credits: ReadonlyArray<ExpiringReset>;
  readonly enabled: Effect.Effect<boolean>;
  readonly redeem: (attempt: ResetAttempt) => Effect.Effect<ProviderConsumeResetCreditOutcome, E>;
  readonly refresh: Effect.Effect<void, F>;
}

// Persist only opaque request/group keys and times. Discovery restores live routes after
// restart. A retry can never move to the next grant, even if the first response was lost.
export const makePlanner = Effect.fn("ExpiringResetWorker.makePlanner")(function* (
  filePath: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const lock = yield* Semaphore.make(1);
  const scope = yield* Effect.scope;
  const running = new Set<string>();
  let history: ReadonlyArray<Receipt> | undefined;
  const load = Effect.gen(function* () {
    if (!history)
      history = yield* fs.readFileString(filePath).pipe(
        Effect.catchIf(
          (e) => e.reason._tag === "NotFound",
          () => Effect.succeed("[]"),
        ),
        Effect.flatMap((contents) =>
          readHistory(contents).pipe(
            Effect.catch(() =>
              Effect.logWarning("Ignoring malformed expiring reset history").pipe(
                Effect.as([] as ReadonlyArray<Receipt>),
              ),
            ),
          ),
        ),
      );
    return history;
  });
  const save = Effect.fnUntraced(function* (entry: Receipt) {
    const next = [
      ...(yield* load).filter(
        (r) => r.requestId !== entry.requestId && r.expires > entry.updated - 7 * 86400_000,
      ),
      entry,
    ];
    yield* writeFileStringAtomically({ filePath, contents: yield* encodeHistory(next) });
    history = next;
  }, lock.withPermits(1));

  const launch = Effect.fnUntraced(function* <E, R>(key: string, job: Effect.Effect<void, E, R>) {
    if (running.has(key)) return;
    running.add(key);
    yield* job.pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not finish expiring reset work", { cause }),
      ),
      Effect.ensuring(
        Effect.sync(() => {
          running.delete(key);
        }),
      ),
      Effect.forkIn(scope),
    );
  });

  const observed = new Set<string>();
  const plan = Effect.fn("ExpiringResetWorker.plan")(function* <E, F>(route: Route<E, F>) {
    const now = yield* nowMs;
    const sorted = route.credits
      .filter((c) => c.remaining > 0 && Date.parse(c.expiresAt) > now)
      .toSorted(
        (a, b) =>
          Date.parse(a.expiresAt) - Date.parse(b.expiresAt) ||
          (a.creditId < b.creditId ? -1 : a.creditId > b.creditId ? 1 : 0),
      );
    for (const credit of sorted) {
      const expires = Date.parse(credit.expiresAt);
      const account = credit.kind === "codex" ? route.accountId : `claude:${route.accountId}`;
      const requestId = yield* creditRedeemRequestId(account, credit.creditId);
      const group = yield* creditRedeemRequestId(account, `group:${credit.kind}`);
      const records = yield* load;
      const previous = records.find((r) => r.requestId === requestId);
      // Never chain two interchangeable credits expiring together. A timeout could
      // mean the first has already been applied on a different machine.
      if (
        records.some(
          (r) =>
            r.group === group &&
            r.requestId !== requestId &&
            (r.expires === expires ||
              (r.expires > now && (r.outcome === "pending" || r.outcome === "unknown"))) &&
            r.outcome !== "scheduled",
        )
      )
        continue;
      const entry = {
        requestId,
        group,
        expires,
        kind: credit.kind,
        remaining: credit.remaining,
        updated: now,
      };
      observed.add(requestId);
      if (!previous || (previous.outcome === "scheduled" && previous.expires !== expires))
        yield* save({ ...entry, outcome: "scheduled" });
      if (expires - now > 120_000 || running.has(group)) continue;
      if (
        previous &&
        previous.outcome !== "scheduled" &&
        (previous.expires !== expires ||
          previous.remaining !== credit.remaining ||
          previous.outcome === "reset" ||
          previous.outcome === "alreadyRedeemed" ||
          previous.outcome === "noCredit" ||
          now - previous.updated < 25_000)
      )
        continue;
      if (!(yield* route.enabled)) continue;
      yield* save({ ...entry, outcome: "pending" });
      yield* launch(
        group,
        Effect.gen(function* () {
          let dispatched = false;
          const result = yield* route
            .redeem({
              accountId: route.accountId,
              credit,
              requestId,
              enabled: route.enabled,
              onDispatch: Effect.sync(() => {
                dispatched = true;
              }),
            })
            .pipe(Effect.timeout("65 seconds"), Effect.result);
          // A local refusal can be retried with a new reading. Never erase the
          // uncertainty of an earlier send just because a later preflight failed.
          const outcome = dispatched
            ? result._tag === "Success"
              ? result.success
              : "unknown"
            : !previous || previous.outcome === "scheduled"
              ? "scheduled"
              : "unknown";
          yield* save({ ...entry, updated: yield* nowMs, outcome });
          yield* Effect.logInfo("Automatic banked reset", { kind: credit.kind, outcome });
          yield* route.refresh.pipe(Effect.timeout("25 seconds"), Effect.ignore);
        }),
      );
    }
  });
  return { plan, launch, load, observed };
});

function allows(settings: ServerSettings, instance: ScientProviderInstance) {
  const entry = settings.providerInstances[instance.instanceId];
  return (
    settings.autoUseExpiringResets &&
    instance.enabled &&
    (entry
      ? entry.usageAccess !== "denied" && resolveProviderInstanceEnabled(entry)
      : isUnconfiguredDefaultInstanceEnabled(instance.instanceId))
  );
}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig;
  const path = yield* Path.Path;
  const settings = yield* ServerSettingsService;
  const instances = yield* ProviderInstanceRegistry;
  const hubs = yield* UsageLimitSources;
  const planner = yield* makePlanner(path.join(config.stateDir, "expiring-resets.json"));
  const lastRead = new Map<string, number>();
  const check = (predicate: (settings: ServerSettings) => boolean) =>
    settings.getSettings.pipe(
      Effect.map((s) => s.autoUseExpiringResets && predicate(s)),
      Effect.orElseSucceed(() => false),
    );
  let published: ReadonlyArray<Receipt> | undefined;
  let nextExpiry = 0;
  let lastObserved = new Set<string>();
  const tick = Effect.gen(function* () {
    const current = yield* settings.getSettings;
    if (!current.autoUseExpiringResets) {
      lastRead.clear();
      if (published) yield* hubs.publishResetActivity([]);
      published = undefined;
      return;
    }
    const now = yield* nowMs;
    // Regular provider checks own discovery. Only known expiring credits need
    // refreshes independent of foreground leases and the background profile.
    const history = yield* planner.load;
    planner.observed.clear();
    const refreshWhenDue = Effect.fnUntraced(function* <E>(
      key: string,
      checkedAt: string | undefined,
      refresh: Effect.Effect<void, E>,
      credits: ReadonlyArray<ExpiringReset>,
    ) {
      const active = credits.filter((c) => c.remaining > 0 && Date.parse(c.expiresAt) > now);
      if (!active.length) return;
      const near = active.some((c) => Date.parse(c.expiresAt) - now <= 300_000);
      const last = Math.max(checkedAt ? Date.parse(checkedAt) : 0, lastRead.get(key) ?? 0);
      if (last && now >= last && now - last < (near ? 60_000 : 900_000)) return;
      lastRead.set(key, now);
      yield* planner.launch(key, refresh.pipe(Effect.timeout("40 seconds"), Effect.ignore));
    });
    for (const instance of yield* instances.listInstances) {
      const consume = instance.consumeExpiringReset;
      if (!consume || !allows(current, instance)) continue;
      const snapshot = yield* instance.snapshot.getSnapshot;
      if (!snapshot.enabled || snapshot.auth.status !== "authenticated") continue;
      const enabled = check((s) => allows(s, instance)).pipe(
        Effect.flatMap((ok) =>
          ok
            ? instances
                .getInstance(instance.instanceId)
                .pipe(Effect.map((live) => live === instance))
            : Effect.succeed(false),
        ),
      );
      const refresh =
        instance.snapshot.refreshUsage?.({ fresh: true }) ??
        Effect.asVoid(instance.snapshot.refresh);
      const accountId =
        snapshot.auth.workspaceId ??
        (snapshot.driver === "codex" ? snapshot.auth.email : undefined);
      if (accountId && !snapshot.usageLimits?.unavailable)
        yield* planner.plan({
          accountId,
          credits: snapshot.usageLimits?.resetCredits?.expiring ?? [],
          enabled,
          redeem: consume,
          refresh,
        });
      yield* refreshWhenDue(
        "instance:" + instance.instanceId,
        snapshot.usageLimits?.checkedAt,
        refresh,
        snapshot.usageLimits?.resetCredits?.expiring ?? [],
      );
    }
    for (const source of yield* hubs.current) {
      const config = current.usageLimitSources[source.id];
      if (source.kind !== "cliproxy" || !config?.enabled || config.kind !== "cliproxy") continue;
      const enabled = check((s) => {
        const live = s.usageLimitSources[source.id];
        return live?.kind === "cliproxy" && live.enabled && live.url === config.url;
      });
      for (const account of source.accounts) {
        const accountId = account.workspaceId ?? account.email;
        if (account.driver !== "codex" || !accountId) continue;
        yield* planner.plan({
          accountId,
          credits: account.usageLimits.resetCredits?.expiring ?? [],
          enabled,
          redeem: (attempt) =>
            hubs
              .consumeResetCredit(
                { sourceId: source.id, accountId: account.id, creditId: attempt.credit.creditId },
                attempt,
              )
              .pipe(Effect.map((r) => r.outcome)),
          refresh: Effect.void,
        });
      }
      yield* refreshWhenDue(
        "hub:" + source.id,
        source.checkedAt,
        hubs.refreshHub(source.id),
        source.accounts.flatMap((account) => account.usageLimits.resetCredits?.expiring ?? []),
      );
    }
    if (
      published !== history ||
      now >= nextExpiry ||
      lastObserved.size !== planner.observed.size ||
      [...lastObserved].some((id) => !planner.observed.has(id))
    ) {
      const relevant = history.filter((r) =>
        r.outcome === "scheduled"
          ? r.expires > now && planner.observed.has(r.requestId)
          : r.updated > now - 7 * 86400_000,
      );
      const activity: ResetActivity = relevant
        .map((r) => ({
          provider: r.kind === "codex" ? ("Codex" as const) : ("Claude" as const),
          at: r.outcome === "scheduled" ? r.expires - 120_000 : r.updated,
          outcome: r.outcome === "pending" && r.expires <= now ? ("unknown" as const) : r.outcome,
        }))
        .filter(
          (entry, index, all) =>
            all.findIndex(
              (other) =>
                other.at === entry.at &&
                other.provider === entry.provider &&
                other.outcome === entry.outcome,
            ) === index,
        )
        .sort((a, b) =>
          a.outcome === "scheduled" && b.outcome === "scheduled"
            ? a.at - b.at
            : a.outcome === "scheduled"
              ? -1
              : b.outcome === "scheduled"
                ? 1
                : b.at - a.at,
        )
        .slice(0, 8);
      yield* hubs.publishResetActivity(activity);
      lastObserved = new Set(planner.observed);
      published = history;
      nextExpiry = Math.min(
        ...relevant.map((r) => (r.expires > now ? r.expires : r.updated + 7 * 86400_000)),
      );
    }
  });
  yield* (yield* Scheduler.Scheduler).register("expiring-resets", tick);
});
export const layer = Layer.effectDiscard(make).pipe(Layer.provide(Scheduler.layer));
