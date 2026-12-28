import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PreviewTabId } from "@t3tools/contracts/preview";
import { pageIdentityContradicts } from "@t3tools/shared/scientAccountSignIn";
import { anySiteMatches } from "@t3tools/shared/scientSiteMatch";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { authorizationDecision, isGoogleSessionRow } from "../AccountDecisions.ts";
import { AccountsService, fail, type AccountSessionScope } from "../AccountsService.ts";
import { pinBinds, pinInUse, stillPinned, UNKNOWN_RUN } from "../taskPinRules.ts";
import { googleAccountUrl } from "./googleAccounts.ts";
import { ProfileDetection } from "./profileDetection.ts";

export const wrongPinnedAccount = () =>
  fail(
    "denied",
    "This page shows a different account. Open the page with the scheduled task's pinned sign-in.",
  );

// Use the way checked for this run, including its profile. Never send an address to a URL
// just because it contains a Google link or redirects to a Google sign-in.
const pinnedWebsite = Effect.fn("AccountsAgent.pinnedWebsite")(function* (
  scope: AccountSessionScope,
  environmentId: EnvironmentId,
  profileId: string | undefined,
) {
  if (!scope.scheduledTaskId || scope.scheduledTaskId === UNKNOWN_RUN) return;
  const accounts = yield* AccountsService;
  const saved = yield* accounts.taskPinOf(scope.scheduledTaskId);
  if (!saved) return;
  const changed = fail(
    "denied",
    "This task's pinned sign-in is no longer available. Check its account before continuing.",
  );
  if (saved === "unreadable" || !pinBinds(saved, scope.projectId)) return yield* changed;
  const pin = saved.using ? pinInUse(saved, yield* accounts.snapshot) : saved;
  if (!pin || pin.environmentId !== environmentId || pin.profileId !== profileId)
    return yield* changed;
  const session = yield* accounts.forSession(scope);
  const row = session.accounts.find((item) => item.accountId === pin.accountId);
  if (!stillPinned(pin, row) || row.details.kind !== "website") return yield* changed;
  if (authorizationDecision(session.agentAccess, row.controls, scope).decision !== "allowed")
    return yield* changed;
  return { sites: row.details.sites, username: pin.username, google: isGoogleSessionRow(row) };
});

const googleApps = new Set([
  "calendar.google.com",
  "docs.google.com",
  "drive.google.com",
  "mail.google.com",
  "meet.google.com",
  "scholar.google.com",
]);

export const pinnedPageUrl = Effect.fn("AccountsAgent.pinnedPageUrl")(function* (
  scope: AccountSessionScope,
  environmentId: EnvironmentId,
  profileId: string | undefined,
  url: string,
) {
  if (!scope.scheduledTaskId) return url;
  const page = URL.parse(url);
  if (
    !page ||
    page.protocol !== "https:" ||
    page.port ||
    page.username ||
    page.password ||
    !googleApps.has(page.hostname)
  )
    return url;
  const login = yield* pinnedWebsite(scope, environmentId, profileId);
  return login?.google ? googleAccountUrl(url, login.username) : url;
});

const readPage = Schema.decodeUnknownEffect(ProfileDetection);

// An open may have failed, or the account may have changed since the open. Check the page
// again before driving a pinned tab. A page that names nobody is not evidence of a mismatch.
export const checkPinnedPage = Effect.fn("AccountsAgent.checkPinnedPage")(function* (
  scope: AccountSessionScope,
  environmentId: EnvironmentId,
  tab: {
    readonly tabId: PreviewTabId;
    readonly profileId?: string | undefined;
    readonly url?: string | null | undefined;
  },
  inspect: Effect.Effect<
    unknown,
    import("@t3tools/contracts/previewAutomation").PreviewAutomationError
  >,
) {
  if (!scope.scheduledTaskId || !tab.url || tab.tabId.startsWith("chrome:")) return;
  const login = yield* pinnedWebsite(scope, environmentId, tab.profileId);
  if (!login || !anySiteMatches(login.sites, tab.url)) return;
  const page = yield* readPage(yield* inspect).pipe(
    Effect.mapError(() =>
      fail(
        "denied",
        "Scient couldn't check the pinned account on this page. Try again once it loads.",
      ),
    ),
  );
  if (
    anySiteMatches(login.sites, page.finalUrl) &&
    pageIdentityContradicts(login.username, page.identity)
  )
    return yield* wrongPinnedAccount();
});
