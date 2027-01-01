import * as Queue from "effect/Queue";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import type * as Latch from "effect/Latch";
import * as Layer from "effect/Layer";
import type * as Redacted from "effect/Redacted";
import * as Semaphore from "effect/Semaphore";
import type { AccountId } from "@t3tools/contracts/scient/accounts";
import type { PreviewTabId } from "@t3tools/contracts/preview";

import type { PreviewBrowser } from "../../../preview/PreviewBrowser.ts";
import type { AgentInvocationContext } from "../../operations/AgentInvocationContext.ts";
import type { SignInSubmission } from "../signIn/decision.ts";
import { PrivateSignIns } from "./PrivateSignIns.ts";

type Invocation = AgentInvocationContext["Service"];

/**
 * An attempt stopped at a second factor, kept with its tab and what it submitted, so the next
 * press or agent call in its thread resumes it instead of typing the password again. In memory:
 * a restart ends it.
 */
export interface Pending {
  readonly attemptId: string;
  readonly accountId: AccountId;
  readonly invocation: Invocation;
  readonly version?: string;
  readonly persistentKey?: string;
  readonly tabId: PreviewTabId;
  /** The pre-login comparison for a code step, bound to this exact saved login. */
  readonly sessionStart?: {
    readonly digests: readonly string[];
    readonly passwordVersion: string;
    readonly updatedAt: string;
  };
  readonly submissions: ReadonlyArray<SignInSubmission>;
  readonly submittedAt?: number | undefined;
}

/**
 * What one attempt saw and the user typed in its tab, in order. Only the one password typed before
 * the sign-in finished, with no field back on its page and nothing asked elsewhere since, is kept,
 * unverified; anything less keeps nothing. Values stay here until kept or the attempt ends.
 */
export interface Typed {
  readonly threadId: string;
  readonly tabId: PreviewTabId;
  readonly sites: ReadonlyArray<string>;
  readonly university: boolean;
  readonly accountId: AccountId;
  /** When each origin last asked for anything, and for a password, in the order of `seen`. */
  readonly fieldsSeen: Map<string, number>;
  readonly passwordSeen: Map<string, number>;
  /** The passwords Scient typed, by origin: their capture is Scient's echo, not the person. */
  readonly scientTyped: Map<string, Array<Redacted.Redacted<string>>>;
  submitted: number;
  /** Set once the sign-in worked: what arrives after can't be the password it followed. */
  signedIn: boolean;
  /** A quiet page reached during a manual website handoff. A concurrent check may
   * confirm only this visit. Leaving it discards the object, including late replies. */
  returnPage?: {
    readonly origin: string;
    readonly document: number;
    readonly version: string;
    confirmed: boolean;
  };
  candidate?: {
    readonly origin: string;
    readonly username: string;
    readonly password: Redacted.Redacted<string>;
    readonly at: number;
    /** The page load it was submitted from, when one was seen on its origin. */
    readonly document?: number | undefined;
    /** That load already said it refused a password when this one was submitted from it. */
    readonly refusedBefore?: boolean;
  };
  seen: number;
  /** The page load each origin last showed. */
  documents?: Map<string, number>;
  /** The page load each origin last showed saying it refused a password, while it says so. */
  refusals?: Map<string, number>;
  /** The site answered the last submitted password with its form again: it refused it. */
  refusedBack?: boolean;
}

/** A code Scient typed in the person's tab, where it typed it, and what its clear must show. */
export interface HeldCode {
  readonly origin: string;
  readonly selector: string;
  readonly expected: string;
  readonly instance?: string;
  readonly document?: number;
  readonly absent: true;
  readonly gone?: true;
}

/**
 * The person's tab after Scient typed codes in it, while the browser keeps a place in its history
 * private for them: the codes, and who to hand the tab to. In memory, until the tab closes or the
 * browser shows no place left.
 */
export interface PrivateHistory {
  readonly invocation: Invocation;
  /** Keep cleanup and any later reveal in the same store that received the code. */
  readonly persistent?: { readonly scientPersistentKey: string; readonly profileId: string };
  readonly accountId: AccountId;
  readonly accountName: string;
  readonly codes: Array<HeldCode>;
  /** A place a code went in wasn't marked: the browser is to keep every page private. */
  unsure: boolean;
  /** A proof, or the hold it started, runs now. */
  holding: boolean;
}

/**
 * Notes a page an attempt looked at. The site refused the person's password only when a new page
 * load on that origin, its answer, shows the form again with no check in the way: the same page
 * may still be waiting for the answer, and a CAPTCHA holds the form whatever the password.
 */
export function notePage(
  typed: Typed,
  page: { readonly origin: string; readonly password: boolean; readonly captcha: boolean },
  document: number | undefined,
) {
  typed.documents ??= new Map();
  const { candidate } = typed;
  const answer =
    document !== undefined &&
    typed.documents.get(page.origin) !== document &&
    candidate?.origin === page.origin &&
    candidate.document !== undefined &&
    candidate.document !== document;
  if (answer) typed.refusedBack = page.password && !page.captcha;
  if (document !== undefined) typed.documents.set(page.origin, document);
}

/**
 * The sign-in executor's state for the server's life: one lock per real site and identity,
 * attempts kept at a second factor, and what a person typed in an attempt's tab. A lock nobody
 * holds or waits for is dropped; typed values are dropped at shutdown.
 */
export class SignInAttempts extends Context.Service<
  SignInAttempts,
  {
    readonly pending: Map<string, Pending>;
    readonly privateSignIns: PrivateSignIns;
    readonly typed: Map<string, Typed>;
    /** By registrable site: the sign-ins running now. Two at once can't tell whose a code is. */
    readonly codeWaits: Map<string, Set<string>>;
    /** Messages and digits that went into a page, until when they stay used. */
    readonly usedCodes: Map<string, number>;
    /**
     * By row: the tab a person's failed sign-in left open, and the origin it ended on; closed by
     * their next press there while it still shows that origin.
     */
    readonly keptFailures: Map<
      string,
      { readonly invocation: Invocation; readonly tabId: PreviewTabId; readonly origin: string }
    >;
    /** Browser sign-ins completed outside the paper worker, consumed after activation. */
    readonly browserSignIns?: Queue.Queue<AccountId>;
    /** By tab: the person's tabs whose history may still show a code Scient typed. */
    readonly privateHistory: Map<PreviewTabId, PrivateHistory>;
    /** Idle time between checks of a code card, outside the browser command queue. */
    readonly codePollDelay: (ms: number) => Effect.Effect<void>;
    /** The sign-ins waiting on a person, each told when the browser says its tab closed. */
    readonly tabWaits: Set<{
      readonly tabId: PreviewTabId;
      readonly closed: Deferred.Deferred<void>;
      readonly handoffId: string;
      readonly codeChosen: Latch.Latch;
    }>;
    /** Earliest retry after submitting a HUJI setup test, per login. */
    /** The browser host owns runtime selection. Accounts may execute in a different service layer. */
    readonly trialHost: { current?: () => "desktop" | PreviewBrowser["Service"] };
    readonly hujiRetryAt: Map<string, number>;
    /**
     * By thread and tab (`personSignInKey`): agent tabs left on a sign-in only the person can
     * finish, with the page asked for. The agent's next look there waits for them.
     */
    readonly personSignIns: Map<string, { readonly requestedUrl: string; landed?: boolean }>;
    /** By account: when its sign-in attempts of the last hour began. */
    readonly attemptTimes: Map<string, Array<number>>;
    /** Runs `effect` as the only attempt on `key`; others on that key wait their turn. */
    readonly exclusive: <A, E, R>(
      key: string,
      effect: Effect.Effect<A, E, R>,
      /** Return immediately instead of making a second attempt. The caller may wait elsewhere. */
      onBusy?: (settled: Effect.Effect<void>) => A,
    ) => Effect.Effect<A, E, R>;
    /** Keys with a lock now: held, or waited for. */
    readonly lockedKeys: () => ReadonlyArray<string>;
    /** When everything now on `key` is over; nothing while it is free. */
    readonly settled: (key: string) => Effect.Effect<void> | undefined;
    /** How many times `key` was taken, to tell whether an attempt came and went meanwhile. */
    readonly taken: (key: string) => number;
  }
>()("t3/scient/accounts/agent/signInAttempts") {}

/** The state alone, for a store that has no server lifetime, such as a test's. */
export function makeSignInAttempts(): SignInAttempts["Service"] {
  const pending = new Map<string, Pending>();
  const typed = new Map<string, Typed>();
  const codeWaits = new Map<string, Set<string>>();
  const usedCodes = new Map<string, number>();
  const keptFailures = new Map<
    string,
    { invocation: Invocation; tabId: PreviewTabId; origin: string }
  >();
  const attemptTimes = new Map<string, Array<number>>();
  const takenTimes = new Map<string, number>();
  const locks = new Map<
    string,
    {
      readonly lock: Semaphore.Semaphore;
      readonly settled: Deferred.Deferred<void>;
      users: number;
    }
  >();
  return SignInAttempts.of({
    privateSignIns: new PrivateSignIns(),
    pending,
    typed,
    codeWaits,
    usedCodes,
    keptFailures,
    privateHistory: new Map(),
    tabWaits: new Set(),
    codePollDelay: Effect.sleep,
    trialHost: {},
    hujiRetryAt: new Map(),
    personSignIns: new Map(),
    attemptTimes,
    exclusive: Effect.fn("SignInAttempts.exclusive")(function* <A, E, R>(
      key: string,
      effect: Effect.Effect<A, E, R>,
      onBusy?: (settled: Effect.Effect<void>) => A,
    ) {
      return yield* Effect.acquireUseRelease(
        Effect.sync(() => {
          const current = locks.get(key);
          if (current && onBusy) return { joined: onBusy(Deferred.await(current.settled)) };
          const entry = current ?? {
            lock: Semaphore.makeUnsafe(1),
            settled: Deferred.makeUnsafe<void>(),
            users: 0,
          };
          locks.set(key, entry);
          entry.users++;
          takenTimes.set(key, (takenTimes.get(key) ?? 0) + 1);
          return entry;
        }),
        (entry) =>
          "joined" in entry ? Effect.succeed(entry.joined) : entry.lock.withPermits(1)(effect),
        (entry) =>
          Effect.sync(() => {
            if ("joined" in entry) return;
            entry.users--;
            if (entry.users === 0 && locks.get(key) === entry) {
              locks.delete(key);
              Deferred.doneUnsafe(entry.settled, Effect.void);
            }
          }),
      );
    }),
    lockedKeys: () => [...locks.keys()],
    settled: (key) => {
      const entry = locks.get(key);
      return entry && Deferred.await(entry.settled);
    },
    taken: (key) => takenTimes.get(key) ?? 0,
  });
}

/** Wake just the card that won the claim. The choice itself stays in Accounts. */
export const wakeCodeWait = Effect.fn("Accounts.wakeCodeWait")(function* (
  attempts: SignInAttempts["Service"],
  handoffId: string,
) {
  for (const wait of attempts.tabWaits)
    if (wait.handoffId === handoffId) yield* wait.codeChosen.open;
});

const HOUR_MS = 3_600_000;

/**
 * Counts an attempt on `accountId` at `now`: its attempts in the last hour, this one included.
 * `counted: false` reads the count for a stop that sent nothing, without adding to it.
 */
export function noteAttempt(
  attempts: Pick<SignInAttempts["Service"], "attemptTimes">,
  accountId: string,
  now: number,
  counted = true,
): number {
  for (const [id, times] of attempts.attemptTimes)
    if (times.every((at) => now - at >= HOUR_MS)) attempts.attemptTimes.delete(id);
  const recent = (attempts.attemptTimes.get(accountId) ?? []).filter((at) => now - at < HOUR_MS);
  if (counted) recent.push(now);
  if (recent.length > 0) attempts.attemptTimes.set(accountId, recent);
  else attempts.attemptTimes.delete(accountId);
  return recent.length;
}

export const layer = Layer.effect(
  SignInAttempts,
  Effect.gen(function* () {
    const attempts = makeSignInAttempts();
    const browserSignIns = yield* Queue.unbounded<AccountId>();
    yield* Effect.addFinalizer(() => Queue.shutdown(browserSignIns));
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        attempts.typed.clear();
        attempts.pending.clear();
        attempts.privateHistory.clear();
      }),
    );
    return { ...attempts, browserSignIns };
  }),
);
