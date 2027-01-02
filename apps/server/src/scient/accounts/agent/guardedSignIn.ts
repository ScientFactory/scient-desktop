// oxlint-disable effecttsgo/node-builtin-import -- Opaque attempt ids use the operating system CSPRNG.
import * as NodeCrypto from "node:crypto";
import {
  ACCOUNT_CONNECTION_THREAD,
  AccountsError,
  type HujiTrialStop,
  type AccountHandoff,
  type AccountId,
  type AccountKeepTypedInput,
  type AccountSignInAttempt,
  type AccountSignInEnd,
  type AccountSignInOutcome,
  type AccountsSnapshot,
  type AccountSummary,
  type AutomaticSignInBlock,
} from "@t3tools/contracts/scient/accounts";
import {
  BrowserProfileId,
  DEFAULT_BROWSER_PROFILE_ID,
  INCOGNITO_BROWSER_PROFILE_ID,
} from "@t3tools/contracts/browserProfile";
import type { PreviewAutomationStatus } from "@t3tools/contracts/previewAutomation";
import type { PreviewEvent, PreviewTabId } from "@t3tools/contracts/preview";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  attemptKeys,
  automaticSignInBlocks,
  hujiSignInBlock,
  loginSignIn,
  matchingSignIns,
  pageIdentityMatches,
  signedOutOnPurpose,
  signInsForPage,
} from "@t3tools/shared/scientAccountSignIn";
import {
  loginCopies,
  HUJI_SIGN_IN_FIELDS,
  universityPassword,
  hujiSetupDetails,
  withHujiEmail,
} from "@t3tools/shared/scientLoginIdentity";
import { accountHandoffInstruction } from "@t3tools/shared/scientSignInPage";
import {
  manualUniversityLogin,
  signOutHostsIn,
  universityMembership,
} from "@t3tools/shared/scientUniversityGroups";
import {
  openAthensUniversity,
  signInReturn,
  universityDetails,
} from "@t3tools/shared/scientPaperLinks";
import { HujiTrial } from "../hujiDiagnostics.ts";
import { type PreparedSignIn, checkHujiCapture, consumeHujiCapture } from "../hujiSetup.ts";
import { parseTotp } from "../signIn/totp.ts";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { PreviewAutomationBroker } from "../../../mcp/PreviewAutomationBroker.ts";
import type { PaperRequester } from "../../papers/paperAttempt.ts";
import { AgentInvocationContext } from "../../operations/AgentInvocationContext.ts";
import {
  agentAccessOff,
  authorizationDecision,
  siteMatches as siteMatchesOrigin,
  signedInMomentsAgo,
  siteLimiting,
} from "../AccountDecisions.ts";
import {
  AccountsService,
  type AccountSessionScope,
  type AccountUseScope,
} from "../AccountsService.ts";
import { AccountCookies, pinnedSessionDigests } from "./cookies.ts";
import { checkAccountNow } from "../checkAccounts.ts";
import { checkAddress } from "../checkAddress.ts";
import { otherWays, pinBinds } from "../taskPinRules.ts";
import {
  MANAGED_DEVICE_MESSAGE,
  MANAGED_DEVICE_STEP,
  SIGN_IN_LOOPED,
  SIGN_IN_PAGE_BLANK,
  SIGN_IN_PAGE_BROKEN,
} from "../signIn/decision.ts";
import {
  CODE_COMING,
  codeBoxes,
  factorSeen,
  mayAskCode,
  personActive,
  scientsCode,
} from "../signInCodes.ts";
import { SignInDetection, signInDetectionScript } from "../signIn/detection.ts";
import { observePersonSignIn, personSignInKey } from "./personSignIn.ts";
import { PROMPT_MOVED, signIn, type SignInOptions } from "../signIn/engine.ts";
import type { PrivateSignIn } from "./PrivateSignIns.ts";
import { accountReadBindings } from "./persistentOpen.ts";
import { closeLeftovers, withSignInService } from "../signInTabs.ts";
import { authorize } from "./accountUse.ts";
import { previewInvoker, refuseChromeTab } from "./broker.ts";
import { keepPrivateUntil, showsTab } from "../signIn/keepPrivate.ts";
import { signedOutHere, signedOutSince } from "../signOuts.ts";
import { observeCodeAttempt } from "./codeAttempt.ts";
import { signInCodes } from "./signInCodes.ts";
import { noteAttempt, notePage, type Pending, type Typed } from "./signInAttempts.ts";
import { needsYou, personTimeLeft } from "./cardAllowance.ts";
import {
  accountCredential,
  renewalOutcome,
  renewalStop,
  renewalTrigger,
  renewalTwoFactor,
  signInSignal,
  withAccountSignal,
  withNeedEnded,
  type AttemptCause,
} from "../../../telemetry/AccountCredentialAnalytics.ts";
import {
  withCredentialAnalytics,
  type CredentialEvents,
} from "../../../telemetry/CredentialAnalytics.ts";

const decodeDetection = Schema.decodeUnknownEffect(SignInDetection);
const isAccountsError = Schema.is(AccountsError);

/** Who asked for a sign-in. `check` is the user's own press; the others never lift a hold. */
export type SignInCaller =
  | { readonly kind: "agent"; readonly scope: AccountSessionScope }
  | { readonly kind: "page"; readonly scope: AccountSessionScope }
  | { readonly kind: "check" }
  | {
      readonly kind: "paper";
      readonly scope: AccountSessionScope;
      readonly requester: Pick<PaperRequester, "threadId">;
      /** A paper may try other routes first, then wait outside the publisher lane. */
      readonly onBusy?: (settled: Effect.Effect<void>) => void;
    }
  /** A local connector the user linked this sign-in to: signed in again, unattended, when it ends. */
  | {
      readonly kind: "connector";
      readonly projectId?: ProjectId | undefined;
      /** The scheduled task whose run called it, held to that task's sign-in. */
      readonly scheduledTaskId?: string | undefined;
    }
  /**
   * Scient's upkeep; `task`: the look before that pinned scheduled task's run. `held`: the login
   * its look already holds (`exclusive`), which must still be this row's.
   */
  | { readonly kind: "renewal"; readonly task?: string; readonly held?: string }
  /** The user's own press, in the invocation's thread: they see the tab and finish what's left. */
  | {
      readonly kind: "person";
      readonly hujiSetup?: PreparedSignIn["hujiSetup"];
      readonly hujiSetupVersion?: string;
      /** The agent that asked the user to sign in (`scient_account_add`): its access applies. */
      readonly agent?: AccountSessionScope;
      /** Why the agent asked, for the card. */
      readonly reason?: string;
      /** A row made just for this sign-in, by its revision then, goes again if nothing comes of it. */
      readonly discardIfUnfinished?: string;
      readonly onInteraction?: (tabId: PreviewTabId) => Effect.Effect<void>;
      readonly onResume?: (owner: Invocation["threadId"]) => void;
      /** After a sign-in that worked: papers waiting for it go on. */
      readonly afterSignIn?: Effect.Effect<void>;
    };

const hujiStopMessage: Record<HujiTrialStop, string> = {
  preparing: "The browser isn’t ready yet. No code was sent.",
  unsupported: "This system can’t run the browser. No code was sent.",
  form: "Scient couldn’t identify HUJI’s “With OTP” form. No code was sent. Sign in manually for now.",
  interaction:
    "HUJI needs an extra step in the browser. No code was sent. Sign in manually for now.",
  loading: "HUJI’s sign-in page didn’t load. No code was sent. Check your connection.",
  redirect: "HUJI redirected to a different site. Scient stopped before sending a code.",
  limited: "HUJI is limiting sign-ins. No code was sent. Try again later.",
};

/** How one attempt on one row ended. */
export interface SignInAttempt {
  readonly hujiTrialStop?: HujiTrialStop;
  readonly hujiSetupVersion?: string;
  readonly outcome: AccountSignInOutcome;
  readonly message?: string;
  readonly tabId?: PreviewTabId;
  readonly accountId?: AccountId;
  /** The tab waits at a second factor as the site's pending attempt: leave it open. */
  readonly pending?: true;
  /** That factor, so the person is told the step. */
  readonly factor?: Pick<AccountHandoff, "kind" | "via">;
  /** The person's part ended without them: they cancelled, or their time ran out. */
  readonly ended?: "cancelled" | "timed-out";
  /** It waits for a one-time code sent after this time. */
  readonly codeSince?: number;
  /** The person's own failed sign-in: its last page and what that said, for them alone. */
  readonly passwordUpdate?: NonNullable<AccountSignInEnd["passwordUpdate"]>;
  readonly siteSaid?: { readonly host: string; readonly text: string };
  /** Why Scient didn't sign in by itself, when the one rule stopped it before anything was typed. */
  readonly block?: AutomaticSignInBlock;
  /** Scient's own sign-in lost the connection with nothing typed: the row stays as it was. */
  readonly unreached?: true;
}

export type SignInResult =
  | SignInAttempt
  /** `find` matched several saved sign-ins; the caller picks one. */
  | { readonly outcome: "choose"; readonly accounts: ReadonlyArray<AccountSummary> }
  /** `find` matched none. */
  | { readonly outcome: "none" };

interface SignInRequest {
  readonly page?: { readonly tabId?: PreviewTabId | undefined; readonly url?: string };
  /** Told the attempt's tab as soon as it has one. */
  readonly onTab?: (tabId: PreviewTabId) => Effect.Effect<void>;
  /** The tab's profile, which `find` matches in; Main otherwise. */
  readonly profileId?: string | undefined;
  readonly signIn: AccountSummary | { readonly find: string; readonly expected?: AccountId };
  readonly caller: SignInCaller;
  /** A code the agent read from its own mail, for the step that asks for one. */
  readonly code?: string | undefined;
}

const automatic = (caller: SignInCaller) =>
  caller.kind === "page" ||
  caller.kind === "paper" ||
  caller.kind === "connector" ||
  caller.kind === "renewal";
const userPress = (caller: SignInCaller) => caller.kind === "check" || caller.kind === "person";

/**
 * Where a late session's cookies are: each saved site once (an origin as saved, port included), or
 * for a university, on any host its membership's Sign out clears in the attempt tab's profile
 * (`profile`, else the row's), so Google, other shared providers and another membership's
 * OpenAthens stay.
 */
export const lateSession = (
  account: AccountSummary,
  { accounts: all, profiles }: Pick<AccountsSnapshot, "accounts" | "profiles">,
  tabProfile: string | undefined,
) => {
  const profile =
    tabProfile ??
    ("profileId" in account.details ? account.details.profileId : undefined) ??
    DEFAULT_BROWSER_PROFILE_ID;
  const membership = universityDetails(account.details)
    ? (universityMembership(all, account.accountId)?.rows ?? [account])
    : undefined;
  const targets = membership && signOutHostsIn(membership, all, profiles ?? [], profile);
  const sites =
    targets ?? (account.details.kind === "website" ? account.details.sites : ([] as string[]));
  return { profileId: profile, sites, anyHost: targets !== undefined };
};

/** Ends what a late session left on its sites, but those someone signed back in to since. */
export const clearLateSession = Effect.fn("AccountsAgent.clearLateSession")(function* <E>(
  { profileId, sites, anyHost }: ReturnType<typeof lateSession>,
  began: number,
  clear: (input: object) => Effect.Effect<unknown, E>,
) {
  const accounts = yield* AccountsService;
  const left = (yield* accounts.notSignedInSince(began, profileId, sites)).slice(0, 16);
  if (left.length === 0) return;
  yield* clear({
    urls: left.map((site) =>
      site.startsWith("https://") ? `${new URL(site).origin}/` : `https://${site}/`,
    ),
    ...(anyHost ? { sites: left } : {}),
  });
});

/** How long a late session's tab waits for the person before Scient tries to close it again. */
const SIGNED_OUT_WAIT_MS = 180_000;

/** Scient signs in with nobody pressing anything: automatic callers and unattended agents. */
const byItself = (caller: SignInCaller) =>
  automatic(caller) || (caller.kind === "agent" && caller.scope.unattended);

/**
 * The person's own action, a click or tap carried with the request: their Check, or their Sign in.
 * An agent's add, or an agent in a chat they have open, is not one.
 */
const personAction = (caller: SignInCaller) =>
  caller.kind === "check" || (caller.kind === "person" && caller.agent === undefined);

/**
 * Why Scient may not start a sign-in, or fill one, by itself now: "Renew sign-ins automatically"
 * is off. Only the person's own action signs in then, a scheduled task's run included.
 */
export const switchedOffFor = Effect.fn("AccountsAgent.switchedOffFor")(function* (name: string) {
  const accounts = yield* AccountsService;
  if (yield* accounts.renewAutomatically) return undefined;
  return `Renew sign-ins automatically is off, so Scient didn't sign in to ${name}.`;
});

/** Nobody in a chat can answer this sign-in now; an agent's page leaves that to its agent. */
const nobodyToAsk = (caller: SignInCaller) =>
  caller.kind === "renewal" ||
  caller.kind === "paper" ||
  caller.kind === "connector" ||
  (caller.kind === "agent" && caller.scope.unattended);

/** What the site said last, which only the person's press or the login's fallback gets past. */
const HOLDS: ReadonlySet<AutomaticSignInBlock> = new Set([
  "limited",
  "password-rejected",
  "code-rejected",
  "needs-you",
  "failed",
]);

/** A person has fifteen minutes, looked at often enough to close a university's return at once. */
const PERSON = { waitMs: 15 * 60_000, lookGapMs: 400 };
const MOST_PENDING = 4;
/** The longer of the 30 s a sent code's answer is waited for and the person's hand-off. */
const KEPT_FOR_MS = Math.max(30_000, PERSON.waitMs);
/** A connector's session that ends sooner than this after a sign-in is not signed in again. */
const CONNECTOR_SIGN_IN_PAUSE_MS = 2 * 60_000;

type Invocation = AgentInvocationContext["Service"];

/** The one password the sign-in followed, when the attempt shows no other way it could have gone. */
const typedCandidate = (typed: Typed) => {
  const { candidate } = typed;
  if (!candidate || typed.submitted !== 1) return undefined;
  const askedSince = [...typed.fieldsSeen].some(
    ([origin, at]) => origin !== candidate.origin && at > candidate.at,
  );
  return askedSince || (typed.passwordSeen.get(candidate.origin) ?? -1) > candidate.at
    ? undefined
    : candidate;
};

/** Ends an attempt: its tab opens to agents again and anything typed in it is dropped. */
const endAttempt = Effect.fn("AccountsAgent.endAttempt")(function* (attemptId: string) {
  (yield* (yield* AccountsService).signInAttempts).typed.delete(attemptId);
  yield* (yield* AccountsService).removeAttempt(attemptId);
});

/** The user's typing in a sign-in Scient runs, from the desktop's capture of that tab. */
export const keepTyped = Effect.fn("AccountsAgent.keepTyped")(function* (
  input: AccountKeepTypedInput,
) {
  const typed = (yield* (yield* AccountsService).signInAttempts).typed.get(input.attemptId);
  if (!typed || typed.threadId !== input.threadId || typed.tabId !== input.tabId)
    return { kept: false };
  const origin = URL.canParse(input.origin) ? new URL(input.origin).origin : "";
  // Scient's own typing is captured too; it is no person's submit. A different password the person
  // types on the same page, after Scient's was refused, is theirs.
  if (
    typed.scientTyped.get(origin)?.some((password) => Redacted.value(password) === input.password)
  )
    return { kept: false };
  // Every password the person submits counts, an identity provider's on the way included.
  typed.submitted++;
  if (typed.signedIn) return { kept: false };
  const onSite = typed.university
    ? origin.startsWith("https://") && typed.fieldsSeen.has(origin)
    : siteMatchesOrigin(typed.sites, origin);
  if (!onSite) return { kept: false };
  const document = typed.documents?.get(origin);
  typed.candidate = {
    origin,
    username: input.username,
    password: Redacted.make(input.password),
    at: typed.seen++,
    document,
    refusedBefore: document !== undefined && typed.refusals?.get(origin) === document,
  };
  typed.refusedBack = false;
  return { kept: true };
});

/** After a sign-in that worked, the password it followed, if any, is kept; the rest is dropped. */
const keepCandidate = Effect.fn("AccountsAgent.keepCandidate")(function* (
  attemptId: string,
  version: string,
  learnedSites?: readonly string[],
) {
  const typed = (yield* (yield* AccountsService).signInAttempts).typed.get(attemptId);
  const candidate = typed && typedCandidate(typed);
  if (!typed || !candidate)
    return typed?.submitted && typed.submitted > 1 ? ("multiple" as const) : ("ambiguous" as const);
  const kept = yield* (yield* AccountsService)
    .keepTyped(typed.accountId, {
      ...candidate,
      version,
      ...(learnedSites ? { learnedSites } : {}),
    })
    .pipe(Effect.orElseSucceed(() => "failed" as const));
  return kept === "dropped" ? ("failed" as const) : kept;
});

/** Accounts' own work on a tab: after a person left it, only an agent has to look again first. */
const browserOf = Effect.fn("AccountsAgent.browserOf")(function* (
  invocation: Invocation,
  persistentKey?: string,
) {
  const broker = yield* PreviewAutomationBroker;
  return previewInvoker(broker, invocation, {
    updateCurrentTab: false,
    guardedSignIn: true,
    ...(persistentKey ? { persistent: { scientPersistentKey: persistentKey } } : {}),
  });
});

/** A kept attempt whose code the site may still be answering. */
const withSite = (kept: Pending | undefined) =>
  kept?.submissions.some(({ unanswered }) => unanswered) === true;

/** Ends a kept attempt whose tab closed: nothing waits on it, and nothing else is closed. */
const settle = Effect.fn("AccountsAgent.settleKept")(function* (key: string) {
  const { pending } = yield* (yield* AccountsService).signInAttempts;
  const kept = pending.get(key);
  if (!kept) return;
  pending.delete(key);
  yield* endAttempt(kept.attemptId);
});

/**
 * Retires a person's sign-in notice when its destination loads, even between agent calls.
 * Closing a tab ends its other pending attempts and forgets its codes.
 */
export const settleKeptOnClose = (events: PubSub.Subscription<PreviewEvent>) =>
  PubSub.take(events).pipe(
    Effect.flatMap((event) =>
      event.type === "navigated" && event.snapshot.navStatus._tag === "Success"
        ? observePersonSignIn(
            event.threadId,
            event.tabId,
            event.snapshot.navStatus.url,
            event.snapshot.navStatus.title,
          )
        : event.type !== "closed"
          ? Effect.void
          : Effect.gen(function* () {
              const accounts = yield* AccountsService;
              const { pending, privateHistory, tabWaits, personSignIns } =
                yield* accounts.signInAttempts;
              if (personSignIns.delete(personSignInKey(event.threadId, event.tabId)))
                yield* accounts.clearNeedsYou("browser:" + event.tabId).pipe(Effect.ignore);
              privateHistory.delete(event.tabId);
              for (const wait of tabWaits)
                if (wait.tabId === event.tabId) yield* Deferred.succeed(wait.closed, undefined);
              for (const [key, kept] of pending) if (kept.tabId === event.tabId) yield* settle(key);
            }),
    ),
    Effect.forever,
  );

/** Whether a kept attempt's tab is still open; one found closed is ended. Unknown counts as open. */
const stillOpen = Effect.fn("AccountsAgent.stillOpen")(function* (key: string) {
  const kept = (yield* (yield* AccountsService).signInAttempts).pending.get(key);
  if (!kept) return false;
  const invoke = yield* browserOf(kept.invocation, kept.persistentKey);
  const status = yield* invoke<PreviewAutomationStatus>("status", {}, kept.tabId).pipe(
    Effect.option,
  );
  if (Option.isNone(status) || showsTab(status.value, kept.tabId)) return true;
  yield* settle(key);
  return false;
});

/**
 * A kept attempt past its age: its tab is closed first, and the attempt ends only once the browser
 * shows the tab gone. A close refused, under the person's control say, keeps the tab theirs.
 */
const expire = Effect.fn("AccountsAgent.expireKept")(function* (key: string, entry: Pending) {
  const { pending } = yield* (yield* AccountsService).signInAttempts;
  if (pending.get(key) !== entry) return;
  const invoke = yield* browserOf(entry.invocation, entry.persistentKey);
  yield* invoke("close", {}, entry.tabId).pipe(Effect.ignore);
  yield* stillOpen(key);
});

/** Ends a kept attempt and closes its tab. */
const dropPending = Effect.fn("AccountsAgent.dropPending")(function* (key: string) {
  const { pending } = yield* (yield* AccountsService).signInAttempts;
  const kept = pending.get(key);
  if (!kept) return;
  pending.delete(key);
  yield* endAttempt(kept.attemptId);
  const invoke = yield* browserOf(kept.invocation, kept.persistentKey);
  yield* invoke("close", {}, kept.tabId).pipe(Effect.ignore);
});

/** Ends the attempts kept at a second factor for these rows, closing their tabs: a Sign out. */
export const retirePendingAttempts = Effect.fn("AccountsAgent.retirePendingAttempts")(function* (
  accountIds: ReadonlyArray<AccountId>,
) {
  const { pending } = yield* (yield* AccountsService).signInAttempts;
  const keys = [...pending].filter(([, kept]) => accountIds.includes(kept.accountId));
  yield* Effect.forEach(keys, ([key]) => dropPending(key), { discard: true });
});

/** The kept attempt this caller may resume: its tab is open, in this thread, past the password. */
const resumable = Effect.fn("AccountsAgent.resumable")(function* (
  key: string,
  caller: SignInCaller,
  invocation: Invocation,
  code: string | undefined,
  account: AccountSummary,
) {
  const kept = (yield* (yield* AccountsService).signInAttempts).pending.get(key);
  // An unattended agent resumes only to give the code it read; nobody else could answer.
  const mayResume =
    caller.kind === "person" ||
    (caller.kind === "agent" && (!caller.scope.unattended || code !== undefined));
  if (!kept || !mayResume || kept.invocation.environmentId !== invocation.environmentId)
    return undefined;
  const acrossThreads = kept.invocation.threadId !== invocation.threadId;
  const personalResume = caller.kind === "person" && !caller.agent && !caller.discardIfUnfinished;
  if (
    (acrossThreads || personalResume) &&
    (!personalResume ||
      kept.accountId !== account.accountId ||
      signedOutOnPurpose(account.signIn) ||
      kept.version !== account.updatedAt ||
      account.details.kind !== "website")
  )
    return undefined;
  // Never anyone's but the person's: a resume ends the attempt, and its tab's cover, as it fails.
  if (withSite(kept) && caller.kind !== "person") return undefined;
  const invoke = yield* browserOf(kept.invocation, kept.persistentKey);
  const status = yield* invoke<PreviewAutomationStatus>("status", {}, kept.tabId).pipe(
    Effect.option,
  );
  const live = Option.getOrUndefined(status)?.tabs?.find((tab) => tab.tabId === kept.tabId);
  if (!live) return undefined;
  if (
    personalResume &&
    account.details.kind === "website" &&
    live.profileId !== (account.details.profileId ?? DEFAULT_BROWSER_PROFILE_ID)
  )
    return undefined;
  // Back at the password form, the site started over: for a press that is a fresh attempt.
  // Read in Accounts' own world, the one look a tab its person still uses allows.
  const page = yield* invoke<unknown>(
    "evaluate",
    { expression: signInDetectionScript, world: "accounts" },
    kept.tabId,
  ).pipe(Effect.flatMap(decodeDetection), Effect.option);
  const restarted =
    Option.isSome(page) && page.value.password !== null && !page.value.otp && !page.value.challenge;
  return restarted && caller.kind === "person" ? undefined : kept;
});

/** Whether Scient may resolve this row's stored password and 2FA key for this caller now. */
const mayType = Effect.fn("AccountsAgent.mayType")(function* (
  caller: SignInCaller,
  account: AccountSummary,
  agentAccess: boolean,
) {
  switch (caller.kind) {
    case "agent":
      // Ask waits for the user's card; Off and out of scope refuse.
      yield* authorize(caller.scope, { type: "account", accountId: account.accountId }, "sign-in");
      return true;
    case "page":
      return (
        authorizationDecision(agentAccess, account.controls, caller.scope).decision === "allowed"
      );
    case "paper": {
      // The user's own request uses any sign-in: Off governs agents. An agent's uses one its
      // conversation may use without asking now, in its project, approvals it was given included.
      if (caller.requester.threadId === undefined) return true;
      const accounts = yield* AccountsService;
      const target = { type: "account" as const, accountId: account.accountId };
      return (yield* accounts.authorize(caller.scope, target, "sign-in")).decision === "allowed";
    }
    case "person":
      if (caller.agent) {
        yield* authorize(
          caller.agent,
          { type: "account", accountId: account.accountId },
          "sign-in",
        );
        return true;
      }
      // The person's own Sign in and Check: agent controls never stop them.
      return true;
    case "check":
      return true;
    case "renewal":
      return account.controls.access !== "off";
    case "connector":
      // The user linked it to the connector; the connector already checked Off and scope.
      return !agentAccessOff(agentAccess, account.controls.access);
  }
});

/**
 * Whose use the gate checks right before Scient types: an agent's (its own sign-in, its add, a page
 * or paper its conversation drives) or a connector's link. The person's own press has none.
 */
const gatedBy = (
  caller: SignInCaller,
): { readonly scope: AccountUseScope; readonly linked?: true } | undefined => {
  switch (caller.kind) {
    case "agent":
    case "page":
      return { scope: caller.scope };
    case "paper":
      return caller.requester.threadId === undefined ? undefined : { scope: caller.scope };
    case "person":
      return caller.agent === undefined ? undefined : { scope: caller.agent };
    case "connector":
      return {
        scope: {
          projectId: caller.projectId,
          unattended: true,
          ...(caller.scheduledTaskId ? { scheduledTaskId: caller.scheduledTaskId } : {}),
        },
        linked: true,
      };
    case "check":
    case "renewal":
      return undefined;
  }
};

/** `mayType` without a card: what this caller may type now, for a copy it didn't ask about. */
const mayTypeQuietly = Effect.fn("AccountsAgent.mayTypeQuietly")(function* (
  caller: SignInCaller,
  account: AccountSummary,
  agentAccess: boolean,
) {
  const target = { type: "account" as const, accountId: account.accountId };
  const accounts = yield* AccountsService;
  switch (caller.kind) {
    case "agent":
      return (yield* accounts.peek(caller.scope, target)).decision === "allowed";
    case "person":
      return caller.agent === undefined
        ? true
        : (yield* accounts.peek(caller.agent, target)).decision === "allowed";
    case "paper":
      return caller.requester.threadId === undefined
        ? true
        : (yield* accounts.peek(caller.scope, target)).decision === "allowed";
    case "page":
    case "check":
    case "connector":
      return yield* mayType(caller, account, agentAccess);
  }
});

type Needs = AccountsService | PreviewAutomationBroker | AgentInvocationContext;

/**
 * The one way into the sign-in engine: one attempt per real site and identity at a time, across
 * duplicate rows and universities sharing an identity provider. Each attempt reads Accounts afresh
 * inside the lock. A hold is checked first and leaves the record alone: recording a blocked
 * attempt would replace the result that caused it.
 */
const run = Effect.fn("AccountsAgent.guardedSignIn")(function* (
  request: SignInRequest,
): Effect.fn.Return<SignInResult, AccountsError, Needs> {
  yield* refuseChromeTab(request.page?.tabId);
  const accounts = yield* AccountsService;
  let account: AccountSummary;
  if ("find" in request.signIn) {
    const { accounts: rows } = yield* accounts.snapshot;
    const { caller } = request;
    // An agent's paper never types into a sign-in that is Off; the rest is decided before typing.
    const usable =
      caller.kind === "paper" && caller.requester.threadId !== undefined
        ? rows.filter((row) => row.controls.access !== "off")
        : rows;
    // A paper may select its university only among the normal site/profile matches.
    const { expected } = request.signIn;
    const fitting = signInsForPage(
      usable,
      request.signIn.find,
      request.profileId ?? DEFAULT_BROWSER_PROFILE_ID,
      { expected },
    );
    if (fitting.length === 0) return { outcome: "none" } satisfies SignInResult;
    if (fitting.length > 1) return { outcome: "choose", accounts: fitting } satisfies SignInResult;
    account = fitting[0]!;
  } else account = request.signIn;
  const { accounts: rows } = yield* accounts.snapshot;
  const onBusy = request.caller.kind === "paper" ? request.caller.onBusy : undefined;
  const signingIn = attempt(request, account.accountId);
  const ended =
    request.caller.kind === "renewal" && request.caller.held !== undefined
      ? yield* signingIn
      : yield* (yield* accounts.signInAttempts).exclusive(
          attemptKeys(rows)(account),
          signingIn,
          onBusy
            ? (settled) => {
                onBusy(settled);
                return { outcome: "needs-user", message: "Sign-in already in progress." } as const;
              }
            : undefined,
        );
  // Every attempt's end is traced, those that stop before a tab opens included. Never a value.
  yield* Effect.annotateCurrentSpan(
    "signIn.outcome",
    ("ended" in ended ? ended.ended : undefined) ?? ended.outcome,
  );
  return ended;
});

/** A named row only ever gives an attempt's outcome; `find` can also give `choose` or `none`. */
export function guardedSignIn(
  request: SignInRequest & { readonly signIn: AccountSummary },
): Effect.Effect<SignInAttempt, AccountsError, Needs>;
export function guardedSignIn(
  request: SignInRequest,
): Effect.Effect<SignInResult, AccountsError, Needs>;
export function guardedSignIn(request: SignInRequest) {
  return run(request);
}

/** One `credential.renewal`; a stop before anything was sent (`sent: false`) is not an attempt. */
export const recordRenewal = Effect.fn("AccountsAgent.recordRenewal")(function* (
  account: AccountSummary,
  fields: Omit<CredentialEvents["credential.renewal"], "attemptsLastHour">,
  sent = true,
) {
  const credential = accountCredential(account);
  if (credential === undefined) return;
  const attempts = yield* (yield* AccountsService).signInAttempts;
  const attemptsLastHour = noteAttempt(
    attempts,
    account.accountId,
    yield* Clock.currentTimeMillis,
    sent,
  );
  yield* withCredentialAnalytics((credentials) =>
    credentials.record("credential.renewal", credential, {
      ...fields,
      attemptsLastHour,
      ...(sent &&
      fields.trigger === "background" &&
      account.details.kind === "website" &&
      account.details.hujiOtp !== undefined
        ? { hujiAutomatic: true as const }
        : {}),
    }),
  );
});

/** Why an attempt stopped, when its message says more than its outcome. */
const attemptCause = (
  message: string | undefined,
  switchedOff: string,
): AttemptCause | undefined => {
  if (message === switchedOff) return "blocked_by_policy";
  if (message === PROMPT_MOVED || message === SIGN_IN_LOOPED) return "site_changed";
  if (message === SIGN_IN_PAGE_BROKEN || message === SIGN_IN_PAGE_BLANK) return "unreachable";
  return undefined;
};

/** Refusals the one rule names that are renewal outcomes: the site's limit, the person's setting. */
const REFUSED: Partial<
  Record<AutomaticSignInBlock, CredentialEvents["credential.renewal"]["outcome"]>
> = { limited: "limited", "renewal-off": "blocked_by_policy" };

/**
 * Each attempt, a fallback's included, names its caller to the row's analytics. A refusal before
 * anything was sent is read from its closed `block`, and is no attempt.
 */
const attempt = (
  request: SignInRequest,
  accountId: AccountId,
  fallback = false,
): Effect.Effect<SignInAttempt, AccountsError, Needs> =>
  attemptOnce(request, accountId, fallback).pipe(
    Effect.tap((result) =>
      Effect.gen(function* () {
        const outcome = result.block === undefined ? undefined : REFUSED[result.block];
        if (outcome === undefined) return;
        const account = (yield* (yield* AccountsService).snapshot).accounts.find(
          (row) => row.accountId === accountId,
        );
        if (account !== undefined)
          yield* recordRenewal(
            account,
            { trigger: renewalTrigger(request.caller), outcome },
            false,
          );
      }),
    ),
    withAccountSignal(accountId, signInSignal(request.caller)),
  );

const attemptOnce = Effect.fn("AccountsAgent.signInAttempt")(function* (
  request: SignInRequest,
  accountId: AccountId,
  /** This attempt is the login's one fallback: another copy's password, after a refusal. */
  fallback = false,
): Effect.fn.Return<SignInAttempt, AccountsError, Needs> {
  const { caller } = request;
  const accounts = yield* AccountsService;
  const origin = yield* AgentInvocationContext;
  const {
    typed: typedIn,
    pending: pendingAttempts,
    keptFailures,
    hujiRetryAt,
    trialHost,
    privateSignIns,
  } = yield* accounts.signInAttempts;
  const { accounts: rows, agentAccess } = yield* accounts.snapshot;
  const account = rows.find((row) => row.accountId === accountId);
  if (!account)
    return { outcome: "failed", message: "The account no longer exists." } satisfies SignInAttempt;
  const setupVersion =
    caller.kind === "person" && !caller.agent ? caller.hujiSetupVersion : undefined;
  const setupChanged = () =>
    new AccountsError({
      reason: "conflict",
      message: "This account changed during setup. Check it before signing in.",
    });
  const setupPeriod = account.details.kind === "website" ? account.details.hujiOtp : undefined;
  const verified = account.secrets.hujiKey?.verifiedAt;
  // University Sign out records an action without changing the credential revision.
  const signedOutAfter = (row: AccountSummary, since: number) =>
    row.signIn && signedOutOnPurpose(row.signIn) && Date.parse(row.signIn.at) >= since;
  const sameSetup = (row: AccountSummary | undefined) =>
    row &&
    row.updatedAt === setupVersion &&
    setupPeriod &&
    verified &&
    row.secrets.hujiKey?.verifiedAt === verified &&
    !row.secrets.hujiKey.refusedAt &&
    !signedOutAfter(row, Date.parse(verified));
  if (setupVersion && !sameSetup(account)) return yield* setupChanged();
  // The person presses again: the tab their last failure left open there has done its job,
  // unless they have taken it elsewhere since.
  const leftOpen = caller.kind === "person" ? keptFailures.get(accountId) : undefined;
  if (leftOpen) {
    keptFailures.delete(accountId);
    const showing =
      leftOpen.tabId === request.page?.tabId
        ? undefined
        : yield* tabUrl(leftOpen.invocation, leftOpen.tabId);
    if (showing !== undefined && new URL(showing).origin === leftOpen.origin)
      yield* closeTab(leftOpen.invocation, leftOpen.tabId);
  }
  const key = attemptKeys(rows)(account);
  // From the same read as everything below: edited into another login, that one isn't held.
  if (caller.kind === "renewal" && caller.held !== undefined && caller.held !== key)
    return {
      outcome: "failed",
      message: "This account changed during the check.",
    } satisfies SignInAttempt;
  const username = account.details.kind === "website" ? account.details.username : undefined;
  const { newest, oneSession } = loginSignIn(rows, account);
  // The setup may have changed while Check was looking at the site.
  const checkBlock = caller.kind === "check" && hujiSignInBlock(account, newest);
  if (checkBlock)
    return {
      outcome: "needs-user",
      accountId,
      message: "Choose Sign in to try the saved HUJI codes.",
      block: checkBlock,
    } satisfies SignInAttempt;
  const now = yield* Clock.currentTimeMillis;
  // During a limit Scient submits nothing; the person's own Sign in still opens the page by hand.
  const limiting = siteLimiting({ signIn: newest }, now);
  if (limiting && (caller.kind !== "person" || caller.hujiSetup))
    return {
      outcome: "limited",
      accountId: account.accountId,
      message: "The site is limiting access from this network. Try again in an hour.",
      block: "limited",
    } satisfies SignInAttempt;
  const endedTooSoon =
    caller.kind === "connector"
      ? // A connector retries each call once; only a session that ends right away is a loop.
        account.signIn?.state === "signed-in" &&
        now - Date.parse(account.signIn.at) < CONNECTOR_SIGN_IN_PAUSE_MS
      : signedInMomentsAgo(account, now);
  if (automatic(caller) && endedTooSoon)
    return {
      outcome: "failed",
      message: `${account.name} signed in moments ago, so something keeps ending it. Scient won't repeat it by itself.`,
    } satisfies SignInAttempt;
  if (caller.kind === "person" && caller.hujiSetup && (pendingAttempts.has(key) || oneSession))
    return yield* new AccountsError({
      reason: "conflict",
      message: "Finish the current sign-in or use manual setup for a single-session account.",
    });
  const waiting = yield* resumable(key, caller, origin, request.code, account);
  // The person's press on a tab they chose stays on that tab, not one an earlier attempt kept.
  const resume =
    caller.kind === "person" &&
    request.page?.tabId !== undefined &&
    waiting !== undefined &&
    waiting.tabId !== request.page.tabId
      ? undefined
      : waiting;
  const invocation = resume && caller.kind === "person" ? resume.invocation : origin;
  if (resume && caller.kind === "person") caller.onResume?.(invocation.threadId);
  const attended = caller.kind === "agent" && !caller.scope.unattended;
  // "Renew sign-ins automatically" off: only the person's own action signs in. A scheduled task's
  // run, renewal or a connector waits for them in Needs you; an agent's add still opens for the
  // person, typing nothing itself.
  const governed = !personAction(caller);
  const offAtStart = governed && !(yield* accounts.renewAutomatically);
  // Every sign-in but the person's own press asks the one rule tab autofill asks too.
  const blocks = userPress(caller)
    ? []
    : automaticSignInBlocks({
        account,
        newest,
        oneSession,
        renewAutomatically: !offAtStart,
        caller: attended ? "attended" : "unattended",
        nowMs: now,
        siteBudget: yield* accounts.signInBudget(account.accountId),
      });
  // A refused password waits for a new one (`signInHeld`); only the person's press, or this
  // login's one fallback to another copy, tries again.
  const hold = fallback || resume ? undefined : blocks.find((block) => HOLDS.has(block));
  const held = hold !== undefined;
  // A person can still finish a held sign-in by hand; Scient types nothing into it.
  const handOver = held && attended;
  // Named, so whatever waits on this sign-in can ask the person for it.
  if (held && !handOver)
    return {
      outcome: "failed",
      message: `${account.name}'s last sign-in didn't go through${newest?.detail ? ` (${newest.detail})` : ""}, so Scient won't repeat it by itself.`,
      accountId: account.accountId,
      block: hold,
    } satisfies SignInAttempt;
  // One session per account: signing in by itself would end the person's own, so they choose.
  if (blocks.includes("one-session")) {
    if (nobodyToAsk(caller))
      yield* accounts
        .setNeedsYou({
          needId: `sign-in:${account.accountId}`,
          name: account.name,
          detail: "Waiting for you to sign in",
          action: "sign-in",
          accountId: account.accountId,
          threadId: invocation.threadId,
        })
        .pipe(Effect.ignore);
    return {
      outcome: "needs-user",
      message: `${account.name} keeps one session, so Scient won't sign in by itself and end yours. Sign in when you're done there.`,
      accountId: account.accountId,
      block: "one-session",
    } satisfies SignInAttempt;
  }
  // Only the person's own Sign in brings back a university they signed out of, not their Check.
  if (
    blocks.includes("signed-out") ||
    (caller.kind === "check" && signedOutOnPurpose(account.signIn))
  )
    return {
      outcome: "needs-user",
      message: `${account.name} was signed out on purpose. Sign in from the Library to use it again.`,
      accountId: account.accountId,
      block: "signed-out",
    } satisfies SignInAttempt;
  const switchedOff = `Renew sign-ins automatically is off, so Scient didn't sign in to ${account.name}.`;
  if (blocks.includes("renewal-off")) {
    if (nobodyToAsk(caller))
      yield* accounts
        .setNeedsYou({
          needId: `sign-in:${account.accountId}`,
          name: account.name,
          detail: "Waiting for you to sign in",
          action: "sign-in",
          accountId: account.accountId,
          threadId: invocation.threadId,
        })
        .pipe(Effect.ignore);
    return {
      outcome: "failed",
      message: switchedOff,
      accountId: account.accountId,
      block: "renewal-off",
    } satisfies SignInAttempt;
  }
  // Noted before anything is sent: a sign-out from here on ends this sign-in, at every write.
  const signOutMark = yield* accounts.signOutSequence;
  // Where the person signed out on purpose, only they sign back in.
  if (byItself(caller) && (yield* signedOutHere(account).pipe(Effect.orElseSucceed(() => false))))
    return {
      outcome: "failed",
      message: `You signed out of ${account.name}, so Scient won't sign back in by itself.`,
      accountId: account.accountId,
      block: "signed-out",
    } satisfies SignInAttempt;
  const permitted = yield* mayType(caller, account, agentAccess);
  if (!permitted && caller.kind !== "person")
    return {
      outcome: "needs-user",
      message: `${account.name}'s access doesn't let Scient type its saved password here.`,
    } satisfies SignInAttempt;
  // The login's hour, as tab autofill keeps its own: its fallback or a resumed step goes on.
  const hour = blocks.find((block) => block === "site-failed" || block === "site-busy");
  if (hour && !fallback && !resume)
    return {
      outcome: "failed",
      message:
        hour === "site-failed"
          ? `A sign-in to ${account.name}, or its site, failed within the hour, so Scient won't try again by itself yet.`
          : `A sign-in to ${account.name} is still finishing, so Scient won't start another by itself.`,
      accountId: account.accountId,
      block: hour,
    } satisfies SignInAttempt;
  // A code the site may still be answering keeps its tab as it is: only the person starts over.
  if (
    !resume &&
    caller.kind !== "person" &&
    withSite(pendingAttempts.get(key)) &&
    (yield* stillOpen(key))
  )
    return {
      outcome: "needs-user",
      message: "Finish signing in on the site's page.",
      accountId: account.accountId,
    } satisfies SignInAttempt;
  // A new attempt on the site ends the one waiting there.
  if (!resume) yield* dropPending(key);
  // The person's own sign-in is newer than a sign-out of this row still clearing: it stops there.
  if (caller.kind === "person" && !caller.hujiSetup)
    yield* accounts.supersedeSignOuts(account.accountId);
  const session: AccountSessionScope =
    "scope" in caller
      ? caller.scope
      : {
          threadId: invocation.threadId,
          projectId: caller.kind === "person" ? caller.agent?.projectId : undefined,
          unattended: caller.kind !== "person",
          ...(caller.kind === "renewal" && caller.task ? { scheduledTaskId: caller.task } : {}),
          ...(caller.kind === "connector" && caller.scheduledTaskId
            ? { projectId: caller.projectId, scheduledTaskId: caller.scheduledTaskId }
            : {}),
        };
  const attemptId = resume?.attemptId ?? NodeCrypto.randomUUID();
  const university = universityDetails(account.details);
  const huji = account.details.kind === "website" && account.details.hujiOtp !== undefined;
  const fieldsToRead = huji ? [...HUJI_SIGN_IN_FIELDS] : ["password", "totp"];
  const manual = !huji && caller.kind === "person" && manualUniversityLogin(account);
  let visible = caller.kind !== "person" || !caller.onInteraction;
  /** The attempt tab's profile, as the engine opened it. */
  let tabProfile: string | undefined;
  // Only for a login already pinned by the user, or another way its task may use. A changed session
  // can never reuse this evidence.
  const pinnedRow = Effect.fnUntraced(function* ({ accountId }: AccountSummary) {
    const pins = yield* accounts.taskPins;
    if (pins.some((pin) => pin.accountId === accountId)) return true;
    if (!pins.some((pin) => pin.anyWay)) return false;
    const snapshot = yield* accounts.snapshot;
    return pins.some((pin) => otherWays(pin, snapshot).some((way) => way.accountId === accountId));
  });
  const pinnedUrl =
    (!resume ||
      (resume.accountId === account.accountId &&
        resume.sessionStart?.updatedAt === account.updatedAt)) &&
    !handOver &&
    account.details.kind === "website" &&
    account.details.username &&
    (yield* pinnedRow(account))
      ? checkAddress(account)
      : undefined;
  let persistentKey: string | undefined;
  const sessionBrowser = yield* browserOf(invocation);
  const readSession = Effect.fn("AccountsAgent.readPinnedSession")(function* (tabId: PreviewTabId) {
    if (
      !pinnedUrl ||
      account.details.kind !== "website" ||
      tabProfile !== (account.details.profileId ?? DEFAULT_BROWSER_PROFILE_ID)
    )
      return undefined;
    return yield* sessionBrowser<unknown>(
      "accountCookies",
      {
        urls: [pinnedUrl],
        ...(persistentKey ? { scientPersistentKey: persistentKey } : {}),
      },
      tabId,
    ).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(AccountCookies)),
      Effect.map((cookies) => pinnedSessionDigests(account, cookies)),
      Effect.timeoutOption("2 seconds"),
      Effect.map(Option.getOrUndefined),
      Effect.orElseSucceed(() => undefined),
    );
  });
  let beforeSession: readonly string[] | undefined;
  let pinnedSession: readonly string[] | undefined;
  const tabProfileId = () =>
    tabProfile === undefined ? undefined : BrowserProfileId.make(tabProfile);
  const register = (tabId: PreviewTabId, state: AccountSignInAttempt["state"]) =>
    Effect.suspend(() => {
      if (!typedIn.has(attemptId) && account.details.kind === "website")
        typedIn.set(attemptId, {
          threadId: invocation.threadId,
          tabId,
          sites: account.details.sites,
          university: university !== undefined,
          accountId: account.accountId,
          fieldsSeen: new Map(),
          passwordSeen: new Map(),
          scientTyped: new Map(),
          submitted: 0,
          signedIn: false,
          seen: 0,
        });
      return accounts.setAttempt({
        attemptId,
        threadId: invocation.threadId,
        tabId,
        accountId: account.accountId,
        state,
        ...(tabProfile === undefined ? {} : { profileId: BrowserProfileId.make(tabProfile) }),
      });
    });
  const onTyped = (origin: string, password: string) => {
    const typed = typedIn.get(attemptId);
    if (!typed) return;
    const passwords = typed.scientTyped.get(origin) ?? [];
    typed.scientTyped.set(origin, [...passwords, Redacted.make(password)]);
  };
  if (caller.kind === "person" && caller.hujiSetup) {
    const draft = caller.hujiSetup;
    const setupDetails = hujiSetupDetails(account.details);
    if (!draft.pin || !draft.key || account.updatedAt !== draft.updatedAt || !setupDetails)
      return yield* new AccountsError({
        reason: "conflict",
        resetHujiSetup: true,
        message: "Reopen the HUJI login and try setup again.",
      });
    const expired = checkHujiCapture(draft.capture, now);
    if (expired) return yield* expired;
    for (const [login, until] of hujiRetryAt) if (until <= now) hujiRetryAt.delete(login);
    if (hujiRetryAt.has(key))
      return yield* new AccountsError({
        reason: "conflict",
        message:
          "Wait a minute after the last HUJI test and check your ID and PIN before retrying.",
      });
    const period = parseTotp(draft.key).period;
    if (period !== 30 && period !== 60)
      return yield* new AccountsError({
        reason: "invalid-input",
        message: "Unsupported code interval.",
      });
    const details = { ...setupDetails, hujiOtp: period as 30 | 60 };
    const trial = { ...account, details: { ...details, profileId: INCOGNITO_BROWSER_PROFILE_ID } };
    const values = {
      hujiId: Redacted.make(draft.id),
      hujiPin: Redacted.make(draft.pin),
      hujiKey: Redacted.make(draft.key),
    };
    let opened: PreviewTabId | undefined;
    let submitted = false;
    const diagnostic = yield* HujiTrial;
    const host = trialHost.current?.();
    const managed = host === "desktop" ? undefined : host;
    if (diagnostic) {
      diagnostic.interval = period;
      diagnostic.browser = host === "desktop" ? "desktop" : "managed";
      diagnostic.reached = "prepare";
      diagnostic.purpose = huji ? "replacement" : "first";
    }
    // Installation has its own progress deadline. Never spend the sign-in budget waiting for it.
    if (managed) {
      const ready = Option.isSome(yield* managed.installed);
      const prepared = yield* managed.executable.pipe(Effect.result);
      if (prepared._tag === "Failure") {
        const failure = prepared.failure;
        if (diagnostic) {
          diagnostic.stage = "loading";
          diagnostic.browserState =
            failure._tag === "PreviewBrowserInstallingError"
              ? failure.unpacking
                ? "unpacking"
                : "downloading"
              : failure._tag === "PreviewBrowserUnsupportedError"
                ? "unsupported"
                : "failed";
        }
        return yield* new AccountsError({
          reason: "unavailable",
          hujiTrialStop:
            failure._tag === "PreviewBrowserUnsupportedError" ? "unsupported" : "preparing",
          message: failure.message,
        });
      }
      if (diagnostic) diagnostic.browserState = ready ? "ready" : "installed";
    }
    if (diagnostic) diagnostic.reached = "open";
    const dispatched = yield* Deferred.make<void>();
    let sentAt = 0;
    let previousDocument: number | undefined;
    const result = yield* signIn(session, trial, values, undefined, {
      userRun: true,
      newTab: true,
      onPage: (page) => {
        if (!diagnostic) return;
        if (!submitted) {
          diagnostic.reached = "form";
          previousDocument = page.document;
          diagnostic.refusalBefore = page.refused;
          return;
        }
        diagnostic.stage = "checking";
        diagnostic.response = page.captcha
          ? "challenge"
          : page.refused
            ? "refusal"
            : page.password
              ? "form"
              : "other";
        if (previousDocument !== undefined && page.document !== undefined)
          diagnostic.navigation = page.document === previousDocument ? "same" : "changed";
      },
      beforeHujiSubmit: Effect.gen(function* () {
        const at = yield* Clock.currentTimeMillis;
        const error = consumeHujiCapture(draft.capture, at);
        if (error) return yield* error;
        if (hujiRetryAt.has(key))
          return yield* new AccountsError({
            reason: "conflict",
            message: "Scient already tried this setup.",
          });
        submitted = true;
        sentAt = at;
        yield* Deferred.succeed(dispatched, undefined);
        if (diagnostic) {
          diagnostic.stage = "dispatch";
          diagnostic.reached = "submit";
        }
        hujiRetryAt.set(key, at + 60000);
      }),
      stopAtCode: true,
      codeWaitMs: 0,
      onTab: (id, profile) => {
        opened = id;
        if (diagnostic) diagnostic.reached = "navigation";
        tabProfile = profile;
        if (profile !== INCOGNITO_BROWSER_PROFILE_ID)
          return Effect.fail(
            new AccountsError({
              reason: "unavailable",
              message: "Could not open a private tab to test HUJI codes.",
            }),
          );
        return register(id, "typing");
      },
      onTyped,
      personSubmitted: () => (typedIn.get(attemptId)?.submitted ?? 0) > 0,
    }).pipe(
      Effect.provideService(AgentInvocationContext, invocation),
      Effect.mapError((error) => {
        if (
          submitted ||
          error.reason !== "unavailable" ||
          error.resetHujiSetup ||
          error.hujiTrialStop
        )
          return error;
        if (diagnostic) diagnostic.stage = "loading";
        return new AccountsError({
          reason: "unavailable",
          hujiTrialStop: "loading",
          message: hujiStopMessage.loading,
        });
      }),
      // Start a new clock at dispatch. An ambiguous submission is never eligible for replay.
      Effect.raceFirst(
        Effect.gen(function* () {
          yield* Deferred.await(dispatched).pipe(Effect.timeoutOption("30 seconds"));
          if (submitted)
            yield* Effect.sleep(Math.max(0, sentAt + 60_000 - (yield* Clock.currentTimeMillis)));
          if (diagnostic) diagnostic.stage = submitted ? "timeout" : "open_timeout";
          return yield* new AccountsError({
            reason: "unavailable",
            ...(submitted ? {} : { hujiTrialStop: "loading" as const }),
            message: submitted
              ? "HUJI did not answer in time. Nothing was saved. Wait a minute before trying again."
              : hujiStopMessage.loading,
          });
        }),
      ),
      Effect.ensuring(
        Effect.suspend(() => (opened ? closeTab(invocation, opened) : Effect.void)).pipe(
          Effect.ensuring(endAttempt(attemptId)),
        ),
      ),
    );
    if (result.outcome !== "signed-in" || !("savedHujiUsed" in result) || !result.savedHujiUsed) {
      if (!submitted) {
        const stop =
          result.outcome === "limited"
            ? "limited"
            : "hujiStop" in result
              ? result.hujiStop
              : result.outcome === "needs-user"
                ? "form"
                : undefined;
        if (!stop)
          return {
            outcome: "failed",
            message:
              "The private HUJI sign-in could not start. No code was sent. Nothing was saved.",
          };
        if (diagnostic) diagnostic.stage = stop;
        yield* Effect.annotateCurrentSpan("huji.trialStop", stop);
        return { outcome: "failed", hujiTrialStop: stop, message: hujiStopMessage[stop] };
      }
      if (diagnostic)
        diagnostic.stage =
          result.outcome === "limited"
            ? "limited"
            : result.outcome === "password-rejected"
              ? "refused"
              : "passwordReturned" in result && result.passwordReturned
                ? "form_returned"
                : "unconfirmed";
      return {
        outcome: "failed",
        message:
          result.outcome === "password-rejected"
            ? "HUJI didn’t accept the sign-in. Scient couldn’t tell which detail failed. Nothing was saved."
            : "HUJI didn’t confirm the sign-in. Nothing was saved.",
      };
    }
    hujiRetryAt.delete(key);
    if (diagnostic) diagnostic.stage = "saving";
    const { account: saved } = yield* accounts.save(
      {
        accountId,
        name: account.name,
        details: withHujiEmail(details, draft.email, account.secrets["password"] !== undefined),
        secrets: {
          hujiId: { type: "scient", value: draft.id },
          hujiPin: { type: "scient", value: draft.pin },
          hujiKey: { type: "scient", value: draft.key },
        },
      },
      draft.updatedAt,
    );
    if (diagnostic) diagnostic.stage = "saved";
    const needsSignIn =
      saved &&
      saved.signIn?.state !== "signed-in" &&
      !signedOutAfter(saved, now) &&
      !(yield* signedOutSince(saved, signOutMark).pipe(Effect.orElseSucceed(() => true)));
    return {
      outcome: "signed-in",
      tabId: result.tabId,
      accountId,
      ...(needsSignIn ? { hujiSetupVersion: saved.updatedAt } : {}),
    };
  }

  // A sign-in Scient starts by itself may send a code: it says so first, published before anything
  // is typed, whenever the site has asked for one, or nobody is at a window to expect it. Upkeep
  // signs a quiet row in silently: a code step it meets anyway is explained then (`onCodeStep`).
  // If the notice can't be published, nothing is typed.
  const lastFactor = (yield* accounts.signInFactors)[account.accountId];
  const quietUpkeep = caller.kind === "renewal" && caller.task === undefined;
  const announced =
    byItself(caller) &&
    !handOver &&
    !resume &&
    permitted &&
    (mayAskCode(lastFactor) || (!quietUpkeep && !(yield* personActive)));
  /** The phone notices this sign-in left, each settled with how it ended. */
  const notices: string[] = [];
  /** Keeps a notice for the phone (`codeNotices`) and shows it in Needs you, or fails. */
  const tellPhone = (detail: string) =>
    accounts
      .addCodeNotice({ accountId: account.accountId, text: `${account.name}: ${detail}` })
      .pipe(
        Effect.tap((noticeId) => Effect.sync(() => void notices.push(noticeId))),
        Effect.andThen(
          accounts.setNeedsYou({
            needId: `sign-in:${account.accountId}`,
            name: account.name,
            detail,
            accountId: account.accountId,
            threadId: session.threadId,
          }),
        ),
        Effect.as(true),
        Effect.catch((error) =>
          Effect.logWarning("Accounts: the code notice wasn't kept for the phone", {
            accountId: account.accountId,
            reason: error.message,
          }).pipe(Effect.as(false)),
        ),
      );
  if (announced) {
    const published = yield* tellPhone(CODE_COMING);
    if (!published)
      return {
        outcome: "failed",
        message: `Scient couldn't tell you a code may come, so it didn't sign in to ${account.name}.`,
        accountId: account.accountId,
      } satisfies SignInAttempt;
  }
  const codes = yield* signInCodes(session, account, key);
  const gate = gatedBy(caller);
  const job = gate && privateSignIns.job(session);
  // Only a pin ties a run to one sign-in. Other work keeps every login it may use today.
  const pin = session.scheduledTaskId
    ? yield* accounts.taskPinOf(session.scheduledTaskId)
    : undefined;
  const pinned = pin === "unreadable" || (!!pin && pinBinds(pin, session.projectId));
  if (session.selfJob && !job)
    return yield* new AccountsError({
      reason: "denied",
      message: "The WhatsApp request is no longer active.",
    });
  const bindings = yield* accountReadBindings(session);
  let personal: PrivateSignIn | undefined;
  const authorize = gate
    ? accounts.authorizeUse(
        gate.scope,
        { type: "account", accountId: account.accountId },
        { since: account, linked: gate.linked },
      )
    : Effect.void;
  let metCode = false;
  /** A code step no notice announced, explained the moment it appeared. */
  let noticed = false;
  /** The saved authenticator key answered a code step. */
  let typedKey = false;
  /** Every code box of the run and who filled it, apart from the one-shot notice. */
  const boxes = codeBoxes();
  /** The last page the sign-in looked at: a failure keeps where it ended and what it said. */
  let sawUniversityRejection = false;
  let lastPage: Parameters<NonNullable<SignInOptions["onPage"]>>[0] | undefined;
  let sawCodeBox = false;
  /** When the run first met a code step, and the last code that went in: its source and arrival. */
  let codeStepAt: number | undefined;
  let delivered:
    | { readonly source: "messages" | "whatsapp" | "mail" | "code"; readonly at: number }
    | undefined;
  const arrived = Clock.currentTimeMillis.pipe(
    Effect.map((at) => void (delivered = { source: "code", at })),
  );
  // The private test may have used this interval's code. An existing session
  // can finish immediately. Only a form that needs another code must wait.
  const intervalMs = setupPeriod && setupPeriod * 1000;
  const options: SignInOptions = {
    ...(bindings.keyed
      ? {
          persistentFor: (profileId: string) =>
            bindings.forProfile(profileId).pipe(
              Effect.tap((binding) =>
                Effect.sync(() => {
                  persistentKey = binding.scientPersistentKey;
                }),
              ),
            ),
        }
      : {}),
    ...(gate
      ? {
          ...(pinned ? { strictProfile: true } : {}),
          anotherLogin: (url, profileId) =>
            matchingSignIns(rows, url, profileId).some(
              (row) =>
                row.accountId !== account.accountId &&
                row.details.kind === "website" &&
                (row.details.profileId === undefined || row.details.profileId === profileId) &&
                !pageIdentityMatches(username, row.details.username),
            ),
        }
      : {}),
    ...(job && bindings.keyed
      ? {
          privatePage: (tabId, profileId, profileName) => {
            const allowed = Effect.gen(function* () {
              if (!(yield* accounts.renewAutomatically) || (yield* endedBySignOut)) return false;
              yield* authorize;
              yield* accounts.authorizeUse(session, {
                type: "profile",
                profileId: BrowserProfileId.make(profileId),
              });
              return (yield* accounts.attempts).some(
                (item) =>
                  item.attemptId === attemptId &&
                  item.accountId === account.accountId &&
                  item.tabId === tabId &&
                  item.threadId === invocation.threadId &&
                  item.profileId === profileId,
              );
            }).pipe(Effect.orElseSucceed(() => false));
            personal = privateSignIns.protect({
              job,
              threadId: invocation.threadId,
              tabId,
              profileName,
              permitted: allowed,
            });
            return personal;
          },
        }
      : {}),
    ...(verified && intervalMs && Date.parse(verified) <= now
      ? { hujiCodeReadyAt: (Math.floor(Date.parse(verified) / intervalMs) + 1) * intervalMs }
      : {}),
    ...(setupVersion
      ? {
          beforeType: Effect.fn("AccountsAgent.checkHujiSetup")(
            function* () {
              const latest = (yield* accounts.snapshot).accounts.find(
                (row) => row.accountId === accountId,
              );
              if (
                !sameSetup(latest) ||
                (yield* signedOutSince(account, signOutMark, tabProfileId()))
              )
                return yield* setupChanged();
            },
            Effect.provideService(AccountsService, accounts),
          ),
        }
      : {}),
    askCode: (asked) => codes.askCode(asked).pipe(Effect.tap(() => arrived)),
    // During a limit the person's sign-in is by hand: no code goes in without them.
    ...(limiting
      ? {}
      : {
          codes: {
            ...codes.codes,
            used: (candidate, sent) =>
              codes.codes.used(candidate, sent).pipe(
                Effect.tap(() =>
                  Effect.sync(() => {
                    if (candidate) delivered = { source: candidate.source, at: candidate.at };
                  }),
                ),
              ),
          },
        }),
    // The login's one fallback, shared with another copy's password and a paper's other route.
    fallback: () => accounts.takeFallback(key),
    returnFallback: accounts.returnFallback(key),
    attemptId,
    ...(byItself(caller) || governed
      ? {
          // Asked before each value Scient types and each submit: the one place a send starts.
          stillAllowed: Effect.gen(function* () {
            if (personal && !personal.active()) return "The sign-in request has ended.";
            if (yield* endedBySignOut)
              return `You signed out of ${account.name}, so Scient won't sign back in by itself.`;
            if (governed && !(yield* accounts.renewAutomatically)) return switchedOff;
            // Upkeep of a row that may send a code goes on only while someone is still there.
            if (quietUpkeep && mayAskCode(lastFactor) && !(yield* personActive))
              return `Nobody is at Scient now, so it stopped signing in to ${account.name}: a code may come.`;
            return undefined;
          }),
        }
      : {}),
    ...(request.code === undefined || limiting ? {} : { agentCode: request.code }),
    // Offered on the hand-off; used only on the person's tap, whoever started the sign-in.
    ...(limiting
      ? {}
      : {
          backupCode: accounts
            .takeBackupCode(account.accountId)
            .pipe(Effect.tap((code) => (code === undefined ? Effect.void : arrived))),
        }),
    ...(caller.kind === "person" && caller.reason
      ? { reason: caller.reason }
      : handOver
        ? { reason: `${account.name}'s last sign-in didn't go through. Finish it here.` }
        : {}),
    ...(automatic(caller) ? { stopAtCode: true } : {}),
    // A page or connector waits inside an agent's call; the rest can wait for a code longer.
    ...(caller.kind === "page" || caller.kind === "connector" ? { codeWaitMs: 20_000 } : {}),
    ...(caller.kind === "agent" || caller.kind === "page" ? {} : { userRun: true }),
    ...(gate === undefined
      ? {}
      : {
          beforeType: (origin: string) =>
            personal && !personal.active()
              ? Effect.fail(
                  new AccountsError({
                    reason: "denied",
                    message: "The sign-in request has ended.",
                  }),
                )
              : accounts.authorizeUse(
                  gate.scope,
                  { type: "account", accountId: account.accountId },
                  { since: account, origin, linked: gate.linked },
                ),
        }),
    ...(caller.kind === "person" && request.page?.tabId ? { personTab: true } : {}),
    ...(caller.kind === "agent" ? { handoffMs: yield* personTimeLeft } : {}),
    // Use saved is the person's own press: it types the saved password whatever agents may do,
    // though never while the site limits sign-ins.
    ...(limiting || manual
      ? {}
      : {
          saved: accounts
            .resolveSecrets(accountId, fieldsToRead)
            .pipe(Effect.orElseSucceed(() => ({}))),
        }),
    ...(caller.kind === "person"
      ? {
          person: {
            ...PERSON,
            ...(university && caller.onInteraction
              ? {
                  onInteraction: (id: PreviewTabId) => {
                    visible = true;
                    return caller.onInteraction!(id);
                  },
                }
              : {}),
            // An agent's add waits only for what is left of its call.
            ...(caller.agent
              ? { waitMs: Math.max(Math.min(PERSON.waitMs, yield* personTimeLeft), 0) }
              : {}),
            learnOrigins: university !== undefined,
          },
        }
      : {}),
    ...(resume ? { resume } : {}),
    onTab: (tabId, profileId) => {
      tabProfile = profileId;
      return register(tabId, caller.kind === "person" ? "person" : "typing").pipe(
        Effect.andThen(request.onTab?.(tabId) ?? Effect.void),
        Effect.andThen(
          resume
            ? Effect.void
            : readSession(tabId).pipe(Effect.map((value) => void (beforeSession = value))),
        ),
      );
    },
    onPage: (page) => {
      lastPage = page;
      sawUniversityRejection ||=
        page.password && !!page.refused && !!university?.sites.includes(page.origin);
      const typed = typedIn.get(attemptId);
      if (!typed) return;
      if (page.fields) typed.fieldsSeen.set(page.origin, typed.seen);
      // The load the password was submitted from, seen again while it waits for the answer, asks
      // nothing new; a new load that brings the form back does, as does the form saying it
      // refused, unless it said so already when the password was submitted from it and hasn't
      // stopped since.
      const { candidate } = typed;
      const submittedFrom =
        candidate?.origin === page.origin &&
        page.document !== undefined &&
        candidate.document === page.document;
      const refusedNow = page.refused && !(submittedFrom && candidate?.refusedBefore === true);
      if (page.password && (!submittedFrom || refusedNow))
        typed.passwordSeen.set(page.origin, typed.seen);
      // Once the old refusal is gone, a refusal that shows again is this submission's.
      if (submittedFrom && candidate.refusedBefore && !page.refused)
        typed.candidate = { ...candidate, refusedBefore: false };
      typed.refusals ??= new Map();
      if (page.refused && page.document !== undefined)
        typed.refusals.set(page.origin, page.document);
      else typed.refusals.delete(page.origin);
      typed.seen++;
      notePage(typed, page, page.document);
    },
    onTyped,
    onSavedCode: () => void (typedKey = true),
    onCodeBox: (box, by) => {
      sawCodeBox = true;
      boxes.note(box, by);
    },
    ...((offAtStart && caller.kind === "person") || manual ? { handsOff: true } : {}),
    onCodeStep: Effect.fn("AccountsAgent.onCodeStep")(function* (kind: "sent" | "ambiguous") {
      codeStepAt ??= yield* Clock.currentTimeMillis;
      if (kind === "sent") metCode = true;
      if (!byItself(caller) || announced || noticed) return true;
      noticed = true;
      // Before Scient tries the code it can find, and as the site sends it. Not kept for the
      // phone, nothing more is sent.
      return yield* tellPhone(scientsCode(account.name));
    }),
    personRefused: () => typedIn.get(attemptId)?.refusedBack === true,
    personSubmitted: () => (typedIn.get(attemptId)?.submitted ?? 0) > 0,
  };
  const target = { type: "account", accountId: account.accountId } as const;
  const where = {
    threadId: session.threadId,
    ...(session.projectId === undefined ? {} : { projectId: session.projectId }),
  };
  /**
   * A sign-out of the site, recorded now or at any moment since the sign-in began, in the row's
   * profile or the tab's. Unreadable, it counts as one.
   */
  const endedBySignOut = Effect.gen(function* () {
    return (
      (yield* signedOutHere(account, tabProfileId())) ||
      (yield* signedOutSince(account, signOutMark, tabProfileId()))
    );
  }).pipe(
    Effect.provideService(AccountsService, accounts),
    Effect.orElseSucceed(() => true),
  );
  /** Kept off the row: a sign-in that finished after a sign-out, or that reached no site. */
  let unrecorded = false;
  // What this attempt typed: a refusal is bound to that password, and a refused code that wasn't
  // the saved 2FA key's says nothing about what's saved.
  let submitted: { readonly passwordVersion?: string; readonly totp: boolean } = { totp: false };
  /** The publisher a person's university sign-in returned to, its tab closed there (traces). */
  let returnedTo: string | undefined;
  const result = yield* Effect.gen(function* () {
    if (gate && permitted) yield* authorize;
    if (job && !privateSignIns.job(session))
      return yield* new AccountsError({
        reason: "denied",
        message: "The sign-in request has ended.",
      });
    const version = yield* accounts.passwordVersion(account.accountId);
    const values =
      manual || handOver || resume || !permitted || limiting || offAtStart
        ? {}
        : yield* accounts.resolveSecrets(account.accountId, fieldsToRead);
    if (pinnedUrl && resume?.sessionStart?.passwordVersion === version && version !== undefined)
      beforeSession = resume?.sessionStart?.digests;
    submitted = {
      ...((values.password !== undefined || (resume && beforeSession)) && version !== undefined
        ? { passwordVersion: version }
        : {}),
      totp: values.totp !== undefined,
    };
    const observation = yield* observeCodeAttempt(renewalTrigger(caller), codes.codes);
    const ran = yield* signIn(session, account, values, resume?.tabId ?? request.page?.tabId, {
      ...options,
      observeCode: observation.observe,
      onPasswordReturn: (refused) =>
        huji && (!refused || options.personSubmitted?.())
          ? Effect.void
          : accounts.recordUse(
              {
                target,
                action: "sign-in",
                ...where,
                outcome: "error",
                byPerson: true,
                signInOutcome: huji ? "code-rejected" : refused ? "password-rejected" : "failed",
                ...(huji ? { savedHujiUsed: true } : {}),
                ...(!refused ? { passwordReturned: true } : {}),
                ...endedOn(lastPage, username),
                version: account.updatedAt,
                ...(submitted.passwordVersion
                  ? { passwordVersion: submitted.passwordVersion }
                  : {}),
              },
              undefined,
              true,
            ),
    }).pipe(
      Effect.provideService(AgentInvocationContext, invocation),
      Effect.onExit((exit) => observation.finish(exit)),
    );
    if (ran.outcome === "signed-in" && gate) {
      if (personal && !personal.active())
        return yield* new AccountsError({
          reason: "denied",
          message: "The sign-in request has ended.",
        });
      yield* authorize;
    }
    if (
      beforeSession &&
      ran.outcome === "signed-in" &&
      "savedUsernameUsed" in ran &&
      ran.savedUsernameUsed &&
      ran.savedPasswordUsed
    ) {
      const after = yield* readSession(ran.tabId);
      const prior = beforeSession;
      const changed = after?.filter((digest) => !prior.includes(digest));
      if (changed?.length) pinnedSession = changed;
    }
    const typed = typedIn.get(attemptId);
    if (typed && ran.outcome === "signed-in") typed.signedIn = true;
    if (ran.outcome === "signed-in") yield* codes.codes.worked;
    // The person's university handed back to the publisher that asked: nothing is left for them
    // there, and every ending closes that tab, so it closes now, not after the check below.
    if (caller.kind === "person" && university && ran.outcome === "signed-in") {
      const at = yield* tabUrl(invocation, ran.tabId);
      if (signInReturned(at)) {
        returnedTo = at;
        yield* closeTab(invocation, ran.tabId);
      }
    }
    const seen = yield* withEvidence(
      account,
      ran,
      invocation,
      tabProfile,
      signOutMark,
      persistentKey,
    );
    if (seen.outcome === "signed-in" && personal && !personal.active())
      return yield* new AccountsError({
        reason: "denied",
        message: "The sign-in request has ended.",
      });
    // The person signed out while Scient was signing in by itself: their sign-out stands, and a
    // session the late answer left in the tab's jar goes with the tab.
    const setupSignedOut =
      setupVersion &&
      ((yield* signedOutSince(account, signOutMark, tabProfileId()).pipe(
        Effect.orElseSucceed(() => true),
      )) ||
        signedOutAfter(
          (yield* accounts.snapshot).accounts.find((row) => row.accountId === accountId) ?? account,
          now,
        ));
    if (setupSignedOut || (byItself(caller) && (yield* endedBySignOut))) {
      unrecorded = true;
      if (account.details.kind === "website") {
        const browser = yield* browserOf(invocation, persistentKey);
        // The tab's jar is the one cleared, so its profile says which sessions are another's.
        const late = lateSession(account, yield* accounts.snapshot, tabProfile);
        const done = <A, E>(effect: Effect.Effect<A, E>) =>
          effect.pipe(
            Effect.as(true),
            Effect.orElseSucceed(() => false),
          );
        // Read before every clear: once someone signed in there since, the session is theirs. A
        // sign-out only undone still takes along the one this attempt made.
        const clear = done(
          clearLateSession(late, signOutMark, (input) =>
            browser("accountClearCookies", input, ran.tabId),
          ).pipe(Effect.provideService(AccountsService, accounts)),
        );
        const close = done(browser("close", {}, ran.tabId));
        // Cleared, then again once answers still on the way have landed, then closed. Any step that
        // fails keeps the tab private and the person's, and is tried again.
        const ended = Effect.gen(function* () {
          if (!(yield* clear)) return false;
          yield* browser("accountWaitForLoad", { settleMs: 1000 }, ran.tabId).pipe(Effect.ignore);
          return (yield* clear) && (yield* close);
        });
        yield* keepPrivateUntil({
          tabId: ran.tabId,
          threadId: session.threadId,
          accountId: account.accountId,
          accountName: account.name,
          site: account.details.sites[0] ?? account.name,
          reason: "You signed out here while Scient was signing in. Close this tab.",
          waitMs: SIGNED_OUT_WAIT_MS,
          settle: ended,
          close: ended,
          show: browser(
            "open",
            {
              tabId: ran.tabId,
              reuseExistingTab: true,
              open: true,
              ...(persistentKey && { profileId: tabProfile }),
            },
            ran.tabId,
          ).pipe(Effect.ignore),
        }).pipe(Effect.provideService(AccountsService, accounts));
      }
      return {
        ...seen,
        outcome: "failed" as const,
        message: `You signed out of ${account.name}, so Scient won't sign back in by itself.`,
        // Their sign-out decides, not the connection: nothing waits for it to come back.
        unreached: undefined,
      };
    }
    // A dropped connection says nothing about the sign-in. Recorded, it would hold every automatic
    // one until the person signed in.
    if ("unreached" in seen && seen.unreached && byItself(caller) && !typed?.submitted) {
      unrecorded = true;
      return { ...seen, outcome: "failed" as const };
    }
    return seen;
  }).pipe(
    Effect.ensuring(codes.codes.release),
    Effect.onExit((exit) =>
      exit._tag === "Success"
        ? accounts.recordUse(
            {
              target,
              action: "sign-in",
              ...where,
              ...(unrecorded || (exit.value.outcome === "code-rejected" && !submitted.totp)
                ? {}
                : {
                    signInOutcome:
                      huji && exit.value.outcome === "password-rejected"
                        ? "savedHujiUsed" in exit.value
                          ? "code-rejected"
                          : "failed"
                        : exit.value.outcome,
                  }),
              outcome: exit.value.outcome === "signed-in" ? "ok" : "error",
              ...(!huji && "passwordReturned" in exit.value && exit.value.passwordReturned === true
                ? { passwordReturned: true }
                : {}),
              ...(pinnedSession ? { pinnedSession } : {}),
              ...("savedPasswordUsed" in exit.value ? { savedPasswordUsed: true } : {}),
              ...("savedHujiUsed" in exit.value ? { savedHujiUsed: true } : {}),
              ...(userPress(caller) ? { byPerson: true } : {}),
              ...(exit.value.outcome === "signed-in" ? {} : endedOn(lastPage, username)),
              ...(tabProfile === undefined ? {} : { profileId: BrowserProfileId.make(tabProfile) }),
              // Settled against the row the sign-in started from, inside the outcome's own write.
              version: account.updatedAt,
              // On a row made for this sign-in, anything that saw it signed in is news.
              ...(caller.kind === "person"
                ? { since: caller.discardIfUnfinished === undefined ? now : 0 }
                : {}),
              // Bound to the saved password only as Scient typed it: a sign-in the person finished
              // with a password of their own says nothing of the saved one.
              ...(submitted.passwordVersion === undefined ||
              (exit.value.outcome === "signed-in" && !("savedPasswordUsed" in exit.value))
                ? {}
                : { passwordVersion: submitted.passwordVersion }),
            },
            "message" in exit.value ? exit.value.message : undefined,
            true,
          )
        : accounts
            .recordUse({ target, action: "sign-in", ...where, outcome: "error" }, undefined, true)
            .pipe(Effect.andThen(endAttempt(attemptId))),
    ),
    Effect.ensuring(Effect.sync(() => personal?.finish())),
    // A locked store or a full browser says nothing about the sign-in, so no outcome is recorded.
    Effect.catch((error) =>
      endAttempt(attemptId).pipe(
        Effect.as({
          outcome: "failed",
          message: isAccountsError(error)
            ? error.message
            : "The browser sign-in could not be completed.",
        } satisfies SignInAttempt),
      ),
    ),
  );
  // An agent's sign-in the person didn't finish, or couldn't because nobody was there, waits on
  // its row for them, once.
  if (caller.kind === "agent" && result.outcome === "needs-user")
    yield* needsYou(target, caller.scope, "sign-in");
  // The phone keeps what it was told; a quick sign-in adds that it worked.
  for (const noticeId of notices)
    yield* accounts.settleCodeNotice(
      noticeId,
      result.outcome === "signed-in" ? "signed-in" : "not-signed-in",
    );
  const factor = "pending" in result ? result.pending?.factor : undefined;
  // An agent's own code arrived with its call; when, nothing says.
  const codeSource =
    delivered?.source ??
    (request.code !== undefined && sawCodeBox && !limiting ? ("code" as const) : undefined);
  const twoFactor = renewalTwoFactor({
    delivered: codeSource,
    typedKey: typedKey || ("savedHujiUsed" in result && result.savedHujiUsed === true),
    factor,
    metCode,
    sawCodeBox,
    signedIn: result.outcome === "signed-in",
  });
  const outcome = renewalOutcome(
    result.outcome,
    factor,
    attemptCause("message" in result ? result.message : undefined, switchedOff),
  );
  yield* recordRenewal(account, {
    trigger: renewalTrigger(caller),
    outcome,
    ...(outcome === "failed"
      ? { stopReason: renewalStop(factor, "message" in result ? result.message : undefined) }
      : {}),
    ...(twoFactor === undefined ? {} : { twoFactor }),
    ...(delivered === undefined || codeStepAt === undefined
      ? {}
      : { codeWaitMs: Math.max(0, delivered.at - codeStepAt) }),
  });
  if (!("tabId" in result)) return result;
  const other =
    !huji &&
    // A pin or a chosen login names one row. Another copy, even of the same person, isn't it.
    !pinned &&
    !("find" in request.signIn && request.signIn.expected !== undefined) &&
    !fallback &&
    result.outcome === "password-rejected" &&
    !university &&
    !universityPassword(rows, account.accountId) &&
    permitted &&
    !handOver &&
    !resume
      ? yield* otherPassword(account, rows, caller, agentAccess)
      : undefined;
  if (other && (yield* accounts.takeFallback(key))) {
    yield* endAttempt(attemptId);
    return yield* attempt({ ...request, page: { tabId: result.tabId } }, other, true);
  }
  let passwordUpdate: AccountSignInEnd["passwordUpdate"];
  let kept = "pending" in result ? result.pending : undefined;
  if (kept) {
    // One kept attempt per site and identity, and a few in all: the oldest gives way.
    const oldest =
      pendingAttempts.size >= MOST_PENDING
        ? [...pendingAttempts].find(([, waiting]) => !withSite(waiting))?.[0]
        : undefined;
    if (oldest !== undefined && oldest !== key) yield* dropPending(oldest);
    pendingAttempts.delete(key);
    const entry = {
      attemptId,
      accountId: account.accountId,
      version: account.updatedAt,
      invocation,
      ...(persistentKey ? { persistentKey } : {}),
      tabId: result.tabId,
      ...(beforeSession && submitted.passwordVersion
        ? {
            sessionStart: {
              digests: beforeSession,
              passwordVersion: submitted.passwordVersion,
              updatedAt: account.updatedAt,
            },
          }
        : {}),
      submissions: kept.submissions,
      submittedAt: kept.submittedAt,
    };
    pendingAttempts.set(key, entry);
    yield* register(result.tabId, "pending");
    // Checked after the write: a close told meanwhile settled the entry, one before shows in the
    // tab's status. Either way it is not kept, and the record goes as the attempt ends.
    if (!(yield* stillOpen(key))) kept = undefined;
    // Never kept for good: past the person's hand-off its tab closes, and then it ends.
    else
      yield* Effect.sleep(KEPT_FOR_MS).pipe(Effect.andThen(expire(key, entry)), Effect.forkDetach);
  } else {
    if (pendingAttempts.get(key)?.attemptId === attemptId) pendingAttempts.delete(key);
    // Evidence first, then recorded, then kept: only a sign-in that worked keeps what was typed.
    // A combined one-time code is never a password correction, even when entered by hand.
    if (result.outcome === "signed-in" && !huji && !("sessionOnly" in result)) {
      const keptPassword = yield* keepCandidate(
        attemptId,
        account.updatedAt,
        university ? withSignInService(university.sites, new Set(result.learned)) : undefined,
      );
      const submitted = typedIn.get(attemptId)?.submitted;
      if (
        university &&
        caller.kind === "person" &&
        keptPassword !== "kept" &&
        (submitted || (visible && !("savedPasswordUsed" in result) && sawUniversityRejection))
      )
        passwordUpdate = keptPassword;
    }
  }
  const ended = "ended" in result ? result.ended : undefined;
  const finalUrl = yield* tabUrl(invocation, result.tabId, persistentKey);
  const finalHost = returnedTo ?? finalUrl;
  // A check at submit or an unanswered code can stop before the first handoff.
  // Give the person the original live form, never the closed verification tab.
  const finishInTab = result.outcome === "needs-user" && !ended && !signInReturned(finalHost);
  if (
    finishInTab &&
    university &&
    !visible &&
    caller.kind === "person" &&
    caller.onInteraction &&
    (kept || finalUrl !== undefined)
  ) {
    visible = true;
    yield* caller.onInteraction(result.tabId);
  }
  yield* Effect.annotateCurrentSpan({
    "signIn.outcome": ended ?? result.outcome,
    "signIn.route": routeKind(account),
    ...(finalHost ? { "signIn.finalHost": new URL(finalHost).host } : {}),
  });
  // A failure the site explained shows those words with it; one it didn't keeps its tab open. A
  // press an agent asked for keeps its tab too, its words shown to nobody.
  const failure = result.outcome !== "signed-in" && result.outcome !== "needs-user";
  const said = failure && personAction(caller) ? siteSaid(lastPage, username) : undefined;
  // Retry may replace a failed dialog after a reload. Retire only the same account's
  // previous tab, provided it still shows the site where this attempt ended.
  if (
    caller.kind === "person" &&
    (university
      ? failure && visible && said === undefined
      : invocation.threadId === ACCOUNT_CONNECTION_THREAD && result.outcome !== "signed-in") &&
    !kept &&
    finalUrl !== undefined
  )
    keptFailures.set(account.accountId, {
      invocation,
      tabId: result.tabId,
      origin: new URL(finalUrl).origin,
    });
  // The attempt stays registered until its tab closes, so the tab stays covered and closed to agents.
  const tidy =
    caller.kind !== "person"
      ? Effect.void
      : result.outcome === "signed-in"
        ? epilogue(account, result, invocation, caller.afterSignIn)
        : Effect.all([
            caller.discardIfUnfinished === undefined
              ? Effect.void
              : accounts.discard(account.accountId, caller.discardIfUnfinished).pipe(Effect.ignore),
            kept ||
            (returnedTo !== undefined && finalUrl === undefined) ||
            !university ||
            (visible && failure && said === undefined) ||
            (visible && finishInTab)
              ? Effect.void
              : closeTab(invocation, result.tabId),
          ]).pipe(Effect.asVoid);
  yield* tidy.pipe(Effect.ensuring(kept ? Effect.void : endAttempt(attemptId)));
  // Only a sign-in seen from its first page says the site asks for no code; a continued one doesn't.
  // A key the site refused was answering a box that wasn't its own: that row may send a code.
  const keyRefused = typedKey && result.outcome === "code-rejected";
  // A code box the key wasn't known to answer, left to the person or a texted code, is a code too.
  const outsideBox = boxes.outside(result.outcome === "signed-in");
  const metAnyCode = metCode || outsideBox;
  if (metAnyCode || keyRefused || (result.outcome === "signed-in" && !resume && !handOver))
    yield* accounts.noteSignInFactor(
      account.accountId,
      factorSeen({
        sentCode: metCode,
        unknownBox: outsideBox,
        typedKey,
        outcome: result.outcome,
      }),
    );
  const needId = `sign-in:${account.accountId}`;
  if (result.outcome === "signed-in")
    yield* accounts.clearNeedsYou(needId).pipe(withNeedEnded(needId, "answered"), Effect.ignore);
  // The attempt it announced ended without needing the person: Scient withdraws the entry.
  else if ((announced || noticed) && result.outcome !== "needs-user")
    yield* accounts.clearNeedsYou(needId).pipe(withNeedEnded(needId, "expired"), Effect.ignore);
  else if (result.outcome === "needs-user" && nobodyToAsk(caller)) {
    // A managed-device policy is the person's own browser's to pass; Sign in here can't.
    const managed = "message" in result && result.message === MANAGED_DEVICE_MESSAGE;
    yield* accounts
      .setNeedsYou({
        needId,
        name: account.name,
        detail: managed
          ? MANAGED_DEVICE_STEP
          : kept?.factor
            ? accountHandoffInstruction(kept.factor)
            : "Waiting for you to sign in",
        ...(managed ? {} : { action: "sign-in" as const }),
        accountId: account.accountId,
        threadId: session.threadId,
      })
      .pipe(Effect.ignore);
  }
  return {
    outcome: result.outcome,
    ...(passwordUpdate ? { passwordUpdate } : {}),
    tabId: result.tabId,
    accountId: account.accountId,
    ...("message" in result && result.message !== undefined ? { message: result.message } : {}),
    ...(result.outcome === "failed" && "unreached" in result && result.unreached
      ? { unreached: true as const }
      : {}),
    ...(kept ? { pending: true as const, ...(kept.factor ? { factor: kept.factor } : {}) } : {}),
    ...(ended ? { ended } : {}),
    ...(kept?.code ? { codeSince: kept.submittedAt ?? (yield* Clock.currentTimeMillis) } : {}),
    ...(said ? { siteSaid: said } : {}),
  } satisfies SignInAttempt;
});

/**
 * A copy of the same login (so under the same attempt lock) that this caller may type without
 * asking, whose password differs and wasn't refused: the login's one fallback.
 */
const otherPassword = Effect.fn("AccountsAgent.otherPassword")(function* (
  account: AccountSummary,
  rows: ReadonlyArray<AccountSummary>,
  caller: SignInCaller,
  agentAccess: boolean,
) {
  const accounts = yield* AccountsService;
  const copies: AccountSummary[] = [];
  for (const copy of loginCopies(rows, account.accountId))
    if (
      copy.signIn?.state !== "password-rejected" &&
      copy.secrets.password?.refusedAt === undefined &&
      (yield* mayTypeQuietly(caller, copy, agentAccess))
    )
      copies.push(copy);
  if (copies.length === 0) return undefined;
  const own = (yield* accounts.resolveSecrets(account.accountId, ["password"])).password;
  for (const copy of copies) {
    const value = yield* accounts
      .resolveSecrets(copy.accountId, ["password"])
      .pipe(Effect.orElseSucceed(() => ({ password: undefined })));
    if (value.password && (!own || Redacted.value(value.password) !== Redacted.value(own)))
      return copy.accountId;
  }
  return undefined;
});

/**
 * Only authenticated evidence counts as signed in. The engine's own needs a sign-out control or
 * an identity tag; a university's needs its link back, then a check that reaches the journal, and
 * a library link that it came back after the person typed on the way.
 */
const withEvidence = Effect.fn("AccountsAgent.withEvidence")(function* <
  A extends {
    readonly outcome: AccountSignInOutcome;
    readonly learned?: ReadonlyArray<string>;
    readonly savedPasswordUsed?: true;
  },
>(
  account: AccountSummary,
  ran: A,
  invocation: Invocation,
  openedIn: string | undefined,
  /** `signOutSequence` when the sign-in began: its look records nothing over a sign-out since. */
  began: number,
  persistentKey?: string,
) {
  const university = universityDetails(account.details);
  if (ran.outcome !== "signed-in" || !university) return ran;
  // A fresh look at this route in the profile the sign-in opened in; a library link's typing on
  // the way counts too.
  const checked = {
    ...account,
    details: {
      ...university,
      sites: withSignInService(university.sites, new Set(ran.learned)),
      ...(openedIn === undefined ? {} : { profileId: BrowserProfileId.make(openedIn) }),
    },
  };
  // Its own answer, not the row: a look that couldn't tell leaves an older sign-in there.
  const seen = yield* checkAccountNow(checked, invocation.environmentId, began, persistentKey).pipe(
    Effect.orElseSucceed(() => "unknown" as const),
  );
  const confirmed =
    seen === "signed-in" ||
    (!university.institution && ((ran.learned?.length ?? 0) > 0 || ran.savedPasswordUsed === true));
  return confirmed
    ? ran
    : ({ ...ran, outcome: "needs-user", message: "Couldn't confirm the sign-in." } as A);
});

/**
 * A page's words as kept: the person's own username, email addresses, and numbers of four or
 * more digits in any script or seven or more in spaced or dashed groups (codes, phone or card
 * numbers) blanked out, at most 200 characters.
 */
const redactedSaid = (text: string, username: string | undefined) => {
  const name = username?.trim();
  // A name of one or two characters would blank out ordinary words.
  const named =
    name && name.length >= 3
      ? text.replace(new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), "…")
      : text;
  return named
    .replace(/[^\s@<>()"',;:]+@[^\s@<>()"',;:]+\.[^\s@<>()"',;:]+/g, "…")
    .replace(/\p{Nd}[\p{Nd} -]{5,}\p{Nd}|\p{Nd}{4,}/gu, "••••")
    .trim()
    .slice(0, 200);
};

/** Where a failed sign-in ended, for Activity: the page's origin, its verdict and its words. */
const endedOn = (
  page: { origin: string; refused: boolean; notice?: string | undefined } | undefined,
  username: string | undefined,
) => {
  if (page === undefined || !URL.canParse(page.origin)) return {};
  const said = page.notice ? redactedSaid(page.notice, username) : "";
  return {
    detail: new URL(page.origin).origin,
    lastPage: { refused: page.refused, ...(said ? { said } : {}) },
  };
};

/** What a failed sign-in's last page said on screen, and where, when it said anything. */
const siteSaid = (
  page: { origin: string; notice?: string | undefined } | undefined,
  username: string | undefined,
) => {
  const text = page?.notice ? redactedSaid(page.notice, username) : "";
  return page && text && URL.canParse(page.origin)
    ? { host: new URL(page.origin).host, text }
    : undefined;
};

/** Which way a sign-in went, for traces: OpenAthens, the directory's, a library link, or the site. */
const routeKind = (account: AccountSummary) => {
  const university = universityDetails(account.details);
  if (!university) return "site";
  if (openAthensUniversity(university)) return "openathens";
  return university.institution ? "institution" : "library";
};

/** Where an attempt's tab ended up; nothing when the tab is gone. */
const tabUrl = Effect.fn("AccountsAgent.tabUrl")(function* (
  invocation: Invocation,
  tabId: PreviewTabId,
  persistentKey?: string,
) {
  const invoke = yield* browserOf(invocation, persistentKey);
  const status = yield* invoke<PreviewAutomationStatus>("status", {}, tabId).pipe(Effect.option);
  const url = Option.getOrUndefined(status)?.tabs?.find((tab) => tab.tabId === tabId)?.url;
  return typeof url === "string" && URL.canParse(url) ? url : undefined;
});

/** The tab is on the publisher that asked for the sign-in, which the person never needs. */
const signInReturned = (url: string | undefined) =>
  url !== undefined && signInReturn(url) !== undefined;

const closeTab = Effect.fn("AccountsAgent.closeTab")(function* (
  invocation: Invocation,
  tabId: PreviewTabId,
) {
  const invoke = yield* browserOf(invocation);
  yield* invoke("close", {}, tabId).pipe(Effect.ignore);
});

/** After a person's sign-in worked: the university's return tab and earlier tries close. */
const epilogue = Effect.fn("AccountsAgent.signInEpilogue")(function* (
  account: AccountSummary,
  result: { readonly tabId: PreviewTabId; readonly learned?: ReadonlyArray<string> },
  invocation: Invocation,
  afterSignIn: Effect.Effect<void> | undefined,
) {
  const accounts = yield* AccountsService;
  const invoke = yield* browserOf(invocation);
  const university = universityDetails(account.details);
  // Only a dedicated connection owns its website tab. An existing browsing tab stays open.
  if (university || invocation.threadId === ACCOUNT_CONNECTION_THREAD)
    yield* invoke("close", {}, result.tabId).pipe(Effect.ignore);
  if (university) {
    const current = (yield* accounts.snapshot).accounts.find(
      (row) => row.accountId === account.accountId,
    );
    const details = current && universityDetails(current.details);
    if (current && details) {
      const sites = withSignInService(details.sites, new Set(result.learned));
      if (sites.join("\n") !== details.sites.join("\n"))
        yield* accounts
          .save({
            accountId: current.accountId,
            name: current.name,
            details: { ...details, sites },
            secrets: {},
          })
          .pipe(Effect.ignore);
      yield* closeLeftovers(
        invoke,
        { accountId: current.accountId, details: { ...details, sites } },
        yield* accounts.attempts,
        result.tabId,
      );
    }
  }
  if (afterSignIn) yield* afterSignIn;
});
