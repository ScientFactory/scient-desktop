import {
  GOOGLE_SITE,
  type BrowserProfileId,
  type PreviewAutomationOpenInput,
  type PreviewAutomationStatus,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { pageIdentityContradicts, pageIdentityMatches } from "@t3tools/shared/scientAccountSignIn";
import { universityDetails } from "@t3tools/shared/scientPaperLinks";
import { anySiteMatches } from "@t3tools/shared/scientSiteMatch";
import { requireThreadMcpCapability } from "../../../mcp/McpInvocationContext.ts";
import { PreviewAutomationBroker } from "../../../mcp/PreviewAutomationBroker.ts";
import { scientInvocationForMcp } from "../../../mcp/ScientMcpInvocation.ts";
import { isGoogleSessionRow } from "../AccountDecisions.ts";
import { AccountsService, type AccountSessionScope } from "../AccountsService.ts";
import { isUniversitySignInService } from "../signInTabs.ts";
import { withAccountUse } from "./accountUse.ts";
import { previewInvoker } from "./broker.ts";
import { findProfiles } from "./findProfiles.ts";
import type { PersistentOpen } from "./persistentOpen.ts";
import { classifyProfilePage, isAutomaticSignInPage } from "./profileClassification.ts";
import { ProfileDetection, profileDetectionScript } from "./profileDetection.ts";
import { profileOpenDecision } from "./profileOpenDecision.ts";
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

/** The profile's other Google accounts that Google still accepts, oldest first, at most three. */
const otherGoogleAccounts = Effect.fn("AccountsAgent.otherGoogleAccounts")(function* (
  scope: AccountSessionScope,
  url: string,
  profileId: BrowserProfileId,
) {
  const host = new URL(url).hostname;
  if (host !== GOOGLE_SITE && !host.endsWith(`.${GOOGLE_SITE}`)) return [];
  const session = yield* (yield* AccountsService).forSession(scope, [profileId]);
  return session.accounts
    .filter(
      ({ details, signIn }) =>
        details.kind === "website" &&
        details.profileId === profileId &&
        details.sites.includes(GOOGLE_SITE) &&
        details.username !== undefined &&
        signIn?.state === "signed-in",
    )
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .flatMap(({ details }) =>
      details.kind === "website" && details.username ? [details.username] : [],
    )
    .slice(0, 3);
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
  const requested = url && URL.parse(url);
  if (
    !tabId ||
    !url ||
    !requested ||
    requested.protocol !== "https:" ||
    requested.username ||
    requested.password
  )
    return status;
  const chrome = tabId.startsWith("chrome:");
  if (status.control?.owner === "human") return status;
  // Borrowing or showing an existing Chrome tab is not a request to submit a form on it.
  if (chrome && options.requestedUrl === undefined) return status;
  const note = (message: string, current = status) => ({
    ...current,
    accountsNote: [status.accountsNote, message].filter(Boolean).join(" "),
  });
  const skipped = (reason: string) =>
    Effect.logInfo("Accounts profile check skipped; the tab is returned as opened.", {
      operation: options.operation,
      reason,
    }).pipe(Effect.as(status));
  return yield* Effect.gen(function* () {
    const invocation = scientInvocationForMcp(yield* requireThreadMcpCapability("preview"));
    const broker = yield* PreviewAutomationBroker;
    const tabProfile = status.tabs?.find((tab) => tab.tabId === tabId)?.profileId;
    const profileId = tabProfile ?? options.profileId;
    const persistent = yield* pageBinding(scope, {
      tabId,
      profileId,
      persistent: options.persistent,
    });
    if (
      !persistent ||
      ((chrome || persistent.scientPersistentKey) &&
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
    const raw = yield* invoke<unknown>("evaluate", { expression: profileDetectionScript }, tabId);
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
      result !== "sign-in" &&
      anySiteMatches(selected.details.sites, page.finalUrl) &&
      pageIdentityContradicts(selected.details.username, page.identity)
    )
      return note(selectedNote);
    if (result === "opens" && page.signOutLink && profileId !== undefined)
      yield* pageSignedIn(profileId, page).pipe(Effect.ignore, Effect.forkDetach);
    // On a computer that received this profile's sign-ins: a refused copy needs the user here.
    const copiedFrom =
      !chrome && tabProfile && (result === "sign-in" || page.signOutLink)
        ? yield* markNeedsYou(
            tabProfile,
            url,
            result === "sign-in" ? "refused" : "signed-in",
            DateTime.formatIso(yield* DateTime.now),
          )
        : undefined;
    // An address can name the Google account. A number (`/u/0`) only counts some browser's own order.
    const googleChoice =
      anySiteMatches([GOOGLE_SITE], requested) &&
      requested.searchParams.get("authuser")?.includes("@") === true;
    const decision = profileOpenDecision(result, {
      operation: options.operation,
      explicitProfile:
        chrome ||
        // A login autofill put into the page is no choice of profile.
        selected?.pinned === true ||
        googleChoice ||
        options.input?.profileId !== undefined,
      targetsExistingTab: options.targetsExistingTab || !!persistent.scientPersistentKey,
    });
    if (decision.action === "nothing") return status;
    // A person can take and return control while the page loads or another profile is checked.
    const stillCurrent = Effect.gen(function* () {
      if (status.control) {
        const current = yield* invoke<PreviewAutomationStatus>("status", {}, tabId);
        if (
          current.tabId !== tabId ||
          current.control?.generation !== status.control.generation ||
          current.control.owner === "human"
        )
          return false;
      }
      const now = yield* selectedPageLogin(scope, input, invocation.environmentId);
      // Autofill can put the saved login into the page meanwhile: it names one, it changes none.
      return now !== null && (!selected || now?.accountId === selected.accountId);
    });
    const interrupted = note(
      "Browser control or the selected login changed. Check the tab before continuing.",
    );
    if (!(yield* stillCurrent)) return interrupted;
    const profileName =
      status.profiles?.find((profile) => profile.id === profileId)?.name ??
      profileId ??
      "the current profile";
    // The saved sign-in for this page, once no signed-in profile can open it.
    const signInHere = Effect.gen(function* () {
      if (result !== "sign-in" || !isAutomaticSignInPage(url, page) || page.limited || googleChoice)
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
    if (decision.action === "note") {
      const signedIn = yield* signInHere;
      if (signedIn) return signedIn;
      if (selected || googleChoice)
        return note(
          `This page shows ${decision.problem} in ${profileName} for the ${selected?.pinned ? "pinned" : "selected"} sign-in. Check the account before continuing.`,
        );
      if (chrome)
        return note(
          `This page shows ${decision.problem} in ${profileName}. Check the sign-in in Chrome on this computer.`,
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
    const accounts = yield* AccountsService;
    const remember = (winner: BrowserProfileId, opened: string) =>
      accounts
        .chooseProfile({ threadId: scope.threadId, profileId: winner, url: opened, siteOnly: true })
        .pipe(Effect.ignore);
    // Google keeps several accounts in one profile: first try its others in this tab.
    for (const email of yield* otherGoogleAccounts(scope, url, profileId)) {
      if (!(yield* stillCurrent)) return interrupted;
      const asked = new URL(url);
      asked.searchParams.set("authuser", email);
      yield* invoke("navigate", { url: asked.href }, tabId);
      yield* invoke("accountWaitForLoad", {}, tabId);
      const seen = yield* decodeDetection(
        yield* invoke<unknown>("evaluate", { expression: profileDetectionScript }, tabId),
      );
      if (classifyProfilePage(asked.href, seen) !== "opens") continue;
      yield* remember(profileId, asked.href);
      const current = yield* invoke<PreviewAutomationStatus>("status", {}, tabId).pipe(
        Effect.orElseSucceed(() => status),
      );
      return note(
        pageIdentityContradicts(email, seen.identity)
          ? `Opened in ${profileName}. Check which account is signed in before continuing.`
          : `Opened as ${email} in ${profileName}.`,
        current,
      );
    }
    const found = yield* findProfiles(scope, invocation, url, {
      exclude: profileId,
      stopAtFirstOpen: true,
    });
    if (!(yield* stillCurrent)) return interrupted;
    const best = found.profiles.find((profile) => profile.profileId === found.best);
    if (!best)
      return (
        (yield* signInHere) ??
        refusedCopy ?? {
          ...status,
          accountsNote:
            "This page needs another account; no allowed browser profile can open it. Ask the user to sign in or to allow a profile in Settings → Accounts & secrets.",
        }
      );
    const { tabId: _tabId, ...openInput } = options.input ?? {};
    const opened = yield* withAccountUse(
      { ...scope, unattended: true },
      { type: "profile", profileId: best.profileId },
      "open-profile",
      broker.invoke<PreviewAutomationStatus>({
        scope: invocation,
        operation: "open",
        input: { ...openInput, url, profileId: best.profileId, reuseExistingTab: false },
      }),
    );
    if (!opened.tabId) return status;
    yield* remember(best.profileId, url);
    // The page that opened is evidence for the profile it opened in.
    const there = yield* invoke<unknown>(
      "evaluate",
      { expression: profileDetectionScript },
      opened.tabId,
    ).pipe(Effect.flatMap(decodeDetection), Effect.option);
    if (
      Option.isSome(there) &&
      there.value.signOutLink &&
      classifyProfilePage(url, there.value) === "opens"
    )
      yield* pageSignedIn(best.profileId, there.value).pipe(Effect.ignore, Effect.forkDetach);
    if (yield* stillCurrent)
      yield* invoke("close", {}, tabId).pipe(Effect.orElseSucceed(() => undefined));
    const current = yield* invoke<PreviewAutomationStatus>("status", {}, opened.tabId).pipe(
      Effect.orElseSucceed(() => opened),
    );
    return {
      ...current,
      accountsNote: `Opened in ${best.name}${best.email ? ` (${best.email})` : ""}: ${profileName} showed ${decision.problem}.`,
    };
  }).pipe(
    Effect.catch((error) => skipped(error._tag)),
    Effect.catchDefect(() => skipped("defect")),
  );
});
