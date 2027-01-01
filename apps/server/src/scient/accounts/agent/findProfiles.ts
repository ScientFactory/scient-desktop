import {
  INCOGNITO_BROWSER_PROFILE_ID,
  type BrowserProfileId,
} from "@t3tools/contracts/browserProfile";
import type { AccountsError } from "@t3tools/contracts/scient/accounts";
import type { PreviewAutomationStatus } from "@t3tools/contracts/previewAutomation";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { siteIdentities } from "@t3tools/shared/scientBrowserProfileChoice";
import { authorizationDecision } from "../AccountDecisions.ts";
import { AccountsService, fail, type AccountSessionScope } from "../AccountsService.ts";
import type { AgentInvocationContext } from "../../operations/AgentInvocationContext.ts";
import { PreviewAutomationBroker } from "../../../mcp/PreviewAutomationBroker.ts";
import { isChromeProfileId } from "../../browser/ChromeTabs.ts";
import { withAccountUse } from "./accountUse.ts";
import { previewInvoker } from "./broker.ts";
import { accountReadBindings } from "./persistentOpen.ts";
import {
  classifyProfilePage,
  MAX_PROFILE_CHECKS,
  type ProfileResult,
} from "./profileClassification.ts";
import { ProfileDetection, profileDetectionScript } from "./profileDetection.ts";
import {
  googleDetectionScript,
  googleRequest,
  googleSessionAvailable,
  showsGoogleAccount,
  googleAccountsOf,
  googleAccountUrl,
  googleOpened,
  type GoogleOpened,
} from "./googleAccounts.ts";

const decodeProfileDetection = Schema.decodeUnknownEffect(ProfileDetection);

export const findProfiles = Effect.fn("AccountsAgent.findProfiles")(function* (
  scope: AccountSessionScope,
  invocation: AgentInvocationContext["Service"],
  url: string,
  options: {
    profileIds?: readonly BrowserProfileId[] | undefined;
    exclude?: BrowserProfileId;
    stopAtFirstOpen?: boolean;
  } = {},
) {
  if (!invocation.capabilities.has("preview"))
    return yield* fail("denied", "Browser access is disabled for this session.");
  const requestedUrl = URL.parse(url);
  if (
    !requestedUrl ||
    requestedUrl.protocol !== "https:" ||
    requestedUrl.username ||
    requestedUrl.password
  )
    return yield* fail("invalid-input", "Choose an HTTPS URL without credentials.");
  const google = googleRequest(requestedUrl);
  if (google && !google.retry)
    return yield* fail(
      "invalid-input",
      "Use a Google document or app view without sign-in links or actions.",
    );
  const email = google?.email;
  const accounts = yield* AccountsService;
  const broker = yield* PreviewAutomationBroker;
  const bindings = yield* accountReadBindings(scope);
  const background = {
    updateCurrentTab: false,
    mapError: () => fail("unavailable", "The profile could not be checked."),
  };
  const status = yield* previewInvoker<AccountsError>(
    broker,
    invocation,
    background,
  )<PreviewAutomationStatus>("status", {});
  const session = yield* accounts.forSession(
    scope,
    status.profiles?.map((profile) => profile.id),
  );
  if (!session.agentAccess)
    return yield* fail("denied", "Agent access is disabled in Settings → Accounts & secrets.");
  const profiles: Array<{
    profileId: BrowserProfileId;
    name: string;
    email?: string;
    desktopMissed?: boolean;
    result: typeof ProfileResult.Type;
    /** The Google account the page showed it opened as, and the address naming it. */
    account?: string;
    /** The account asked for when the page showed none: unverified. */
    unverifiedAccount?: string;
    openUrl?: string;
  }> = [];
  const skipped: string[] = [];
  let profileWarning: string | undefined;
  // The site's identities go first, oldest first; the rest keep the browser's order.
  const identities = siteIdentities(session.accounts, url).map((identity) => identity.profileId);
  const rank = (id: string) => {
    const index = identities.indexOf(id);
    return index === -1 ? identities.length : index;
  };
  const available = status.profiles ?? [];
  // Never expand an explicit selection, even if all its IDs are stale or unavailable.
  const requested = options.profileIds && [...new Set(options.profileIds)];
  const candidates = requested
    ? requested.flatMap((id) => available.filter((profile) => profile.id === id))
    : [...available].sort((a, b) => rank(a.id) - rank(b.id));
  for (const profile of candidates) {
    const record = session.profiles.find((item) => item.profileId === profile.id);
    if (!record || profile.id === options.exclude || isChromeProfileId(profile.id)) continue;
    if (
      profile.incognito ||
      profile.id === INCOGNITO_BROWSER_PROFILE_ID ||
      authorizationDecision(session.agentAccess, record, scope).decision !== "allowed" ||
      profiles.length >= MAX_PROFILE_CHECKS
    ) {
      if (!requested) skipped.push(profile.name);
      continue;
    }
    // A closed desktop can still have a working server session. Report where each check ran.
    let desktopMissed = false;
    // A Google page is tried as each account the profile holds, in one tab.
    const asked = google
      ? googleAccountsOf(session, scope, profile.id, email).map((account) => ({
          account,
          url: googleAccountUrl(url, account),
        }))
      : [];
    if (email && !asked.length) continue;
    let opensAs: GoogleOpened | undefined;
    const persistent = yield* bindings.forProfile(profile.id);
    const invoke = previewInvoker<AccountsError>(broker, invocation, { ...background, persistent });
    const stillAllowed = googleSessionAvailable(scope, profile.id, email);
    // A host returning an existing or person-controlled tab never gives us a probe to close.
    const probe = (opened: PreviewAutomationStatus) =>
      opened.tabId &&
      !opened.tabId.startsWith("chrome:") &&
      opened.control?.owner !== "human" &&
      !opened.control?.intervention &&
      status.tabId !== opened.tabId &&
      !status.tabs?.some((tab) => tab.tabId === opened.tabId);
    const result = yield* withAccountUse(
      // A grant changed to Ask during discovery must never prompt.
      { ...scope, unattended: true },
      { type: "profile", profileId: profile.id },
      "open-profile",
      Effect.acquireUseRelease(
        Effect.gen(function* () {
          if (!(yield* stillAllowed))
            return yield* fail("denied", "Google session access changed.");
          return yield* accounts.admitProfileTab(
            profile.id,
            scope.threadId,
            invoke<PreviewAutomationStatus>("open", {
              url: asked[0]?.url ?? url,
              profileId: profile.id,
              open: false,
              reuseExistingTab: false,
            }),
          );
        }),
        (opened) =>
          Effect.gen(function* () {
            if (!opened.tabId || !probe(opened))
              return yield* fail("unavailable", "No browser tab is available for this profile.");
            if (
              email &&
              (opened.tabs?.find((tab) => tab.tabId === opened.tabId)?.profileId !== profile.id ||
                opened.download ||
                opened.loadError ||
                !(yield* stillAllowed))
            )
              return "error" as const;
            if (opened.profileWarning) {
              profileWarning ??= opened.profileWarning;
              desktopMissed = true;
            }
            const tabId = opened.tabId;
            const look = Effect.fn("AccountsAgent.findProfiles.look")(function* (pageUrl: string) {
              yield* invoke("accountWaitForLoad", {}, tabId);
              const raw = yield* invoke<unknown>(
                "evaluate",
                { expression: google ? googleDetectionScript : profileDetectionScript },
                tabId,
              );
              const page = yield* decodeProfileDetection(raw).pipe(
                Effect.mapError(() => fail("unavailable", "The profile could not be checked.")),
              );
              const result = classifyProfilePage(pageUrl, page);
              if (
                email &&
                result === "opens" &&
                (!showsGoogleAccount(requestedUrl, page, email) || !(yield* stillAllowed))
              )
                return { result: "error" as const };
              return { result, identity: page.identity };
            });
            if (asked.length === 0) return (yield* look(url)).result;
            let result: typeof ProfileResult.Type = "error";
            for (const [index, candidate] of asked.entries()) {
              if (index > 0) yield* invoke("navigate", { url: candidate.url }, tabId);
              const seen = yield* look(candidate.url);
              result = seen.result;
              if (result === "opens") {
                opensAs =
                  email && seen.identity
                    ? { account: seen.identity, openUrl: candidate.url }
                    : googleOpened(url, candidate.account, seen.identity);
                break;
              }
            }
            return result;
          }),
        (opened) =>
          opened.tabId && probe(opened) ? invoke<void>("close", {}, opened.tabId) : Effect.void,
      ),
      (result) => result !== "error",
    ).pipe(Effect.orElseSucceed(() => classifyProfilePage(url, undefined)));
    profiles.push({
      profileId: profile.id,
      name: profile.name,
      ...(desktopMissed ? { desktopMissed } : {}),
      ...(record.source?.email ? { email: record.source.email } : {}),
      result,
      ...opensAs,
    });
    if (options.stopAtFirstOpen && result === "opens") break;
  }
  const best = profiles.find((profile) => profile.result === "opens")?.profileId;
  const uncheckedProfileIds = requested?.filter(
    (id) => !profiles.some((profile) => profile.profileId === id),
  );
  return {
    profiles,
    ...(best === undefined ? {} : { best }),
    ...(profileWarning ? { profileWarning } : {}),
    ...(skipped.length ? { skipped } : {}),
    ...(uncheckedProfileIds?.length ? { uncheckedProfileIds } : {}),
  };
});
