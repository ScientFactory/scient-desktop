import { DEFAULT_BROWSER_PROFILE_ID } from "@t3tools/contracts/browserProfile";
import {
  defaultBrowserProfileRecord,
  type AccountSummary,
  type BrowserProfileRecord,
} from "@t3tools/contracts/scient/accounts";

import { siteUnder, sitesNest } from "@t3tools/shared/scientSiteMatch";

import { isGoogleSessionRow } from "./AccountDecisions.ts";

type Website = Extract<AccountSummary["details"], { readonly kind: "website" }>;
type Row = { readonly summary: AccountSummary };

const isMainRow = (
  summary: AccountSummary,
): summary is AccountSummary & {
  readonly details: Website;
} => summary.details.kind === "website" && summary.details.profileId === DEFAULT_BROWSER_PROFILE_ID;

/** Main's row for the same sign-in as `source`: its sites, and the same person where both say. */
export function mainRowFor<A extends Row>(accounts: ReadonlyArray<A>, source: AccountSummary) {
  if (source.details.kind !== "website") return undefined;
  const { sites, username } = source.details;
  const google = isGoogleSessionRow(source);
  return accounts.find(({ summary }) => {
    if (!isMainRow(summary) || !sitesNest(summary.details.sites, sites)) return false;
    const theirs = summary.details.username;
    return google
      ? isGoogleSessionRow(summary) && theirs === username
      : theirs === undefined || username === undefined || theirs === username;
  });
}

/**
 * A profile merged into Main: its rows name Main, except one Main already has for the same
 * sign-in, which the merge then ends, so Main never holds two.
 */
export function withRowsIntoMain<A extends Row>(accounts: ReadonlyArray<A>, profileId: string) {
  return accounts.map((account) => {
    const { details } = account.summary;
    if (details.kind !== "website" || details.profileId !== profileId) return account;
    if (mainRowFor(accounts, account.summary)) return account;
    return {
      ...account,
      summary: {
        ...account.summary,
        details: { ...details, profileId: DEFAULT_BROWSER_PROFILE_ID },
      },
    };
  });
}

/** Main's record with one more site the user signed out of. */
export function withSignedOutSite(profiles: ReadonlyArray<BrowserProfileRecord>, site: string) {
  const main =
    profiles.find((profile) => profile.profileId === DEFAULT_BROWSER_PROFILE_ID) ??
    defaultBrowserProfileRecord(DEFAULT_BROWSER_PROFILE_ID);
  return [
    ...profiles.filter((profile) => profile !== main),
    {
      ...main,
      main: {
        ...main.main,
        signedOutSites: [...new Set([...(main.main?.signedOutSites ?? []), site])],
        // Counted even for a site signed out before: a refresh decided earlier is stopped.
        signOuts: (main.main?.signOuts ?? 0) + 1,
      },
    },
  ];
}

/** A row recording a new sign-in in Main: an action, never a look. */
const signedInNow = (summary: AccountSummary, before: AccountSummary | undefined) =>
  summary.signIn?.state === "signed-in" &&
  summary.signIn.by === "action" &&
  before?.signIn?.at !== summary.signIn.at;

/** A real sign-in in Main clears its sites from the record of Accounts' sign-outs. */
export function withMainSignOutsCleared<
  S extends {
    readonly accounts: ReadonlyArray<Row>;
    readonly profiles: ReadonlyArray<BrowserProfileRecord>;
  },
>(before: S, next: S): S {
  const main = next.profiles.find((profile) => profile.profileId === DEFAULT_BROWSER_PROFILE_ID);
  const signedOutSites = main?.main?.signedOutSites;
  if (!main || !signedOutSites?.length) return next;
  const seen = next.accounts.flatMap(({ summary }) =>
    isMainRow(summary) &&
    signedInNow(
      summary,
      before.accounts.find((row) => row.summary.accountId === summary.accountId)?.summary,
    )
      ? summary.details.sites
      : [],
  );
  if (seen.length === 0) return next;
  const kept = signedOutSites.filter((site) => !seen.some((rowSite) => siteUnder(rowSite, site)));
  if (kept.length === signedOutSites.length) return next;
  const { signedOutSites: _, ...rest } = main.main ?? {};
  return {
    ...next,
    profiles: next.profiles.map((profile) =>
      profile === main
        ? { ...main, main: kept.length ? { ...rest, signedOutSites: kept } : rest }
        : profile,
    ),
  };
}
