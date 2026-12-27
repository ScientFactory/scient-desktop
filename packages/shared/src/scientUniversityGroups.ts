import {
  BrowserProfileId,
  DEFAULT_BROWSER_PROFILE_ID,
  INCOGNITO_BROWSER_PROFILE_ID,
} from "@t3tools/contracts/browserProfile";
import type { BrowserProfileRecord, AccountSummary } from "@t3tools/contracts/scient/accounts";
import {
  libraryLink,
  openAthensUniversity,
  universitiesOf,
  universityDetails,
} from "./scientPaperLinks.ts";
import { siteMatchesUrl, siteOf } from "./scientSiteMatch.ts";
import { parseUrl } from "./url.ts";

/** Hosts many universities sign in through: they never tie two rows together. */
const SHARED_HOST =
  /(?:^|\.)(?:google\.com|microsoftonline\.com|microsoft\.com|live\.com|openathens\.net|oclc\.org)$/u;

/** A sign-in host many organizations share (`login.microsoftonline.com`): it holds none for another. */
export const sharedSignInHost = (host: string) => SHARED_HOST.test(host.toLowerCase());

/** A host a stored site names, when it is a real public host name. */
const hostOf = (site: string) => {
  const host = (
    site.includes("://") ? parseUrl(site)?.hostname : site.split("/")[0]
  )?.toLowerCase();
  return host && /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/u.test(host) ? host : undefined;
};

const under = (host: string, domain: string) => siteMatchesUrl(domain, `https://${host}`);

/** One username at one university: its rows are copies and routes, each with its own sessions. */
export interface UniversityMembership {
  readonly username: string | undefined;
  readonly rows: ReadonlyArray<AccountSummary>;
}

/** One university as the person sees it. A view over stored rows, which never change for it. */
export interface UniversityGroup {
  /** The first row's id: stable while that row exists. */
  readonly key: string;
  readonly name: string;
  readonly domain: string | undefined;
  readonly rows: ReadonlyArray<AccountSummary>;
  readonly memberships: ReadonlyArray<UniversityMembership>;
}

/** What ties a row to its university: its directory entity, its domain and its library's host. */
function ties(account: AccountSummary) {
  const details = universityDetails(account.details);
  if (!details) return { entity: undefined, domains: [], host: undefined };
  const link = details.proxyUrl ? libraryLink(details.proxyUrl) : undefined;
  const domains = [
    details.institution && hostOf(details.institution.domain),
    link?.kind === "openathens" ? link.domain : undefined,
  ].filter((domain): domain is string => domain !== undefined && !SHARED_HOST.test(domain));
  const host = link?.kind === "proxy" && !SHARED_HOST.test(link.host) ? link.host : undefined;
  return { entity: details.institution?.entityId, domains, host };
}

/**
 * Rows for the same university, grouped: the same directory entity, the same domain (a library
 * host under it included) or the same library host. Directory rows lead, as `universitiesOf` orders.
 */
export function universityGroups(
  accounts: ReadonlyArray<AccountSummary>,
): ReadonlyArray<UniversityGroup> {
  const rows = universitiesOf(accounts);
  const tied = rows.map(ties);
  const allDomains = tied.flatMap(({ domains }) => domains);
  const keysOf = (index: number) => {
    const { entity, domains, host } = tied[index]!;
    return [
      ...(entity ? [`entity:${entity}`] : []),
      ...domains.map((domain) => `domain:${domain}`),
      ...(host ? [`host:${host}`] : []),
      ...(host ? allDomains.filter((domain) => under(host, domain)) : []).map(
        (domain) => `domain:${domain}`,
      ),
    ];
  };
  const parent = rows.map((_, index) => index);
  const root = (index: number): number =>
    parent[index] === index ? index : (parent[index] = root(parent[index]!));
  const owner = new Map<string, number>();
  rows.forEach((_, index) => {
    for (const key of keysOf(index)) {
      const seen = owner.get(key);
      if (seen === undefined) owner.set(key, index);
      else parent[Math.max(root(seen), root(index))] = Math.min(root(seen), root(index));
    }
  });
  const byRoot = new Map<number, AccountSummary[]>();
  rows.forEach((row, index) => byRoot.set(root(index), [...(byRoot.get(root(index)) ?? []), row]));
  return [...byRoot.entries()].map(([index, members]) => {
    const lead = members[0]!;
    const institution = members
      .map((row) => universityDetails(row.details)?.institution)
      .find(Boolean);
    return {
      key: lead.accountId,
      name: lead.name,
      domain: institution?.domain ?? tied[index]!.domains[0] ?? tied[index]!.host,
      rows: members,
      memberships: membershipsOf(members),
    };
  });
}

const usernameOf = (row: AccountSummary) =>
  row.details.kind === "website" ? row.details.username?.toLowerCase() : undefined;

/** One membership per username; rows that name no one join the only named one there is. */
function membershipsOf(rows: ReadonlyArray<AccountSummary>): ReadonlyArray<UniversityMembership> {
  const named = [...new Set(rows.map(usernameOf).filter((name) => name !== undefined))];
  const sole = named.length === 1 ? named[0] : undefined;
  const memberships = new Map<string | undefined, AccountSummary[]>();
  for (const row of rows) {
    const username = usernameOf(row) ?? sole;
    memberships.set(username, [...(memberships.get(username) ?? []), row]);
  }
  return [...memberships].map(([username, members]) => ({ username, rows: members }));
}

/**
 * Each university row's membership as one key, for one attempt at a time and one fallback a day:
 * its university (the group's domain, else its first row) and the membership's username, compared
 * as memberships compare them. Every route and copy of one membership shares it.
 */
export function membershipKeys(accounts: ReadonlyArray<AccountSummary>) {
  const keys = new Map<string, string>();
  for (const group of universityGroups(accounts)) {
    const university = group.domain ? siteOf(group.domain) : group.key;
    for (const { username, rows } of group.memberships)
      for (const row of rows) keys.set(row.accountId, `university|${university}|${username ?? ""}`);
  }
  return keys;
}

/** Journal routing may use another profile's institution, never its browser session.
 * A local membership (including a signed-out one) takes precedence over a shared one.
 * `restores`: a session that ended and may be opened again counts too, but only at a university
 * with no open session, so it never makes the choice between memberships ambiguous.
 */
export function browsingUniversities(
  accounts: ReadonlyArray<AccountSummary>,
  profiles: ReadonlyArray<BrowserProfileRecord>,
  profileId: string,
  restores?: (row: AccountSummary) => boolean,
): ReadonlyArray<AccountSummary> {
  const open = (row: AccountSummary) => row.signIn?.state === "signed-in";
  return universityGroups(accounts).flatMap((group) => {
    const inProfile = (eligible: (row: AccountSummary) => boolean) =>
      membershipsInProfile(group, profiles, profileId, eligible);
    const signedIn = inProfile(open);
    const found = signedIn.length || !restores ? signedIn : inProfile(restores);
    return found.length === 1 ? found[0]! : [];
  });
}

/** The group's eligible rows this profile may use: its own as one entry, else one per membership. */
function membershipsInProfile(
  group: UniversityGroup,
  profiles: ReadonlyArray<BrowserProfileRecord>,
  profileId: string,
  eligible: (row: AccountSummary) => boolean,
): ReadonlyArray<ReadonlyArray<AccountSummary>> {
  if (profileId === INCOGNITO_BROWSER_PROFILE_ID) return [];
  const profile = profiles.find((row) => row.profileId === profileId);
  if (profile?.retired || profile?.removed) return [];
  const here = group.rows.filter((row) => profileOf(row) === profileId);
  const candidates = here.length
    ? [here.filter(eligible)]
    : group.memberships.map(({ rows }) =>
        rows.filter((row) => {
          const details = universityDetails(row.details);
          if (!details || !eligible(row) || details.oneSession) return false;
          const scope = details.universityProfiles;
          if (scope === "all") return true;
          if (scope !== "matching") return scope?.includes(profileId) === true;
          // Neither a profile label nor a university email domain identifies the member.
          const email = usernameOf(row);
          if (!email?.includes("@") || profile?.source?.email?.toLowerCase() !== email)
            return false;
          return !profiles.some(
            (other) =>
              !other.retired &&
              !other.removed &&
              other.profileId !== profileId &&
              other.source?.email?.toLowerCase() === email,
          );
        }),
      );
  return candidates.filter((rows) => rows.length > 0);
}

/** The group that holds a row. */
export const groupOf = (groups: ReadonlyArray<UniversityGroup>, accountId: string) =>
  groups.find((group) => group.rows.some((row) => row.accountId === accountId));

/**
 * What a university's Sign out clears in one profile: a host on one of its own sites clears that
 * site, any other host only itself (`inSignOutTarget`). Never Google, Microsoft or OCLC; OpenAthens
 * only for an OpenAthens university no other membership in the profile (`others`) shares.
 */
export function signOutHosts(
  rows: ReadonlyArray<AccountSummary>,
  others: ReadonlyArray<AccountSummary> = [],
): ReadonlyArray<string> {
  const universities = rows.flatMap((row) => {
    const details = universityDetails(row.details);
    return details ? [{ details, ...ties(row) }] : [];
  });
  const own = new Set(
    universities.flatMap(({ details, domains }) => [
      ...domains.map(siteOf),
      // A site a row names as itself, as old library rows name the university's domain.
      ...details.sites.flatMap((site) => {
        const host = !site.includes("://") ? hostOf(site) : undefined;
        return host && siteOf(host) === host ? [host] : [];
      }),
    ]),
  );
  const targets = new Set<string>();
  for (const { details, domains, host } of universities)
    for (const named of [...domains, host, ...details.sites.map(hostOf)]) {
      if (!named || SHARED_HOST.test(siteOf(named))) continue;
      targets.add(own.has(siteOf(named)) ? siteOf(named) : named);
    }
  const openAthens = (row: AccountSummary) => {
    const details = universityDetails(row.details);
    return details !== undefined && openAthensUniversity(details);
  };
  if (rows.some(openAthens) && !others.some(openAthens)) targets.add("openathens.net");
  return [...targets];
}

/** The membership a row belongs to: its university's rows for one person. */
export const universityMembership = (accounts: ReadonlyArray<AccountSummary>, accountId: string) =>
  groupOf(universityGroups(accounts), accountId)?.memberships.find(({ rows }) =>
    rows.some((row) => row.accountId === accountId),
  );

const profileOf = (row: AccountSummary) =>
  BrowserProfileId.make(
    ("profileId" in row.details ? row.details.profileId : undefined) ?? DEFAULT_BROWSER_PROFILE_ID,
  );

/** The university rows a profile uses, its own or another's shared with it, whatever their state. */
const usedInProfile = (
  groups: ReadonlyArray<UniversityGroup>,
  profiles: ReadonlyArray<BrowserProfileRecord>,
  profileId: string,
) =>
  groups.flatMap((group) => {
    // Sign out also covers a session whose primary connection has expired or is on hold.
    const found = membershipsInProfile(group, profiles, profileId, () => true);
    return found.length === 1 ? found[0]! : [];
  });

/** What signing a membership out clears in one profile, other memberships used there kept. */
export const signOutHostsIn = (
  rows: ReadonlyArray<AccountSummary>,
  all: ReadonlyArray<AccountSummary>,
  profiles: ReadonlyArray<BrowserProfileRecord>,
  profileId: string,
) =>
  signOutHosts(
    rows,
    usedInProfile(universityGroups(all), profiles, profileId).filter(
      (other) => !rows.some((row) => row.accountId === other.accountId),
    ),
  );

/** Clear the membership in every enabled profile, preserving other memberships' shared hosts. */
export function signOutTargets(
  rows: ReadonlyArray<AccountSummary>,
  all: ReadonlyArray<AccountSummary>,
  profiles: ReadonlyArray<BrowserProfileRecord>,
) {
  const groups = universityGroups(all);
  const own = new Set(rows.map((row) => row.accountId));
  const profileIds = new Set([
    ...rows.map(profileOf),
    DEFAULT_BROWSER_PROFILE_ID,
    ...profiles.map((profile) => profile.profileId),
    ...rows.flatMap((row) => {
      const scope = universityDetails(row.details)?.universityProfiles;
      return typeof scope === "string" ? [] : (scope ?? []);
    }),
  ]);
  return [...profileIds].flatMap((profileId) => {
    const inProfile = usedInProfile(groups, profiles, profileId);
    const clearing = inProfile.filter((row) => own.has(row.accountId));
    if (!clearing.length) return [];
    const others = inProfile.filter((row) => !own.has(row.accountId));
    return signOutHosts(clearing, others).map((site) => ({ profileId, site }));
  });
}

/**
 * The quiet check's cache entry: one membership, one route, one profile. Rows sharing all three
 * show the same session, so one look answers for them all.
 */
export function glanceKey(account: AccountSummary) {
  const details = universityDetails(account.details);
  const route = details
    ? openAthensUniversity(details)
      ? "openathens"
      : (details.institution?.entityId ?? details.proxyUrl ?? "")
    : "";
  const profile = details?.profileId ?? DEFAULT_BROWSER_PROFILE_ID;
  return `${membershipKeys([account]).get(account.accountId)}|${route}|${profile}`;
}

/** A new press opens the form for correction without repeating the saved submission. */
export const manualUniversityLogin = (row: AccountSummary) =>
  universityDetails(row.details) !== undefined &&
  !row.secrets.hujiKey &&
  (row.signIn?.state === "password-rejected" ||
    row.secrets.password?.refusedAt !== undefined ||
    Boolean(row.secrets.password?.silentReturns));
