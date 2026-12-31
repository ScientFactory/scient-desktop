// oxlint-disable effecttsgo/node-builtin-import -- a synchronous hash of local credential ids.
/**
 * One shape for every credential Scient keeps: when it breaks, comes back, is renewed or checked,
 * and a daily count of those still working. A local ledger (`analytics/credentials.json`) keeps the
 * sign-in and broken-since times no holder stores, under a hash of each local id.
 */
import * as NodeCrypto from "node:crypto";

import { credentialAgeBucket } from "@scientfactory/analytics";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { accountSite } from "@t3tools/shared/scientBrowserSite";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as Scope from "effect/Scope";
import * as Queue from "effect/Queue";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";
import { AnalyticsService } from "./AnalyticsService.ts";
import { ScientAnalyticsAvailability } from "./ScientAnalytics.ts";

export type CredentialKind =
  | "provider"
  | "connector"
  | "website"
  | "university"
  | "api_key"
  | "source_control"
  | "dictation";

export interface Credential {
  readonly kind: CredentialKind;
  /** The holder's local id (account, connector or provider instance); hashed, never sent. */
  readonly id: string;
  /** A provider driver kind or a connector's catalog name: never a name the person chose. */
  readonly owner?: string | undefined;
  /** The site it signs in to, as an address or a bare host; only the host is sent. */
  readonly site?: string | undefined;
}

export type CredentialDetector =
  | "turn_failure"
  | "status_probe"
  | "page"
  | "account_check"
  | "renewal"
  | "scheduled_check"
  | "connector_call"
  | "session_check";

export type CredentialBrokenState =
  | "expired"
  | "revoked"
  | "needs_2fa"
  | "wrong_account"
  | "plan"
  | "policy"
  | "invalid"
  | "signed_out"
  | "rejected"
  | "limited"
  | "unknown";

/** The step a failed sign-in attempt could not pass. */
export type RenewalStop =
  | "captcha"
  | "needs_person"
  | "managed_device"
  | "network_limited"
  | "off_site"
  | "choose_account"
  | "unconfirmed"
  | "missing_details"
  | "password_returned"
  | "password_sent_once"
  | "too_many_steps"
  | "wrong_account"
  | "cancelled"
  | "could_not_notify"
  | "signed_out_here"
  | "browser_error"
  | "other";
export type CredentialRestoredVia = "person" | "agent" | "renewal" | "provider" | "unknown";

/** The fields each recorded event adds to the credential's kind, owner and site. */
export interface CredentialEvents {
  /** A person acted on a prompt to repair a credential. */
  readonly "credential.repair": {
    readonly surface:
      | "composer"
      | "accounts"
      | "needs_you"
      | "notification"
      | "connector_card"
      | "provider_settings"
      | "browser";
    readonly action: "reconnect" | "opened" | "dismissed" | "ignored";
    readonly outcome?: "ok" | "error" | "cancelled";
    readonly sinceBrokeMs?: number;
  };
  /** One automatic sign-in attempt to keep a website session. */
  readonly "credential.renewal": {
    /** Background attempt on a row configured for automatic HUJI codes. */
    readonly hujiAutomatic?: true;
    readonly trigger: "tab_autofill" | "agent" | "scheduled" | "background" | "person";
    readonly outcome:
      | "ok"
      | "wrong_password"
      | "needs_2fa"
      | "code_rejected"
      | "locked"
      | "site_changed"
      | "blocked_by_policy"
      | "limited"
      | "unreachable"
      | "failed";
    /** Where an attempt that ended `failed` stopped. */
    readonly stopReason?: RenewalStop;
    readonly twoFactor?:
      | "totp"
      | "messages"
      | "whatsapp"
      | "mail"
      | "push"
      | "passkey"
      | "code"
      | "none";
    readonly codeWaitMs?: number;
    readonly attemptsLastHour?: number;
  };
  /** A Needs you request about a credential, when raised and when it ends. */
  readonly "credential.needs_you": {
    readonly reason: "sign_in" | "code" | "approval" | "secret" | "profile" | "renewal" | "other";
    readonly raisedBy: "scheduled_task" | "agent" | "renewal" | "person" | "connector" | "unknown";
    readonly outcome: "raised" | "answered" | "dismissed" | "abandoned" | "expired";
    readonly waitMs?: number;
  };
  /** A scheduled task's check of its pinned sign-in before it runs. */
  readonly "credential.check": {
    readonly outcome: "pass" | "fail" | "error" | "skipped";
    readonly verdict:
      | "worked"
      | "signed_out"
      | "not_allowed"
      | "unreachable"
      | "awaits_person"
      | "unreadable"
      | "internal_error";
    readonly looked?: boolean;
    readonly runProceeds?: boolean;
  };
  /** Work that waited for a sign-in, tried again once it came back. */
  readonly "credential.resumed": {
    readonly outcome: "ran" | "busy" | "refused" | "dropped";
    readonly waitMs?: number;
  };
  /** A sign-in sent to or received from another computer. */
  readonly "credential.transfer": {
    readonly stage: "sent" | "applied" | "rejected" | "ended";
    readonly reason?: string;
    readonly siteCount?: number;
    readonly ageMs?: number;
  };
  /** An API key handed to an agent or tool, refused by a service, or replaced while in use. */
  readonly "credential.key": {
    readonly action: "delivered" | "refused" | "replaced_in_use" | "linked";
    readonly delivery?: "env" | "file" | "header";
    readonly reason?: string;
    readonly consumers?: number;
  };
}

/** Events whose age since the credential's last sign-in the ledger adds, when it knows it. */
const WITH_SIGN_IN_AGE: ReadonlySet<keyof CredentialEvents> = new Set([
  "credential.renewal",
  "credential.check",
]);

/** A credential's current state, as an inventory source sees it. */
export interface CredentialState {
  readonly credential: Credential;
  readonly working: boolean;
}

const LedgerEntry = Schema.Struct({
  kind: Schema.Literals([
    "provider",
    "connector",
    "website",
    "university",
    "api_key",
    "source_control",
    "dictation",
  ]),
  /** The last successful sign-in this computer saw; absent when it predates the ledger. */
  signedInAt: Schema.optionalKey(Schema.Number),
  /** When it was first seen broken in its current broken spell. */
  brokeAt: Schema.optionalKey(Schema.Number),
  seenAt: Schema.Number,
});
type LedgerEntry = typeof LedgerEntry.Type;

const LedgerFile = Schema.Struct({
  v: Schema.Literal(1),
  lastInventoryAt: Schema.optionalKey(Schema.Number),
  entries: Schema.Record(Schema.String, LedgerEntry),
});
export type LedgerFile = typeof LedgerFile.Type;

// A damaged ledger starts again; it only holds analytics times.
const decodeLedger = Schema.decodeUnknownOption(Schema.fromJsonString(LedgerFile));

type RecordedEvent = {
  readonly name: string;
  readonly properties: Readonly<Record<string, string | number | boolean>>;
};

const MAX_ENTRIES = 2_000;
const DAY_MS = 86_400_000;
/** A restart within a day sends no second inventory; a computer off for days sends one on start. */
const INVENTORY_MIN_GAP_MS = 20 * 3_600_000;
const INVENTORY_FIRST_DELAY = "10 minutes";

const ledgerKey = (credential: Credential) =>
  NodeCrypto.createHash("sha256")
    .update(`scient-credential:${credential.kind}:${credential.id}`)
    .digest("hex")
    .slice(0, 24);

/** The kind, owner and site every credential event carries. */
function credentialFields(credential: Credential): Record<string, string> {
  const site = accountSite(credential.site);
  return {
    credentialKind: credential.kind,
    ...(credential.owner === undefined ? {} : { credentialOwner: credential.owner }),
    ...(site === undefined ? {} : { site }),
  };
}

/**
 * The ledger's transitions as pure functions of its state, so each observation yields at most one
 * event: a broken spell reports `credential.broke` once, and only its end reports `restored`.
 */
export function createCredentialLedger(initial: LedgerFile = { v: 1, entries: {} }) {
  const entries = new Map(Object.entries(initial.entries));
  let lastInventoryAt = initial.lastInventoryAt;
  let changed = false;

  const put = (key: string, entry: LedgerEntry) => {
    entries.delete(key);
    entries.set(key, entry);
    changed = true;
    // Oldest sighting first, as `put` re-inserts each one it touches.
    while (entries.size > MAX_ENTRIES) {
      const oldest = entries.keys().next().value;
      if (oldest === undefined) break;
      entries.delete(oldest);
    }
  };

  const restored = (
    credential: Credential,
    entry: LedgerEntry,
    via: CredentialRestoredVia,
    now: number,
  ): RecordedEvent | undefined =>
    entry.brokeAt === undefined
      ? undefined
      : {
          name: "credential.restored",
          properties: {
            ...credentialFields(credential),
            via,
            sinceBrokeMs: Math.max(0, now - entry.brokeAt),
          },
        };

  return {
    /** A sign-in that just succeeded. */
    signedIn(
      credential: Credential,
      via: CredentialRestoredVia,
      now: number,
    ): RecordedEvent | undefined {
      const key = ledgerKey(credential);
      const entry = entries.get(key);
      put(key, { kind: credential.kind, signedInAt: now, seenAt: now });
      return entry === undefined ? undefined : restored(credential, entry, via, now);
    },
    /** Seen working, with no new sign-in: its last sign-in time stays as it was. */
    working(credential: Credential, now: number): RecordedEvent | undefined {
      const key = ledgerKey(credential);
      const entry = entries.get(key);
      if (entry !== undefined && entry.brokeAt === undefined) {
        // Refresh the sighting at most daily: a working credential is seen on every snapshot.
        if (now - entry.seenAt > DAY_MS) put(key, { ...entry, seenAt: now });
        return undefined;
      }
      const { brokeAt: _ended, ...rest } = entry ?? { kind: credential.kind, seenAt: now };
      put(key, { ...rest, seenAt: now });
      return entry === undefined ? undefined : restored(credential, entry, "unknown", now);
    },
    broke(
      credential: Credential,
      facts: { readonly detectedBy: CredentialDetector; readonly state: CredentialBrokenState },
      now: number,
    ): RecordedEvent | undefined {
      const key = ledgerKey(credential);
      const entry = entries.get(key);
      if (entry?.brokeAt !== undefined) return undefined;
      put(key, { ...(entry ?? { kind: credential.kind }), brokeAt: now, seenAt: now });
      return {
        name: "credential.broke",
        properties: {
          ...credentialFields(credential),
          detectedBy: facts.detectedBy,
          state: facts.state,
          ...(entry?.signedInAt === undefined
            ? {}
            : { sinceSignInMs: Math.max(0, now - entry.signedInAt) }),
        },
      };
    },
    forget(credential: Credential): void {
      if (entries.delete(ledgerKey(credential))) changed = true;
    },
    known: (credential: Credential) => entries.has(ledgerKey(credential)),
    /** Milliseconds since its last sign-in, when the ledger saw it. */
    sinceSignIn(credential: Credential, now: number): number | undefined {
      const signedInAt = entries.get(ledgerKey(credential))?.signedInAt;
      return signedInAt === undefined ? undefined : Math.max(0, now - signedInAt);
    },
    /** Milliseconds it has been broken, when it is. */
    sinceBroke(credential: Credential, now: number): number | undefined {
      const brokeAt = entries.get(ledgerKey(credential))?.brokeAt;
      return brokeAt === undefined ? undefined : Math.max(0, now - brokeAt);
    },
    inventoryDue: (now: number) =>
      lastInventoryAt === undefined || now - lastInventoryAt >= INVENTORY_MIN_GAP_MS,
    /**
     * One `credential.inventory` per kind, status and age bucket. Credentials no source lists any
     * more leave the ledger, for the kinds the sources cover.
     */
    inventory(
      states: ReadonlyArray<CredentialState>,
      coveredKinds: ReadonlySet<CredentialKind>,
      now: number,
    ): ReadonlyArray<RecordedEvent> {
      lastInventoryAt = now;
      changed = true;
      const listed = new Set<string>();
      const groups = new Map<
        string,
        { kind: string; status: string; age: string; count: number }
      >();
      for (const { credential, working } of states) {
        const key = ledgerKey(credential);
        listed.add(key);
        const entry = entries.get(key);
        const status = working && entry?.brokeAt === undefined ? "working" : "broken";
        const age = credentialAgeBucket(
          entry?.signedInAt === undefined ? undefined : now - entry.signedInAt,
        );
        const group = `${credential.kind}\u0000${status}\u0000${age}`;
        const current = groups.get(group);
        if (current === undefined)
          groups.set(group, { kind: credential.kind, status, age, count: 1 });
        else current.count += 1;
      }
      for (const [key, entry] of entries)
        if (coveredKinds.has(entry.kind) && !listed.has(key)) entries.delete(key);
      return [...groups.values()].map(({ kind, status, age, count }) => ({
        name: "credential.inventory",
        properties: { credentialKind: kind, status, ageBucket: age, count },
      }));
    },
    /** The state to save, once something changed since the last call. */
    takeChanges(): LedgerFile | undefined {
      if (!changed) return undefined;
      changed = false;
      return {
        v: 1,
        ...(lastInventoryAt === undefined ? {} : { lastInventoryAt }),
        entries: Object.fromEntries(entries),
      };
    },
  };
}

export class CredentialAnalytics extends Context.Service<
  CredentialAnalytics,
  {
    /** A sign-in just succeeded; a broken credential reports `credential.restored`. */
    readonly signedIn: (credential: Credential, via: CredentialRestoredVia) => Effect.Effect<void>;
    /** Seen working without a new sign-in. */
    readonly working: (credential: Credential) => Effect.Effect<void>;
    /** Seen broken; reported once per broken spell. */
    readonly broke: (
      credential: Credential,
      facts: { readonly detectedBy: CredentialDetector; readonly state: CredentialBrokenState },
    ) => Effect.Effect<void>;
    /** The credential was removed. */
    readonly forget: (credential: Credential) => Effect.Effect<void>;
    /** Whether this computer has seen it before, in this run or an earlier one. */
    readonly known: (credential: Credential) => Effect.Effect<boolean>;
    /** How long it has been broken, when it is. */
    readonly sinceBroke: (credential: Credential) => Effect.Effect<number | undefined>;
    /** One event about `credential`; undefined when the event is not about a known one. */
    readonly record: <E extends keyof CredentialEvents>(
      name: E,
      credential: Credential | undefined,
      fields: CredentialEvents[E],
    ) => Effect.Effect<void>;
    /**
     * Adds a source for the daily inventory of `kinds`, for the scope's life. A source that can't
     * list yields undefined, and the ledger keeps its kinds' entries until it can.
     */
    readonly inventorySource: (
      kinds: ReadonlyArray<CredentialKind>,
      states: Effect.Effect<ReadonlyArray<CredentialState> | undefined>,
    ) => Effect.Effect<void, never, Scope.Scope>;
  }
>()("t3/telemetry/CredentialAnalytics") {}

const encodeLedger = Schema.encodeEffect(Schema.fromJsonString(LedgerFile));

export const layer = Layer.effect(
  CredentialAnalytics,
  Effect.gen(function* () {
    const { available } = yield* ScientAnalyticsAvailability;
    const analytics = yield* AnalyticsService;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const filePath = path.join(stateDir, "analytics", "credentials.json");
    // With analytics off nothing is read, kept or written.
    const saved = available
      ? yield* fileSystem.readFileString(filePath).pipe(
          Effect.map((text) => Option.getOrUndefined(decodeLedger(text))),
          Effect.orElseSucceed(() => undefined),
        )
      : undefined;
    const ledger = createCredentialLedger(saved);
    const sources = new Set<{
      readonly kinds: ReadonlyArray<CredentialKind>;
      readonly states: Effect.Effect<ReadonlyArray<CredentialState> | undefined>;
    }>();
    // Each change's events, in the order the ledger took them; one fiber sends them and saves.
    const outbox = yield* Queue.unbounded<ReadonlyArray<RecordedEvent>>();

    const save = Effect.suspend(() => {
      const changes = ledger.takeChanges();
      return changes === undefined
        ? Effect.void
        : encodeLedger(changes).pipe(
            Effect.flatMap((contents) => writeFileStringAtomically({ filePath, contents })),
          );
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
    );

    const send = (batches: ReadonlyArray<ReadonlyArray<RecordedEvent>>) =>
      Effect.forEach(batches.flat(), (event) => analytics.record(event.name, event.properties), {
        discard: true,
      }).pipe(
        Effect.andThen(save),
        Effect.catchCause((cause) => Effect.logDebug("A credential was not counted", { cause })),
      );

    if (available) {
      yield* Queue.takeAll(outbox).pipe(Effect.flatMap(send), Effect.forever, Effect.forkScoped);
      // What the last changes reported still goes out, and their ledger is kept, on shutdown.
      yield* Effect.addFinalizer(() => Queue.clear(outbox).pipe(Effect.flatMap(send)));
    }

    /**
     * Updates the ledger in memory now and queues what it reported: callers never wait on the
     * file or the send, and analytics never fails them.
     */
    const step = (
      change: (now: number) => RecordedEvent | ReadonlyArray<RecordedEvent> | undefined,
    ) =>
      available
        ? Clock.currentTimeMillis.pipe(
            Effect.map((now) => {
              const reported = [change(now)].flat().filter((event) => event !== undefined);
              Queue.offerUnsafe(outbox, reported);
            }),
            Effect.catchCause((cause) =>
              Effect.logDebug("A credential was not counted", { cause }),
            ),
          )
        : Effect.void;

    const inventory = Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      if (!ledger.inventoryDue(now)) return;
      const states: CredentialState[] = [];
      const covered = new Set<CredentialKind>();
      for (const source of sources) {
        const listed = yield* source.states;
        if (listed === undefined) continue;
        states.push(...listed);
        for (const kind of source.kinds) covered.add(kind);
      }
      yield* step((at) => ledger.inventory(states, covered, at));
    });

    if (available)
      yield* inventory.pipe(
        Effect.delay(INVENTORY_FIRST_DELAY),
        Effect.andThen(Effect.repeat(inventory, Schedule.spaced("1 hour"))),
        Effect.catchCause((cause) => Effect.logDebug("Credential inventory stopped", { cause })),
        Effect.forkScoped,
      );

    return CredentialAnalytics.of({
      signedIn: Effect.fn("CredentialAnalytics.signedIn")(function* (credential, via) {
        yield* step((now) => ledger.signedIn(credential, via, now));
      }),
      working: Effect.fn("CredentialAnalytics.working")(function* (credential) {
        yield* step((now) => ledger.working(credential, now));
      }),
      broke: Effect.fn("CredentialAnalytics.broke")(function* (credential, facts) {
        yield* step((now) => ledger.broke(credential, facts, now));
      }),
      forget: Effect.fn("CredentialAnalytics.forget")(function* (credential) {
        yield* step(() => {
          ledger.forget(credential);
          return undefined;
        });
      }),
      // oxlint-disable-next-line eslint/require-yield -- reads the in-memory ledger; Effect.fn keeps the same traced shape as the methods around it
      known: Effect.fn("CredentialAnalytics.known")(function* (credential) {
        return available && ledger.known(credential);
      }),
      sinceBroke: Effect.fn("CredentialAnalytics.sinceBroke")(function* (credential) {
        return ledger.sinceBroke(credential, yield* Clock.currentTimeMillis);
      }),
      record: Effect.fn("CredentialAnalytics.record")(function* (name, credential, fields) {
        yield* step((now) => {
          const sinceSignInMs =
            credential !== undefined && WITH_SIGN_IN_AGE.has(name)
              ? ledger.sinceSignIn(credential, now)
              : undefined;
          return {
            name,
            properties: {
              ...fields,
              ...(credential === undefined ? {} : credentialFields(credential)),
              ...(sinceSignInMs === undefined ? {} : { sinceSignInMs }),
            },
          };
        });
      }),
      inventorySource: Effect.fn("CredentialAnalytics.inventorySource")(function* (kinds, states) {
        const source = { kinds, states };
        yield* Effect.acquireRelease(
          Effect.sync(() => sources.add(source)),
          () => Effect.sync(() => sources.delete(source)),
        );
      }),
    });
  }),
);

/** Runs `use` with the credential analytics, when the server composed them; otherwise nothing. */
export const withCredentialAnalytics = (
  use: (credentials: CredentialAnalytics["Service"]) => Effect.Effect<void>,
): Effect.Effect<void> =>
  Effect.serviceOption(CredentialAnalytics).pipe(
    Effect.flatMap((service) => (Option.isSome(service) ? use(service.value) : Effect.void)),
  );
