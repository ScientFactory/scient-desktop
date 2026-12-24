import { DEFAULT_BROWSER_PROFILE_ID } from "@t3tools/contracts/browserProfile";
import type { AccountSummary } from "@t3tools/contracts/scient/accounts";
import { signInAddress } from "@t3tools/shared/scientAccountIdentity";
import { siteHost } from "@t3tools/shared/scientSiteMatch";

export type ProfileName = (profileId: string) => string | undefined;

export const profileIdOf = ({ details }: AccountSummary) =>
  details.kind === "website" ? (details.profileId ?? DEFAULT_BROWSER_PROFILE_ID) : undefined;

export const profileNameOf = (row: AccountSummary, profileName: ProfileName) => {
  const profileId = profileIdOf(row);
  return (profileId && (profileName(profileId) ?? profileId)) || "";
};

/**
 * What to say of `one` beside others that read the same: only what tells it from one of them, in
 * the order given, until none is left.
 */
export function tellApart<T>(
  one: T,
  alike: ReadonlyArray<T>,
  says: ReadonlyArray<(each: T) => string>,
): string {
  let left = alike;
  const said: string[] = [];
  for (const say of says) {
    const same = left.filter((other) => say(other) === say(one));
    if (same.length < left.length) said.push(say(one));
    left = same;
  }
  return said.filter(Boolean).join(" · ");
}

/** Finds what reads the same: everything of `all` with one label. */
export function alikeBy<T>(all: ReadonlyArray<T>, labelOf: (each: T) => string) {
  const byLabel = new Map<string, T[]>();
  for (const each of all) {
    const label = labelOf(each);
    const alike = byLabel.get(label);
    if (alike) alike.push(each);
    else byLabel.set(label, [each]);
  }
  return (label: string): ReadonlyArray<T> => byLabel.get(label) ?? [];
}

/** Where a saved sign-in is: its site, the address it signs in at there, then its profile. */
type Says = (row: AccountSummary) => string;
export const wherePlaces = (
  profileName: ProfileName,
): [site: Says, address: Says, profile: Says] => [
  ({ details }) => ("sites" in details ? siteHost(details.sites[0] ?? "") : ""),
  ({ details }) =>
    details.kind === "website" ? signInAddress(details).replace(/^https?:\/\//, "") : "",
  (row) => profileNameOf(row, profileName),
];
