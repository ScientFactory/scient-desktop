import { GOOGLE_SITE, type AccountSummary } from "@t3tools/contracts/scient/accounts";
import { anySiteMatches } from "@t3tools/shared/scientSiteMatch";

/** Accounts one profile tries for a Google page; a profile rarely holds more that matter. */
const GOOGLE_ACCOUNTS_PER_PROFILE = 3;

export const isGooglePage = (url: string | URL) => anySiteMatches([GOOGLE_SITE], url);

/**
 * The address asking Google for one account. A `/u/N` path counts only some browser's own order
 * of its accounts, so it gives way to the address naming the account.
 */
export function googleAccountUrl(url: string, email: string) {
  const asked = new URL(url);
  asked.pathname = asked.pathname.replace(/\/u\/\d+(?=\/|$)/u, "") || "/";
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
  accounts: ReadonlyArray<Pick<AccountSummary, "details" | "signIn" | "createdAt">>,
  profileId: string,
) {
  return accounts
    .flatMap(({ details, signIn, createdAt }) =>
      details.kind === "website" &&
      details.profileId === profileId &&
      details.sites.includes(GOOGLE_SITE) &&
      details.username !== undefined &&
      signIn?.state === "signed-in"
        ? [{ email: details.username, createdAt }]
        : [],
    )
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .map(({ email }) => email)
    .slice(0, GOOGLE_ACCOUNTS_PER_PROFILE);
}
