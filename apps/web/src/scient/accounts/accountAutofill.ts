import {
  ACCOUNTS_PROTOCOL_12,
  ACCOUNTS_PROTOCOL_13,
  ACCOUNTS_PROTOCOL_4,
  ACCOUNTS_PROTOCOL_6,
  type AccountId,
} from "@t3tools/contracts/scient/accounts";
import {
  DEFAULT_BROWSER_PROFILE_ID,
  INCOGNITO_BROWSER_PROFILE_ID,
} from "@t3tools/contracts/browserProfile";
import { ThreadId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { DesktopLoginForm } from "@t3tools/contracts/scient/desktopAccountsBridge";
import { universityDetails } from "@t3tools/shared/scientPaperLinks";
import { automaticSignInOnHold, hujiTabLogin } from "@t3tools/shared/scientAccountSignIn";
import { hujiEmail, loginUserKey } from "@t3tools/shared/scientLoginIdentity";
import { siteOf } from "@t3tools/shared/scientSiteMatch";
import { isLoginPlace } from "@t3tools/shared/scientSignInPage";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { readThreadPreviewState, whenPreviewTabClosed } from "~/previewStateStore";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentThreadShells } from "~/state/threads";
import { accountsState } from "./accountsState";
import { readSnapshotQuietly, runQuietly } from "./quietCommands";
import {
  agentControlsTab,
  agentMayUse,
  automaticSignIn,
  fillableAccounts,
  fillChoice,
} from "./accountsView";
import { signInEvidence, type CookieMetadata } from "./sessionDetection";

/** Runtime tab ids are `[environmentId, threadId, serverEpoch, tabId]` (`previewRuntimeTabId`). */
export function runtimeTab(id: string) {
  try {
    const [environmentId, threadId, , tabId] = JSON.parse(id) as unknown[];
    return typeof environmentId === "string" &&
      typeof threadId === "string" &&
      typeof tabId === "string"
      ? { environmentId, threadId, tabId }
      : null;
  } catch {
    return null;
  }
}

/** The server's record of a fill in a runtime tab, which keeps the page from agents that may not use it. */
export function filledTabRecord(runtimeTabId: string, url: string) {
  const tab = runtimeTab(runtimeTabId);
  return tab
    ? { threadId: ThreadId.make(tab.threadId), tabId: tab.tabId, url: new URL(url).origin }
    : undefined;
}

/**
 * Whether the tab still shows the document its values were read for: a page reloaded or replaced
 * meanwhile gets none of them. The insertion checks the document again in the page itself.
 */
export async function stillShows(tabId: string, documentId: string, origin: string) {
  const loginForm = window.desktopBridge?.accounts?.loginForm;
  if (!loginForm) return true;
  const form = await loginForm(tabId).catch(() => null);
  return form?.documentId === documentId && form.url === origin;
}

/** A submitted form has had time to reject the password by now. */
const SIGN_IN_SETTLE_MS = 6_000;
/** A page still loading or asking for a code is looked at this often, for up to two minutes. */
const SIGN_IN_RELOOK_MS = 2_000;
const SIGN_IN_LOOKS = 60;
/** Looks at a settled page with only unproven cookies before the card asks the person. */
const UNPROVEN_LOOKS = 3;
/** A setup's code is refreshed for this many of its periods, then left. */
const OTP_REFRESHES = 10;
/** A page whose keep failed is read and sealed again after this pause, once. */
const KEEP_RETRY_MS = 1_000;
/** A code box this soon after a sign-in form on the same site, in the same tab, is that sign-in's. */
const SIGN_IN_EVIDENCE_MS = 5 * 60_000;

/**
 * Whether a sign-in sent from `submitted` (origin and path) finished: past every login and code
 * box on another page, with an authenticated session for the site since it was sent (`signedIn`).
 * The whole transition is followed, for two minutes: a page loading or asking for a code, a
 * session set a moment after the page settles, until the page is back at a login box (a refusal).
 */
export async function signInFinished(
  tabId: string,
  submitted: string,
  signedIn: () => Promise<"signed-in" | "unverified" | "none">,
): Promise<"signed-in" | "unverified" | false> {
  const read = window.desktopBridge?.accounts?.signInPage;
  if (!read) return false;
  // Settled past the form with only unproven cookies for this many looks: the person decides.
  let unproven = 0;
  for (let look = 0; look < SIGN_IN_LOOKS; look++) {
    await new Promise((settled) =>
      setTimeout(settled, look === 0 ? SIGN_IN_SETTLE_MS : SIGN_IN_RELOOK_MS),
    );
    const page = await read(tabId).catch(() => null);
    if (page === null) return false;
    if (page.state === "loading" || page.state === "code") continue;
    // Its form again, or another login box: the site said no.
    if (page.state !== "done") return false;
    const now = URL.parse(page.url);
    if (now === null) return false;
    // Still where it was sent from, or no session yet: follow it a little longer.
    if (`${now.origin}${now.pathname}` === submitted) continue;
    const evidence = await signedIn();
    if (evidence === "signed-in") return "signed-in";
    if (evidence === "unverified" && ++unproven >= UNPROVEN_LOOKS) return "unverified";
  }
  return unproven > 0 ? "unverified" : false;
}

const filled = new Map<string, { readonly accountId: string; readonly url: string }>();
const listeners = new Set<() => void>();

/** The sign-in autofill put into each runtime tab, for the toolbar's chip. */
export const autofilledTabs = {
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  get: (runtimeTabId: string) => filled.get(runtimeTabId),
};

/**
 * Fills saved sign-ins into every login form in this environment's tabs, but never over typed text
 * or in incognito. An agent's tab gets only what that agent may use; the server keeps the user's
 * filled pages from other agents. It submits only to sign the user back in: their own tab, the
 * site's one saved sign-in, known to work.
 */
export function watchAccountAutofill(
  registry: AtomRegistry.AtomRegistry,
  environmentId: EnvironmentId,
) {
  const bridge = window.desktopBridge?.accounts;
  if (!bridge?.originBoundFill || !bridge.onLoginFormDetected) return () => undefined;
  const cookies = (profileId: string) =>
    bridge.cookieMetadata?.(profileId, environmentId).catch(() => null) ?? Promise.resolve(null);
  const snapshot = async () => {
    const current = registry.get(accountsState.snapshot({ environmentId, input: {} }));
    if (AsyncResult.isSuccess(current)) return current.value;
    const read = await readSnapshotQuietly(registry, environmentId);
    return read._tag === "Success" ? read.value : undefined;
  };
  /**
   * Keeps a setup's code box current: each new period's code (the period the server read in the
   * key) goes in only while the tab shows the same document and the box still holds Scient's last
   * code for this same setup, or was cleared for a fresh one.
   */
  const refreshSetupCode = async (
    form: DesktopLoginForm,
    pendingId: string,
    first: string,
    period: number,
  ) => {
    let last = first;
    const periodMs = period * 1000;
    for (let turn = 0; turn < OTP_REFRESHES; turn++) {
      await new Promise((settled) => setTimeout(settled, periodMs - (Date.now() % periodMs) + 500));
      if (!(await stillShows(form.tabId, form.documentId, form.url))) return;
      const next = await runQuietly(registry, accountsState.pending, environmentId, {
        type: "code",
        pendingId,
      });
      if (next._tag !== "Success" || !next.value.code) return;
      if (next.value.code === last) continue;
      const typed = await bridge
        // oxlint-disable-next-line unicorn/no-array-fill-with-reference-type -- The desktop bridge's fill, not Array.fill.
        .fill({
          tabId: form.tabId,
          expectedOrigin: form.url,
          documentId: form.documentId,
          otp: next.value.code,
          otpExpected: last,
        })
        .catch(() => false);
      if (!typed) return;
      last = next.value.code;
    }
  };
  /**
   * Each tab's HUJI code refresh: woken when its "With OTP" tab shows again in that document, ended
   * by a newer one in the tab and when this watcher stops.
   */
  const hujiRefreshes = new Map<
    string,
    { readonly documentId: string; readonly wake: () => void; readonly stop: () => void }
  >();
  let stopped = false;
  /**
   * HUJI's code tabs in the person's own tab, any profile: the login's ID into its ID box, its
   * email beside it on the texted-code tab, and with proven codes "With OTP" chosen and its PIN and
   * code put in, refreshed each period while still as Scient typed it. The person presses Enter.
   */
  const fillHuji = async (form: DesktopLoginForm & { readonly hujiStep: "sms" | "otp" }) => {
    const accounts = await snapshot();
    // An older server gives neither the ID nor the code.
    if (stopped || !accounts || (accounts.accountsProtocol ?? 0) < ACCOUNTS_PROTOCOL_12) return;
    const chosen = hujiTabLogin(accounts.accounts, form.profileId);
    if (!chosen) return;
    const tab = runtimeTab(form.tabId);
    if (tab?.environmentId !== environmentId) return;
    const read = () =>
      runQuietly(registry, accountsState.fillValues, environmentId, {
        accountId: chosen.account.accountId,
        origin: form.url,
        tab: { threadId: ThreadId.make(tab.threadId), tabId: tab.tabId, url: form.url },
        hujiTab: true,
      });
    const userOf = (username: string | undefined) =>
      username === undefined ? undefined : loginUserKey(username);
    const person =
      chosen.account.details.kind === "website"
        ? userOf(chosen.account.details.username)
        : undefined;
    // A code lasts from the period it was read in: the next is due then, however long filling took.
    let readAt = Date.now();
    const values = await read();
    if (
      stopped ||
      values._tag !== "Success" ||
      !(await stillShows(form.tabId, form.documentId, form.url))
    )
      return;
    const { username, hujiId, hujiCode, hujiPeriod } = values.value;
    // The ID and email of one read, of the person chosen: a login changed meanwhile fills nothing.
    // With no ID saved yet, the texted-code tab takes the email alone; the ID the person types
    // there is kept for next time (`onHujiIdTyped`).
    if (stopped || userOf(username) !== person) return;
    const email = hujiEmail(username) ? username : undefined;
    if (hujiId === undefined && (form.hujiStep !== "sms" || email === undefined)) return;
    const fill = (extra: { hujiCode?: string; hujiCodeExpected?: string }) =>
      bridge
        // oxlint-disable-next-line unicorn/no-array-fill-with-reference-type -- The desktop bridge's fill, not Array.fill.
        .fill({
          tabId: form.tabId,
          expectedOrigin: form.url,
          documentId: form.documentId,
          automatic: true,
          hujiStep: form.hujiStep,
          ...(hujiId === undefined ? {} : { hujiId }),
          ...(email === undefined ? {} : { hujiEmail: email }),
          ...extra,
        })
        .catch(() => false);
    const done = await fill(hujiCode === undefined ? {} : { hujiCode });
    if (!done) return;
    filled.set(form.tabId, { accountId: chosen.account.accountId, url: form.pageUrl ?? form.url });
    for (const listener of listeners) listener();
    if (
      stopped ||
      form.hujiStep !== "otp" ||
      hujiId === undefined ||
      hujiCode === undefined ||
      hujiPeriod === undefined
    )
      return;
    let last = hujiCode;
    let periodMs = hujiPeriod * 1000;
    // A wake while a read or fill is out is kept: the next turn reads at once.
    let woken = false;
    let ended = false;
    let settle: (() => void) | undefined;
    const refresh = {
      documentId: form.documentId,
      wake: () => {
        woken = true;
        settle?.();
      },
      stop: () => {
        ended = true;
        settle?.();
      },
    };
    hujiRefreshes.get(form.tabId)?.stop();
    hujiRefreshes.set(form.tabId, refresh);
    // Bounded by time, not by turns: returning to the tab costs nothing of it.
    const until = Date.now() + OTP_REFRESHES * periodMs;
    const current = () =>
      !ended && !stopped && hujiRefreshes.get(form.tabId) === refresh && Date.now() < until;
    try {
      while (current()) {
        if (!woken) {
          const due = Math.min(until, (Math.floor(readAt / periodMs) + 1) * periodMs + 500);
          await new Promise<void>((settled) => {
            const timer = setTimeout(settled, Math.max(0, due - Date.now()));
            settle = () => {
              clearTimeout(timer);
              settled();
            };
          });
          settle = undefined;
        }
        woken = false;
        if (!current() || !(await stillShows(form.tabId, form.documentId, form.url)) || !current())
          return;
        readAt = Date.now();
        const next = await read();
        // Another ID or username saved meanwhile is another person: never beside this one's.
        if (
          !current() ||
          next._tag !== "Success" ||
          next.value.hujiId !== hujiId ||
          userOf(next.value.username) !== person ||
          next.value.hujiCode === undefined
        )
          return;
        // A setup replaced for the same ID keeps its own period.
        if (next.value.hujiPeriod !== undefined) periodMs = next.value.hujiPeriod * 1000;
        if (next.value.hujiCode === last) continue;
        // Refused while another tab shows or the person typed: tried again when it shows or due.
        if (await fill({ hujiCode: next.value.hujiCode, hujiCodeExpected: last }))
          last = next.value.hujiCode;
      }
    } finally {
      if (hujiRefreshes.get(form.tabId) === refresh) hujiRefreshes.delete(form.tabId);
    }
  };
  /** What Scient last typed as a password in each tab, and in which document. */
  const typedIn = new Map<string, { documentId: string; password: string }>();
  /** When each tab last showed a username or password box, and on which site; gone with the tab. */
  const loginShown = new Map<string, { readonly at: number; readonly site: string }>();
  const loginShownStops = new Map<string, () => void>();
  const noteLoginShown = (form: DesktopLoginForm) => {
    loginShown.set(form.tabId, { at: Date.now(), site: siteOfOrigin(form.url) });
    const tab = runtimeTab(form.tabId);
    if (loginShownStops.has(form.tabId) || tab?.environmentId !== environmentId) return;
    const threadRef = { environmentId, threadId: ThreadId.make(tab.threadId) };
    loginShownStops.set(
      form.tabId,
      whenPreviewTabClosed(threadRef, tab.tabId, () => {
        loginShown.delete(form.tabId);
        loginShownStops.delete(form.tabId);
      }),
    );
  };
  const siteOfOrigin = (origin: string) => {
    const url = URL.parse(origin);
    return url ? siteOf(url.hostname) : "";
  };
  /**
   * `followUp`: the form back after a submit's result, filled for the person to submit, never by
   * itself; `expected`, Scient's own earlier password in the box, replaced only while still there.
   */
  const fill = async (form: DesktopLoginForm, followUp?: { expected?: string }) => {
    const expected = followUp?.expected;
    const tab = runtimeTab(form.tabId);
    if (tab?.environmentId !== environmentId) return;
    const threadRef = { environmentId, threadId: ThreadId.make(tab.threadId) };
    const automationOwner = readThreadPreviewState(threadRef).sessions[tab.tabId]?.automationOwner;
    // Scient's own sign-in runs in a connection's tab too: it answers codes there, and nothing
    // here submits beside it.
    const agentTab = automationOwner !== undefined;
    // A 2FA setup or backup codes in the person's own tab: the desktop reads and seals them for
    // its backend, which holds them for the person; this app carries only the sealed text. A
    // failed keep is read again once (the page may not report again). The setup's code goes into
    // an empty box, then is refreshed each period while the box still holds it.
    if (form.offer) {
      const accounts = await snapshot();
      if (
        agentTab ||
        !bridge.pageSecrets ||
        form.profileId === INCOGNITO_BROWSER_PROFILE_ID ||
        !form.url.startsWith("https://") ||
        accounts?.pendingFeatures?.includes("page-seal") !== true
      )
        return;
      const offer = form.offer;
      const keep = async () => {
        const shown = await bridge
          .pageSecrets?.(form.tabId, offer, form.documentId)
          .catch(() => null);
        if (!shown) return undefined;
        const kept = await runQuietly(registry, accountsState.pageKeep, environmentId, {
          offer,
          documentId: form.documentId,
          sealed: shown.sealed,
        });
        return kept._tag === "Success" && kept.value.found ? kept.value : undefined;
      };
      const kept =
        (await keep()) ??
        (await new Promise((settled) => setTimeout(settled, KEEP_RETRY_MS)).then(keep));
      if (!kept?.code) return;
      const typed = await bridge
        // oxlint-disable-next-line unicorn/no-array-fill-with-reference-type -- The desktop bridge's fill, not Array.fill.
        .fill({
          tabId: form.tabId,
          expectedOrigin: form.url,
          documentId: form.documentId,
          automatic: true,
          otp: kept.code,
        })
        .catch(() => false);
      if (typed && kept.pendingId)
        await refreshSetupCode(form, kept.pendingId, kept.code, kept.period ?? 30);
      return;
    }
    // A code step is never filled here: the server's code handler answers it in the tab, and its
    // digits never reach this app. Only a site with a saved login, never an agent's tab.
    if (form.code) {
      const accounts = await snapshot();
      if (
        agentTab ||
        form.profileId === INCOGNITO_BROWSER_PROFILE_ID ||
        !form.url.startsWith("https://") ||
        (accounts?.accountsProtocol ?? 0) < ACCOUNTS_PROTOCOL_4 ||
        fillableAccounts(accounts?.accounts ?? [], form.url, form.profileId).length === 0
      )
        return;
      // Without either, the server answers only a page that itself says it's a sign-in's code.
      const shown = loginShown.get(form.tabId);
      const evidence = form.oneTimeCode
        ? ("one-time-code" as const)
        : shown !== undefined &&
            Date.now() - shown.at <= SIGN_IN_EVIDENCE_MS &&
            shown.site === siteOfOrigin(form.url)
          ? ("sign-in" as const)
          : undefined;
      await runQuietly(registry, accountsState.tabCode, environmentId, {
        threadId: ThreadId.make(tab.threadId),
        tabId: tab.tabId,
        origin: form.url,
        ...(evidence ? { evidence } : {}),
      });
      return;
    }
    // HUJI's ID tabs, in the person's own tab only: Scient's own sign-in runs in an agent's or a
    // connection's tab, and reads those forms itself.
    const { hujiStep } = form;
    if (hujiStep) {
      const refresh = hujiRefreshes.get(form.tabId);
      if (hujiStep === "otp" && refresh?.documentId === form.documentId) refresh.wake();
      if (!agentTab && automaticSignIn(form)) await fillHuji({ ...form, hujiStep });
      return;
    }
    // The page reports a form once per set of login boxes, and when the user clicks into one.
    const replacing =
      expected !== undefined &&
      !form.userEdited &&
      form.profileId !== INCOGNITO_BROWSER_PROFILE_ID &&
      form.url.startsWith("https://");
    if (!automaticSignIn(form) && !replacing) return;
    const accounts = await snapshot();
    if (!accounts) return;
    // A page an agent controls can read what is filled, so it gets only accounts that agent may use.
    const projectId = appAtomRegistry.get(
      environmentThreadShells.threadShellAtom(threadRef),
    )?.projectId;
    const matches = fillableAccounts(accounts.accounts, form.url, form.profileId);
    // A page that already names who signs in takes that login's password, and no other's.
    const { prefilledUsername } = form;
    const { account, otherUsername } = fillChoice(
      matches.filter(
        (match) =>
          (prefilledUsername === undefined ||
            (match.details.kind === "website" &&
              match.details.username !== undefined &&
              match.secrets.password !== undefined &&
              loginUserKey(match.details.username) === loginUserKey(prefilledUsername.trim()))) &&
          (!agentControlsTab(tab.threadId, { automationOwner }) ||
            (agentMayUse(match.controls, accounts.agentAccess, projectId) &&
              match.signIn?.state !== "password-rejected" &&
              match.signIn?.state !== "limited")),
      ),
      prefilledUsername === undefined ? form.boxes : [],
    );
    if (!account) return;
    const pageUrl = form.pageUrl ?? form.url;
    // Only a sign-in page: a form asking for the password on "close account" looks just the same.
    // The server grants a submit by itself (`submit`) only with no failure on the site in the hour.
    const university = universityDetails(account.details);
    const away =
      university &&
      // Older entries without a profile follow the tab until the person chooses a scope.
      (university.profileId !== undefined || university.universityProfiles !== undefined) &&
      (university.profileId ?? DEFAULT_BROWSER_PROFILE_ID) !== form.profileId &&
      (accounts.accountsProtocol ?? 0) >= ACCOUNTS_PROTOCOL_13;
    // A page that names the login and asks only for its password may be confirming something else
    // ("enter your password to continue"): the person sends that one.
    const mayTry =
      followUp === undefined &&
      prefilledUsername === undefined &&
      !agentTab &&
      form.hasPassword &&
      matches.length === 1 &&
      account.details.kind === "website" &&
      (away
        ? university.universityProfiles !== undefined
        : (account.details.profileId ?? form.profileId) === form.profileId) &&
      !automaticSignInOnHold(account, Date.now(), true) &&
      isLoginPlace(new URL(pageUrl));
    const values = await runQuietly(registry, accountsState.fillValues, environmentId, {
      accountId: account.accountId,
      origin: form.url,
      tab: {
        threadId: ThreadId.make(tab.threadId),
        tabId: tab.tabId,
        url: form.url,
        ...(away ? { universityProfileId: form.profileId } : {}),
      },
      ...(mayTry ? { autoSubmit: true as const } : {}),
    });
    if (values._tag !== "Success" || !(await stillShows(form.tabId, form.documentId, form.url)))
      return;
    const { attempt, password, username } = values.value;
    // The login may have been given another username since the snapshot chose it.
    if (
      prefilledUsername !== undefined &&
      (password === undefined || loginUserKey(username) !== loginUserKey(prefilledUsername.trim()))
    )
      return;
    const submit = mayTry && values.value.submit === true && attempt !== undefined;
    const accountId = account.accountId;
    // A submit by itself is registered before the fill: the form coming back waits for its result.
    if (submit && password !== undefined) {
      const before = await cookies(form.profileId);
      register({ form, accountId, attempt, before: Promise.resolve(before) });
    }
    const done = await bridge
      // oxlint-disable-next-line unicorn/no-array-fill-with-reference-type -- The desktop bridge's fill, not Array.fill.
      .fill({
        tabId: form.tabId,
        expectedOrigin: form.url,
        documentId: form.documentId,
        automatic: true,
        ...(submit ? { submit: true } : {}),
        ...(prefilledUsername !== undefined
          ? { usernameExpected: prefilledUsername }
          : username === undefined
            ? {}
            : { username }),
        ...(otherUsername === undefined ? {} : { otherUsername }),
        ...(password === undefined ? {} : { password }),
        // A code beside the password is that sign-in's own to answer, as a code step is.
        ...(values.value.otp === undefined || agentTab ? {} : { otp: values.value.otp }),
        ...(replacing ? { passwordExpected: expected } : {}),
      })
      .catch(() => false);
    if (!done) return;
    if (password !== undefined) typedIn.set(form.tabId, { documentId: form.documentId, password });
    filled.set(form.tabId, { accountId, url: pageUrl });
    for (const listener of listeners) listener();
    if (submit || attempt === undefined || password === undefined || !form.hasPassword) return;
    // The person's own submit of what Scient typed, seen when it is captured, is answered too.
    typedBy.set(form.tabId, {
      form,
      accountId,
      password,
      username,
      attempt,
    });
  };
  /** The fills each tab's person may still submit: what Scient typed, and its one-time attempt. */
  const typedBy = new Map<
    string,
    {
      form: DesktopLoginForm;
      accountId: AccountId;
      password: string;
      username: string | undefined;
      attempt: string;
    }
  >();
  interface Sent {
    readonly form: DesktopLoginForm;
    readonly accountId: AccountId;
    readonly attempt: string;
    /** The site's cookies as it was sent. */
    readonly before: Promise<ReadonlyArray<CookieMetadata> | null>;
  }
  /** Each tab's submitted sign-in until its result, and that result's promise. */
  const sent = new Map<string, { entry: Sent; settled: Promise<void> }>();
  const register = (entry: Sent) => sent.set(entry.form.tabId, { entry, settled: answer(entry) });
  const seen = async (
    entry: Sent,
    outcome: "signed-in" | "password-rejected" | "limited" | "failed",
  ) =>
    runQuietly(registry, accountsState.signInSeen, environmentId, {
      accountId: entry.accountId,
      outcome,
      ...(outcome === "password-rejected" &&
      ((await snapshot())?.accountsProtocol ?? 0) >= ACCOUNTS_PROTOCOL_6
        ? { explicit: true as const }
        : {}),
      attempt: entry.attempt,
    });
  /** What the site's cookies say since the submit; "unknown" when a read of them failed. */
  const newSession = async (entry: Sent) => {
    const [then, now] = await Promise.all([entry.before, cookies(entry.form.profileId)]);
    return then !== null && now !== null
      ? signInEvidence(then, now, entry.form.url)
      : ("unknown" as const);
  };
  /**
   * A submit's result, by its attempt and the desktop's answer to its own request. Signed in:
   * answered below 400 without refusal, page past every box and loaded, the site's session
   * cookie (`signInEvidence`). Limited: a 429, or the page says so. Refused: the form still there
   * saying the password failed. A silent return says only that the sign-in didn't finish.
   */
  const answer = async (entry: Sent) => {
    const tabId = entry.form.tabId;
    const from = URL.parse(entry.form.pageUrl ?? entry.form.url);
    const submitted = from ? `${from.origin}${from.pathname}` : entry.form.url;
    try {
      const finished = await signInFinished(tabId, submitted, async () => {
        const evidence = await newSession(entry);
        // A failed read proves nothing either way: the page is looked at again.
        return evidence === "unknown" ? "none" : evidence;
      });
      const page = await bridge.signInPage?.(tabId).catch(() => null);
      const own = page?.submitted?.documentId === entry.form.documentId ? page.submitted : null;
      if (page?.limited || own?.status === 429) return void (await seen(entry, "limited"));
      if (
        finished === "signed-in" &&
        own &&
        own.status > 0 &&
        own.status < 400 &&
        !own.refusal &&
        !page?.failed
      )
        return void (await seen(entry, "signed-in"));
      if (own && own.status >= 500) return;
      if (own && !own.formGone && own.refusal) return void (await seen(entry, "password-rejected"));
      const still = await bridge.loginForm?.(tabId).catch(() => null);
      if (
        still?.hasPassword &&
        still.url === entry.form.url &&
        still.documentId !== entry.form.documentId &&
        (await newSession(entry)) === "none" &&
        ((await snapshot())?.accountsProtocol ?? 0) >= ACCOUNTS_PROTOCOL_6
      )
        await seen(entry, "failed");
    } finally {
      if (sent.get(tabId)?.entry === entry) sent.delete(tabId);
    }
  };
  const stopCaptures = bridge.onSignInCaptured((capture) => {
    const typed = typedBy.get(capture.tabId);
    if (!typed || capture.newPassword !== undefined) return;
    typedBy.delete(capture.tabId);
    // Only what Scient typed, for the login it typed it for: same site, password and username.
    if (
      capture.url !== typed.form.url ||
      capture.password !== typed.password ||
      (typed.username !== undefined &&
        loginUserKey(capture.username) !== loginUserKey(typed.username))
    )
      return;
    const { form, accountId, attempt } = typed;
    register({ form, accountId, attempt, before: cookies(form.profileId) });
  });
  // A form reported while a submit waits for its result (a new document, or the same one drawn
  // again) waits too; then it gets the password the result leaves the login holding, for the
  // person to submit: over the refused one only where Scient's typing is still there, untouched.
  const onForm = async (form: DesktopLoginForm) => {
    if (!form.code && (form.hasPassword || form.boxes.length > 0)) noteLoginShown(form);
    const waiting = sent.get(form.tabId);
    // A code step is the submit's own next step: it is answered now, not after its result.
    if (!waiting || form.code) return fill(form);
    await waiting.settled;
    const typed = typedIn.get(form.tabId);
    await fill(form, typed?.documentId === form.documentId ? { expected: typed.password } : {});
  };
  const stopForms = bridge.onLoginFormDetected((form) => void onForm(form));
  // The ID the person typed beside an email on HUJI's texted-code tab, once HUJI matched the two,
  // in their own tab: kept for the HUJI login saved under that email, so every profile fills it.
  const stopHujiIds =
    bridge.onHujiIdTyped?.((typed) => {
      const tab = runtimeTab(typed.tabId);
      if (tab?.environmentId !== environmentId || typed.profileId === INCOGNITO_BROWSER_PROFILE_ID)
        return;
      const threadRef = { environmentId, threadId: ThreadId.make(tab.threadId) };
      if (readThreadPreviewState(threadRef).sessions[tab.tabId]?.automationOwner !== undefined)
        return;
      void (async () => {
        const accounts = await snapshot();
        if (stopped || (accounts?.accountsProtocol ?? 0) < ACCOUNTS_PROTOCOL_12) return;
        await runQuietly(registry, accountsState.rememberHujiId, environmentId, {
          origin: typed.url,
          id: typed.hujiId,
          email: typed.email,
        });
      })();
    }) ?? (() => {});
  return () => {
    stopped = true;
    for (const refresh of hujiRefreshes.values()) refresh.stop();
    hujiRefreshes.clear();
    stopForms();
    stopHujiIds();
    stopCaptures();
    for (const stop of loginShownStops.values()) stop();
  };
}
