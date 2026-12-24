import {
  DEFAULT_BROWSER_PROFILE_ID,
  type AccountId,
  type AccountSummary,
  type AccountTaskPin,
  type AccountsSnapshot,
} from "@t3tools/contracts";
import { confirmedWays, serviceOf, signInAddress } from "@t3tools/shared/scientAccountIdentity";
import { siteHost } from "@t3tools/shared/scientSiteMatch";

/** One thing a task may run as: an account, by any sign-in into it, or one sign-in alone. */
export interface TaskAccountChoice {
  readonly value: string;
  readonly accountId: AccountId;
  readonly only: boolean;
  readonly username: string;
  readonly service: string;
  /** Where that username is: the sign-in's name, with its site when another reads the same. */
  readonly place: string;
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
    Number(
      row.details.kind === "website" &&
        (row.details.profileId ?? DEFAULT_BROWSER_PROFILE_ID) === DEFAULT_BROWSER_PROFILE_ID,
    );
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
  const rowsOf = groups.map(([first]) => first!.row);
  return groups.flatMap((group, index) => {
    const row = rowsOf[index]!;
    const alike = rowsOf.filter((other) => other !== row && labelOf(other) === labelOf(row));
    if (alike.length === 0) return group;
    // Two tenants of one site differ only by where they sign in.
    const where = alike.some((other) => siteName(other) === siteName(row)) ? addressOf : siteName;
    return group.map((choice) => ({ ...choice, place: `${choice.place} · ${where(choice.row)}` }));
  });
}

const addressOf = ({ details }: AccountSummary) =>
  details.kind === "website" ? signInAddress(details).replace(/^https?:\/\//, "") : "";

const siteName = ({ details }: AccountSummary) =>
  "sites" in details ? siteHost(details.sites[0] ?? "") : "";
