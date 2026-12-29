import * as Effect from "effect/Effect";
import { GOOGLE_SITE } from "@t3tools/contracts/scient/accounts";
import { anySiteMatches } from "@t3tools/shared/scientSiteMatch";
import { pageIdentityMatches } from "@t3tools/shared/scientAccountSignIn";
import { authorizationDecision, isGoogleSessionRow } from "../AccountDecisions.ts";
import {
  AccountsService,
  type AccountSessionScope,
  type SessionAccounts,
} from "../AccountsService.ts";
import { UNKNOWN_RUN } from "../taskPinRules.ts";
import { onSignOutSites } from "../signOuts.ts";
import { profileDetectionScript, type ProfileDetection } from "./profileDetection.ts";

/** Accounts one profile tries for a Google page; a profile rarely holds more that matter. */
const GOOGLE_ACCOUNTS_PER_PROFILE = 3;

export const isGooglePage = (url: string | URL) => {
  const page = URL.parse(String(url));
  if (!page) return false;
  page.hostname = page.hostname.replace(/\.$/u, "");
  return anySiteMatches([GOOGLE_SITE], page);
};

// Only ordinary views can be replayed. An app host can also serve actions, OAuth callbacks,
// exports and one-use links. Unknown paths, parameters and fragments stay in the original tab.
const views = new Map([
  [
    "docs.google.com",
    /^\/(?:document|spreadsheets|presentation|drawings|forms)(?:\/d\/[\w-]+(?:\/(?:edit|view|preview|viewform))?)?\/?$|^\/forms\/d\/e\/[\w-]+\/viewform\/?$/u,
  ],
  [
    "drive.google.com",
    /^\/(?:drive(?:\/(?:home|recent|starred|my-drive|shared-with-me|folders\/[\w-]+))?|file\/d\/[\w-]+\/(?:view|preview))?\/?$/u,
  ],
  ["mail.google.com", /^\/(?:mail\/?)?$/u],
  [
    "calendar.google.com",
    /^\/(?:calendar(?:\/r(?:\/(?:day|week|month|year|agenda)(?:\/\d{4}\/\d{1,2}\/\d{1,2})?)?)?\/?)?$/u,
  ],
  ["meet.google.com", /^\/$/u],
  ["scholar.google.com", /^\/(?:scholar|citations)?$/u],
  ["colab.research.google.com", /^\/(?:drive\/[\w-]+)?\/?$/u],
  ["console.cloud.google.com", /^\/(?:home\/dashboard|welcome)?\/?$/u],
  ["notebooklm.google.com", /^\/(?:notebook\/[\w-]+)?\/?$/u],
  ["classroom.google.com", /^\/(?:h|c\/[\w-]+)?\/?$/u],
  ["keep.google.com", /^\/$/u],
  ["www.google.com", /^\/(?:search)?$/u],
]);

const withoutAccountNumber = (page: URL) => page.pathname.replace(/\/u\/\d+(?=\/|$)/u, "") || "/";

export function googleRequest(page: URL) {
  const host = page.hostname.replace(/\.$/u, "");
  if (host !== GOOGLE_SITE && !host.endsWith(".google.com")) return;
  const selectors = page.searchParams.getAll("authuser");
  const choice = selectors[0];
  const email = choice && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/u.test(choice) ? choice : undefined;
  const retry =
    isGooglePage(page) &&
    selectors.length <= 1 &&
    (!selectors.length || !!email || /^\d+$/u.test(choice ?? "")) &&
    views.get(host)?.test(withoutAccountNumber(page)) === true &&
    [...page.searchParams.keys()].every(
      (key) =>
        /^(authuser|usp|hl|gid|range|tab|resourcekey|ouid|rtpof|sd|q)$/u.test(key) ||
        (host === "scholar.google.com" && /^(user|oi|cstart|pagesize)$/u.test(key)) ||
        (host === "console.cloud.google.com" && key === "project"),
    ) &&
    (!page.hash ||
      (host === "mail.google.com"
        ? /^#(?:(?:inbox|sent|starred|all|drafts)(?:\/[\w-]+)?|(?:label|search)\/[\w%+.-]+)$/u.test(
            page.hash,
          )
        : host === "keep.google.com"
          ? /^#(?:home|archive|NOTE\/[\w-]+)$/u.test(page.hash)
          : host === "colab.research.google.com"
            ? /^#scrollTo=[\w-]+$/u.test(page.hash)
            : /^#(?:gid|range|heading|bookmark|slide|tab)=[\w.:%-]+(?:&(?:gid|range)=[\w.:%-]+)*$/u.test(
                page.hash,
              )));
  return { email, retry };
}

// In an addressed request a generic login meta tag or hidden account button is not evidence.
export const googleDetectionScript = String.raw`(() => {
  const page = ${profileDetectionScript};
  const buttons = Array.from(document.querySelectorAll('a[href^="https://accounts.google.com/SignOutOptions"][aria-label]'))
    .filter(a => new URL(a.href).pathname === "/SignOutOptions" &&
      a.checkVisibility({ opacityProperty: true, visibilityProperty: true }));
  const addresses = buttons.length === 1
    ? buttons[0].getAttribute("aria-label").match(/[^\s()<>@]+@[^\s()<>@]+\.[^\s()<>@]+/g)
    : undefined;
  const unique = new Set(addresses?.map(address => address.toLowerCase()));
  return { ...page, identity: unique.size === 1 ? addresses[0] : undefined };
})()`;

export function showsGoogleAccount(requested: URL, page: ProfileDetection, email: string) {
  return (
    URL.parse(page.finalUrl)?.origin === requested.origin &&
    !page.limited &&
    (page.status === undefined || page.status < 400) &&
    pageIdentityMatches(email, page.identity)
  );
}

/**
 * The address asking Google for one account. A `/u/N` path counts only some browser's own order
 * of its accounts, so it gives way to the address naming the account.
 */
export function googleAccountUrl(url: string, email: string) {
  const asked = new URL(url);
  asked.pathname = withoutAccountNumber(asked);
  asked.searchParams.set("authuser", email);
  return asked.href;
}

/**
 * What Google opened a page as. Only the page's own account button names the account: Google can
 * ignore `authuser` and open the file as another of the profile's accounts, and a page that shows
 * none proves nothing about the one asked for.
 */
export type GoogleOpened =
  | { readonly account: string; readonly openUrl: string }
  | { readonly unverifiedAccount: string; readonly openUrl: string };

export function googleOpened(url: string, asked: string, shown: string | undefined): GoogleOpened {
  return shown
    ? { account: shown, openUrl: googleAccountUrl(url, shown) }
    : { unverifiedAccount: asked, openUrl: googleAccountUrl(url, asked) };
}

/** The note for a Google page that opened in `profile`, naming only an account the page showed. */
export const googleOpenedNote = (
  profile: string,
  opened: {
    readonly account?: string | undefined;
    readonly unverifiedAccount?: string | undefined;
  },
) =>
  opened.account
    ? `Opened as ${opened.account} in ${profile}.`
    : `Opened in ${profile}, asking Google for ${opened.unverifiedAccount}; the page doesn't show which account is signed in. Check it before acting.`;

/**
 * The Google accounts a profile holds that Google last said it accepts, oldest first: each
 * profile's own `ListAccounts` answer, as Accounts keeps it.
 */
export function googleAccountsOf(
  session: SessionAccounts,
  scope: AccountSessionScope,
  profileId: string,
  requested?: string,
) {
  const profile = session.profiles.find((item) => item.profileId === profileId);
  if (!profile || authorizationDecision(session.agentAccess, profile, scope).decision !== "allowed")
    return [];
  const accounts = session.accounts.flatMap((row) =>
    row.details.kind === "website" &&
    row.details.profileId === profileId &&
    row.details.username &&
    isGoogleSessionRow(row) &&
    row.signIn?.state === "signed-in" &&
    authorizationDecision(session.agentAccess, row.controls, scope).decision === "allowed"
      ? [{ email: row.details.username, createdAt: row.createdAt }]
      : [],
  );
  // An exact request isn't subject to the limit on guesses. Keep the address as supplied.
  if (requested)
    return accounts.some(({ email }) => pageIdentityMatches(requested, email)) ? [requested] : [];
  return accounts
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .map(({ email }) => email)
    .slice(0, GOOGLE_ACCOUNTS_PER_PROFILE);
}

export const googleSignOut = (accounts: AccountsService["Service"], profileId: string) =>
  accounts.signedOut.pipe(
    Effect.map((entries) =>
      entries.some(
        (entry) => entry.profileId === profileId && onSignOutSites([GOOGLE_SITE], [entry.site]),
      ),
    ),
  );

// Profile permission alone cannot establish that the addressed session is still available.
export const googleSessionAvailable = Effect.fn("AccountsAgent.googleSessionAvailable")(function* (
  scope: AccountSessionScope,
  profileId: string,
  email: string | undefined,
) {
  if (!email) return true;
  if (scope.scheduledTaskId === UNKNOWN_RUN) return false;
  const accounts = yield* AccountsService;
  if (yield* googleSignOut(accounts, profileId)) return false;
  if (scope.scheduledTaskId && (yield* accounts.taskPinOf(scope.scheduledTaskId))) return false;
  const session = yield* accounts.forSession(scope, [profileId]);
  return googleAccountsOf(session, scope, profileId, email).length > 0;
});
