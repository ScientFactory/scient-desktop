/** The address that says whether an account is signed in, and as whom. */
import type { AccountSummary } from "@t3tools/contracts/scient/accounts";
import {
  OPEN_ATHENS_CHECK_PAGE,
  openAthensUniversity,
  universityDetails,
  universitySignInLink,
} from "@t3tools/shared/scientPaperLinks";

const siteUrl = (site: string) => (site.startsWith("https://") ? site : `https://${site}`);

export const openAthensRow = (account: Pick<AccountSummary, "details">) => {
  const university = universityDetails(account.details);
  return university !== undefined && openAthensUniversity(university);
};

/** Microsoft's sign-in hosts, for work or school accounts and for personal ones. */
const MICROSOFT_WORK =
  /^(?:https:\/\/)?(?:login\.microsoftonline\.com|login\.windows\.net|(?:[\w-]+\.)?office\.com|(?:[\w-]+\.)?microsoft365\.com|myaccount\.microsoft\.com)(?:\/|$)/iu;
const MICROSOFT_PERSONAL =
  /^(?:https:\/\/)?(?:login\.live\.com|account\.live\.com|account\.microsoft\.com)(?:\/|$)/iu;

/**
 * Where the account's session shows. Many sign-in pages stay up for a signed-in user. OpenAthens
 * says itself whether the person is signed in, so its universities are asked there, and no
 * journal is involved. A Microsoft account's sign-in page always lists it, so its own account page
 * is asked: it opens signed in, or sends the visitor to sign in, and the visit keeps it alive.
 */
export const checkAddress = (account: AccountSummary) => {
  const { details } = account;
  if (openAthensRow(account)) return OPEN_ATHENS_CHECK_PAGE;
  const university = universityDetails(details);
  if (university) return universitySignInLink(university);
  if (details.kind !== "website") return undefined;
  if (details.sites.some((site) => MICROSOFT_WORK.test(site)))
    return "https://myaccount.microsoft.com/";
  if (details.sites.some((site) => MICROSOFT_PERSONAL.test(site)))
    return "https://account.microsoft.com/";
  const site = details.sites[0];
  return site === undefined ? details.loginUrl : siteUrl(site);
};
