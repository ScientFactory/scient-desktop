import type { AccountId, AccountSummary } from "@t3tools/contracts/scient/accounts";
import { loginIndex } from "@t3tools/shared/scientAccountSignIn";
import { sharedSignInHost } from "@t3tools/shared/scientUniversityGroups";
import { getDomain } from "tldts";
import type { AccountsState } from "./AccountPersistence.ts";

/** A site with a failed or limited sign-in within this long gets no submit by itself. */
export const FAILURE_WINDOW_MS = 60 * 60_000;
/** The site a lockout is shared across: its registrable domain (an IP or bare host: itself). */
export const sharedSite = (site: string) => {
  const host = URL.parse(site.includes("://") ? site : `https://${site}`)?.hostname ?? site;
  return getDomain(host) ?? host;
};
/** A sign-in attempt in the person's tab answers once, within this long. */
export const ATTEMPT_FOR_MS = 30 * 60_000;

type HourState = Pick<AccountsState, "signInFailures" | "autoSubmits"> & {
  readonly accounts: ReadonlyArray<{ readonly summary: AccountSummary }>;
};

/**
 * Tab autofill's hour on `origin`'s registrable domain: a failed or limited sign-in of any login
 * there, else a submit by itself there not proven signed in.
 */
export const tabHour = (state: HourState, origin: string, atMs: number) => {
  const site = sharedSite(origin);
  const recent = (at: string) => atMs - Date.parse(at) < FAILURE_WINDOW_MS;
  if ((state.signInFailures ?? []).some((entry) => entry.site === site && recent(entry.at)))
    return "site-failed" as const;
  if (
    (state.autoSubmits ?? []).some(
      (entry) => entry.site === site && recent(entry.at) && entry.outcome !== "signed-in",
    )
  )
    return "site-busy" as const;
  return undefined;
};

const push = <K, V>(map: Map<K, V[]>, key: K, value: V) => {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
};

/**
 * The hour that holds each login's sign-ins by itself, and when it ends: a failed sign-in of the
 * login since its newest success, or a network-level limit any login met on its sites' registrable
 * domains, never on a sign-in host many organizations share; and the login's own submit by itself
 * in a tab not settled, for ATTEMPT_FOR_MS. Built once per state, then one lookup per login.
 */
export const loginHours = (state: HourState, atMs: number) => {
  const none = (_accountId: AccountId) => undefined;
  const failures = (state.signInFailures ?? []).flatMap((entry) => {
    const until = Date.parse(entry.at) + FAILURE_WINDOW_MS;
    return until > atMs ? [{ ...entry, until }] : [];
  });
  const submits = (state.autoSubmits ?? []).flatMap((entry) => {
    const until = Date.parse(entry.at) + ATTEMPT_FOR_MS;
    return until > atMs && entry.outcome !== "signed-in" ? [{ ...entry, until }] : [];
  });
  if (failures.length === 0 && submits.length === 0) return none;
  const rows = state.accounts.map((row) => row.summary);
  const { keyOf, of } = loginIndex(rows);
  const byId = new Map(rows.map((row) => [row.accountId, row]));
  const owner = new Map(rows.map((row) => [row.accountId, keyOf(row)]));
  // Copies regroup and their key moves: a failure is its row's login while the row is there.
  const failedKey = (entry: (typeof failures)[number]) =>
    (entry.accountId === undefined ? undefined : owner.get(entry.accountId)) ?? entry.key;
  const own = new Map<string, Array<{ at: string; until: number }>>();
  const limits = new Map<string, Array<{ key: string | undefined; until: number }>>();
  for (const entry of failures) {
    const key = failedKey(entry);
    if (key !== undefined) push(own, key, entry);
    if (entry.outcome === "limited" && !sharedSignInHost(entry.site))
      push(limits, entry.site, { key, until: entry.until });
  }
  const busy = new Map<string, Array<{ at: string; until: number }>>();
  for (const entry of submits) {
    const key = owner.get(entry.accountId);
    if (key !== undefined) push(busy, key, entry);
  }
  return (accountId: AccountId) => {
    const account = byId.get(accountId);
    if (account?.details.kind !== "website") return undefined;
    const key = keyOf(account);
    const { newest } = of(account);
    const since = newest?.state === "signed-in" ? Date.parse(newest.at) : Number.NEGATIVE_INFINITY;
    const failed = (own.get(key) ?? [])
      .filter((entry) => Date.parse(entry.at) >= since)
      .map((entry) => entry.until);
    for (const domain of new Set(account.details.sites.map(sharedSite)))
      for (const limit of limits.get(domain) ?? []) if (limit.key !== key) failed.push(limit.until);
    const waiting = (busy.get(key) ?? [])
      .filter((entry) => Date.parse(entry.at) >= since)
      .map((entry) => entry.until);
    // Both hold it until both end: the row names the later end.
    if (failed.length)
      return { block: "site-failed" as const, until: Math.max(...failed, ...waiting) };
    return waiting.length
      ? { block: "site-busy" as const, until: Math.max(...waiting) }
      : undefined;
  };
};
