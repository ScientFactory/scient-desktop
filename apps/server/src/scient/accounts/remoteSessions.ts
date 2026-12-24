// oxlint-disable effecttsgo/global-date, effecttsgo/node-builtin-import -- Cookie expiries follow the wall clock Chromium uses; digests use node:crypto.
import {
  AccountsError,
  type AccountSessionsApplied,
  type AccountSessionsAppliedInput,
  type AccountSessionsBindInput,
  type AccountSessionsList,
  type AccountSessionsReceiveInput,
  type AccountSessionsReceiveResult,
  type AccountSessionsWithdrawInput,
  type AccountsQualifyCase,
  type BrowserProfileRecord,
  type ProfileReceived,
  type ReceivedUnit,
  type SessionCookie,
  type SessionReceiveOutcome,
} from "@t3tools/contracts/scient/accounts";
import { AuthSessionId, type EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { BrowserProfileId } from "@t3tools/contracts/browserProfile";
import {
  SENDER_KEEP_DAYS,
  applyUnit,
  sameUnit,
  shareable,
  unitCookies,
  travels,
  isLive,
  unitFingerprint,
  withdrawCopies,
  unitSites,
  universitySites,
} from "@t3tools/shared/scientSessionCookies";
import {
  inSignOutTarget,
  reachesFromParent,
  siteHost,
  siteOf,
} from "@t3tools/shared/scientSiteMatch";
import * as NodeCrypto from "node:crypto";

import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import { AuthSessionRepository } from "../../persistence/AuthSessions.ts";
import { SessionStore } from "../../auth/SessionStore.ts";
import { ServerConfig } from "../../config.ts";
import { ServerBrowser } from "../../preview/ServerBrowser.ts";
import { PreviewManager } from "../../preview/Manager.ts";
import { ServerEnvironment } from "../../environment/ServerEnvironment.ts";
import { AccountsService, type StoreWrite } from "./AccountsService.ts";
import {
  capturedCredentialAnalytics,
  endedCopies,
  receivedStages,
  transferCredential,
  type TransferEndReason,
} from "./accountCredentialAnalytics.ts";
import type { ProfileCookieJar } from "./profileCookieJar.ts";

const unavailable = (message: string) => new AccountsError({ reason: "unavailable", message });
const denied = (message: string) => new AccountsError({ reason: "denied", message });

type BindInput = typeof AccountSessionsBindInput.Type;
type AppliedInput = typeof AccountSessionsAppliedInput.Type;
type WithdrawInput = typeof AccountSessionsWithdrawInput.Type;

/** Senders one profile takes copies from; a further one is refused, never squeezed out. */
const SENDERS_PER_PROFILE = 4;

const ACCESS_ORDER = ["off", "ask", "allowed"] as const;

/** The strictest of the controls a profile's senders set; undefined when none set any. */
const strictestControls = (received: ReadonlyArray<ProfileReceived>) => {
  const sent = received.flatMap(({ controls }) => (controls ? [controls] : []));
  if (sent.length === 0) return undefined;
  return {
    access: ACCESS_ORDER[Math.min(...sent.map(({ access }) => ACCESS_ORDER.indexOf(access)))]!,
    scope: { type: "all-projects" as const },
    scriptSignIn: sent.every(({ scriptSignIn }) => scriptSignIn),
  };
};

/** The authenticated session a request came over; a sender is bound to it, never to a label. */
export interface AccountsCallerSession {
  readonly sessionId: string;
  readonly subject: string;
  /** What the client said it is (surface and system), for Activity; never for trust. */
  readonly client?: string;
}

const RECEIVED_UNITS_LIMIT = 5_000;
const RECORDED = new Set<SessionReceiveOutcome>(["copied", "same", "kept", "deleted"]);

/** What this computer applied for a unit: the oldest revision covering any of its sites. */
function appliedRevision(
  entry: Pick<ProfileReceived, "units" | "withdrawn"> | undefined,
  unit: ReadonlyArray<string>,
) {
  const floor = entry?.withdrawn ?? -1;
  const covering = [...unitSites(unit)].map((site) =>
    Math.max(
      floor,
      ...(entry?.units ?? []).flatMap((applied) =>
        unitSites(applied.sites).has(site) ? [applied.revision] : [],
      ),
    ),
  );
  return Math.min(...covering);
}

/** The sender's units with these applied ones in place of every unit they overlap. */
function withApplied(
  units: ReadonlyArray<ReceivedUnit>,
  applied: ReadonlyArray<ReceivedUnit>,
): ReadonlyArray<ReceivedUnit> {
  const covered = new Set(applied.flatMap((unit) => [...unitSites(unit.sites)]));
  return [
    ...units.filter((unit) => ![...unitSites(unit.sites)].some((s) => covered.has(s))),
    ...applied,
  ].slice(-RECEIVED_UNITS_LIMIT);
}

const isCopy = (unit: { readonly outcome: string }) =>
  unit.outcome === "copied" || unit.outcome === "same";

const overlapping = (a: ReadonlyArray<string>, b: ReadonlyArray<string>) => {
  const sites = unitSites(a);
  return [...unitSites(b)].some((site) => sites.has(site));
};

/**
 * Deletes a Sign out target's cookies: a whole site, or a host alone (`inSignOutTarget`); what is
 * left of them afterwards.
 */
const clearTarget = async (jar: ProfileCookieJar, target: string) => {
  const inTarget = (cookie: SessionCookie) => inSignOutTarget(cookie.domain, target);
  const present = (await jar.readAll()).filter(inTarget);
  if (present.length) await jar.remove(present);
  return (await jar.readAll()).filter(inTarget);
};

const fromSent = (cookie: AccountSessionsReceiveInput["units"][number]["cookies"]) =>
  (cookie ?? []).map(({ value, ...rest }): SessionCookie => ({
    ...rest,
    value: Redacted.value(value),
  }));

/**
 * One unit into this computer's jar, after the sender's binding and controls were checked.
 * `copies` are the sender's applied copies here, for a delete that takes back only those.
 */
async function receiveUnit(
  jar: ProfileCookieJar,
  unit: AccountSessionsReceiveInput["units"][number],
  mode: AccountSessionsReceiveInput["mode"],
  copies: ReadonlyArray<ReceivedUnit>,
): Promise<SessionReceiveOutcome> {
  const sites = unitSites(unit.sites);
  if (jar.openTabSites().some((site) => sites.has(site))) return "busy";
  if (unit.kind === "delete" && unit.copyOnly) {
    // Only a unit still holding exactly the sender's copy goes; a later change is someone's, and
    // stays theirs: "kept", which disowns nobody.
    const removed = await withdrawCopies(
      jar,
      copies.flatMap(({ sites: held, fingerprint }) =>
        fingerprint && [...unitSites(held)].some((site) => sites.has(site))
          ? [{ sites: held, fingerprint }]
          : [],
      ),
      () => Date.now() / 1000,
    );
    return removed.length || (await jar.readUnit(unit.sites)).length === 0 ? "deleted" : "kept";
  }
  // A Sign out's delete: each entry a whole site or a host alone, as the person's computer cleared it.
  if (unit.kind === "delete") {
    const targets = unit.sites.map((site) =>
      site.startsWith("https://") ? siteOf(siteHost(site)) : site,
    );
    const left = await Promise.all(targets.map((target) => clearTarget(jar, target)));
    return left.every((cookies) => cookies.length === 0) ? "deleted" : "failed";
  }
  const outcome = await applyUnit(jar, {
    unit: unit.sites,
    source: fromSent(unit.cookies),
    mode: mode === "fill" ? "fill" : "fill-or-replace",
    replaceAllowed: true,
    replaceGoogle: true,
    nowSeconds: Date.now() / 1000,
  });
  return outcome === "conflict" ? "kept" : outcome;
}

/** Sign-ins a desktop copies into this server's browser, one receiver per server. */
export class RemoteSessions extends Context.Service<
  RemoteSessions,
  {
    readonly bind: (
      caller: AccountsCallerSession,
      input: BindInput,
    ) => Effect.Effect<{ readonly key?: Redacted.Redacted<string> }, AccountsError>;
    readonly receive: (
      caller: AccountsCallerSession,
      input: AccountSessionsReceiveInput,
    ) => Effect.Effect<AccountSessionsReceiveResult, AccountsError>;
    readonly applied: (
      caller: AccountsCallerSession,
      input: AppliedInput,
    ) => Effect.Effect<AccountSessionsApplied, AccountsError>;
    readonly withdraw: (
      caller: AccountsCallerSession,
      input: WithdrawInput,
    ) => Effect.Effect<{ readonly deleted: number }, AccountsError>;
    readonly list: (
      profileId: BrowserProfileId,
    ) => Effect.Effect<AccountSessionsList, AccountsError>;
    /** This computer's sign-out only; a newer desktop revision may fill the unit again. */
    readonly signOutLocal: (
      profileId: BrowserProfileId,
      site: string,
    ) => Effect.Effect<{ readonly signedOut: boolean }, AccountsError>;
    /** The owner here forgets a desktop: its copies, as it wrote them, and its key go. */
    readonly forgetSender: (
      source: EnvironmentId,
    ) => Effect.Effect<{ readonly deleted: number }, AccountsError>;
    /** Forgets every sender revoked here or silent past the keep limit, with its copies. */
    readonly sweep: () => Effect.Effect<void>;
    /** The server's lifelong sweeps: at start, daily, and on every removed session. */
    readonly watch: Effect.Effect<void>;
    /** Dev servers only: item 3's cases on this computer's browser, in throwaway profiles. */
    readonly qualify: () => Effect.Effect<ReadonlyArray<AccountsQualifyCase>, AccountsError>;
  }
>()("t3/scient/accounts/remoteSessions") {}

const hashKey = (key: string) => NodeCrypto.createHash("sha256").update(key).digest();

const keyMatches = (key: Redacted.Redacted<string>, keyHash: string) => {
  const expected = Buffer.from(keyHash, "base64url");
  const actual = hashKey(Redacted.value(key));
  return expected.length === actual.length && NodeCrypto.timingSafeEqual(expected, actual);
};

/** How often a sender proving its key again is written down. */
const SEEN_WRITE_MS = 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** A cookie's identity in a jar: its name, where it is sent, and its partition. */
const cookieKey = (cookie: SessionCookie) =>
  [
    cookie.name,
    cookie.domain,
    cookie.path,
    cookie.partitionKey
      ? `${cookie.partitionKey.topLevelSite} ${cookie.partitionKey.hasCrossSiteAncestor}`
      : "",
  ].join("\u0000");

export const makeRemoteSessions = Effect.gen(function* () {
  const browser = yield* ServerBrowser;
  const config = yield* ServerConfig;
  const accounts = yield* AccountsService;
  const unattendedWaitsForPerson = yield* accounts.unattendedWaitsForPerson;
  const sessionRows = yield* Effect.serviceOption(AuthSessionRepository);
  const sessions = yield* Effect.serviceOption(SessionStore);
  const credentials = yield* capturedCredentialAnalytics;
  // A development server, as the reusable dev sign-in decides it; never a packaged one.
  const qualifiable = config.devUrl !== undefined;
  const run = Effect.runPromiseWith(yield* Effect.context<never>());
  // Binding, receiving, withdrawing and sweeping never interleave.
  const lock = Semaphore.makeUnsafe(1);
  const exclusive = <A, E>(effect: Effect.Effect<A, E>) => lock.withPermits(1)(effect);
  const now = DateTime.now.pipe(Effect.map(DateTime.formatIso));

  const changing = <A>(run: () => Promise<A>) =>
    Effect.tryPromise({
      try: run,
      catch: () => unavailable("This computer's browser could not change the profile."),
    });
  /**
   * Runs cookie work holding the profile's jar, in `generation` when named (round 6e): refused
   * once the profile was cleared since. The jar is released however it ends.
   */
  const holdJar = <A, R>(
    profileId: string,
    generation: number | undefined,
    use: (jar: ProfileCookieJar) => Effect.Effect<A, AccountsError, R>,
  ) => {
    const profileCookies = browser.profileCookies;
    if (!profileCookies)
      return Effect.fail(unavailable("This computer's browser can't hold sign-ins."));
    return Effect.scoped(
      profileCookies(profileId, generation).pipe(
        Effect.mapError(() =>
          unavailable("This computer's browser could not open the profile, or it was cleared."),
        ),
        Effect.flatMap(use),
      ),
    );
  };
  /**
   * The write, under the operation's check and Accounts' permit when it names one (round 6f). A
   * jar whose helper stopped answering is fenced before the permit goes (round 6i): a command it
   * timed out on can't land after another operation's check.
   */
  const committed = <A>(
    write: StoreWrite | undefined,
    jar: ProfileCookieJar,
    effect: Effect.Effect<A, AccountsError>,
  ) =>
    write?.commit
      ? write.commit(
          effect.pipe(
            Effect.ensuring(
              Effect.gen(function* () {
                if (!jar.quarantined() || !jar.quarantineProfile) return;
                if (yield* Effect.promise(async () => (await jar.fence?.()) === true)) return;
                // Unconfirmed: the profile is fenced in memory before the permit goes (6p).
                jar.quarantineProfile();
              }),
            ),
          ),
        )
      : effect;
  /** Runs cookie work holding the profile's jar; the jar is released however it ends. */
  const withJar = <A>(profileId: string, use: (jar: ProfileCookieJar) => Promise<A>) =>
    holdJar(profileId, undefined, (jar) => changing(() => use(jar)));

  // Round 6b: this server's browser takes part in a profile's Remove, Clear and sign-out.
  // On a desktop, its own window does the desktop's part: named so no other desktop does.
  const environment = yield* Effect.serviceOption(ServerEnvironment);
  const descriptor =
    config.mode === "desktop" && Option.isSome(environment)
      ? yield* environment.value.getDescriptor.pipe(Effect.option)
      : Option.none();
  // This server's tabs, which Accounts asks itself before a profile retires (round 6e).
  const previews = yield* Effect.serviceOption(PreviewManager);
  yield* accounts.attachProfileStore({
    desktop: config.mode === "desktop",
    ...(Option.isSome(previews)
      ? {
          openTabs: (profileId: BrowserProfileId) =>
            previews.value
              .profileTabs(profileId)
              .pipe(
                Effect.map((tabs) => [
                  ...new Set(tabs.map(({ threadId }) => ThreadId.make(threadId))),
                ]),
              ),
        }
      : {}),
    ...(Option.isSome(descriptor)
      ? {
          computer: {
            id: descriptor.value.environmentId,
            label: descriptor.value.label.slice(0, 80),
          },
        }
      : {}),
    generations: (generations) => browser.profileGenerations?.(generations) ?? Effect.void,
    unavailable: () => browser.quarantinedProfiles?.() ?? [],
    closeProfile: (profileId) =>
      (browser.closeProfile?.(profileId) ?? Effect.void).pipe(
        Effect.mapError(() =>
          unavailable("This profile is unavailable until the server restarts."),
        ),
      ),
    // Read and sealed holding one jar; then checked and written under one permit (round 6f).
    signOut: (profileId, site, keep, write) =>
      exclusive(
        holdJar(profileId, write?.generation, (jar) =>
          Effect.gen(function* () {
            const cookies = (yield* changing(() => jar.readAll())).filter((cookie) =>
              inSignOutTarget(cookie.domain, site),
            );
            // An opaque partition's cookies of the site stay, and are counted (round 6f).
            const leftBehind = jar.unaddressable
              ? (yield* changing(() => jar.unaddressable!())).filter((domain) =>
                  inSignOutTarget(domain, site),
                ).length
              : 0;
            if (keep) yield* keep(cookies);
            yield* committed(
              write,
              jar,
              cookies.length ? changing(() => jar.remove(cookies)) : Effect.void,
            );
            return { cookies, ...(leftBehind ? { leftBehind } : {}) };
          }),
        ),
      ),
    restore: (profileId, cookies, write) =>
      exclusive(
        holdJar(profileId, write?.generation, (jar) =>
          Effect.gen(function* () {
            // A cookie the site set again since is a newer sign-in: it stays as it is.
            const present = new Set((yield* changing(() => jar.readAll())).map(cookieKey));
            return yield* committed(
              write,
              jar,
              changing(async () => {
                let restored = 0;
                let refused = 0;
                let newer = 0;
                for (const cookie of cookies) {
                  if (present.has(cookieKey(cookie))) {
                    newer++;
                    continue;
                  }
                  await jar.set([cookie]).then(
                    () => restored++,
                    () => refused++,
                  );
                }
                return { restored, refused, ...(newer ? { newer } : {}) };
              }),
            );
          }),
        ),
      ),
    purge: (profileId, generation) =>
      (browser.purgeProfile?.(profileId, generation) ?? Effect.succeed(true)).pipe(
        Effect.flatMap((done) =>
          done ? Effect.void : Effect.fail(unavailable("This computer's browser kept its data.")),
        ),
      ),
    // Each jar is held on its own, the source's only to read: no two holds wait on each other.
    copy: (from, into, sites, keep, write) =>
      exclusive(
        Effect.gen(function* () {
          const inSites = (cookie: SessionCookie, chosen: ReadonlyArray<string>) =>
            chosen.some((site) => inSignOutTarget(cookie.domain, site));
          // Each in the generation it was decided in (round 6e).
          const source = yield* holdJar(from, write?.generation, (jar) =>
            changing(() => jar.readAll()),
          );
          const chosen = sites ?? [...new Set(source.map((cookie) => siteOf(cookie.domain)))];
          const copying = source.filter((cookie) => inSites(cookie, chosen));
          // A chosen site the source has nothing for: nothing comes, and the destination's stays.
          const empty = chosen.filter((site) => !copying.some((cookie) => inSites(cookie, [site])));
          const keys = new Set(copying.map(cookieKey));
          // The destination read, sealed for Undo, checked and written holding one jar.
          return yield* holdJar(into, write?.intoGeneration, (jar) =>
            Effect.gen(function* () {
              const before = (yield* changing(() => jar.readAll())).filter((cookie) =>
                keys.has(cookieKey(cookie)),
              );
              yield* keep({ before, copied: copying });
              const set: SessionCookie[] = [];
              const done = yield* committed(
                write,
                jar,
                changing(async () => {
                  const uncovered = new Set<string>(empty);
                  // Set over the same cookies only: a refused one leaves the destination's own.
                  for (const cookie of copying)
                    await jar.set([cookie]).then(
                      () => void set.push(cookie),
                      () => uncovered.add(siteOf(cookie.domain)),
                    );
                  return { copied: set.length, uncovered: [...uncovered], sites: chosen };
                }),
              ).pipe(
                // Each one written is told while the destination is still held, a failed write
                // of another cookie of its site too (round 6j).
                Effect.ensuring(
                  Effect.suspend(() =>
                    write?.wrote && set.length ? write.wrote(set).pipe(Effect.ignore) : Effect.void,
                  ),
                ),
              );
              return done;
            }),
          );
        }),
      ),
    restoreInto: (into, copied, before, write) =>
      exclusive(
        holdJar(into, write?.intoGeneration, (jar) =>
          Effect.gen(function* () {
            const now = new Map(
              (yield* changing(() => jar.readAll())).map((cookie) => [cookieKey(cookie), cookie]),
            );
            return yield* committed(
              write,
              jar,
              changing(async () => {
                let newer = 0;
                // A copy still as it came goes; one set again since is someone's newer sign-in.
                const asCopied = copied.filter((cookie) => {
                  const current = now.get(cookieKey(cookie));
                  if (current && current.value !== cookie.value) newer++;
                  return current?.value === cookie.value;
                });
                if (asCopied.length) await jar.remove(asCopied);
                const freed = new Set(asCopied.map(cookieKey));
                let restored = 0;
                let refused = 0;
                for (const cookie of before) {
                  if (now.has(cookieKey(cookie)) && !freed.has(cookieKey(cookie))) continue;
                  await jar.set([cookie]).then(
                    () => restored++,
                    () => refused++,
                  );
                }
                return { restored, refused, ...(newer ? { newer } : {}) };
              }),
            );
          }),
        ),
      ),
  });

  const records = accounts.receivedProfiles.pipe(Effect.map((profiles) => ({ profiles })));
  const senderOf = (record: BrowserProfileRecord, source: EnvironmentId) =>
    record.received?.find((entry) => entry.source === source);

  /** Deletes a sender's applied copies in one profile; `all` also forgets the sender there. */
  const withdrawProfile = Effect.fn("RemoteSessions.withdrawProfile")(function* (
    profileId: BrowserProfileId,
    source: EnvironmentId,
    end: { readonly all: true } | { readonly revision: number },
    reason: TransferEndReason,
  ) {
    const { profiles } = yield* records;
    const entry = profiles
      .find((record) => record.profileId === profileId)
      ?.received?.find((candidate) => candidate.source === source);
    if (!entry) return 0;
    const copies = entry.units.filter(isCopy);
    // Only a unit still holding exactly this sender's copy goes; a later change is someone's.
    const deleted = copies.length
      ? yield* withJar(profileId, async (jar) =>
          withdrawCopies(
            jar,
            copies.flatMap(({ sites, fingerprint }) =>
              fingerprint ? [{ sites, fingerprint }] : [],
            ),
            () => Date.now() / 1000,
          ).then((removed) => removed.length),
        )
      : 0;
    yield* accounts.updateReceived(profileId, (record) => {
      const received = (record.received ?? []).flatMap((candidate) =>
        candidate.source !== source
          ? [candidate]
          : "all" in end
            ? []
            : [{ ...candidate, units: [], withdrawn: end.revision }],
      );
      // A forgotten sender's controls no longer count; the others' strictest still does.
      const controls = "all" in end ? strictestControls(received) : undefined;
      return controls ? { received, controls } : { received };
    });
    const ended = endedCopies(entry, yield* Clock.currentTimeMillis);
    if (ended)
      yield* credentials((analytics) =>
        analytics.record("credential.transfer", transferCredential(profileId, source), {
          stage: "ended",
          reason,
          ...ended,
        }),
      );
    return deleted;
  });

  /** A sender is forgotten: its copies go, and its key proves nothing any more. */
  const forget = Effect.fn("RemoteSessions.forget")(function* (
    source: EnvironmentId,
    reason: TransferEndReason,
  ) {
    let deleted = 0;
    for (const record of (yield* records).profiles)
      if (senderOf(record, source))
        deleted += yield* withdrawProfile(record.profileId, source, { all: true }, reason);
    yield* accounts.setRemoteSender(source, undefined);
    return deleted;
  });

  /** Revoked here: the session a sender last proved its key over. */
  const revoked = (sessionId: string) =>
    Option.isNone(sessionRows)
      ? Effect.succeed(false)
      : sessionRows.value.getById({ sessionId: AuthSessionId.make(sessionId) }).pipe(
          Effect.map((row) => Option.isSome(row) && row.value.revokedAt !== null),
          Effect.orElseSucceed(() => false),
        );

  /** Revoked here, or silent past the keep limit: the sender and its copies go. */
  const sweepSenders = Effect.gen(function* () {
    const at = Date.parse(yield* now);
    for (const sender of yield* accounts.remoteSenders)
      if (at - Date.parse(sender.seenAt) > SENDER_KEEP_DAYS * DAY_MS)
        yield* forget(sender.source, "expired");
      else if (yield* revoked(sender.sessionId)) yield* forget(sender.source, "revoked");
  });

  /** The sender proves its key; a new session proving it renews the sender on that session. */
  const authorize = Effect.fn("RemoteSessions.authorize")(function* (
    caller: AccountsCallerSession,
    source: EnvironmentId,
    key: Redacted.Redacted<string>,
  ) {
    const sender = (yield* accounts.remoteSenders).find((entry) => entry.source === source);
    if (!sender || !keyMatches(key, sender.keyHash))
      return yield* denied(
        sender
          ? `Another connection already sends as ${sender.label}.`
          : "This computer doesn't know this sender.",
      );
    const at = yield* now;
    if (
      sender.sessionId !== caller.sessionId ||
      Date.parse(at) - Date.parse(sender.seenAt) > SEEN_WRITE_MS
    )
      yield* accounts.setRemoteSender(source, {
        ...sender,
        sessionId: caller.sessionId,
        seenAt: at,
      });
  });

  /**
   * A desktop proves it is the sender it was, with the key this computer issued it. A source with
   * no sender gets a new one and its key, once. Another connection without the key is refused,
   * whatever happened to the first one's session. Revoked senders go first.
   */
  const bind = Effect.fn("RemoteSessions.bind")(function* (
    caller: AccountsCallerSession,
    input: BindInput,
  ) {
    return yield* exclusive(
      Effect.gen(function* () {
        yield* sweepSenders;
        const sender = (yield* accounts.remoteSenders).find(
          (entry) => entry.source === input.source,
        );
        // The session that bound the sender may lose the key in transit: it gets a new one.
        if (sender && !input.key && sender.boundBy === caller.sessionId) {
          const key = NodeCrypto.randomBytes(32).toString("base64url");
          yield* accounts.setRemoteSender(input.source, {
            ...sender,
            keyHash: hashKey(key).toString("base64url"),
            seenAt: yield* now,
          });
          return { key: Redacted.make(key) };
        }
        if (sender) {
          if (!input.key)
            return yield* denied(`Another connection already sends as ${sender.label}.`);
          yield* authorize(caller, input.source, input.key);
          return {};
        }
        // Copies left by a sender nobody can prove any more are not anyone's to keep.
        yield* forget(input.source, "replaced");
        const key = NodeCrypto.randomBytes(32).toString("base64url");
        yield* accounts.setRemoteSender(input.source, {
          source: input.source,
          label: input.label,
          keyHash: hashKey(key).toString("base64url"),
          sessionId: caller.sessionId,
          boundBy: caller.sessionId,
          seenAt: yield* now,
        });
        return { key: Redacted.make(key) };
      }),
    );
  });

  const forgetSender = Effect.fn("RemoteSessions.forgetSender")(function* (source: EnvironmentId) {
    return { deleted: yield* exclusive(forget(source, "forgotten")) };
  });

  // While nobody can answer the keychain's dialog the store stays closed and a sweep does nothing
  // (`AccountVault`); it runs once the store opens, or at the next daily sweep or binding.
  const sweep = Effect.fn("RemoteSessions.sweep")(function* () {
    yield* exclusive(sweepSenders);
  }, Effect.ignore);

  /**
   * Runs for the server's life: a sweep at start and then daily, and one whenever a session that
   * a sender last proved its key over is removed, so an idle computer drops a revoked one's copies.
   * While unattended work waits for the person, one more once the store first opens.
   */
  const watch = Effect.all(
    [
      sweep().pipe(Effect.repeat(Schedule.spaced(Duration.days(1)))),
      // A removed profile, or a generation Clear left, goes once its Undo hour is over.
      accounts.purgeProfiles.pipe(Effect.repeat(Schedule.spaced(Duration.minutes(10)))),
      unattendedWaitsForPerson
        ? accounts.changes.pipe(
            Stream.take(1),
            Stream.runForEach(() => sweep()),
          )
        : Effect.void,
      Option.isNone(sessions)
        ? Effect.never
        : sessions.value.streamChanges.pipe(
            Stream.filter((change) => change.type === "clientRemoved"),
            Stream.runForEach(() => sweep()),
          ),
    ],
    { concurrency: "unbounded", discard: true },
  ).pipe(Effect.asVoid);

  const receive = Effect.fn("RemoteSessions.receive")(function* (
    caller: AccountsCallerSession,
    input: AccountSessionsReceiveInput,
  ) {
    const credential = transferCredential(input.profileId, input.source);
    const transfer = (fields: {
      readonly stage: "applied" | "rejected";
      readonly reason?: string;
      readonly siteCount?: number;
    }) =>
      Effect.flatMap(Clock.currentTimeMillis, (at) => {
        const sentAt = Date.parse(input.sentAt);
        return credentials((analytics) =>
          analytics.record("credential.transfer", credential, {
            ...fields,
            ...(Number.isFinite(sentAt) ? { ageMs: Math.max(0, at - sentAt) } : {}),
          }),
        );
      });
    let atCapacity = false;
    return yield* exclusive(
      Effect.gen(function* () {
        yield* authorize(caller, input.source, input.key);
        yield* sweepSenders;
        const current = (yield* records).profiles.find(
          (record) => record.profileId === input.profileId,
        );
        if (
          current &&
          !senderOf(current, input.source) &&
          (current.received?.length ?? 0) >= SENDERS_PER_PROFILE
        ) {
          atCapacity = true;
          return yield* denied(
            `This computer already takes this profile's sign-ins from ${SENDERS_PER_PROFILE} computers. Forget one there first.`,
          );
        }
        const before = yield* accounts.updateReceived(input.profileId, (record) => {
          const entry = senderOf(record, input.source);
          const received = [
            ...(record.received ?? []).filter((candidate) => candidate !== entry),
            {
              source: input.source,
              label: input.label,
              sentAt: input.sentAt,
              ...(entry?.withdrawn === undefined ? {} : { withdrawn: entry.withdrawn }),
              units: entry?.units ?? [],
              controls: input.controls,
            },
          ];
          const controls = strictestControls(received);
          return controls ? { received, controls } : { received };
        });
        const entry = senderOf(before, input.source);
        // Checked again here, against this computer's own rows and the controls just set.
        const allowed = shareable(input.profileId, input.controls);
        const university = universitySites((yield* accounts.snapshot).accounts);
        const decided = input.units.map((unit) => {
          if (!allowed || !travels(unit.sites, university)) return "blocked" as const;
          return unit.revision <= appliedRevision(entry, unit.sites) ? ("stale" as const) : unit;
        });
        const pending = decided.flatMap((unit) => (typeof unit === "string" ? [] : [unit]));
        const outcomes = new Map<(typeof pending)[number], SessionReceiveOutcome>();
        // A context that stopped answering is discarded mid-unit: that unit is checked afresh.
        let lost:
          | {
              readonly unit: (typeof pending)[number];
              readonly before: ReadonlyArray<SessionCookie>;
            }
          | undefined;
        if (pending.length)
          yield* withJar(input.profileId, async (jar) => {
            for (const unit of pending) {
              // A tab waited too long, or an operation stalled: the rest goes next time.
              if (jar.stopping() || jar.stalled()) {
                outcomes.set(unit, "busy");
                continue;
              }
              const before = await jar.readUnit(unit.sites).catch(() => undefined);
              if (!before) {
                outcomes.set(unit, jar.stalled() ? "busy" : "failed");
                continue;
              }
              const outcome = await receiveUnit(
                jar,
                unit,
                input.mode,
                (entry?.units ?? []).filter(isCopy),
              ).catch((): SessionReceiveOutcome => "failed");
              if (jar.quarantined()) lost = { unit, before };
              outcomes.set(
                unit,
                jar.quarantined()
                  ? "restore-failed"
                  : jar.stalled() && outcome !== "restore-failed"
                    ? "busy"
                    : outcome,
              );
            }
          });
        if (lost) {
          const { unit, before } = lost;
          const nowSeconds = (yield* Clock.currentTimeMillis) / 1000;
          const fresh = yield* withJar(input.profileId, (jar) => jar.readUnit(unit.sites)).pipe(
            Effect.option,
          );
          const live = (cookies: ReadonlyArray<SessionCookie>) =>
            cookies.filter((cookie) => isLive(cookie, nowSeconds));
          if (Option.isSome(fresh) && sameUnit(live(fresh.value), live(before)))
            outcomes.set(unit, "busy");
        }
        // The person's Sign out on the sending computer holds here too, so renewal leaves it alone.
        for (const unit of pending)
          if (unit.kind === "delete" && unit.copyOnly !== true && outcomes.get(unit) === "deleted")
            for (const site of unit.sites)
              yield* accounts.rememberSignOut(input.profileId, site).pipe(Effect.ignore);
        const result = input.units.map((unit, index) => {
          const early = decided[index];
          return {
            sites: unit.sites,
            revision: unit.revision,
            outcome: typeof early === "string" ? early : (outcomes.get(unit) ?? "failed"),
          };
        });
        const nowSeconds = (yield* Clock.currentTimeMillis) / 1000;
        // A sender owns a unit, to delete it later, only by writing it. A "same" keeps a claim it
        // already held on exactly these sites, while they still hold what it wrote; it never
        // makes, widens or refreshes one.
        const sameSites = (a: ReadonlyArray<string>, b: ReadonlyArray<string>) =>
          [...unitSites(a)].sort().join(" ") === [...unitSites(b)].sort().join(" ");
        const applied = result.flatMap((unit, index) => {
          if (!RECORDED.has(unit.outcome)) return [];
          const sent = unitFingerprint(
            unitCookies(unit.sites, fromSent(input.units[index]!.cookies)),
            nowSeconds,
          );
          const kept = (entry?.units ?? []).find(
            (held) => held.fingerprint === sent && sameSites(held.sites, unit.sites),
          );
          const fingerprint =
            unit.outcome === "copied"
              ? sent
              : unit.outcome === "same"
                ? kept?.fingerprint
                : undefined;
          return [
            {
              sites: unit.sites,
              revision: unit.revision,
              outcome: unit.outcome as ReceivedUnit["outcome"],
              ...(fingerprint === undefined ? {} : { fingerprint }),
            },
          ];
        });
        // What this sender wrote is no longer another sender's copy, whatever its digest. A
        // copy-only take-back removes only this sender's own copy, so it disowns no one.
        const written = result.filter((unit, index) => {
          const sent = input.units[index]!;
          return (
            unit.outcome === "copied" ||
            (unit.outcome === "deleted" && !(sent.kind === "delete" && sent.copyOnly))
          );
        });
        const disowned = (unit: ReceivedUnit): ReceivedUnit => {
          if (!unit.fingerprint || !written.some(({ sites }) => overlapping(sites, unit.sites)))
            return unit;
          const { fingerprint: _, ...rest } = unit;
          return rest;
        };
        if (applied.length)
          yield* accounts.updateReceived(input.profileId, (record) => ({
            received: (record.received ?? []).map((candidate) =>
              candidate.source === input.source
                ? { ...candidate, units: withApplied(candidate.units, applied) }
                : { ...candidate, units: candidate.units.map(disowned) },
            ),
          }));
        return { units: result };
      }),
    ).pipe(
      // Each unit ends once: applied, refused here, or (stale, busy, kept) not reported.
      Effect.tap(({ units }) => Effect.forEach(receivedStages(units), transfer, { discard: true })),
      Effect.tapError((error) =>
        transfer({
          stage: "rejected",
          reason: atCapacity ? "cap" : error.reason === "denied" ? "denied" : "unavailable",
          siteCount: new Set(input.units.flatMap((unit) => unit.sites)).size,
        }),
      ),
    );
  });

  const applied = Effect.fn("RemoteSessions.applied")(function* (
    caller: AccountsCallerSession,
    input: AppliedInput,
  ) {
    return yield* exclusive(
      Effect.gen(function* () {
        yield* authorize(caller, input.source, input.key);
        const { profiles } = yield* records;
        const record = profiles.find((candidate) => candidate.profileId === input.profileId);
        const entry = record && senderOf(record, input.source);
        return {
          bound: entry !== undefined,
          ...(entry?.withdrawn === undefined ? {} : { withdrawn: entry.withdrawn }),
          units: (entry?.units ?? []).map(({ fingerprint: _, ...unit }) => unit),
        };
      }),
    );
  });

  const withdraw = Effect.fn("RemoteSessions.withdraw")(function* (
    caller: AccountsCallerSession,
    input: WithdrawInput,
  ) {
    return yield* exclusive(
      Effect.gen(function* () {
        yield* authorize(caller, input.source, input.key);
        if (input.all === true) return { deleted: yield* forget(input.source, "withdrawn") };
        if (!input.profileId) return { deleted: 0 };
        return {
          deleted: yield* withdrawProfile(
            input.profileId,
            input.source,
            { revision: input.revision ?? 0 },
            "withdrawn",
          ),
        };
      }),
    );
  });

  const list = Effect.fn("RemoteSessions.list")(function* (profileId: BrowserProfileId) {
    const cookies = yield* exclusive(withJar(profileId, (jar) => jar.readAll()));
    const counts = new Map<string, number>();
    for (const cookie of cookies) {
      const site = siteOf(cookie.domain);
      counts.set(site, (counts.get(site) ?? 0) + 1);
    }
    return {
      sites: [...counts]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([site, count]) => ({ site, cookies: count })),
    };
  });

  const signOutLocal = Effect.fn("RemoteSessions.signOutLocal")(function* (
    profileId: BrowserProfileId,
    site: string,
  ) {
    // Remembered before the jar clears, so a sign-in answering meanwhile already sees it.
    yield* accounts.rememberSignOut(profileId, site);
    return yield* exclusive(
      withJar(profileId, async (jar) => {
        const left = await clearTarget(jar, site);
        // A shared parent cookie it may not delete can still sign the host in.
        return {
          signedOut:
            left.length === 0 && !(await jar.readAll()).some((c) => reachesFromParent(c, site)),
        };
      }),
    );
  });

  const qualify = Effect.fn("RemoteSessions.qualify")(function* () {
    const profileCookies = browser.profileCookies;
    if (!qualifiable || !profileCookies)
      return yield* unavailable("The check runs only on a development server.");
    // Loaded only on a development server.
    const { qualifyProfileCookies } = yield* Effect.promise(
      () => import("./qualifyProfileCookies.ts"),
    );
    return yield* Effect.promise(() =>
      qualifyProfileCookies({
        open: (profileId) =>
          run(
            Effect.gen(function* () {
              const scope = yield* Scope.make();
              const jar = yield* profileCookies(profileId).pipe(Scope.provide(scope));
              return { jar, release: () => run(Scope.close(scope, Exit.void)) };
            }),
          ),
        clear: (profileId) => run(browser.clearProfile(profileId)),
      }),
    );
  });

  return RemoteSessions.of({
    bind,
    receive,
    applied,
    withdraw,
    list,
    signOutLocal,
    forgetSender,
    sweep,
    watch,
    qualify,
  });
});

/** On a remote: whether a page in a profile shows its received copy refused, or working again. */
export const markNeedsYou = Effect.fn("RemoteSessions.markNeedsYou")(function* (
  profileId: BrowserProfileId,
  url: string,
  page: "refused" | "signed-in",
  at: string,
) {
  const accounts = yield* AccountsService;
  const host = URL.parse(url)?.hostname;
  if (!host) return undefined;
  const site = siteOf(host);
  let label: string | undefined;
  yield* accounts.updateReceived(profileId, (record) => {
    const received = record.received ?? [];
    let changed = false;
    const next = received.map((entry) => ({
      ...entry,
      units: entry.units.map((unit) => {
        if (!isCopy(unit) || !unitSites(unit.sites).has(site)) return unit;
        label = entry.label;
        if ((unit.needsYou !== undefined) === (page === "refused")) return unit;
        changed = true;
        if (page === "refused") return { ...unit, needsYou: at };
        const { needsYou: _, ...rest } = unit;
        return rest;
      }),
    }));
    return { received: changed ? next : received };
  });
  return label;
});
