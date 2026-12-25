import { DEFAULT_BROWSER_PROFILE_ID } from "@t3tools/contracts/browserProfile";
import type {
  AccountId,
  AccountSummary,
  AccountTaskPin,
  AccountsSnapshot,
} from "@t3tools/contracts/scient/accounts";
import { confirmedWays, serviceOf } from "@t3tools/shared/scientAccountIdentity";

import {
  alikeBy,
  profileIdOf,
  profileNameOf,
  tellApart,
  wherePlaces,
  type ProfileName,
} from "./tellApart";

/** One thing a task may run as: an account, by any sign-in into it, or one sign-in alone. */
export interface TaskAccountChoice {
  readonly value: string;
  readonly accountId: AccountId;
  readonly only: boolean;
  readonly username: string;
  readonly service: string;
  /** The sign-in's name, with what tells it from another that reads the same. */
  readonly place: string;
  readonly profile: string;
  /** With `only`: which sign-in. */
  readonly row: AccountSummary;
}

export const taskPinValue = ({ accountId, anyWay }: AccountTaskPin) =>
  accountId ? `${anyWay ? "any" : "only"}:${accountId}` : "unavailable";

/**
 * What a scheduled task can run as: sign-ins that say who they are, once per account, each
 * followed by its single sign-ins when it has several. The one it runs as now is always listed.
 */
export function taskAccountChoices(
  snapshot: Pick<AccountsSnapshot, "accounts" | "accountSets">,
  pin: AccountTaskPin | undefined,
  profileName: ProfileName,
): TaskAccountChoice[] {
  const rows = snapshot.accounts.filter(
    ({ details }) => details.kind === "website" && details.username?.trim(),
  );
  const rowOf = new Map<string, AccountSummary>(rows.map((row) => [row.accountId, row]));
  const waysOf = confirmedWays({ accounts: snapshot.accounts, sets: snapshot.accountSets });
  // The sign-in a run tries first: the one chosen before, one seen working, then Main's.
  const rank = (row: AccountSummary) =>
    Number(row.accountId === pin?.accountId) * 4 +
    Number(row.signIn?.state === "signed-in") * 2 +
    Number(profileIdOf(row) === DEFAULT_BROWSER_PROFILE_ID);
  const labelOf = (row: AccountSummary) =>
    JSON.stringify([row.name, row.details.kind === "website" && row.details.username]);
  const seen = new Set<string>();
  const groups = rows
    .flatMap((row) => {
      if (seen.has(row.accountId)) return [];
      const group = waysOf({ type: "account", accountId: row.accountId }).flatMap((way) =>
        way.type === "account" ? (rowOf.get(way.accountId) ?? []) : [],
      );
      for (const { accountId } of group) seen.add(accountId);
      const choice = (from: AccountSummary, only: boolean): TaskAccountChoice => ({
        value: `${only ? "only" : "any"}:${from.accountId}`,
        accountId: from.accountId,
        only,
        username: from.details.kind === "website" ? (from.details.username ?? "") : "",
        service: "sites" in from.details ? serviceOf(from.details.sites[0] ?? "") : "",
        place: from.name,
        profile: profileNameOf(from, profileName),
        row: from,
      });
      const first = group.reduce((best, each) => (rank(each) > rank(best) ? each : best), row);
      const single = group.filter(
        (each) => group.length > 1 || (pin && !pin.anyWay && pin.accountId === each.accountId),
      );
      return [[choice(first, false), ...single.map((each) => choice(each, true))]];
    })
    .sort(
      ([a], [b]) => a!.service.localeCompare(b!.service) || a!.username.localeCompare(b!.username),
    );
  const alikeOf = alikeBy(
    groups.map(([first]) => first!.row),
    labelOf,
  );
  const [site, address, profile] = wherePlaces(profileName);
  return groups.flatMap((group) =>
    group.map((choice) => {
      const alike = alikeOf(labelOf(choice.row)).filter((other) => other !== group[0]!.row);
      // One sign-in alone always says its profile.
      const where = choice.only
        ? [tellApart(choice.row, alike, [site, address]), choice.profile]
        : [tellApart(choice.row, alike, [site, address, profile])];
      return { ...choice, place: [choice.place, ...where].filter(Boolean).join(" · ") };
    }),
  );
}
