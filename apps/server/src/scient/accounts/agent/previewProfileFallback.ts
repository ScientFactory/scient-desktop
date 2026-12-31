import type { BrowserProfileId } from "@t3tools/contracts/browserProfile";
import type {
  PreviewAutomationOpenInput,
  PreviewAutomationStatus,
} from "@t3tools/contracts/previewAutomation";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { wrongPinnedAccount } from "./pinnedPage.ts";
import { pageIdentityContradicts, pageIdentityMatches } from "@t3tools/shared/scientAccountSignIn";
import { universityDetails } from "@t3tools/shared/scientPaperLinks";
import { isLoginPlace } from "@t3tools/shared/scientSignInPage";
import { anySiteMatches } from "@t3tools/shared/scientSiteMatch";
import { requireThreadMcpCapability } from "../../../mcp/McpInvocationContext.ts";
import { PreviewAutomationBroker } from "../../../mcp/PreviewAutomationBroker.ts";
import { scientInvocationForMcp } from "../../../mcp/ScientMcpInvocation.ts";
import { authorizationDecision, isGoogleSessionRow } from "../AccountDecisions.ts";
import { AccountsService, fail, type AccountSessionScope } from "../AccountsService.ts";
import { isUniversitySignInService } from "../signInTabs.ts";
import { withAccountUse } from "./accountUse.ts";
import { previewInvoker } from "./broker.ts";
import { findProfiles } from "./findProfiles.ts";
import type { PersistentOpen } from "./persistentOpen.ts";
import {
  classifyProfilePage,
  isAutomaticSignInPage,
  type ProfileResult,
} from "./profileClassification.ts";
import { ProfileDetection, profileDetectionScript } from "./profileDetection.ts";
import { profileOpenDecision } from "./profileOpenDecision.ts";
import {
  googleDetectionScript,
  googleRequest,
  googleSessionAvailable,
  googleSignOut,
  showsGoogleAccount,
  googleAccountsOf,
  googleAccountUrl,
  googleOpened,
  googleOpenedNote,
  isGooglePage,
} from "./googleAccounts.ts";
import { awaitPersonSignIn, PERSON_SIGN_IN_PENDING, retireReusedTab } from "./personSignIn.ts";
import { DesktopBrowserChannel } from "../../../preview/DesktopBrowserChannel.ts";
import {
  pageBinding,
  refusedCopyNote,
  selectedPageLogin,
  signInOnPage,
  unverifiedLogin,
} from "./signInOnPage.ts";
import { markNeedsYou } from "../remoteSessions.ts";
import { AgentInvocationContext } from "../../operations/AgentInvocationContext.ts";

const decodeDetection = Schema.decodeUnknownEffect(ProfileDetection);

/** The check after an open or navigation only suggests a profile, so a slow page goes unchecked. */
const PROFILE_CHECK_LOAD_WAIT_MS = 3_000;
/** Provider tool calls time out near 60 s: a wait for the person ends well before, whatever ran first. */
const CALL_BUDGET_MS = 45_000;

/** The profile's Google accounts that Google still accepts, oldest first, at most three. */
const profileGoogleAccounts = Effect.fn("AccountsAgent.profileGoogleAccounts")(function* (
  scope: AccountSessionScope,
  url: string,
  profileId: BrowserProfileId,
) {
  if (!isGooglePage(url)) return [];
  const session = yield* (yield* AccountsService).forSession(scope, [profileId]);
  return googleAccountsOf(session, scope, profileId);
});

/** A sign-out control proves a session: the login the page names, or the profile's only one for it. */
const pageSignedIn = Effect.fn("AccountsAgent.pageSignedIn")(function* (
  profileId: BrowserProfileId,
  page: ProfileDetection,
) {
  if (page.limited || page.passwordField || page.signInLink) return;
  const accounts = yield* AccountsService;
  const { accounts: rows } = yield* accounts.snapshot;
  if (isUniversitySignInService(rows, page.finalUrl)) return;
  const matching = rows.filter(
    (row) =>
      row.details.kind === "website" &&
      row.details.profileId === profileId &&
      !universityDetails(row.details) &&
      !isGoogleSessionRow(row) &&
      anySiteMatches(row.details.sites, page.finalUrl),
  );
  const named = matching.filter(
    ({ details }) =>
      details.kind === "website" && pageIdentityMatches(details.username, page.identity),
  );
  // Never a guess among accounts or tenants.
  const row = named.length === 1 ? named[0] : matching.length === 1 ? matching[0] : undefined;
  const username = row?.details.kind === "website" ? row.details.username : undefined;
  if (row && !pageIdentityContradicts(username, page.identity))
    yield* accounts.recordCheck(row.accountId, {
      state: "signed-in",
      // Only a session saved without a name learns one here.
      ...(page.identity && username === undefined ? { username: page.identity } : {}),
    });
});

export const previewProfileFallback = Effect.fn("AccountsAgent.previewProfileFallback")(function* (
  scope: AccountSessionScope,
  status: PreviewAutomationStatus,
  options: {
    operation: "open" | "navigate";
    requestedUrl: string | undefined;
    input?: PreviewAutomationOpenInput;
    profileId?: BrowserProfileId;
    persistent?: PersistentOpen | undefined;
    targetsExistingTab: boolean;
  },
) {
  const url = options.requestedUrl ?? status.url;
  const tabId = status.tabId;
  if (status.control?.owner === "human" || status.control?.intervention) return status;
  if (tabId && options.requestedUrl && !status.download && !status.loadError)
    yield* retireReusedTab(scope.threadId, tabId, options.requestedUrl);
  const requested = url && URL.parse(url);
  if (
    // A file came back instead of a page, so there is no sign-in to check.
    status.download !== undefined ||
    !tabId ||
    !url ||
    !requested ||
    requested.protocol !== "https:" ||
    requested.username ||
    requested.password
  )
    return status;
  const note = (message: string, current = status) => ({
    ...current,
    accountsNote: [status.accountsNote, message].filter(Boolean).join(" "),
  });
  const google = googleRequest(requested);
  const email = google?.email;
  // Never inspect or autofill a shared tab implicitly. A requested address
  // alone cannot tell us which account Chrome actually opened.
  if (tabId.startsWith("chrome:"))
    return email
      ? note(
          `The Google account in this shared Chrome tab is unverified. Confirm the page shows ${email} before acting.`,
        )
      : status;
  const expression = google ? googleDetectionScript : profileDetectionScript;
  const manual = () =>
    note(
      `Scient couldn't verify access as ${email}. Don't act on this page. Ask the user to sign in with that address in Scient. Use Chrome only if the user explicitly shares the matching profile or tab.`,
    );
  const skipped = (reason: string) =>
    Effect.logInfo("Accounts profile check skipped; the tab is returned as opened.", {
      operation: options.operation,
      reason,
    }).pipe(Effect.as(email ? manual() : status));
  const mismatch = wrongPinnedAccount();
  const startedAt = yield* Clock.currentTimeMillis;
  return yield* Effect.gen(function* () {
    const invocation = scientInvocationForMcp(yield* requireThreadMcpCapability("preview"));
    const broker = yield* PreviewAutomationBroker;
    const tabProfile = status.tabs?.find((tab) => tab.tabId === tabId)?.profileId;
    const profileId = tabProfile ?? options.profileId;
    const persistent = yield* pageBinding(scope, {
      profileId,
      persistent: options.persistent,
    });
    if (
      !persistent ||
      (persistent.scientPersistentKey &&
        (!tabProfile || (options.profileId && options.profileId !== tabProfile)))
    )
      return note(unverifiedLogin());
    const invoke = previewInvoker(broker, invocation, { updateCurrentTab: false, persistent });
    yield* broker.invoke({
      scope: invocation,
      operation: "accountWaitForLoad",
      input: persistent,
      tabId,
      timeoutMs: PROFILE_CHECK_LOAD_WAIT_MS,
      updateCurrentTab: false,
    });
    const raw = yield* invoke<unknown>("evaluate", { expression }, tabId);
    const page = yield* decodeDetection(raw);
    const result = classifyProfilePage(url, page);
    const input = {
      requestedUrl: url,
      pageUrl: page.finalUrl,
      tabId,
      profileId,
      persistent,
    };
    const selected = yield* selectedPageLogin(scope, input, invocation.environmentId);
    if (selected === null) return note(unverifiedLogin());
    const selectedNote = unverifiedLogin(selected?.pinned);
    if (
      selected &&
      (selected.pinned || result !== "sign-in") &&
      anySiteMatches(selected.details.sites, page.finalUrl) &&
      pageIdentityContradicts(selected.details.username, page.identity)
    ) {
      if (selected.pinned) return yield* mismatch;
      return note(selectedNote);
    }
    const profileName =
      status.profiles?.find((profile) => profile.id === profileId)?.name ??
      profileId ??
      "the current profile";
    const wrongOrUnknown =
      email && result === "opens" && !showsGoogleAccount(requested, page, email);
    if (email && selected?.pinned && (wrongOrUnknown || result !== "opens"))
      return note(selectedNote);
    if (google && !google.retry && (result !== "opens" || wrongOrUnknown))
      return note(
        `Check this Google link and sign-in in ${profileName}. Ask the user before using a shared Chrome tab.`,
      );
    const decision = profileOpenDecision(wrongOrUnknown ? "denied" : result, {
      operation: options.operation,
      explicitProfile: selected?.pinned === true || options.input?.profileId !== undefined,
      targetsExistingTab: options.targetsExistingTab || !!persistent.scientPersistentKey,
    });
    if (
      email &&
      (wrongOrUnknown || result !== "opens") &&
      (decision.action !== "switch" ||
        page.limited ||
        selected ||
        !profileId ||
        !options.requestedUrl ||
        options.input?.tabId)
    )
      return manual();
    if (!wrongOrUnknown && result === "opens" && page.signOutLink && profileId !== undefined)
      yield* pageSignedIn(profileId, page).pipe(Effect.ignore, Effect.forkDetach);
    // On a computer that received this profile's sign-ins: a refused copy needs the user here.
    const copiedFrom =
      tabProfile && !wrongOrUnknown && (result === "sign-in" || page.signOutLink)
        ? yield* markNeedsYou(
            tabProfile,
            url,
            result === "sign-in" ? "refused" : "signed-in",
            DateTime.formatIso(yield* DateTime.now),
          )
        : undefined;
    if (decision.action === "nothing") {
      if (result !== "opens" || !isGooglePage(page.finalUrl) || profileId === undefined)
        return status;
      // Which Google account the page opened as: only its own account button says.
      if (page.identity) return note(`Opened as ${page.identity} in ${profileName}.`);
      const known = yield* profileGoogleAccounts(scope, page.finalUrl, profileId);
      return known.length > 0
        ? note(
            `Opened in ${profileName}; the page doesn't show which Google account is signed in (this profile has ${known.join(", ")}). Check it before acting.`,
          )
        : status;
    }
    // A person can take and return control while the page loads or another profile is checked.
    const accounts = yield* AccountsService;
    const stillCurrent = Effect.gen(function* () {
      if (status.control || email) {
        const current = yield* invoke<PreviewAutomationStatus>("status", {}, tabId);
        if (
          current.tabId !== tabId ||
          current.control?.generation !== status.control?.generation ||
          current.control?.owner === "human" ||
          (email &&
            (current.control?.intervention ||
              current.tabs?.find((tab) => tab.tabId === tabId)?.profileId !== profileId))
        )
          return false;
      }
      if (email && profileId) {
        if (yield* googleSignOut(accounts, profileId)) return false;
        const session = yield* accounts.forSession(scope, [profileId]);
        const original = session.profiles.find((item) => item.profileId === profileId);
        if (
          !original ||
          authorizationDecision(session.agentAccess, original, scope).decision !== "allowed"
        )
          return false;
      }
      const now = yield* selectedPageLogin(scope, input, invocation.environmentId);
      // Autofill can put the saved login into the page meanwhile: it names one, it changes none.
      return email
        ? now === undefined
        : now !== null && (!selected || now?.accountId === selected.accountId);
    });
    const interrupted = note(
      "Browser control or the selected login changed. Check the tab before continuing.",
    );
    if (email && profileId && (yield* googleSignOut(accounts, profileId)))
      return note("You signed out of Google in this profile. Sign in here to continue.");
    if (!(yield* stillCurrent)) return interrupted;
    // The saved sign-in for this page, once no signed-in profile can open it.
    const signInHere = Effect.gen(function* () {
      if (result !== "sign-in" || !isAutomaticSignInPage(url, page) || page.limited || email)
        return undefined;
      const signedIn = yield* signInOnPage(scope, input).pipe(
        Effect.provideService(AgentInvocationContext, invocation),
      );
      return signedIn && note(signedIn.note, signedIn.status ?? status);
    });
    const refusedCopy =
      result === "sign-in" && copiedFrom
        ? {
            ...status,
            accountsNote: refusedCopyNote({ requestedUrl: url, copiedFrom }, scope.unattended),
          }
        : undefined;
    // A sign-in or "Verify it's you" only the person can do: show them the tab and wait for them.
    /** `tried` says, unless the person then gets past it, which profiles couldn't open the page. */
    const waitForPerson = Effect.fn("AccountsAgent.previewProfileFallback.waitForPerson")(
      function* (tried = "") {
        if (
          result !== "sign-in" ||
          refusedCopy ||
          // A job's own store is signed into through its own sign-in links, not this panel.
          persistent.scientPersistentKey ||
          // The agent asked for a sign-in page itself.
          isLoginPlace(requested) ||
          classifyProfilePage(url, {
            finalUrl: url,
            title: "",
            passwordField: false,
            deniedText: false,
          }) === "sign-in"
        )
          return undefined;
        if (scope.unattended) {
          // A mid-run sign-in is independent of pin replay. The run may already have had effects.
          if (scope.scheduledTaskId)
            yield* accounts
              .setNeedsYou(
                {
                  needId: "browser-task:" + scope.scheduledTaskId,
                  threadId: scope.threadId,
                  name: "Scheduled task needs sign-in",
                  detail:
                    "A browser step needs you. Check the run before deciding whether to run it again.",
                },
                scope.runId,
              )
              .pipe(Effect.ignore);
          return undefined;
        }
        const away =
          !status.profileWarning &&
          Option.match(yield* Effect.serviceOption(DesktopBrowserChannel), {
            onNone: () => true,
            onSome: (channel) => !channel.available,
          });
        yield* invoke("open", { open: true }, tabId).pipe(Effect.ignore);
        const waited = yield* awaitPersonSignIn(invocation, {
          tabId,
          requestedUrl: url,
          persistent,
          waitMs: CALL_BUDGET_MS - ((yield* Clock.currentTimeMillis) - startedAt),
        });
        if (waited.outcome === "closed")
          return note(`${tried}The tab closed while waiting for the person to sign in.`);
        if (waited.outcome === "done")
          return note(
            "The person finished signing in and the page opened. Take a fresh preview_snapshot before acting.",
            waited.status,
          );
        return note(
          `${tried}This page needs the person to sign in${
            away
              ? ": their signed-in browser isn't available on this computer, so this tab has only the sign-ins this computer holds"
              : ""
          }. It is shown in their browser panel. ${PERSON_SIGN_IN_PENDING}`,
          waited.status,
        );
      },
    );
    if (decision.action === "note") {
      const signedIn = yield* signInHere;
      if (signedIn) return signedIn;
      const person = yield* waitForPerson();
      if (person) return person;
      if (selected)
        return note(
          `This page shows ${decision.problem} in ${profileName} for the ${selected?.pinned ? "pinned" : "selected"} sign-in. Check the account before continuing.`,
        );
      if (persistent.scientPersistentKey)
        return (
          refusedCopy ??
          note(
            `This page shows ${decision.problem} in ${profileName}. Check access in this profile before continuing.`,
          )
        );
      return (
        refusedCopy ?? {
          ...status,
          accountsNote: `This page shows ${decision.problem} in ${profileName}. Call scient_account_find_profile with this URL to find a profile that can open it.`,
        }
      );
    }
    // Without the original identity, discovery cannot safely exclude its profile.
    if (profileId === undefined) return status;
    const remember = (winner: BrowserProfileId, opened: string) =>
      accounts
        .chooseProfile({ threadId: scope.threadId, profileId: winner, url: opened, siteOnly: true })
        .pipe(Effect.ignore);
    // Google keeps several accounts in one profile: first try its others in this tab.
    for (const candidate of email ? [] : yield* profileGoogleAccounts(scope, url, profileId)) {
      if (!(yield* stillCurrent)) return interrupted;
      const asked = googleAccountUrl(url, candidate);
      yield* invoke("navigate", { url: asked }, tabId);
      yield* invoke("accountWaitForLoad", {}, tabId);
      const seen = yield* decodeDetection(
        yield* invoke<unknown>("evaluate", { expression }, tabId),
      );
      if (classifyProfilePage(asked, seen) !== "opens") continue;
      const opened = googleOpened(url, candidate, seen.identity);
      yield* remember(profileId, opened.openUrl);
      const current = yield* invoke<PreviewAutomationStatus>("status", {}, tabId).pipe(
        Effect.orElseSucceed(() => status),
      );
      return note(googleOpenedNote(profileName, opened), current);
    }
    // A browser-local account number can contradict the address even in the original profile.
    const found = yield* findProfiles(scope, invocation, url, {
      ...(email && /\/u\/\d+(?=\/|$)/u.test(requested.pathname) ? {} : { exclude: profileId }),
      stopAtFirstOpen: true,
    });
    if (!(yield* stillCurrent)) return interrupted;
    const best = found.profiles.find((profile) => profile.profileId === found.best);
    // Only a profile seen to open the page is switched to; otherwise the tab stays where it opened.
    if (!best) {
      if (email) return manual();
      const signedIn = (yield* signInHere) ?? refusedCopy;
      if (signedIn) return signedIn;
      const tried = [{ name: profileName, result }, ...found.profiles];
      const listed = (label: string, kind: typeof ProfileResult.Type) => {
        const names = tried.filter((profile) => profile.result === kind).map(({ name }) => name);
        return names.length ? ` ${label}: ${names.join(", ")}.` : "";
      };
      const none = `No signed-in browser profile can open this page, so the tab stays in ${profileName}.${listed("Access denied", "denied")}${listed("Needs sign-in", "sign-in")}${listed("Couldn't check", "error")}${
        found.skipped?.length ? ` Not tried: ${found.skipped.join(", ")}.` : ""
      }`;
      const person = yield* waitForPerson(`${none} `);
      if (person) return person;
      return note(
        `${none} Ask the user to sign in with an account that has access, or to allow a profile in Settings → Accounts & secrets.`,
      );
    }
    const { tabId: _tabId, ...openInput } = options.input ?? {};
    const stillAllowed = googleSessionAvailable(scope, best.profileId, email);
    const opened = yield* withAccountUse(
      { ...scope, unattended: true },
      { type: "profile", profileId: best.profileId },
      "open-profile",
      accounts.admitProfileTab(
        best.profileId,
        scope.threadId,
        Effect.gen(function* () {
          if (!(yield* stillAllowed))
            return yield* fail("denied", "Google session access changed.");
          return yield* broker.invoke<PreviewAutomationStatus>({
            scope: invocation,
            operation: "open",
            // The first tab stays current until the new page confirms the requested address.
            ...(email ? { updateCurrentTab: false } : {}),
            input: {
              ...openInput,
              url: best.openUrl ?? url,
              profileId: best.profileId,
              reuseExistingTab: false,
            },
          });
        }),
      ),
    );
    if (!opened.tabId) return email ? manual() : status;
    const newTab = opened.tabId;
    if (
      newTab === tabId ||
      status.tabs?.some((tab) => tab.tabId === newTab) ||
      newTab.startsWith("chrome:") ||
      opened.control?.owner === "human" ||
      opened.control?.intervention
    )
      return interrupted;
    // Discovery is a separate tab. Wait for the actual page and read its own account button.
    const there = yield* Effect.gen(function* () {
      if (email) {
        if (
          opened.download ||
          opened.loadError ||
          opened.tabs?.find((tab) => tab.tabId === newTab)?.profileId !== best.profileId ||
          !(yield* stillAllowed)
        )
          return;
        yield* invoke("accountWaitForLoad", {}, newTab);
      }
      return yield* decodeDetection(yield* invoke<unknown>("evaluate", { expression }, newTab));
    }).pipe(Effect.orElseSucceed(() => undefined));
    const reopened = classifyProfilePage(url, there);
    if (email) {
      // A targeted status normally changes the assignment before we can inspect the reply.
      let select: Effect.Effect<void> = Effect.void;
      const current = yield* broker.invoke<PreviewAutomationStatus>({
        scope: invocation,
        operation: "status",
        input: {},
        tabId: newTab,
        deferTabSelection: (commit) => {
          select = commit;
        },
      });
      if (
        current.tabId !== newTab ||
        current.control?.owner === "human" ||
        current.control?.generation !== opened.control?.generation ||
        current.control?.intervention ||
        current.tabs?.find((tab) => tab.tabId === newTab)?.profileId !== best.profileId
      )
        return interrupted;
      if (
        !there ||
        reopened !== "opens" ||
        !showsGoogleAccount(requested, there, email) ||
        current.url !== there.finalUrl ||
        !(yield* stillCurrent) ||
        !(yield* stillAllowed)
      ) {
        yield* invoke("close", {}, newTab).pipe(Effect.ignore);
        return manual();
      }
      yield* select;
      yield* invoke("close", {}, tabId).pipe(Effect.ignore);
      const problem = wrongOrUnknown
        ? page.identity
          ? "a different Google account"
          : "no identifiable Google account"
        : decision.problem;
      return note(
        `Opened as ${there.identity} in ${best.name}. ${profileName} showed ${problem}.`,
        current,
      );
    }
    // Only a page seen to open in the new tab switches to it: else the agent keeps its tab.
    if (reopened !== "opens") {
      yield* invoke("close", {}, opened.tabId).pipe(Effect.ignore);
      const shownThere =
        reopened === "error"
          ? "a page that couldn't be checked"
          : reopened === "denied"
            ? "access denied"
            : "a sign-in page";
      return note(
        `${best.name} passed the check but showed ${shownThere} when opened, so the tab stays in ${profileName}, which showed ${decision.problem}.`,
      );
    }
    yield* remember(best.profileId, best.openUrl ?? url);
    if (there?.signOutLink)
      yield* pageSignedIn(best.profileId, there).pipe(Effect.ignore, Effect.forkDetach);
    if (yield* stillCurrent)
      yield* invoke("close", {}, tabId).pipe(Effect.orElseSucceed(() => undefined));
    const current = yield* invoke<PreviewAutomationStatus>("status", {}, opened.tabId).pipe(
      Effect.orElseSucceed(() => opened),
    );
    // Only the opened page's own account button confirms the account: what discovery saw in its
    // check, or asked for, is unverified here unless this page shows it.
    const account = best.account ?? best.unverifiedAccount;
    const shown = account && there?.identity;
    const unverified = shown ? undefined : account;
    return {
      ...current,
      accountsNote: shown
        ? `Opened as ${shown} in ${best.name}: ${profileName} showed ${decision.problem}.`
        : unverified
          ? `${googleOpenedNote(best.name, { unverifiedAccount: unverified })} ${profileName} showed ${decision.problem}.`
          : `Opened in ${best.name}${best.email ? ` (${best.email})` : ""}: ${profileName} showed ${decision.problem}.`,
    };
  }).pipe(
    Effect.catch((error) => (error === mismatch ? Effect.fail(mismatch) : skipped(error._tag))),
    Effect.catchDefect(() => skipped("defect")),
  );
});
