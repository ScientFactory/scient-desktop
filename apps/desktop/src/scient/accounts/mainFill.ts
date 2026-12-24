// oxlint-disable effecttsgo/global-date, effecttsgo/crypto-random-uuid-in-effect -- Cookie transactions run as plain async Electron work.
import { BrowserImportSourceId, type BrowserImportResult } from "@t3tools/contracts/browserImport";
import {
  BrowserProfileId,
  DEFAULT_BROWSER_PROFILE_ID,
  INCOGNITO_BROWSER_PROFILE_ID,
} from "@t3tools/contracts/browserProfile";
import { EnvironmentId, IsoDateTime } from "@t3tools/contracts/baseSchemas";
import { GOOGLE_SITE, type SessionCookie } from "@t3tools/contracts/scient/accounts";
import { PRIMARY_LOCAL_ENVIRONMENT_ID } from "@t3tools/contracts/ipc";
import type { DesktopFillMainResult } from "@t3tools/contracts/scient/desktopAccountsBridge";
import {
  applyUnit,
  isLive,
  deleteCookies,
  jarUnits,
  mergeUnits,
  readJar,
  setCookies,
  unitCookies,
  unitSites,
  unitFingerprint,
  withdrawCopies,
  type CdpSend,
  type CookieStore,
  type MainCopy,
  type UnitOutcome,
} from "@t3tools/shared/scientSessionCookies";
import { reachesFromParent, siteOf } from "@t3tools/shared/scientSiteMatch";
import type * as Electron from "electron";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import { resolvePartitionScope } from "../../ipc/methods/preview.ts";
import { BrowserImport } from "../../preview/BrowserImport/BrowserImport.ts";
import { PreviewManager } from "../../preview/Manager.ts";
import { mainCopyRecords } from "./mainCopies.ts";
import { inJarTurn } from "./jarTurns.ts";
import {
  jarGeneration,
  mainInsertTracker,
  markOwnWrites,
  watchForeignInserts,
} from "./mainInserts.ts";
import { readGoogleSessions } from "./googleSessions.ts";
import { withCookieDebugger } from "./sessionCookies.ts";
import { siteCookieRemovals } from "./signedInSites.ts";

const Site = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(253));
const Units = Schema.Array(Schema.Array(Site).check(Schema.isMaxLength(50))).check(
  Schema.isMaxLength(1000),
);
export const FillMainInput = Schema.Struct({
  environmentId: Schema.optional(EnvironmentId),
  from: Schema.Union([
    BrowserProfileId,
    Schema.Struct({
      importSourceId: BrowserImportSourceId,
      sourceProfileDirectory: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
    }),
  ]),
  units: Schema.optional(Units),
  join: Schema.optional(Units),
  mode: Schema.Literals(["fill", "fill-or-replace"]),
  replaceAllowedSince: Schema.optional(Schema.Record(Site, IsoDateTime)),
  replaceGoogle: Schema.optional(Schema.Boolean),
  skipSites: Schema.Array(Site).check(Schema.isMaxLength(20_000)),
  /**
   * An agent's refresh of Main (round 6i): its operation, checked in Main's turn, and the data it
   * was decided in.
   */
  operationId: Schema.optional(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(100))),
  generation: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
});
export type FillMainInput = typeof FillMainInput.Type;
/** What a copy into Main may do, whatever it copies from. */
export type CopyRules = Omit<
  FillMainInput,
  "from" | "environmentId" | "operationId" | "generation"
>;

/** One lock per environment: Scient's copies into its Main never interleave. */
const locks = new Map<string, Promise<unknown>>();
export function underMainLock<A>(environmentId: string, run: () => Promise<A>): Promise<A> {
  const next = (locks.get(environmentId) ?? Promise.resolve()).then(run, run);
  locks.set(
    environmentId,
    next.catch(() => undefined),
  );
  return next;
}

/** The person signed out of a site in Main: copies may write it again from now on. */
export const startAfresh = (main: Electron.Session, site: string) =>
  void refusedIn(main).delete(siteOf(site));

/**
 * Units whose restore failed are refused until the user signs out of them in Main (or restarts);
 * one Main per environment.
 */
const refused = new WeakMap<object, Set<string>>();
const refusedIn = (main: Electron.Session) => {
  let sites = refused.get(main);
  if (!sites) refused.set(main, (sites = new Set()));
  return sites;
};

/**
 * A session's jar through CDP; its own writes are marked so they never count as foreign. The jar
 * is read once and read again only after a change: its own writes, or any change event.
 */
export function jarStore(session: Electron.Session, send: CdpSend): CookieStore {
  let read:
    | { readonly generation: number; readonly cookies: Promise<ReadonlyArray<SessionCookie>> }
    | undefined;
  const jar = () => {
    const generation = jarGeneration(session);
    if (read?.generation !== generation)
      read = { generation, cookies: readJar(send).then((result) => result.cookies) };
    return read.cookies;
  };
  const written = <A>(write: Promise<A>) =>
    write.finally(() => {
      read = undefined;
    });
  return {
    readUnit: async (unit) => unitCookies(unit, await jar()),
    set: (cookies) => {
      read = undefined;
      markOwnWrites(session, cookies);
      return written(setCookies(send, cookies));
    },
    remove: (cookies) => {
      read = undefined;
      return written(deleteCookies(send, cookies));
    },
  };
}

/**
 * A store whose first write asks `proceed` first. Refused, it writes nothing from then on, so a
 * copy that is stopped before its first write leaves the jar as it was.
 */
export function gatedStore(store: CookieStore, proceed: () => boolean) {
  let gate: "open" | "committed" | "stopped" = "open";
  const mayWrite = () => {
    if (gate === "open") gate = proceed() ? "committed" : "stopped";
    return gate === "committed";
  };
  return {
    store: {
      readUnit: store.readUnit,
      set: (cookies) => (mayWrite() ? store.set(cookies) : Promise.resolve()),
      remove: (cookies) => (mayWrite() ? store.remove(cookies) : Promise.resolve()),
    } satisfies CookieStore,
    mayWrite,
    stopped: () => gate === "stopped",
  };
}

/** A copy into Main stopped before its first write: Main is as it was. */
class CopyStopped extends Schema.TaggedError<CopyStopped>()("CopyStopped", {}) {}

/**
 * Copies the source session's units into Main, one transaction each; the source is only read.
 * `record` keeps what each unit it wrote holds, while the Main lock is still held. `proceed` is
 * asked right before the first change to Main (a cookie write, or Google's check, which writes);
 * refused, Main is left untouched and the copy rejects.
 */
export async function copyIntoMain(
  source: Electron.Session,
  main: Electron.Session,
  input: CopyRules,
  record?: (copies: ReadonlyArray<Omit<MainCopy, "from">>) => Promise<void>,
  proceed: () => boolean = () => true,
): Promise<DesktopFillMainResult> {
  const tracker = mainInsertTracker(main);
  const failed = refusedIn(main);
  const skipped = unitSites(input.skipSites);
  return withCookieDebugger(source, (readSource) =>
    withCookieDebugger(main, async (sendMain) => {
      const { cookies: jar, unsupported } = await readJar(readSource);
      const { store, mayWrite, stopped } = gatedStore(jarStore(main, sendMain), proceed);
      const units: Array<{ sites: string[]; outcome: UnitOutcome }> = [];
      // Units sharing a site are one component, decided once, before anything is written.
      const planned = input.units ? mergeUnits(input.units) : jarUnits(jar, input.join);
      // Google is replaced only on Google's own word: no account in Main still works. Google's check
      // writes cookies into Main, so the insert tracker can't vouch for it; it is asked right before
      // Google's unit, and the unit's watcher protects whatever a page writes after that.
      const googleDeadNow = async () =>
        (await readGoogleSessions(main, mayWrite).catch(() => null))?.every(
          (account) => !account.valid,
        ) ?? false;
      for (const unit of planned) {
        if (stopped()) break;
        const sites = [...unitSites(unit)];
        const since = unit.flatMap((entry) => {
          const at = input.replaceAllowedSince?.[entry];
          return at === undefined ? [] : [Date.parse(at)];
        });
        let outcome: UnitOutcome;
        if (sites.some((entry) => failed.has(entry))) outcome = "restore-failed";
        else if (sites.some((entry) => skipped.has(entry))) outcome = "blocked";
        else {
          const googleDead =
            input.replaceGoogle === true && sites.includes(GOOGLE_SITE) && (await googleDeadNow());
          const foreign = watchForeignInserts(main);
          try {
            outcome = await applyUnit(store, {
              unit,
              source: jar,
              mode: input.mode,
              // The tracker can't vouch for a time before it started; then replace is refused.
              replaceAllowed:
                googleDead ||
                (since.length > 0 &&
                  tracker !== undefined &&
                  !tracker.touchedSince(sites, Math.min(...since))),
              ...(googleDead ? { replaceGoogle: true } : {}),
              nowSeconds: Date.now() / 1000,
              foreign: () => foreign.cookies,
            });
          } finally {
            foreign.stop();
          }
          // Stopped before any write: nothing failed, and nothing is held against the site.
          if (stopped()) break;
          if (outcome === "restore-failed") for (const entry of sites) failed.add(entry);
        }
        units.push({ sites: [...unit], outcome });
      }
      if (stopped()) throw new CopyStopped();
      const nowSeconds = Date.now() / 1000;
      await record?.(
        planned.flatMap((unit, index) => {
          // Only a write makes the copy Main's source; `same` keeps whoever wrote it first.
          if (units[index]?.outcome !== "copied") return [];
          const written = unitCookies(unit, jar).filter((cookie) => isLive(cookie, nowSeconds));
          return [{ sites: [...unit], fingerprint: unitFingerprint(written, nowSeconds) }];
        }),
      );
      if (units.some(({ outcome }) => outcome === "copied" || outcome.endsWith("failed")))
        await main.cookies.flushStore().catch(() => undefined);
      return { units, unsupported };
    }),
  );
}

/**
 * The one writer of Scient's copies into an environment's Main. The app window chose the source
 * by its controls; an import goes through a throwaway in-memory partition, so the upstream
 * importer never writes Main. Null when refused or when a jar can't be opened.
 */
export const fillMain = Effect.fn("DesktopAccounts.fillMain")(function* (
  input: FillMainInput,
  /** An agent's refresh of Main: its desktop write check, asked in Main's turn (round 6i). */
  check?: MainRefresh["check"],
) {
  const environmentId = input.environmentId ?? PRIMARY_LOCAL_ENVIRONMENT_ID;
  const from = input.from;
  if (
    typeof from === "string" &&
    (from === DEFAULT_BROWSER_PROFILE_ID || from === INCOGNITO_BROWSER_PROFILE_ID)
  )
    return null;
  const manager = yield* PreviewManager;
  const profileSession = (profileId: string) => {
    const scope = resolvePartitionScope(environmentId, profileId);
    return manager.getBrowserSession(scope.scope, scope.persistent, scope.namespace);
  };
  const main = yield* profileSession(DEFAULT_BROWSER_PROFILE_ID).pipe(Effect.option);
  if (main._tag === "None") return null;
  if (typeof from === "string") {
    const source = yield* profileSession(from).pipe(Effect.option);
    if (source._tag === "None") return null;
    const records = yield* copyRecords;
    return yield* Effect.promise(() =>
      underMainLock(environmentId, () =>
        copyIntoMain(source.value, main.value, input, (copies) =>
          records.record(
            environmentId,
            copies.map((copy) => ({ ...copy, from })),
          ),
        ),
      ).catch(() => null),
    );
  }
  const browserImport = yield* BrowserImport;
  const { operationId, generation, ...rules } = input;
  return yield* fillMainStaged(
    environmentId,
    rules,
    (scope) =>
      browserImport.importCookies({
        input: {
          sourceId: from.importSourceId,
          sourceProfileDirectory: from.sourceProfileDirectory,
          targetProfileId: BrowserProfileId.make("scient-import-staging"),
        },
        scope,
        persistent: false,
      }),
    undefined,
    operationId === undefined
      ? undefined
      : {
          operationId,
          generation,
          check,
        },
  );
});

/** An agent's refresh of Main, carried through its fill (round 6i). */
export interface MainRefresh {
  readonly operationId: string;
  readonly generation: number | undefined;
  /** Undefined for another computer's operation, which gives agents no part here. */
  readonly check: (() => Promise<boolean>) | undefined;
}

/**
 * Main's fill for an agent's refresh, in Main's turn from its check to its last write: written
 * only while the operation still stands (its grants, its link, Main unchanged since, so no
 * sign-out came between). Refused, Main is untouched. A refresh has no Undo (round 6m).
 */
async function refreshInMain(copy: () => Promise<DesktopFillMainResult>, refresh: MainRefresh) {
  if (refresh.check && !(await refresh.check().catch(() => false))) return null;
  return copy();
}

/**
 * A copy into Main of what `stage` puts in a throwaway in-memory partition, so Main itself is
 * written only by the copy. An import's own summary comes back with the copy's. Null when refused
 * or when a jar can't be opened.
 */
export const fillMainStaged = Effect.fn("DesktopAccounts.fillMainStaged")(function* <E, R>(
  environmentId: string,
  input: CopyRules,
  stage: (scope: string) => Effect.Effect<BrowserImportResult | void, E, R>,
  /** Asked under Main's lock, right before Main first changes; false leaves Main untouched. */
  proceed: () => boolean = () => true,
  refresh?: MainRefresh,
) {
  const manager = yield* PreviewManager;
  const mainScope = resolvePartitionScope(
    environmentId,
    DEFAULT_BROWSER_PROFILE_ID,
    ...(refresh?.generation === undefined ? [] : [refresh.generation]),
  );
  const main = yield* manager
    .getBrowserSession(mainScope.scope, mainScope.persistent, mainScope.namespace)
    .pipe(Effect.option);
  if (main._tag === "None") return null;
  const scope = `scient-import-staging:${crypto.randomUUID()}`;
  const staged = yield* stage(scope);
  const staging = yield* manager.getBrowserSession(scope, false).pipe(Effect.option);
  if (staging._tag === "None") return null;
  const copy = () => copyIntoMain(staging.value, main.value, input, undefined, proceed);
  const filled = yield* Effect.promise(() =>
    underMainLock(environmentId, () =>
      refresh ? inJarTurn([main.value], () => refreshInMain(copy, refresh)) : copy(),
    )
      .catch(() => null)
      .finally(() => staging.value.clearStorageData().catch(() => undefined)),
  );
  if (!filled || !staged) return filled;
  const { imported, skipped, skippedByReason } = staged;
  return {
    ...filled,
    importSummary: { imported, skipped, ...(skippedByReason ? { skippedByReason } : {}) },
  } satisfies DesktopFillMainResult;
});

const copyRecords = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  return mainCopyRecords(environment.path.join(environment.stateDir, "scient", "main-copies.json"));
});

export const WithdrawMainInput = Schema.Struct({
  environmentId: Schema.optional(EnvironmentId),
  from: BrowserProfileId,
  /** Only the units Main holds from it, removing nothing: what other computers must take back. */
  heldOnly: Schema.optional(Schema.Literal(true)),
});

/**
 * A profile turned Off, restricted or limited to projects takes back what it gave Main: each unit
 * still holding exactly what its copy wrote is removed, under the Main lock. Later sign-ins in Main
 * stay. The units removed, or null when Main can't be opened.
 */
export const withdrawFromMain = Effect.fn("DesktopAccounts.withdrawFromMain")(function* (
  input: typeof WithdrawMainInput.Type,
) {
  const environmentId = input.environmentId ?? PRIMARY_LOCAL_ENVIRONMENT_ID;
  const records = yield* copyRecords;
  const manager = yield* PreviewManager;
  const scope = resolvePartitionScope(environmentId, DEFAULT_BROWSER_PROFILE_ID);
  const main = yield* manager
    .getBrowserSession(scope.scope, scope.persistent, scope.namespace)
    .pipe(Effect.option);
  if (main._tag === "None") return null;
  return yield* Effect.promise(() =>
    underMainLock(environmentId, async () => {
      const copies = await records.from(environmentId, input.from);
      if (input.heldOnly || copies.length === 0)
        return { units: copies.map(({ sites }) => [...sites]) };
      const units = await withCookieDebugger(main.value, (send) =>
        withdrawCopies(jarStore(main.value, send), copies, () => Date.now() / 1000),
      );
      await records.forget(environmentId, input.from);
      if (units.length) await main.value.cookies.flushStore().catch(() => undefined);
      return { units: units.map((unit) => [...unit]) };
    }).catch(() => null),
  );
});

/**
 * Removes a site's cookies from a session's jar, the way Accounts' Sign out does: true unless a
 * shared parent-domain cookie it may not delete still reaches the host.
 */
export async function removeSiteCookies(session: Electron.Session, site: string) {
  const removals = siteCookieRemovals(await session.cookies.get({}), site);
  await Promise.all(removals.map(({ url, name }) => session.cookies.remove(url, name)));
  await session.cookies.flushStore();
  return !(await session.cookies.get({})).some(
    (cookie) =>
      cookie.domain !== undefined && reachesFromParent({ ...cookie, domain: cookie.domain }, site),
  );
}

/** Accounts' Sign out on Main, under the same lock as every copy into it. */
export const signOutMainSite = Effect.fn("DesktopAccounts.signOutMainSite")(function* (
  site: string,
  environmentId: string,
) {
  const manager = yield* PreviewManager;
  const scope = resolvePartitionScope(environmentId, DEFAULT_BROWSER_PROFILE_ID);
  const main = yield* manager.getBrowserSession(scope.scope, scope.persistent, scope.namespace);
  return yield* Effect.promise(() =>
    underMainLock(environmentId, async () => {
      const cleared = await removeSiteCookies(main, site);
      // The user's own sign-out starts the site afresh: copies may write it again.
      refusedIn(main).delete(siteOf(site));
      return cleared;
    }).then(
      (cleared) => cleared,
      () => false,
    ),
  );
});

export const ReadSessionsInput = Schema.Struct({
  profileId: BrowserProfileId,
  units: Schema.optional(Units),
  join: Schema.optional(Units),
});

/**
 * A shareable profile's live sign-ins in the primary environment's jar, each unit whole, for other
 * computers. It takes the Main lock, so it never reads a unit a copy into Main is half-way through.
 */
export const readSessions = Effect.fn("DesktopAccounts.readSessions")(function* (
  input: typeof ReadSessionsInput.Type,
) {
  if (input.profileId === INCOGNITO_BROWSER_PROFILE_ID) return null;
  const manager = yield* PreviewManager;
  const scope = resolvePartitionScope(PRIMARY_LOCAL_ENVIRONMENT_ID, input.profileId);
  const session = yield* manager
    .getBrowserSession(scope.scope, scope.persistent, scope.namespace)
    .pipe(Effect.option);
  if (session._tag === "None" || !scope.persistent) return null;
  return yield* Effect.promise(() =>
    underMainLock(PRIMARY_LOCAL_ENVIRONMENT_ID, () =>
      withCookieDebugger(session.value, async (send) => {
        const nowSeconds = Date.now() / 1000;
        const live = (await readJar(send)).cookies.filter((cookie) => isLive(cookie, nowSeconds));
        const planned = input.units ? mergeUnits(input.units) : jarUnits(live, input.join);
        return {
          units: planned.flatMap((unit) => {
            const cookies = unitCookies(unit, live);
            return cookies.length ? [{ sites: [...unit], cookies }] : [];
          }),
        };
      }),
    ).catch(() => null),
  );
});
