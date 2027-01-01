// oxlint-disable effecttsgo/node-builtin-import -- Opaque hand-off ids use the operating system CSPRNG.
import { universityEntry } from "../universityNames.ts";
import {
  AccountsError,
  BACKUP_CODE_ID,
  SAVED_KEY_CODE_ID,
  type AccountHandoff,
  type AccountSummary,
} from "@t3tools/contracts/scient/accounts";
import { DEFAULT_BROWSER_PROFILE_ID } from "@t3tools/contracts/browserProfile";
import type { PreviewAutomationStatus } from "@t3tools/contracts/previewAutomation";
import type { PreviewTabId } from "@t3tools/contracts/preview";
import * as NodeCrypto from "node:crypto";
import * as DateTime from "effect/DateTime";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Latch from "effect/Latch";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { googleSignInPage } from "@t3tools/shared/scientGoogleSignIn";
import { pageIdentityContradicts, signedOutOnPurpose } from "@t3tools/shared/scientAccountSignIn";
import { anySiteMatches } from "@t3tools/shared/scientSiteMatch";
import { PreviewAutomationBroker } from "../../../mcp/PreviewAutomationBroker.ts";
import { AgentInvocationContext } from "../../operations/AgentInvocationContext.ts";
import { browserFailure, previewInvoker } from "../agent/broker.ts";
import type { KeyDispatch } from "../agent/browserOperations.ts";
import { authorizePreviewProfile, recordProfileUse } from "../agent/previewProfileAccess.ts";
import { confirmWebsiteReturn } from "./manualReturn.ts";
import { AccountsService, type AccountSessionScope } from "../AccountsService.ts";
import {
  decideSignIn,
  decideSignInContinuation,
  MAX_SIGN_IN_STEPS,
  pageOffersNoSignIn,
  SIGN_IN_LOOPED,
  SIGN_IN_TOO_LONG,
  signInLinkAt,
  signInLinkLoops,
  type SignInSubmission,
} from "./decision.ts";
import {
  SignInDetection,
  SignInStop,
  hujiDetectionScript,
  hujiSignInStopScript,
  selectHujiOtpScript,
  signInDetectionScript as passwordDetectionScript,
  signInStopScript,
  tickRememberScript,
} from "./detection.ts";
import { keepPrivateUntil, showsTab } from "./keepPrivate.ts";
import type { PrivateSignIn } from "../agent/PrivateSignIns.ts";
import type { PersistentOpen } from "../agent/persistentOpen.ts";
import { paperHandoffShown, paperSignInWaiting } from "../../papers/paperRouteDeadline.ts";
import { decodeTabHistory, holdTypedCodes } from "./privateHistory.ts";
import type { CodeStage } from "../agent/codeAttempt.ts";
import type { CodeCandidate } from "./messageCodes.ts";
import { hujiAccount } from "@t3tools/shared/scientLoginIdentity";
import { accountOtp, parseTotp, hujiAuthenticator } from "./totp.ts";
import {
  signInReturn,
  universityDetails,
  universitySignInLink,
} from "@t3tools/shared/scientPaperLinks";

const decodeDetection = Schema.decodeUnknownEffect(SignInDetection);
const decodeStop = Schema.decodeUnknownEffect(SignInStop);
const REJECTION_SETTLE_CHECKS = 5;
const EMPTY_PAGE_SETTLE_CHECKS = 3;

export interface SignInOptions {
  readonly observeCode?: (event: CodeStage) => void;
  /** Server-derived, never accepted from tool arguments or page script. */
  readonly persistentFor?: (profileId: string) => Effect.Effect<PersistentOpen, AccountsError>;
  readonly privatePage?: (
    tab: PreviewTabId,
    profileId: string,
    profileName: string,
  ) => PrivateSignIn;
  /** A pinned task: only a tab in the account's own profile. */
  readonly strictProfile?: boolean;
  /** Whether another saved login of this site and profile could be the one signed in. */
  readonly anotherLogin?: (url: string, profileId: string) => boolean;
  /** The user's own check: their profile's agent access doesn't apply. */
  readonly userRun?: boolean;
  /** A setup check always starts in a separate tab, never a conversation's current page. */
  readonly newTab?: true;
  readonly hujiCodeReadyAt?: number;
  readonly beforeHujiSubmit?: Effect.Effect<void, AccountsError>;
  /** An agent's sign-in: asked right before each fill and submit, so Off or an edit stops it. */
  readonly beforeType?: (origin: string) => Effect.Effect<void, AccountsError>;
  /** The person chose this tab on the account's site: sign in there, though no agent owns it. */
  readonly personTab?: boolean;
  /** An agent's hand-off ends by then, so its card never outlasts the agent's call. */
  readonly handoffMs?: number;
  /**
   * The saved password and 2FA key Scient didn't type, read only when the person presses Use
   * saved on the hand-off: the sign-in then types them and goes on.
   */
  readonly saved?: Effect.Effect<Readonly<Record<string, Redacted.Redacted<string>>>>;
  /** Waits for a code the user types into a private card, on any of their devices. */
  readonly askCode?: (site: string) => Effect.Effect<string, never, never>;
  /** Codes found in the sources the user turned on: one to insert by itself, or some to offer. */
  readonly codes?: {
    /** The person's switch, now: a code found or chosen while it's off doesn't go in. */
    readonly enabled: Effect.Effect<boolean>;
    /** Advances whenever the person changes the switch: a code goes in only under the one it was picked under. */
    readonly version?: Effect.Effect<number>;
    readonly look: (look: {
      readonly since: number;
      readonly requestedAt: number | undefined;
      /** The host of the page whose box takes the code. */
      readonly host?: string;
    }) => Effect.Effect<{
      readonly automatic: CodeCandidate | undefined;
      readonly offered: ReadonlyArray<CodeCandidate>;
      readonly codeIssue?: AccountHandoff["codeIssue"];
    }>;
    /** No sign-in takes it again. `sent`: Scient typed and submitted it; undefined: the person's. */
    readonly used: (candidate: CodeCandidate | undefined, sent: boolean) => Effect.Effect<void>;
    /** Whether the source a code came from is still on: one turned off stops its codes alone. */
    readonly sourceOn?: (candidate: CodeCandidate) => Effect.Effect<boolean>;
  };
  /**
   * The login's attempt budget, asked before an automatic second submission of a password or code
   * in one sign-in. The engine allows one such fallback at most, whatever it answers.
   */
  readonly fallback?: (kind: "password" | "code") => Effect.Effect<boolean>;
  /** Gives back a fallback granted to this sign-in that ended without typing anything. */
  readonly returnFallback?: Effect.Effect<void>;
  /**
   * Asked right before Scient types a value or submits by itself: why it stops now (the person
   * signed out, renewal was turned off, nobody is there for a code), or nothing.
   */
  readonly stillAllowed?: Effect.Effect<string | undefined>;
  /** The attempt this sign-in belongs to, the same across resumes: it names each code challenge. */
  readonly attemptId?: string;
  /** A code an agent read from its own mail, tried once when the page asks for one. */
  readonly agentCode?: string;
  /** The login's next backup code, taken only when the person taps "Use a backup code". */
  readonly backupCode?: Effect.Effect<Redacted.Redacted<string> | undefined, AccountsError>;
  /**
   * The saved authenticator key, read only when the person taps for its code at a box that may
   * take it: the page's one code box with no veto, or one naming an authenticator.
   */
  readonly offerKey?: Effect.Effect<Redacted.Redacted<string> | undefined>;
  /**
   * No person is here to answer: at a code, only look for one this long, then stop with the tab
   * kept. Unattended sessions look too. Other steps stop at once, as without it.
   */
  readonly stopAtCode?: boolean;
  readonly codeWaitMs?: number;
  /**
   * The user's own sign-in: a visible tab, and whatever Scient can't do is theirs to finish, for up
   * to `waitMs`. `learnOrigins` collects each page that asked them for something (universities).
   */
  readonly person?: {
    readonly waitMs: number;
    readonly lookGapMs: number;
    readonly learnOrigins: boolean;
    /** Keep the new tab private until the first actionable handoff. */
    readonly onInteraction?: (tabId: PreviewTabId) => Effect.Effect<void>;
  };
  /** Continues a pending attempt in its own tab, from what it already submitted. */
  readonly resume?: {
    readonly submissions: ReadonlyArray<SignInSubmission>;
    readonly submittedAt?: number | undefined;
  };
  /** Why an agent asked the user to sign in, for the card. */
  readonly reason?: string;
  /** Told the attempt's tab as soon as it has one. */
  readonly onTab?: (
    tabId: PreviewTabId,
    profileId: string | undefined,
  ) => Effect.Effect<void, AccountsError>;
  /** Told each page it looks at: its origin, whether it asked for anything, and for a password. */
  readonly onPage?: (page: {
    readonly origin: string;
    readonly fields: boolean;
    readonly password: boolean;
    readonly captcha: boolean;
    /** The form says it refused the password submitted from it. */
    readonly refused: boolean;
    /** What the page says beside its form (`SignInDetection.notice`): for this computer only. */
    readonly notice?: string | undefined;
    /** Which page load it is, told apart from the one before. */
    readonly document?: number | undefined;
  }) => void;
  /** Told each origin Scient typed a password into, with the password it typed. */
  readonly onTyped?: (origin: string, password: string) => void;
  /** Told when the saved authenticator key's code goes into a page. */
  readonly onSavedCode?: () => void;
  /**
   * The page asks for a code no saved key answers, or a push: the person's phone gets one
   * (`sent`). Or a code box the saved key may or may not answer, on a row whose key hasn't been
   * seen to sign in alone (`ambiguous`): the key goes in, but it may be a texted box. Told once,
   * before Scient looks for or types the code; false stops the sign-in there.
   */
  readonly onCodeStep?: (kind: "sent" | "ambiguous") => Effect.Effect<boolean>;
  /**
   * Told of every code box in the run, by its page load, challenge and field (`codeBoxId`), as it
   * is seen, before anything is decided: `fits` (the saved key may answer it) or `seen` (it may
   * not); then of what went in once typing worked: `key` (the saved key's code), `chosen` (the
   * same, because the person pressed "Use saved") or `other` (a code from outside).
   */
  readonly onCodeBox?: (box: string, by: CodeBoxMark) => void;
  /**
   * Scient types and submits nothing by itself, the username included, until the person presses
   * "Use saved" in this hand-off: an agent's add while "Renew sign-ins automatically" is off.
   */
  readonly handsOff?: boolean;
  readonly onPasswordReturn?: (refused: boolean) => Effect.Effect<void, AccountsError>;
  /** Whether the site refused the password the person last submitted in the tab. */
  readonly personRefused?: () => boolean;
  /** The person may have corrected the form before the next look. */
  readonly personSubmitted?: () => boolean;
  /**
   * Only the code step of a sign-in the person makes in their own tab: anything else ends the run
   * where the tab is, never navigating or typing elsewhere. `codeTaken` when a code Scient typed
   * there took the page past the step, still on the site and asking nothing; `sourcedCodeTaken`
   * too when that last code came from the sources.
   */
  readonly codeOnly?: true;
}

/** A second factor the person answers; an attempt stopped at one waits for them as it is. */
/** Looks after a submit for a code step, each a load wait and a settle of `POST_SUBMIT_LOOK_MS`. */
/** A key goes in only once two reads this far apart agree, within a few reads. */
const STEADY_GAP_MS = 500;
const STEADY_READS = 4;
export const PROMPT_MOVED =
  "The code box changed while Scient was signing in, so it typed nothing there. Finish signing in on the site's page.";
const HUJI_FORM_CHANGED = "The HUJI form changed. Finish signing in on the site.";
const KEY_SEND_MS = 50_000;
const POST_SUBMIT_LOOKS = 8;
const POST_SUBMIT_LOOK_MS = 500;
const SECOND_FACTORS = new Set(["code", "push", "captcha", "passkey"]);
const AGENT_WAIT = { waitMs: 180_000, lookGapMs: 2_000 };
const CODE_LOOK_GAP_MS = 2_000;
/** How long Scient looks for a code by itself before it sends the person a link to finish. */
const CODE_ALONE_MS = 20_000;
const SITE_LIMITED = "The site is limiting access from this network. Try again later.";

/**
 * What a sign-in saw of a code box, and what went into it: the saved key by itself (`key`), the
 * saved key because the person chose it there (`chosen`), or a code from outside (`other`).
 */
export type CodeBoxMark = "seen" | "fits" | "key" | "chosen" | "other";

/**
 * One code box: its origin, page load and element instance (`otpBox`); the selector only where no
 * instance was read. Changed words or a moved selector are the same box, a replacement a new one.
 */
/**
 * What Scient typed, to clear before the tab goes back to anyone: a code field by its instance in
 * its page load, so a moved field is still found and a replaced one is reported, not assumed clear.
 */
type Typed = {
  readonly origin: string;
  readonly selector: string;
  readonly expected: string;
  readonly instance?: string;
  readonly document?: number;
};

/** The code field as inspected, for its clear later: the same element in that page load. */
const identity = (page: SignInDetection) =>
  page.otpField === undefined || page.document === undefined
    ? {}
    : { instance: page.otpField, document: page.document };

/** The code field as inspected: a fill goes into that very element in that page load, or none. */
const inspected = (page: SignInDetection) =>
  page.otpField === undefined || page.document === undefined
    ? {}
    : {
        instance: page.otpField,
        document: page.document,
        ...(page.otpContainer === undefined ? {} : { container: page.otpContainer }),
      };

const codeBoxId = (page: SignInDetection, selector: string) =>
  [page.origin, page.document ?? "", page.otpBox ?? `selector ${selector}`].join("|");

/** A step that asks only for a code: a code box to wait at, or the saved key's code to type. */
const asksOnlyCode = (
  action:
    | { readonly type: "needs-user"; readonly kind?: AccountHandoff["kind"] | undefined }
    | { readonly type: "fill"; readonly fields: ReadonlyArray<{ readonly field: string }> }
    | { readonly type: "signed-in" },
) =>
  action.type === "needs-user"
    ? action.kind === "code"
    : action.type === "fill" &&
      action.fields.length > 0 &&
      action.fields.every(({ field }) => field === "otp");

export const signIn = Effect.fn("AccountsAgent.signIn")(function* (
  session: AccountSessionScope,
  account: AccountSummary,
  secrets: Readonly<Record<string, Redacted.Redacted<string>>>,
  tabId?: PreviewTabId,
  options: SignInOptions = {},
) {
  if (account.details.kind !== "website")
    return yield* new AccountsError({
      reason: "invalid-input",
      message: "Choose a website account to sign in.",
    });
  const details = account.details;
  const university = universityDetails(details);
  const period = details.hujiOtp;
  const signInDetectionScript = period ? hujiDetectionScript : passwordDetectionScript;
  let hujiSecrets = secrets;
  // Don't use an email on the ID form, or substitute a username for an unavailable saved ID.
  const hujiId = () =>
    hujiSecrets.hujiId
      ? Redacted.value(hujiSecrets.hujiId)
      : account.secrets.hujiId
        ? undefined
        : details.username;
  const canCombine = (page: SignInDetection) =>
    period !== undefined &&
    hujiAccount(details) &&
    /^\d+$/.test(hujiId() ?? "") &&
    page.hujiForm === true &&
    page.document !== undefined &&
    page.submitInstance !== undefined &&
    page.origin === "https://idp.cc.huji.ac.il" &&
    page.url?.startsWith("https://idp.cc.huji.ac.il/simplesaml/module.php/hujicc/") === true &&
    !!page.password &&
    !!page.username &&
    !!page.submit &&
    !page.otp &&
    !!hujiSecrets.hujiPin &&
    !!hujiSecrets.hujiKey;
  const scope = yield* AgentInvocationContext;
  if (!scope.capabilities.has("preview"))
    return yield* new AccountsError({
      reason: "denied",
      message: "Browser access is disabled for this session.",
    });
  const broker = yield* PreviewAutomationBroker;
  const accounts = yield* AccountsService;
  const guarded = {
    guardedSignIn: true,
    mapError: browserFailure("The browser sign-in could not be completed."),
  } as const;
  // Resolve the same concrete profile as preview_open before choosing the task store.
  const status = yield* previewInvoker(broker, scope, guarded)<PreviewAutomationStatus>(
    "status",
    {},
    tabId,
  );
  // The thread's last tab may belong to an earlier run with a different store key.
  const current =
    options.persistentFor && tabId === undefined
      ? undefined
      : status.tabs?.find((tab) => tab.tabId === (tabId ?? status.tabId));
  // Only the person's own tab, as it is: never another the thread has open.
  if (options.codeOnly && current === undefined)
    return yield* new AccountsError({ reason: "unavailable", message: "The tab is gone." });
  const onSite = current?.url ? anySiteMatches(details.sites, current.url) : false;
  const sameProfile = details.profileId === undefined || current?.profileId === details.profileId;
  if (options.strictProfile && tabId !== undefined && (!current || !sameProfile)) {
    return yield* new AccountsError({
      reason: "denied",
      message: "Choose a tab on this site in the account’s browser profile.",
    });
  }
  // Only the person's own press can choose a different internal profile on the same site.
  const reuse =
    !options.newTab &&
    (options.resume !== undefined ||
      (options.personTab === true && tabId !== undefined && onSite) ||
      (!options.person?.onInteraction &&
        current?.ownedByCaller === true &&
        (sameProfile || (!options.strictProfile && tabId !== undefined && onSite))));
  const firstSite = details.sites[0];
  const siteUrl =
    firstSite && (firstSite.startsWith("https://") ? firstSite : `https://${firstSite}`);
  // A tab already on the site stays put: a saved address may be a step of an old sign-in, and the
  // page may already be the one to use.
  const destination =
    options.resume || (reuse && onSite)
      ? undefined
      : university
        ? options.person?.onInteraction
          ? yield* universityEntry(university)
          : universitySignInLink(university)
        : (details.loginUrl ?? (onSite ? current?.url : siteUrl));
  const otherAddresses = (university ? [] : [...new Set([details.loginUrl, siteUrl])]).filter(
    (url): url is string => url !== undefined && url !== destination,
  );
  const openInput = {
    ...(destination ? { url: destination } : {}),
    ...(details.profileId === undefined ? {} : { profileId: details.profileId }),
    reuseExistingTab: reuse,
    ...(reuse && current ? { tabId: current.tabId } : {}),
    open:
      options.person !== undefined && !options.person.onInteraction && options.codeOnly !== true,
  };
  if (details.loginUrl && !anySiteMatches(details.sites, details.loginUrl))
    return yield* new AccountsError({
      reason: "denied",
      message: "The sign-in URL does not match the account's sites.",
    });
  // A reused tab keeps its profile. A new one opens in the row's: a university's lives in its own
  // profile, where its check then looks, whatever tab the person was on.
  const ownProfile = university
    ? (details.profileId ?? DEFAULT_BROWSER_PROFILE_ID)
    : (details.profileId ?? current?.profileId);
  const profileId = options.userRun
    ? reuse
      ? (current?.profileId ?? details.profileId)
      : ownProfile
    : (yield* authorizePreviewProfile(session, status, openInput)).profileId;
  const resolved = profileId ?? status.defaultProfileId ?? DEFAULT_BROWSER_PROFILE_ID;
  const persistent = options.persistentFor ? yield* options.persistentFor(resolved) : undefined;
  const invoke = previewInvoker(broker, scope, { ...guarded, persistent });
  // A key's send waits up to half a minute for the site to answer the request it made.
  const invokeSend = previewInvoker(broker, scope, {
    ...guarded,
    persistent,
    timeoutMs: KEY_SEND_MS,
  });
  const open = invoke<PreviewAutomationStatus>(
    "open",
    {
      ...openInput,
      ...(persistent?.scientPersistentKey
        ? { profileId: resolved }
        : profileId === undefined
          ? {}
          : { profileId }),
    },
    reuse ? current?.tabId : undefined,
  );
  const opened = options.userRun
    ? yield* open
    : yield* accounts.admitProfileTab(
        resolved,
        session.threadId,
        recordProfileUse(session, resolved, open),
      );
  if (!opened.tabId)
    return yield* new AccountsError({
      reason: "unavailable",
      message: "No browser tab is available for sign-in.",
    });
  const target = opened.tabId;
  const selected = opened.tabs?.find((tab) => tab.tabId === target)?.profileId;
  if (
    (persistent?.scientPersistentKey && selected !== resolved) ||
    (options.privatePage && !selected) ||
    (options.strictProfile && details.profileId && selected !== details.profileId)
  ) {
    return yield* new AccountsError({
      reason: "denied",
      message: "The sign-in tab or profile changed.",
    });
  }
  const privatePage =
    selected && options.privatePage
      ? options.privatePage(
          target,
          selected,
          opened.profiles?.find((p) => p.id === selected)?.name ?? selected,
        )
      : undefined;
  if (options.onTab) yield* options.onTab(target, selected);
  let password =
    period || secrets.password === undefined ? undefined : Redacted.value(secrets.password);
  let totp = period || secrets.totp === undefined ? undefined : Redacted.value(secrets.totp);
  const offersSaved =
    options.saved !== undefined &&
    password === undefined &&
    (period
      ? !secrets.hujiPin && !!account.secrets.hujiPin
      : account.secrets.password !== undefined);
  let codeStep: "none" | "sent" | "ambiguous" | "told" = "none";
  /** Tells `onCodeStep` once, after the decision that first saw the step. */
  const tellCodeStep = Effect.suspend(() => {
    if (codeStep === "none" || codeStep === "told" || options.onCodeStep === undefined)
      return Effect.succeed(true);
    const kind = codeStep;
    codeStep = "told";
    return options.onCodeStep(kind);
  });
  /** The person pressed "Use saved" in this sign-in: what they chose may go in. */
  let savedByPerson = false;
  let correcting = false;
  /**
   * The code box on screen when they pressed it, if any: the saved key may go there, and only
   * there. A choice made at the password never lets the key into a later code box.
   */
  let chosenBox: string | undefined;
  /** The card's Use saved revision and the code box it shows ("" for none). */
  let savedRevision: { readonly id: string; readonly box: string } | undefined;
  let revisions = 0;
  const shownBox = (page: SignInDetection) => (page.otp === null ? "" : codeBoxId(page, page.otp));
  const chosenHere = (page: SignInDetection, selector = page.otp) =>
    chosenBox !== undefined && selector !== null && codeBoxId(page, selector) === chosenBox;
  const untold = {
    outcome: "failed" as const,
    message: "Scient couldn't tell you a code was coming, so it stopped signing in.",
  };
  /** A saved key is evidence for a plain box, unless the login signs in only when the person asks. */
  const keyIsEvidence = !(
    account.details.kind === "website" && account.details.oneSession === true
  );
  /** A delivered code's cue on any page of this run; a resumed run can't see its earlier pages. */
  let cueSeen = options.resume !== undefined;
  /**
   * The key goes in on an authenticator's instructions, into a code challenge's one plain box while
   * the run saw no cue, or into the box the person pressed "Use saved" at; never past the veto
   * (`otpDelivery`, `otpSent`), even by the person's choice. Elsewhere the box is handed off.
   */
  const keyFitsFor = (page: SignInDetection) =>
    totp !== undefined &&
    page.otpNoForm !== true &&
    page.otpNoSubmit !== true &&
    page.otpUnusable !== true &&
    page.otpSent === undefined &&
    page.otpDelivery !== true &&
    (chosenHere(page) ||
      page.otpApp === true ||
      (keyIsEvidence &&
        !cueSeen &&
        page.otpOnly === true &&
        (page.otpContext === true || passwordSent())));
  /** The person may have the saved key's code typed here, by the one-challenge rule, past the veto. */
  const keyOffered = (page: SignInDetection) =>
    options.offerKey !== undefined &&
    totp === undefined &&
    page.otp !== null &&
    page.otpNoForm !== true &&
    page.otpNoSubmit !== true &&
    page.otpUnusable !== true &&
    page.otpSent === undefined &&
    page.otpDelivery !== true &&
    (page.otpApp === true || page.otpOnly === true);
  /** The run sent the password: told to the page's own checks of a plain box too. */
  const passwordSent = () => submissions.some(({ fields }) => fields.includes("password"));
  /** How the key's code goes in, checked again in the page: the person's, by its words, or plain. */
  const keyMode = (page: SignInDetection, selector: string) =>
    chosenHere(page, selector) ? "explicit" : page.otpApp === true ? "automatic" : "generic";
  /** The same code box, in the same container and page load, that the key may still answer. */
  const samePrompt = (before: SignInDetection, after: SignInDetection) =>
    after.otp !== null &&
    after.origin === before.origin &&
    after.document === before.document &&
    after.otpField === before.otpField &&
    after.otpContainer === before.otpContainer &&
    keyFitsFor(after) &&
    chosenHere(after) === chosenHere(before);
  /** Every code box read, before anything is decided on it. */
  let lastObserved: SignInDetection | undefined;
  const observe = (page: SignInDetection) => {
    lastObserved = page;
    if (page.codeCue === true) cueSeen = true;
    if (page.otp !== null) {
      options.observeCode?.({ stage: "detected" });
      options.onCodeBox?.(codeBoxId(page, page.otp), keyFitsFor(page) ? "fits" : "seen");
    }
    return page;
  };
  const decide = (page: SignInDetection) => {
    const sentCode = page.otp !== null && page.otpSent !== undefined;
    const keyFits = keyFitsFor(page);
    if (
      codeStep === "none" &&
      (page.challenge === "push" || (page.otp !== null && (totp === undefined || sentCode)))
    )
      codeStep = "sent";
    else if (codeStep === "none" && page.otp !== null && !keyFits) codeStep = "ambiguous";
    observe(page);
    if (university && signInReturn(page.url ?? page.origin)) return { type: "signed-in" } as const;
    const username = period ? hujiId() : details.username;
    const decision = decideSignIn(page, details.sites, {
      username: username !== undefined,
      password: period ? canCombine(page) : password !== undefined,
      otp: keyFits,
      ...(username === undefined ? {} : { accountName: username }),
      passwordSent: submissions.some(({ fields }) => fields.includes("password")),
    });
    if (
      privatePage &&
      decision.type === "fill" &&
      googleSignInPage(page.url ?? page.origin) !== null
    )
      return {
        type: "needs-user" as const,
        kind: "other" as const,
        message: "Google's sign-in needs you.",
      };
    // Hands off: nothing goes in or out, the username included, until the person acts here.
    const link = decision.type === "fill" ? signInLinkAt(page, decision) : undefined;
    // Hands off: nothing goes in or out, the username included, until the person acts here. A link
    // that only leads back to itself is on a page that asks them something, as a chooser does.
    if (
      decision.type === "fill" &&
      ((options.person && link !== undefined && signInLinkLoops(link, submissions)) ||
        (period && decision.fields.length > 0 && !canCombine(page)) ||
        (options.handsOff === true && !savedByPerson) ||
        (correcting && !asksOnlyCode(decision)))
    )
      return {
        type: "needs-user" as const,
        kind: "other" as const,
        message: "Finish signing in on the site's page.",
      };
    // The person finishes what Scient can't: a university's own sign-in, which Scient learns from
    // their first one, or a sign-in the user started themselves. A page that didn't load, as when
    // Google drops the connection, waits for them too, so the Chrome window can bring them back.
    // A site limiting sign-ins is the person's to finish by hand; Scient submits nothing more.
    return (university || options.person) &&
      decision.type === "needs-user" &&
      decision.kind === undefined &&
      (!page.broken || (university !== undefined && options.person !== undefined)) &&
      (!page.limited || options.person !== undefined)
      ? {
          ...decision,
          kind: "other" as const,
          message: page.limited
            ? "The site is limiting sign-ins. Finish signing in on its page."
            : university
              ? "Finish signing in on your university's page."
              : "Finish signing in on the site's page.",
        }
      : decision;
  };
  // Only the last submission's fields: earlier pages are gone, and after a hand-off the user
  // continues with what is on screen.
  let filled: Array<Typed> = [];
  const submissions: SignInSubmission[] = [...(options.resume?.submissions ?? [])];
  // A refused message still counts against automatic entry. Its answer is settled, though:
  // it cannot reject the next explicit choice or earn credit for a manual sign-in.
  let refusedThrough = 0;
  // A code sent in reply to a submit can arrive before the page shows it asks for one.
  let submittedAt: number | undefined = options.resume?.submittedAt;
  // Only a submit that sent something asks a site for a code; a link or "stay signed in" doesn't.
  let requestedAt: number | undefined = options.resume?.submittedAt;
  /** Codes Scient typed: cleared before the tab goes back to anyone, unless the sign-in worked. */
  const typedCodes: Array<Typed> = [];
  /**
   * In the person's tab: the history entries and documents the codes went in on, read before and
   * after each; an unknown document makes the entry unknown too, so every page is proven first.
   */
  const typedEntries: Array<number | null> = [];
  const typedDocuments: Array<string> = [];
  const notePlace = invoke<unknown>("accountHistory", {}, target).pipe(
    Effect.map((reply) => Option.getOrUndefined(decodeTabHistory(reply))),
    Effect.orElseSucceed(() => undefined),
    Effect.map((place) => {
      if (place === undefined || place.document === null) return void typedEntries.push(null);
      typedEntries.push(place.entry);
      typedDocuments.push(place.document);
    }),
  );
  /**
   * Types a code Scient will hold private, noted first: a page's handler can stall or fail the
   * typing after the value landed, and then only a proof of absence gives the tab back.
   */
  const typeHeld = <A, E, R>(code: Typed, typing: Effect.Effect<A, E, R>) =>
    options.codeOnly
      ? notePlace.pipe(
          Effect.andThen(Effect.sync(() => typedCodes.push(code))),
          Effect.andThen(typing),
          Effect.ensuring(notePlace),
        )
      : Effect.sync(() => typedCodes.push(code)).pipe(Effect.andThen(typing));
  const { mapError, ...unmapped } = guarded;
  const direct = previewInvoker(broker, scope, { ...unmapped, persistent });
  const inUse = (error: { readonly _tag: string; readonly reason?: unknown }) =>
    error._tag === "PreviewAutomationControlInterruptedError" &&
    (error.reason === "humanControl" || error.reason === "interrupted");
  /** False when a person was using the page: their input wins and nothing was typed or pressed. */
  const unlessInUse = (...step: Parameters<typeof direct>) =>
    direct(...step).pipe(
      Effect.as(true),
      Effect.catch((error) =>
        inUse(error) ? Effect.succeed(false) : Effect.fail(mapError(error)),
      ),
    );
  // Only the person can finish this way, on the return from a real prompt. A check
  // can prove a session, never what the person typed or which saved value worked.
  const manual =
    options.person && !options.codeOnly && !university && options.attemptId
      ? (yield* accounts.signInAttempts).typed.get(options.attemptId)
      : undefined;
  let sawPrompt = false;
  let signedInAtEnd = false;
  let codeTakenAtEnd = false;
  /** The code field of the last challenge seen: a new one makes earlier messages someone else's. */
  let lastChallenge: string | undefined;
  let agentCode = options.agentCode;
  const { privateSignIns, tabWaits, codePollDelay } = yield* accounts.signInAttempts;
  const attemptKey = options.attemptId ?? NodeCrypto.randomUUID();
  const switchVersion = options.codes?.version ?? Effect.succeed(0);
  /** Held: granted by the login's budget. Spent: something may have been typed with it. */
  let fallback: "unused" | "held" | "spent" = "unused";
  const submitted = (field: "password" | "otp") =>
    submissions.some(({ fields }) => fields.includes(field));
  /**
   * One submission of a password and one of a code per sign-in; a second of either, sent by Scient
   * rather than chosen by the person, is the sign-in's one fallback, if the login's budget allows.
   */
  const mayResubmit = Effect.fn("accounts.signIn.mayResubmit")(function* (
    fields: ReadonlyArray<string>,
  ) {
    const [again, another] = (["password", "otp"] as const).filter(
      (field) => fields.includes(field) && submitted(field),
    );
    if (again === undefined) return true;
    if (another !== undefined || fallback === "spent") return false;
    if (university && again === "password") return false;
    if (again === "otp" && submissions.some(({ unanswered }) => unanswered)) return false;
    if (fallback === "held") return true;
    const granted = options.fallback?.(again === "otp" ? "code" : "password");
    // Once the login's budget has paid, this sign-in knows it, even if it is ended right then.
    return yield* (granted ?? Effect.succeed(true)).pipe(
      Effect.tap((allowed) =>
        Effect.sync(() => {
          if (allowed) fallback = "held";
        }),
      ),
      Effect.uninterruptible,
    );
  });
  const learned = new Set<string>();
  const patience = options.person ?? {
    ...AGENT_WAIT,
    waitMs: Math.min(AGENT_WAIT.waitMs, Math.max(options.handoffMs ?? AGENT_WAIT.waitMs, 0)),
  };
  /** A code the site may still have: the tab is left as it is, its attempt kept for the person. */
  const leftWithSite = () => ({
    outcome: "needs-user" as const,
    message: "Finish signing in on the site's page.",
    tabId: target,
    pending: { submissions: [...submissions], submittedAt, code: false, factor: undefined },
  });
  /**
   * Kept as the site's pending attempt: stopped at a second factor, with what it submitted and
   * which factor, so the person is told the step.
   */
  const pendingAt = (kind: AccountHandoff["kind"] | undefined, via: SignInDetection["via"]) =>
    kind !== undefined && SECOND_FACTORS.has(kind)
      ? {
          pending: {
            submissions: [...submissions],
            submittedAt,
            code: kind === "code",
            factor: { kind, ...(via === undefined ? {} : { via }) },
          },
        }
      : {};
  // Cleared unless the sign-in succeeded or the user takes over, including on interruption.
  let clearFilled = true;
  let filledPassword: Typed | undefined;
  let cleanupFailed = false;
  let codeHeld = false;
  /** Empties each field that still holds what Scient typed; returns those it couldn't. */
  const clearTyped = Effect.fn("accounts.signIn.clearTyped")(function* (
    fields: ReadonlyArray<Typed>,
  ) {
    const left: Typed[] = [];
    for (const field of fields)
      if (
        !(yield* invoke("accountType", { ...field, text: "", clear: true }, target).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        ))
      )
        left.push(field);
    return left;
  });
  /** The browser says the tab is gone; a status it can't give counts as still there. */
  const tabGone = invoke<PreviewAutomationStatus>("status", {}, target).pipe(
    Effect.map((status) => !showsTab(status, target)),
    Effect.orElseSucceed(() => false),
  );
  const run = Effect.gen(function* () {
    const inspect = Effect.fn("accounts.signIn.inspect")(function* (step: number) {
      const detected = yield* invoke<unknown>(
        "evaluate",
        { expression: signInDetectionScript, world: "accounts" },
        target,
      );
      const page = observe(
        yield* decodeDetection(detected).pipe(
          Effect.mapError(
            () =>
              new AccountsError({
                reason: "unavailable",
                message: "The sign-in page could not be inspected.",
              }),
          ),
        ),
      );
      const timestamp = yield* Clock.currentTimeMillis;
      const fields = Boolean(page.username || page.password || page.otp);
      sawPrompt ||= fields || !!page.challenge;
      if (options.person?.learnOrigins && page.origin.startsWith("https://") && fields)
        learned.add(page.origin);
      options.onPage?.({
        origin: page.origin,
        fields,
        password: Boolean(page.password),
        captcha: page.challenge === "captcha",
        refused: page.refused === true,
        notice: page.notice,
        document: page.document,
      });
      const otpSecret = totp;
      const otpPeriod =
        !page.otp || otpSecret === undefined || /^\d{6,8}$/.test(otpSecret)
          ? undefined
          : yield* Effect.try({
              try: () => Math.floor(timestamp / (parseTotp(otpSecret).period * 1000)),
              catch: () =>
                new AccountsError({
                  reason: "invalid-input",
                  message: "The account's two-factor setup is invalid.",
                }),
            });
      const continuation = decideSignInContinuation(
        page,
        refusedThrough ? submissions.slice(refusedThrough) : submissions,
        step,
        otpPeriod,
        options.codeOnly,
      );
      return { page, timestamp, otpPeriod, continuation };
    });
    /** Reads the prompt until two reads half a second apart agree, a few times at most. */
    /**
     * Reads the admitted prompt (its origin and page load pinned) until two reads in a row, half a
     * second apart, find it still eligible; a few reads at most. Another page load, or another
     * origin, ends it: a replacement document never inherits the action.
     */
    const steadyPrompt = Effect.fn("accounts.signIn.steadyPrompt")(function* (
      admitted: SignInDetection,
    ) {
      let eligible = 0;
      for (let read = 0; read < STEADY_READS; read++) {
        yield* invoke("accountWaitForLoad", { settleMs: STEADY_GAP_MS }, target).pipe(
          Effect.ignore,
        );
        const next = yield* inspect(-1).pipe(Effect.option);
        if (Option.isNone(next)) {
          eligible = 0;
          continue;
        }
        if (
          next.value.page.origin !== admitted.origin ||
          next.value.page.document !== admitted.document
        )
          return undefined;
        eligible = samePrompt(admitted, next.value.page) ? eligible + 1 : 0;
        if (eligible >= 2) return next.value;
      }
      return undefined;
    });
    /** Looked at right before a submit: a limit or a check means nothing more is sent. */
    const lookBeforeSubmit = direct<unknown>(
      "evaluate",
      { expression: period ? hujiSignInStopScript : signInStopScript },
      target,
    ).pipe(
      Effect.flatMap(decodeStop),
      Effect.map((seen): boolean | "in use" => seen.limited === true || seen.captcha === true),
      // A person using the page is no check or limit: they have what was typed.
      Effect.catchIf(inUse, () => Effect.succeed("in use" as const)),
    );
    /** Why `stillAllowed` stopped the last submit. */
    let stopReason: string | undefined;
    // A page that can't be read right then gets one more look after it loads; still unreadable,
    // nothing is sent. A sign-out since the sign-in began stops it here too.
    const stopBeforeSubmit = Effect.gen(function* () {
      if (!options.person && options.stillAllowed) {
        stopReason = yield* options.stillAllowed;
        if (stopReason !== undefined) return true;
      }
      return yield* lookBeforeSubmit.pipe(
        Effect.catch(() =>
          invoke("accountWaitForLoad", { settleMs: 1000 }, target).pipe(
            Effect.andThen(lookBeforeSubmit),
          ),
        ),
        Effect.orElseSucceed(() => true as const),
      );
    });
    let settledHujiTab = false;
    for (let step = 0; step <= MAX_SIGN_IN_STEPS; step++) {
      let { page, timestamp, otpPeriod, continuation } = yield* inspect(step);
      if (
        period &&
        hujiAccount(details) &&
        !settledHujiTab &&
        !submissions.length &&
        !options.handsOff &&
        !options.codeOnly &&
        !page.signedIn &&
        !page.challenge &&
        !page.limited &&
        (page.hujiTab || page.hujiForm) &&
        page.origin === "https://idp.cc.huji.ac.il"
      ) {
        settledHujiTab = true;
        // HUJI also restores With OTP by itself. Let it finish focusing and
        // arranging the form before generating the code in either case.
        const admitted = page;
        if (page.hujiTab)
          yield* invoke("evaluate", { expression: selectHujiOtpScript, world: "accounts" }, target);
        yield* invoke("accountWaitForLoad", { settleMs: 1000 }, target);
        ({ page, timestamp, otpPeriod, continuation } = yield* inspect(step));
        // Nothing has been typed yet. A redraw in this document can supply
        // the button we bind to the fill and recheck at submission.
        if (page.origin !== admitted.origin || page.document !== admitted.document) {
          yield* Effect.annotateCurrentSpan("huji.submit", "changed-before-fill");
          return { outcome: "needs-user" as const, message: HUJI_FORM_CHANGED, tabId: target };
        }
      }
      // Script-submitted logins answer after "load"; a field still on screen is only a
      // rejection once the page has had a few seconds to respond.
      for (
        let wait = 0;
        wait < REJECTION_SETTLE_CHECKS &&
        (continuation.type === "password-returned" ||
          continuation.type === "password-rejected" ||
          continuation.type === "code-rejected") &&
        !page.signedIn &&
        !page.limited;
        wait++
      ) {
        if (university && options.person && continuation.type === "password-rejected") break;
        yield* invoke("accountWaitForLoad", { settleMs: 1000 }, target);
        ({ page, timestamp, otpPeriod, continuation } = yield* inspect(step));
      }
      // Sites like Google change step without a page load, so an empty page may not have drawn yet.
      for (
        let wait = 0;
        wait < EMPTY_PAGE_SETTLE_CHECKS && !page.broken && pageOffersNoSignIn(page, details.sites);
        wait++
      ) {
        yield* invoke("accountWaitForLoad", { settleMs: 1000 }, target);
        ({ page, timestamp, otpPeriod, continuation } = yield* inspect(step));
      }
      // A limit is decided first: a form still showing after a 429 says nothing about the password.
      if (page.limited && !page.signedIn && !options.person)
        return { outcome: "limited" as const, message: SITE_LIMITED, tabId: target };
      // A federated login can return the same form on a different host.
      if (
        university &&
        options.person &&
        passwordSent() &&
        page.password &&
        !page.signedIn &&
        !page.limited &&
        !page.challenge
      ) {
        if (!correcting) {
          correcting = true;
          password = undefined;
          clearFilled = false;
          if (
            filledPassword &&
            filledPassword.origin === page.origin &&
            filledPassword.selector === page.password
          )
            yield* clearTyped([filledPassword]);
          filledPassword = undefined;
          // Another host can return the form silently. Hold the submitted value
          // even then, without calling it a rejection.
          if (options.onPasswordReturn)
            yield* options.onPasswordReturn(
              page.refused === true || continuation.type === "password-rejected",
            );
        }
      } else if (
        options.codeOnly &&
        continuation.type === "code-rejected" &&
        step < MAX_SIGN_IN_STEPS &&
        !page.signedIn &&
        !page.limited &&
        submissions.at(-1)?.sourced &&
        submissions.at(-1)?.origin === page.origin
      ) {
        refusedThrough = submissions.length;
        // A message brought the code box back. Keep the tab private, clear only our
        // own value and let the person choose a replacement on a new card. Never learn from it.
        const last = typedCodes.at(-1);
        if (last) yield* clearTyped([last]);
        if (options.codes) yield* options.codes.used(undefined, false);
      } else if (continuation.type !== "continue" && !page.signedIn && !page.limited)
        return {
          outcome:
            continuation.type === "password-returned" ||
            (continuation.type === "code-rejected" && !continuation.saved)
              ? ("failed" as const)
              : continuation.type,
          ...(continuation.type === "password-returned" ? { passwordReturned: true as const } : {}),
          message: continuation.message,
          tabId: target,
        };
      // A university sends a signed-in reader on to the publisher, which is none of its sites.
      if (
        university &&
        submissions.some(({ fields }) => fields.includes("password")) &&
        !anySiteMatches(details.sites, page.origin) &&
        !page.broken &&
        !page.limited &&
        !page.challenge &&
        !page.username &&
        !page.password &&
        !page.otp
      ) {
        clearFilled = false;
        return { outcome: "signed-in" as const, tabId: target };
      }
      // After a submission, an empty page is that sign-in's next step, not a dead address.
      const nextAddress =
        !options.codeOnly && submissions.length === 0 && pageOffersNoSignIn(page, details.sites)
          ? otherAddresses.shift()
          : undefined;
      if (nextAddress !== undefined) {
        yield* invoke(
          "open",
          { url: nextAddress, reuseExistingTab: true, tabId: target, open: false },
          target,
        );
        yield* invoke("accountWaitForLoad", {}, target);
        continue;
      }
      let action = decide(page);
      if (!(yield* tellCodeStep)) return { ...untold, tabId: target };
      // Google refuses sign-ins it didn't see a person make; with nobody here, it's theirs.
      if (
        action.type === "fill" &&
        (session.unattended || options.stopAtCode === true) &&
        googleSignInPage(page.url ?? page.origin) !== null
      )
        return {
          outcome: "needs-user" as const,
          message: "Google's sign-in needs you.",
          tabId: target,
        };
      if (action.type === "signed-in" || action.type === "needs-user") clearFilled = false;
      if (action.type === "signed-in") return { outcome: "signed-in" as const, tabId: target };
      if (options.codeOnly && !asksOnlyCode(action)) {
        const codeTaken =
          submissions.some(({ fields }) => fields.includes("otp")) &&
          !page.username &&
          !page.password &&
          !page.otp &&
          !page.challenge &&
          !page.limited &&
          !page.broken &&
          !page.blank &&
          !page.refused &&
          anySiteMatches(details.sites, page.origin);
        if (codeTaken) clearFilled = false;
        const lastCode = submissions
          .slice(refusedThrough)
          .findLast(({ fields }) => fields.includes("otp"));
        return {
          outcome: "needs-user" as const,
          message: "Finish signing in on the site's page.",
          tabId: target,
          ...(codeTaken ? { codeTaken: true as const } : {}),
          ...(codeTaken && lastCode?.sourced ? { sourcedCodeTaken: true as const } : {}),
        };
      }
      if (action.type === "needs-user") {
        // A private setup trial has no visible tab in which to finish a handoff.
        if (options.beforeHujiSubmit) {
          // Report only the type of stop. Never trace a URL, selector or page text.
          const stop =
            page.broken || page.blank
              ? "loading"
              : !anySiteMatches(details.sites, page.origin)
                ? "redirect"
                : page.challenge || page.managedDevice || page.accountChoices?.length
                  ? "interaction"
                  : "form";
          yield* Effect.annotateCurrentSpan({
            "huji.page": stop,
            "huji.interaction":
              page.challenge ??
              (page.managedDevice
                ? "managed-device"
                : page.accountChoices?.length
                  ? "choose-account"
                  : "none"),
            "huji.form": page.hujiForm
              ? "recognized"
              : page.hujiTab
                ? "tab"
                : page.password || page.username || page.otp
                  ? "other"
                  : "none",
          });
          return {
            outcome: "needs-user",
            message: action.message,
            tabId: target,
            hujiStop: stop,
          } as const;
        }
        // During a limit only the person's own sign-in goes on, by hand: Scient submits nothing.
        if (page.limited && !options.person)
          return { outcome: "limited" as const, message: action.message, tabId: target };
        const nobodyHere = !privatePage && (session.unattended || options.stopAtCode === true);
        // With nobody to answer, a code is still looked for in the sources, and offered for Insert;
        // a phone approval is still watched for, so the sign-in goes on once the person taps it.
        const lookOnly = nobodyHere && action.kind === "code" && options.codes !== undefined;
        const watchPush = nobodyHere && action.kind === "push";
        if (
          action.kind === undefined ||
          (!privatePage && session.unattended && !lookOnly && !watchPush)
        )
          return {
            outcome: "needs-user" as const,
            message: action.message,
            tabId: target,
            // Once anything was pressed the site may have it, whatever the browser shows: a press
            // with nothing typed can choose an account, answer a prompt or ask for an approval.
            ...(page.unreached && submissions.length === 0 ? { unreached: true as const } : {}),
            ...pendingAt(action.kind, page.via),
          };
        if (!privatePage && options.stopAtCode && action.kind === "code" && !lookOnly)
          return {
            outcome: "needs-user" as const,
            message: "It needs a code.",
            tabId: target,
            ...pendingAt(action.kind, page.via),
          };
        if (!privatePage) yield* paperSignInWaiting;
        const waitFor = privatePage
          ? { ...patience, waitMs: yield* paperHandoffShown(patience.waitMs) }
          : lookOnly
            ? { waitMs: options.codeWaitMs ?? AGENT_WAIT.waitMs, lookGapMs: CODE_LOOK_GAP_MS }
            : patience;
        if (privatePage && (!privatePage.active() || waitFor.waitMs <= 0))
          return {
            outcome: "needs-user" as const,
            message: "The sign-in request has ended.",
            tabId: target,
          };
        const handoffId = NodeCrypto.randomUUID();
        const startedAt = timestamp;
        // The code belongs to the page that asked for it, not to wherever the tab is by now.
        let codeOrigin: string | undefined;
        let codeField: string | null = null;
        /** Someone signs in here from another device, or did: the card can be shared at any time. */
        const shared = () => privatePage !== undefined || privateSignIns.wasShared(handoffId);
        const codeChosen = yield* Latch.make();
        const codeNeeded = yield* Deferred.make<void>();
        const noteCodeNeeded = Effect.suspend(() => {
          if (action.type !== "needs-user" || action.kind !== "code") return Effect.void;
          codeOrigin ??= page.origin;
          if (codeField === null) {
            codeField = page.otp;
            const challenge = `${page.origin}|${page.otp ?? ""}`;
            if (
              requestedAt !== undefined &&
              lastChallenge !== undefined &&
              lastChallenge !== challenge
            )
              requestedAt = Math.max(requestedAt, startedAt);
            lastChallenge = challenge;
          }
          return Deferred.succeed(codeNeeded, undefined).pipe(Effect.asVoid);
        });
        /** Why the agent's use of the account was refused at the moment a code would go in. */
        let refusal: AccountsError | undefined;
        const useAllowed = (origin: string) =>
          options.beforeType
            ? options.beforeType(origin).pipe(
                Effect.as(true),
                Effect.catch((error) =>
                  Effect.sync(() => {
                    refusal = error;
                    return false;
                  }),
                ),
              )
            : Effect.succeed(true);
        /** This step's challenge: the attempt, the page and its code field, across resumes. */
        const challengeId = () => `${attemptKey}|${codeOrigin ?? ""}|${codeField ?? ""}`;
        /** Whose box holds a code left for the person to send. Each time is its own object. */
        let left: { readonly challenge: string } | undefined;
        /** A person used the page as a code was to go in: what they typed in its box stays. */
        let personCame = false;
        /** What was given before this and still waits would type over it; a later choice may. */
        const leaveForPerson = Effect.gen(function* () {
          left = { challenge: challengeId() };
          textedCode = undefined;
          claimedId = undefined;
          yield* accounts.chosenHandoffCode(handoffId);
          yield* accounts.releaseHandoffCode(handoffId);
        });
        /**
         * `found`: Scient's own (a source's or an agent's), one per challenge and only with the
         * hand-off's claim; otherwise the person's. `fromSources`: it obeys the switch.
         */
        const typeCode = Effect.fn("accounts.signIn.enterCode")(function* (
          code: string,
          found = false,
          /** A source's code: the switch as it was when the code was picked. */
          pickedUnder?: number,
          /** The code's own source, whose switch alone decides, ready or not. */
          candidate?: CodeCandidate,
        ) {
          const fromSources = pickedUnder !== undefined;
          /** On, and not changed since the code was picked. */
          const switchHolds = Effect.gen(function* () {
            if (!fromSources || !options.codes) return true;
            const on =
              candidate !== undefined && options.codes.sourceOn !== undefined
                ? options.codes.sourceOn(candidate)
                : options.codes.enabled;
            return (yield* on) && (yield* switchVersion) === pickedUnder;
          });
          const used = (sent: boolean) =>
            options.codes ? options.codes.used(candidate, sent) : Effect.void;
          const field = yield* inspect(step);
          // Only into the challenge it was found or chosen for; a limit or a check that appeared
          // meanwhile stops it before anything is sent.
          if (
            !field.page.otp ||
            field.page.origin !== codeOrigin ||
            field.page.otp !== codeField ||
            field.page.limited ||
            field.page.challenge
          ) {
            if (candidate) yield* used(false);
            ({ page, timestamp } = field);
            return "continue" as const;
          }
          // In the person's own tab, or the one they use from another device, a box they started
          // is theirs: Scient's own code is offered.
          if (found && (options.codeOnly || shared() || personCame) && field.page.otpTouched) {
            ({ page, timestamp } = field);
            return "spent" as const;
          }
          if (
            found &&
            ((options.codeOnly && submissions.some((entry) => entry.sourced)) ||
              submissions.some((entry) => entry.found && entry.challenge === challengeId()) ||
              !(yield* mayResubmit(["otp"])) ||
              (options.stillAllowed !== undefined && (yield* options.stillAllowed) !== undefined) ||
              // The person's click and Scient's own code claim the hand-off; the first wins.
              !(yield* accounts.claimHandoffCode(handoffId)))
          ) {
            ({ page, timestamp } = field);
            return "spent" as const;
          }
          // The switch, read right before the code goes in: changed since the pick means it doesn't.
          if (!(yield* switchHolds)) {
            ({ page, timestamp } = field);
            return "spent" as const;
          }
          // Whoever gave the code, the account it signs in to is still checked for the agent.
          if (!(yield* useAllowed(codeOrigin))) {
            ({ page, timestamp } = field);
            return "refused" as const;
          }
          const before = fallback;
          const entry: Typed = {
            origin: codeOrigin,
            selector: field.page.otp,
            expected: code,
            ...identity(field.page),
          };
          const typed = yield* typeHeld(
            entry,
            Effect.suspend(() => {
              if (found && submitted("otp")) fallback = "spent";
              return unlessInUse(
                "accountType",
                {
                  origin: codeOrigin,
                  selector: field.page.otp,
                  text: code,
                  clear: true,
                  secret: true,
                  ...inspected(field.page),
                },
                target,
              );
            }),
          );
          // Not now, and not for good: the sign-in keeps waiting and the code can still go in.
          if (!typed) {
            fallback = before;
            personCame = true;
            // Never in the page, so nothing there is Scient's to clear.
            typedCodes.splice(typedCodes.indexOf(entry), 1);
            if (found) yield* accounts.releaseHandoffCode(handoffId);
            ({ page, timestamp } = field);
            return "busy" as const;
          }
          options.observeCode?.({
            stage: "typed",
            via: candidate ? (found ? "automatic" : "selected") : "provided",
            source:
              candidate?.source === "mail" && candidate.sourceId
                ? "outlook"
                : (candidate?.source ?? "other"),
          });
          options.onCodeBox?.(codeBoxId(field.page, field.page.otp), "other");
          submissions.push({
            origin: field.page.origin,
            fields: ["otp"],
            otpPeriod: undefined,
            ...(found ? { found: true as const, challenge: challengeId() } : {}),
            ...(fromSources ? { sourced: true as const } : {}),
          });
          const stop = yield* stopBeforeSubmit;
          if (stop === true) {
            yield* used(false);
            ({ page, timestamp } = yield* inspect(step));
            return "continue" as const;
          }
          // And again right before the submit: switched off or refused meanwhile, the code is
          // cleared unsent.
          const holds = yield* switchHolds;
          if (!holds || !(yield* useAllowed(codeOrigin))) {
            yield* invoke(
              "accountType",
              {
                origin: codeOrigin,
                selector: field.page.otp,
                text: "",
                clear: true,
                expected: code,
                ...identity(field.page),
              },
              target,
            ).pipe(Effect.ignore);
            ({ page, timestamp } = yield* inspect(step));
            return holds ? ("refused" as const) : ("spent" as const);
          }
          const sent =
            stop === false &&
            (yield* field.page.submit
              ? unlessInUse("click", { selector: field.page.submit }, target)
              : unlessInUse("press", { key: "Enter" }, target));
          yield* used(sent);
          // The code is in the box and the person is at the page: they send it.
          if (!sent) {
            yield* leaveForPerson;
            ({ page, timestamp } = yield* inspect(step));
            return "spent" as const;
          }
          yield* invoke("accountWaitForLoad", { settleMs: 1000 }, target);
          ({ page, timestamp } = yield* inspect(step));
          return "continue" as const;
        });
        // The person's answer in the chat and Scient's own lookup race. One code goes in at a time,
        // and none once another's answer has ended this wait.
        const turns = yield* Semaphore.make(1);
        let over = false;
        /** Over a code left for the person, only what they give from then on may go in. */
        const enterCode = (
          code: string,
          found = false,
          pickedUnder?: number,
          candidate?: CodeCandidate,
          /** What was left when the person gave this code. */
          since = left,
        ) =>
          Effect.suspend(() =>
            over || (found ? left?.challenge === challengeId() : left !== since)
              ? Effect.succeed("spent" as const)
              : typeCode(code, found, pickedUnder, candidate),
          ).pipe(
            Effect.tap((entered) =>
              Effect.sync(() => {
                over ||= entered === "continue" || entered === "refused";
              }),
            ),
            turns.withPermits(1),
          );
        // A push or CAPTCHA can turn into a code partway, so the card waits until one is needed.
        const answered =
          options.askCode && !lookOnly && !privatePage
            ? Deferred.await(codeNeeded).pipe(
                Effect.andThen(
                  Effect.suspend(() => options.askCode!(new URL(codeOrigin ?? page.origin).host)),
                ),
                Effect.flatMap((code) => {
                  const since = left;
                  return enterCode(code, false, undefined, undefined, since).pipe(
                    Effect.repeat({
                      while: (entered) => entered === "busy",
                      schedule: Schedule.spaced(waitFor.lookGapMs),
                    }),
                  );
                }),
                Effect.filterOrElse(
                  (entered): entered is "continue" | "refused" =>
                    entered === "continue" || entered === "refused",
                  () => Effect.never,
                ),
              )
            : Effect.never;
        /** The codes offered for Insert, by the id the person's click sends. */
        let codeIssue: AccountHandoff["codeIssue"];
        let offered = new Map<string, CodeCandidate>();
        const codeIds = new Map<string, string>();
        /** The offer the person's click claimed, read once from the hand-off, and the switch then. */
        let claimedId: string | undefined;
        let claimedUnder: number | undefined;
        /** A code the person's phone read from a text: theirs, so no switch applies. */
        let textedCode: Redacted.Redacted<string> | undefined;
        const readClaim = Effect.gen(function* () {
          if (claimedId !== undefined) return;
          const before = yield* switchVersion;
          const choice = yield* accounts.chosenHandoffCode(handoffId);
          if (Redacted.isRedacted(choice)) textedCode = choice;
          else if (choice !== undefined) {
            claimedId = choice;
            claimedUnder = before;
          }
        });
        const findsCodes =
          privatePage !== undefined &&
          options.codes !== undefined &&
          (yield* options.codes.enabled);
        const wait = Effect.gen(function* () {
          let published = "";
          const share = (site: string) => {
            if (
              action.type === "needs-user" &&
              action.kind === "code" &&
              findsCodes &&
              offered.size === 0 &&
              (codeIssue === undefined || codeIssue === "empty") &&
              timestamp < startedAt + CODE_ALONE_MS
            )
              return;
            privatePage?.show(handoffId, site, startedAt + waitFor.waitMs);
          };
          const update = Effect.fn("accounts.signIn.updateHandoff")(function* () {
            if (action.type !== "needs-user" || action.kind === undefined) return;
            const site = new URL(page.origin).host;
            const number =
              action.kind === "push" && page.number && /^\d{1,3}$/.test(page.number)
                ? page.number
                : undefined;
            const codes = [...offered].map(([codeId, candidate]) => ({
              codeId,
              // A client that predates WhatsApp reads a chat message's code as a text's.
              source: candidate.source === "whatsapp" ? ("messages" as const) : candidate.source,
              ...(candidate.source === "whatsapp" ? { app: "whatsapp" as const } : {}),
              at: DateTime.formatIso(DateTime.makeUnsafe(candidate.at)),
              ...(candidate.sourceId === undefined ? {} : { sourceId: candidate.sourceId }),
              // Not this service's by name, or a chat: who sent it is how the person tells.
              ...((candidate.named !== undefined || candidate.source === "whatsapp") &&
              candidate.sender
                ? { from: (candidate.senderName ?? candidate.sender).slice(0, 120) }
                : {}),
              ...(candidate.ambiguous ? { ambiguous: true as const } : {}),
            }));
            // What the site said to the last password tried here, so the card says it, not the step.
            const refused =
              continuation.type === "password-rejected" ||
              page.refused === true ||
              options.personRefused?.() === true;
            const notLoaded = "notLoaded" in action && action.notLoaded;
            // A new box on screen is a new card revision: a click on the old one counts for nothing.
            const offering = !correcting && offersSaved && password === undefined;
            if (offering && savedRevision?.box !== shownBox(page))
              savedRevision = { id: `r${++revisions}`, box: shownBox(page) };
            const via =
              (action.kind === "passkey" && page.via === "security-key") ||
              (action.kind === "code" && page.via === "text")
                ? page.via
                : undefined;
            const savedKey = action.kind === "code" && keyOffered(page);
            const signature = `${action.kind}|${"choose" in action ? action.choose : ""}|${notLoaded}|${site}|${number ?? ""}|${via ?? ""}|${[...offered.keys()].join(",")}|${codeIssue ?? ""}|${refused}|${offering ? savedRevision?.id : ""}|${savedKey}`;
            if (signature === published) return share(site);
            yield* accounts.setHandoff(
              {
                handoffId,
                threadId: session.threadId,
                accountId: account.accountId,
                accountName: account.name,
                site,
                tabId: target,
                kind: action.kind,
                ...(number === undefined ? {} : { number }),
                ...(via === undefined ? {} : { via }),
                ...(options.reason === undefined ? {} : { reason: options.reason }),
                ...(codes.length ? { codes } : {}),
                ...(action.kind === "code" && codeIssue ? { codeIssue } : {}),
                ...(action.kind === "code" &&
                options.backupCode &&
                (account.secrets["recovery"]?.left ?? 0) > 0
                  ? { backupCodes: true as const }
                  : {}),
                ...(savedKey ? { savedKey: true as const } : {}),
                ...(offering && savedRevision
                  ? { useSaved: details.username ?? "", useSavedRevision: savedRevision.id }
                  : {}),
                ...(refused ? { refused: "password" as const } : {}),
                ...("choose" in action ? { choose: action.choose } : {}),
                ...(notLoaded ? { notLoaded: true as const } : {}),
                startedAt: DateTime.formatIso(DateTime.makeUnsafe(startedAt)),
                expiresAt: DateTime.formatIso(DateTime.makeUnsafe(startedAt + waitFor.waitMs)),
              },
              invoke(
                "open",
                {
                  tabId: target,
                  reuseExistingTab: true,
                  open: true,
                  ...(persistent?.scientPersistentKey && { profileId: resolved }),
                },
                target,
              ).pipe(Effect.asVoid),
              new Map([...offered].map(([codeId, { code }]) => [codeId, Redacted.make(code)])),
            );
            if (action.kind === "code" && codes.length) options.observeCode?.({ stage: "offered" });
            share(site);
            published = signature;
          });
          // The card shows this tab live in the conversation; "Open browser" reveals it elsewhere.
          yield* update();
          if (options.person?.onInteraction) yield* options.person.onInteraction(target);
          yield* noteCodeNeeded;
          for (let poll = 0; poll < waitFor.waitMs / waitFor.lookGapMs; poll++) {
            if (
              privatePage &&
              (!(yield* privatePage.current) ||
                (options.stillAllowed && (yield* options.stillAllowed)))
            )
              return "cancelled" as const;
            if (yield* accounts.handoffCancelled(handoffId)) return "cancelled" as const;
            // Only while the card offers it, read once, and only for the card revision on screen
            // whose box is still the one shown: a click on a replaced card or box counts for nothing.
            const pressed =
              !correcting && offersSaved && password === undefined && options.saved
                ? yield* accounts.savedRequested(handoffId)
                : undefined;
            const bound =
              pressed !== undefined &&
              pressed === savedRevision?.id &&
              savedRevision.box === shownBox(page)
                ? savedRevision
                : undefined;
            if (bound && options.saved) {
              const saved = yield* options.saved;
              savedByPerson = true;
              if (bound.box !== "") chosenBox = bound.box;
              if (period) {
                hujiSecrets = saved;
                if (saved.hujiPin && saved.hujiKey) return "continue" as const;
              }
              password = saved.password === undefined ? undefined : Redacted.value(saved.password);
              totp = saved.totp === undefined ? undefined : Redacted.value(saved.totp);
              if (password !== undefined) return "continue" as const;
            }
            // The user's actions navigate the page; a look that fails mid-navigation is retried.
            // Browser commands run in order. A delay in the browser would block the inspection
            // even after a click interrupted our wait, so idle outside its queue while offering.
            const pause =
              action.type === "needs-user" && action.kind === "code"
                ? invoke("accountWaitForLoad", { settleMs: 0 }, target).pipe(
                    Effect.andThen(codePollDelay(waitFor.lookGapMs)),
                    Effect.raceFirst(codeChosen.await),
                  )
                : invoke("accountWaitForLoad", { settleMs: waitFor.lookGapMs }, target);
            const looked = yield* pause.pipe(
              Effect.andThen(codeChosen.close),
              Effect.andThen(inspect(step)),
              Effect.option,
            );
            if (yield* accounts.handoffCancelled(handoffId)) return "cancelled" as const;
            if (privatePage && !(yield* privatePage.current)) return "cancelled" as const;
            if (looked._tag === "None") {
              if (manual) delete manual.returnPage;
              // A tab that is gone is the person's no, said or not; any other failure is waited out.
              yield* Effect.sleep(waitFor.lookGapMs);
              if (yield* tabGone) return "cancelled" as const;
              continue;
            }
            ({ page, timestamp, otpPeriod, continuation } = looked.value);
            action = decide(page);
            if (manual && sawPrompt && confirmWebsiteReturn(manual, page, account.updatedAt)) {
              // An edit or sign-out between the check and this poll voids the evidence.
              const latest = (yield* accounts.snapshot).accounts.find(
                (item) => item.accountId === account.accountId,
              );
              if (latest?.updatedAt === account.updatedAt && !signedOutOnPurpose(latest.signIn))
                return "confirmed" as const;
              delete manual.returnPage;
            }
            if (!(yield* tellCodeStep)) return "untold" as const;
            if (
              action.type !== "needs-user" ||
              action.kind === undefined ||
              (options.codeOnly && action.kind !== "code")
            )
              return "continue" as const;
            // A push can have become a code: its box is known before anything goes in.
            yield* noteCodeNeeded;
            // The person's click comes first, and counts until the wait's own deadline.
            yield* readClaim;
            const chosen = claimedId === undefined ? undefined : offered.get(claimedId);
            // Its own source turned off since it was offered: the click counts for nothing.
            const chosenOff =
              chosen !== undefined &&
              options.codes?.sourceOn !== undefined &&
              !(yield* options.codes.sourceOn(chosen));
            if (chosenOff && claimedId !== undefined) offered.delete(claimedId);
            if (
              action.kind === "code" &&
              chosen &&
              !chosenOff &&
              options.codes &&
              claimedUnder !== undefined
            ) {
              const entered = yield* enterCode(chosen.code, false, claimedUnder, chosen);
              if (entered === "refused" || entered === "continue") return entered;
              // Typed, or not wanted here: trying it again would fight the person.
              if (entered !== "busy") claimedId = undefined;
            }
            // The person's tap on "Use a backup code": the next one goes in, taken off the list.
            if (action.kind === "code" && claimedId === BACKUP_CODE_ID && options.backupCode) {
              claimedId = undefined;
              const code = yield* options.backupCode;
              if (code !== undefined) {
                const entered = yield* enterCode(Redacted.value(code));
                // Off the list already, so it waits for the person like a texted code.
                if (entered === "busy") textedCode = code;
                else if (entered === "continue" || entered === "refused") return entered;
              }
            }
            // The person's tap on the saved key: it goes into the box on screen, and only there.
            if (action.kind === "code" && claimedId === SAVED_KEY_CODE_ID && options.offerKey) {
              claimedId = undefined;
              const key = keyOffered(page) ? yield* options.offerKey : undefined;
              if (key !== undefined) {
                totp = Redacted.value(key);
                chosenBox = shownBox(page);
                return "continue" as const;
              }
            }
            // Used once, like a backup code: a field that changed since the text drops it unsent.
            if (action.kind === "code" && textedCode !== undefined) {
              const code = Redacted.value(textedCode);
              textedCode = undefined;
              const entered = yield* enterCode(code);
              if (entered === "busy") textedCode = Redacted.make(code);
              else if (entered === "continue" || entered === "refused") return entered;
            }
            if (timestamp - startedAt >= waitFor.waitMs) break;
            if (action.kind === "code" && agentCode !== undefined) {
              const code = agentCode;
              agentCode = undefined;
              const entered = yield* enterCode(code, true);
              if (entered === "busy") agentCode = code;
              else if (entered === "continue" || entered === "refused") return entered;
            }
            // Offers are always kept current; only Scient's own entry waits on the rules above.
            if (action.kind === "code" && options.codes) {
              const sources = options.codes;
              const lookedUnder = yield* switchVersion;
              const look = yield* sources.look({
                since: Math.min(startedAt, submittedAt ?? startedAt),
                requestedAt,
                host: new URL(codeOrigin ?? page.origin).host,
              });
              options.observeCode?.({
                stage: "lookup",
                match: look.automatic
                  ? "automatic"
                  : look.offered.length > 1
                    ? "multiple"
                    : look.offered.length === 1
                      ? "single"
                      : "none",
              });
              codeIssue = look.codeIssue;
              const previous = offered;
              offered = new Map(
                look.offered.map((candidate) => {
                  // An id stands for its digits: an edited message's new code is another offer.
                  const own = `${candidate.key}\n${candidate.code}`;
                  const codeId = codeIds.get(own) ?? NodeCrypto.randomUUID();
                  codeIds.set(own, codeId);
                  return [codeId, candidate];
                }),
              );
              // A claimed offer stays bound to its code: a click that won is never dropped.
              yield* readClaim;
              const claimed = claimedId === undefined ? undefined : previous.get(claimedId);
              if (claimedId !== undefined && claimed && !offered.has(claimedId))
                offered.set(claimedId, claimed);
              if (look.automatic) {
                const entered = yield* enterCode(
                  look.automatic.code,
                  true,
                  lookedUnder,
                  look.automatic,
                );
                if (entered === "refused" || entered === "continue") return entered;
              }
            }
            yield* update();
          }
          return "timeout" as const;
        });
        // The browser says the tab closed: no look still on its way to that page is waited for.
        const tabWait = {
          tabId: target,
          handoffId,
          codeChosen,
          closed: yield* Deferred.make<void>(),
        };
        tabWaits.add(tabWait);
        const closed = Deferred.await(tabWait.closed).pipe(Effect.as("cancelled" as const));
        // One race: a close that comes while the losers clean up doesn't undo what already won.
        const result = yield* Effect.raceAllFirst([wait, answered, closed]).pipe(
          Effect.ensuring(Effect.sync(() => tabWaits.delete(tabWait))),
          Effect.ensuring(Effect.sync(() => privatePage?.hide(handoffId))),
          Effect.ensuring(accounts.removeHandoff(handoffId)),
        );
        if (manual) delete manual.returnPage;
        // Nobody was here to finish: the tab waits at its step for the person, as before the wait,
        // at the step the page shows now: a push may have turned into a code while it waited.
        if (result === "timeout" && (lookOnly || watchPush)) {
          const now = action.type === "needs-user" ? action : undefined;
          return {
            outcome: "needs-user" as const,
            message: now?.kind === "code" ? "It needs a code." : (now?.message ?? "It needs you."),
            tabId: target,
            ...pendingAt(now?.kind, page.via),
          };
        }
        if (result === "confirmed") {
          clearFilled = false;
          return { outcome: "signed-in" as const, tabId: target, sessionOnly: true as const };
        }
        if (result === "untold") return { ...untold, tabId: target };
        if (result === "refused")
          return { outcome: "failed" as const, message: refusal!.message, tabId: target };
        if (result !== "continue")
          return {
            outcome: "needs-user" as const,
            message:
              result === "cancelled"
                ? "The user cancelled the sign-in."
                : `The user did not finish signing in within ${Math.round(waitFor.waitMs / 60_000)} minutes.`,
            ended: result === "cancelled" ? ("cancelled" as const) : ("timed-out" as const),
            tabId: target,
          };
        // A code belongs to the page that asked for it; another site asking gets the user.
        if (page.otp && codeOrigin !== undefined && page.origin !== codeOrigin)
          return { outcome: "needs-user" as const, message: action.message, tabId: target };
        if (decide(page).type === "signed-in") {
          clearFilled = false;
          return { outcome: "signed-in" as const, tabId: target };
        }
        // An explicit key choice hasn't submitted anything. Its own steady reads still apply.
        if (options.codeOnly && totp !== undefined && chosenHere(page)) continue;
        // Back to the top: it waits for a slow answer, and catches a limit or a refusal.
        yield* invoke("accountWaitForLoad", { settleMs: 1000 }, target);
        continue;
      }
      if (
        period &&
        options.hujiCodeReadyAt &&
        action.fields.some(({ field }) => field === "password")
      ) {
        const remaining = options.hujiCodeReadyAt - (yield* Clock.currentTimeMillis);
        if (remaining > 0) {
          yield* Effect.sleep(remaining);
          // Reinspect the page before authorizing and filling the new code.
          continue;
        }
      }
      const link = signInLinkAt(page, action);
      if (link !== undefined && signInLinkLoops(link, submissions))
        return { outcome: "failed" as const, message: SIGN_IN_LOOPED, tabId: target };
      const typesSecret = action.fields.some(({ field }) => field !== "username");
      /** Why Scient may no longer send by itself, asked at the last moment before each send. */
      const stopNow =
        !options.person && options.stillAllowed ? options.stillAllowed : Effect.undefined;
      const stopped = typesSecret ? yield* stopNow : undefined;
      if (stopped !== undefined)
        return { outcome: "needs-user" as const, message: stopped, tabId: target };
      if (!(yield* mayResubmit(action.fields.map(({ field }) => field))))
        return submissions.some(({ unanswered }) => unanswered)
          ? leftWithSite()
          : {
              outcome: "needs-user" as const,
              message: "Scient already sent the saved password once in this sign-in.",
              tabId: target,
            };
      // The key goes into the admitted prompt only once it reads the same twice, at least half
      // a second apart, and the action is decided again from that read.
      const decided = action.fields;
      let keyField = decided.find(({ field }) => field === "otp");
      if (keyField) {
        const steady = yield* steadyPrompt(page);
        const again = steady === undefined ? undefined : decide(steady.page);
        keyField =
          again?.type === "fill" ? again.fields.find(({ field }) => field === "otp") : undefined;
        if (steady === undefined || again?.type !== "fill" || keyField === undefined)
          return {
            outcome: "needs-user" as const,
            message: PROMPT_MOVED,
            tabId: target,
          };
        // A field the action gained on the second look answers to the same budget: a resumed
        // attempt types a second password only through its gate.
        if (!(yield* mayResubmit(again.fields.map(({ field }) => field))))
          return submissions.some(({ unanswered }) => unanswered)
            ? leftWithSite()
            : {
                outcome: "needs-user" as const,
                message: "Scient already sent the saved password once in this sign-in.",
                tabId: target,
              };
        ({ page, timestamp } = steady);
        action = again;
      }
      // Authorized for the origin the values go into, after every wait above.
      const refused = options.beforeType
        ? yield* options.beforeType(page.origin).pipe(Effect.flip, Effect.option)
        : Option.none();
      if (Option.isSome(refused))
        return { outcome: "failed" as const, message: refused.value.message, tabId: target };
      clearFilled = true;
      filled = [];
      // A password sent by an earlier step, never one going with this step's own fields.
      const sentBefore = passwordSent();
      for (const field of action.fields) {
        // After the authorization wait above, and before each value goes in.
        const halted = field.field === "username" ? undefined : yield* stopNow;
        if (halted !== undefined)
          return { outcome: "needs-user" as const, message: halted, tabId: target };
        const fillTime = period ? yield* Clock.currentTimeMillis : timestamp;
        if (period && !canCombine(page))
          return {
            outcome: "needs-user" as const,
            message: "Finish signing in on the HUJI page.",
            tabId: target,
          };
        const text = yield* Effect.try({
          try: () =>
            field.field === "username"
              ? period
                ? hujiId()!
                : details.username!
              : field.field === "password"
                ? period
                  ? Redacted.value(hujiSecrets.hujiPin!) +
                    hujiAuthenticator(Redacted.value(hujiSecrets.hujiKey!), period).generate({
                      timestamp: fillTime,
                    })
                  : password!
                : accountOtp(totp!, timestamp),
          catch: () =>
            new AccountsError({
              reason: "invalid-input",
              message: "The account's two-factor setup is invalid.",
            }),
        });
        filled.push({
          origin: page.origin,
          selector: field.selector,
          expected: text,
          ...(field.field === "otp"
            ? identity(page)
            : period && page.document !== undefined
              ? { document: page.document }
              : {}),
        });
        if (field.field === "password") filledPassword = filled.at(-1);
        const typing = invoke(
          "accountType",
          {
            origin: page.origin,
            selector: field.selector,
            text,
            clear: true,
            ...(field.field === "username" && !period ? {} : { secret: true }),
            ...(period ? { document: page.document } : {}),
            ...(field.field === "otp"
              ? {
                  ...inspected(page),
                  mode: keyMode(page, field.selector),
                  ...(sentBefore ? { passwordSent: true } : {}),
                }
              : {}),
          },
          target,
        );
        if (field.field !== "username" && submitted(field.field)) fallback = "spent";
        // In the person's own tab the key's code is held private like any other.
        yield* options.codeOnly === true && field.field === "otp"
          ? typeHeld(filled.at(-1)!, typing)
          : typing;
        // Only once it is in.
        if (field.field === "otp") {
          options.observeCode?.({ stage: "typed", via: "authenticator", source: "other" });
          options.onSavedCode?.();
          options.onCodeBox?.(
            codeBoxId(page, field.selector),
            chosenHere(page, field.selector) ? "chosen" : "key",
          );
        }
      }
      // Keeps the session and skips codes next time; never worth failing a sign-in over.
      if (page.remember)
        yield* invoke("evaluate", { expression: tickRememberScript(page.remember) }, target).pipe(
          Effect.ignore,
        );
      // A limit or a check that appeared while typing stops it; what was typed is cleared.
      if (yield* stopBeforeSubmit)
        return {
          outcome: "needs-user" as const,
          message: stopReason ?? "The site asks for a check or is limiting sign-ins.",
          tabId: target,
        };
      submissions.push({
        origin: page.origin,
        fields: action.fields.map(({ field }) => field),
        otpPeriod,
        ...(action.fields.some(({ field }) => field === "otp") ? { saved: true as const } : {}),
        ...(link === undefined ? {} : { link }),
      });
      if (filledPassword && action.fields.some(({ field }) => field === "password"))
        options.onTyped?.(page.origin, filledPassword.expected);
      submittedAt = yield* Clock.currentTimeMillis;
      if (action.fields.length > 0) requestedAt = submittedAt;
      const late = options.beforeType
        ? yield* options.beforeType(page.origin).pipe(Effect.flip, Effect.option)
        : Option.none();
      if (Option.isSome(late))
        return { outcome: "failed" as const, message: late.value.message, tabId: target };
      // The very last moment before the send, after every wait above.
      const lastMoment = yield* stopNow;
      if (lastMoment !== undefined)
        return { outcome: "needs-user" as const, message: lastMoment, tabId: target };
      // At the send itself, the code box, its container, what it asks for and the button are
      // still the ones the key was typed for, or the key is cleared and the page is the person's.
      if (keyField) {
        const now = yield* inspect(step);
        // The same field and button by instance, and no limit or check newly showing.
        const stopShows = now.page.limited === true || now.page.challenge === "captcha";
        if (
          !samePrompt(page, now.page) ||
          now.page.submit !== page.submit ||
          now.page.submitInstance !== page.submitInstance ||
          stopShows
        ) {
          if ((yield* clearTyped(filled)).length > 0) cleanupFailed = true;
          filled = [];
          ({ page, timestamp } = now);
          return {
            outcome: "needs-user" as const,
            message: stopShows
              ? "The site asks for a check or is limiting sign-ins."
              : PROMPT_MOVED,
            tabId: target,
          };
        }
      }
      const hujiSubmit =
        period !== undefined && action.fields.some(({ field }) => field === "password");
      if (hujiSubmit) {
        const current = (yield* inspect(step)).page;
        if (
          !canCombine(current) ||
          current.document !== page.document ||
          current.password !== page.password ||
          current.username !== page.username ||
          current.submit !== page.submit ||
          current.submit !== action.submit ||
          current.submitInstance !== page.submitInstance ||
          current.challenge ||
          current.limited
        ) {
          yield* Effect.annotateCurrentSpan("huji.submit", "changed-after-fill");
          if ((yield* clearTyped(filled)).length > 0) cleanupFailed = true;
          filled = [];
          return { outcome: "needs-user" as const, message: HUJI_FORM_CHANGED, tabId: target };
        }
      }
      // The page as submitted: a look that still finds it has seen nothing new yet.
      const submittedDocument = page.document;
      // Bind the send to the inspected code field or HUJI submit button in this document.
      const keySend =
        keyField && page.otpField !== undefined && page.document !== undefined
          ? {
              world: "accounts" as const,
              origin: page.origin,
              instance: page.otpField,
              document: page.document,
              ...(page.otpContainer === undefined ? {} : { container: page.otpContainer }),
              ...(page.submitInstance === undefined ? {} : { submitInstance: page.submitInstance }),
              mode: keyMode(page, keyField.selector),
              ...(sentBefore ? { passwordSent: true } : {}),
            }
          : hujiSubmit
            ? {
                world: "accounts" as const,
                mode: "huji" as const,
                instance: page.submitInstance,
                document: page.document,
              }
            : {};
      const send = keyField ? invokeSend : invoke;
      if (hujiSubmit && options.beforeHujiSubmit) yield* options.beforeHujiSubmit;
      const sent = yield* (
        action.submit
          ? send<KeyDispatch | undefined>("click", { selector: action.submit, ...keySend }, target)
          : send<KeyDispatch | undefined>("press", { key: "Enter", ...keySend }, target)
      ).pipe(Effect.result);
      if (hujiSubmit)
        yield* Effect.annotateCurrentSpan(
          "huji.submit",
          Result.isFailure(sent) ? "unconfirmed" : (sent.success?.hujiStop ?? "clicked"),
        );
      if (hujiSubmit && Result.isFailure(sent)) {
        // The click may have reached HUJI. Keep its tab protected and never retry the submission.
        submissions.at(-1)!.unanswered = true;
        return leftWithSite();
      }
      if (Result.isFailure(sent) || sent.success?.hujiStop) {
        if (Result.isFailure(sent) && !keyField) return yield* sent.failure;
        if ((yield* clearTyped(filled)).length > 0) cleanupFailed = true;
        filled = [];
        return {
          outcome: "needs-user" as const,
          message: hujiSubmit ? HUJI_FORM_CHANGED : PROMPT_MOVED,
          tabId: target,
        };
      }
      // The site may have the code and hasn't answered, or nothing showed at all: nothing is
      // taken back or sent again, and the tab waits as it is for the person.
      if (keyField && sent.success?.unanswered !== undefined) {
        filled = [];
        submissions.at(-1)!.unanswered = true;
        return leftWithSite();
      }
      // The submit may have made the site send a code: the page is read again every half second
      // or so for up to eight seconds, so a code step is told soon after it shows.
      for (let look = 0; look < POST_SUBMIT_LOOKS; look++) {
        if (codeStep !== "none" || !options.onCodeStep) break;
        const early = yield* invoke(
          "accountWaitForLoad",
          { loadMs: POST_SUBMIT_LOOK_MS, settleMs: POST_SUBMIT_LOOK_MS },
          target,
        ).pipe(
          Effect.andThen(
            invoke<unknown>(
              "evaluate",
              { expression: signInDetectionScript, world: "accounts" },
              target,
            ),
          ),
          Effect.flatMap(decodeDetection),
          Effect.map(observe),
          Effect.option,
        );
        if (Option.isNone(early)) continue;
        decide(early.value);
        if (!(yield* tellCodeStep)) return { ...untold, tabId: target };
        // Signed in, or a new page asking for something else: the step loop takes it from here.
        // The page as submitted, still showing its fields, is looked at again.
        const fresh =
          early.value.document === undefined || early.value.document !== submittedDocument;
        if (
          early.value.signedIn ||
          (university && options.person && early.value.refused && early.value.password) ||
          (fresh && (early.value.password !== null || early.value.username !== null))
        )
          break;
      }
      yield* invoke("accountWaitForLoad", { settleMs: 1000 }, target);
    }
    return { outcome: "failed" as const, message: SIGN_IN_TOO_LONG, tabId: target };
  });
  return yield* run.pipe(
    // A Log out button proves that somebody signed in. Only a page naming somebody else is wrong;
    // most sites name nobody, and that session stays signed in.
    Effect.map((result) => {
      if (result.outcome !== "signed-in" || !options.anotherLogin || !lastObserved) return result;
      const { origin, identity } = lastObserved;
      if (!anySiteMatches(details.sites, origin)) return result;
      if (pageIdentityContradicts(details.username, identity))
        return {
          outcome: "needs-user" as const,
          tabId: target,
          message: `The page shows another account, not ${account.name}.`,
        };
      const sent =
        !correcting &&
        !options.personSubmitted?.() &&
        submissions.some((item) => item.fields.includes("username")) &&
        submissions.some((item) => item.fields.includes("password"));
      return identity ||
        sent ||
        !options.anotherLogin(origin, selected ?? DEFAULT_BROWSER_PROFILE_ID)
        ? result
        : {
            ...result,
            message:
              "The site was already signed in and doesn't show which account. Check it first.",
          };
    }),
    Effect.orElseSucceed(() => ({
      outcome: "failed" as const,
      ...(options.beforeHujiSubmit ? { hujiStop: "loading" as const } : {}),
      message: "The browser sign-in could not be completed.",
      tabId: target,
    })),
    Effect.tap((result) =>
      Effect.sync(() => {
        signedInAtEnd = result.outcome === "signed-in";
        codeTakenAtEnd = "codeTaken" in result;
      }),
    ),
    Effect.ensuring(
      Effect.suspend(() =>
        fallback === "held" && options.returnFallback ? options.returnFallback : Effect.void,
      ),
    ),
    Effect.ensuring(
      Effect.gen(function* () {
        if ((yield* clearTyped(clearFilled ? filled : [])).length > 0)
          cleanupFailed = !(yield* tabGone);
        if (options.codeOnly) {
          if (typedCodes.length === 0) return;
          // The person's tab goes back only once nothing in it shows a code Scient typed (a new
          // page included); past the step, a box the page dropped is no longer one. The pages it
          // typed them on stay private in the tab's history until shown clear there. Scient never
          // closes the person's own tab: they leave or close it.
          const gone = codeTakenAtEnd || signedInAtEnd ? { gone: true as const } : {};
          codeHeld = !(yield* holdTypedCodes(
            target,
            {
              invocation: scope,
              ...(persistent?.scientPersistentKey
                ? {
                    persistent: {
                      scientPersistentKey: persistent.scientPersistentKey,
                      profileId: resolved,
                    },
                  }
                : {}),
              accountId: account.accountId,
              accountName: account.name,
              entries: typedEntries,
              documents: typedDocuments,
              codes: typedCodes.map((code) => ({ ...code, absent: true as const, ...gone })),
            },
            patience.waitMs,
          ).pipe(Effect.provideService(AccountsService, accounts)));
          return;
        }
        let codes: ReadonlyArray<Typed> = signedInAtEnd ? [] : typedCodes;
        if (codes.length === 0) return;
        // A code on screen never goes back to an agent: the tab stays private and the person's
        // until it's cleared or the tab really closed.
        codeHeld = !(yield* keepPrivateUntil({
          tabId: target,
          threadId: session.threadId,
          accountId: account.accountId,
          accountName: account.name,
          site: new URL(codes[0]!.origin).host,
          reason: "Clear the code Scient typed in this tab.",
          waitMs: patience.waitMs,
          settle: Effect.suspend(() => clearTyped(codes)).pipe(
            Effect.map((left) => {
              codes = left;
              return left.length === 0;
            }),
          ),
          gone: tabGone,
          close: invoke("close", {}, target).pipe(
            Effect.as(true),
            Effect.orElseSucceed(() => false),
          ),
          show: invoke(
            "open",
            {
              tabId: target,
              reuseExistingTab: true,
              open: true,
              ...(persistent?.scientPersistentKey && { profileId: resolved }),
            },
            target,
          ).pipe(Effect.ignore),
        }).pipe(Effect.provideService(AccountsService, accounts)));
      }).pipe(Effect.ignore),
    ),
    Effect.map((result) =>
      codeHeld
        ? {
            ...result,
            message: `${"message" in result ? result.message : "Sign-in did not finish."} A code Scient typed is still in its tab, so the tab stays with the user until it's cleared.`,
          }
        : cleanupFailed
          ? {
              ...result,
              message: `${"message" in result ? result.message : "Sign-in did not finish."} Some filled fields could not be cleared; ask the user to clear them in the browser.`,
            }
          : result,
    ),
    // An existing session or a correction by the person proves neither saved method.
    Effect.map((result) => {
      const submitted =
        !("sessionOnly" in result) && passwordSent() && !correcting && !options.personSubmitted?.();
      return {
        ...result,
        ...(submitted &&
        period &&
        (result.outcome === "signed-in" || result.outcome === "password-rejected")
          ? { savedHujiUsed: true as const }
          : {}),
        ...(submitted && !period && result.outcome === "signed-in"
          ? {
              savedPasswordUsed: true as const,
              ...(submissions.some(({ fields }) => fields.includes("username"))
                ? { savedUsernameUsed: true as const }
                : {}),
            }
          : {}),
        ...(options.person?.learnOrigins ? { learned: [...learned] } : {}),
      };
    }),
  );
});
