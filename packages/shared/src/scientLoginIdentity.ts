import type { AccountDetails, AccountSummary } from "@t3tools/contracts/scient/accounts";

/**
 * One saved login, however many rows hold it: rows are grouped for display and for updates, never
 * merged. Only website rows with a password count; universities and session rows are not logins.
 */
export interface LoginRow {
  readonly accountId: string;
  readonly details: {
    readonly kind: string;
    readonly sites?: ReadonlyArray<string>;
    readonly username?: string | undefined;
    readonly loginUrl?: string | undefined;
    readonly institution?: unknown;
    readonly proxyUrl?: string | undefined;
    readonly origin?: string | undefined;
  };
  readonly secrets: { readonly password?: unknown };
}

/** A site's identity: its `https://` origin, a bare host read as that host's own origin. */
export function loginSiteKey(site: string): string | undefined {
  try {
    return new URL(site.includes("://") ? site : `https://${site}`).origin;
  } catch {
    return undefined;
  }
}

/**
 * Usernames compare exactly, except emails and Windows `DOMAIN\user` names, which compare without
 * case: `CC\corcosy` and `cc\corcosy` are one login.
 */
export function loginUserKey(username: string | undefined): string {
  const name = username ?? "";
  return name.includes("@") || name.includes("\\") ? name.toLowerCase() : name;
}

/**
 * The saved sign-in address's path tells tenants on one host apart, exactly as saved: `/login/acme`
 * and `/login/other` are two tenants, and a row with none is the host's own (`/`).
 */
export function loginTenant(loginUrl: string | undefined): string {
  if (!loginUrl) return "/";
  try {
    return new URL(loginUrl).pathname.replace(/\/+$/, "") || "/";
  } catch {
    return "/";
  }
}

export function isLoginRow(row: LoginRow): boolean {
  const { details } = row;
  return (
    details.kind === "website" &&
    row.secrets.password !== undefined &&
    details.institution === undefined &&
    details.proxyUrl === undefined &&
    details.origin !== "browser-session"
  );
}

/** A login's identity on one of its sites: what a removal remembers and an import is matched by. */
export interface LoginKey {
  readonly site: string;
  readonly tenant: string;
  readonly username: string;
}

export function loginKeysOf(details: LoginRow["details"]): LoginKey[] {
  const tenant = loginTenant(details.loginUrl);
  const username = loginUserKey(details.username);
  return (details.sites ?? []).flatMap((site) => {
    const key = loginSiteKey(site);
    return key ? [{ site: key, tenant, username }] : [];
  });
}

/** The same login on one site: site (port included), tenant and username all agree. */
export function sameLoginKey(a: LoginKey, b: LoginKey): boolean {
  return a.site === b.site && a.username === b.username && a.tenant === b.tenant;
}

/** Whether a login row is the login `details` names. */
export function isLogin(row: LoginRow, details: LoginRow["details"]): boolean {
  if (!isLoginRow(row)) return false;
  const wanted = loginKeysOf(details);
  return loginKeysOf(row.details).some((own) => wanted.some((key) => sameLoginKey(own, key)));
}

/**
 * The logins `details` could be, by site and username, whatever their tenant: an exact login
 * among them is that login; otherwise more than one is a choice for the person or the agent.
 */
export function loginCandidates<Row extends LoginRow>(
  rows: ReadonlyArray<Row>,
  details: LoginRow["details"],
): Row[] {
  const wanted = loginKeysOf(details);
  return rows.filter(
    (row) =>
      isLoginRow(row) &&
      loginKeysOf(row.details).some((own) =>
        wanted.some((key) => own.site === key.site && own.username === key.username),
      ),
  );
}

/** Login rows grouped: rows sharing a site, tenant and username are one login. */
export function loginGroups<Row extends LoginRow>(rows: ReadonlyArray<Row>): Row[][] {
  const parent = new Map<number, number>();
  const root = (index: number): number => {
    const up = parent.get(index) ?? index;
    if (up === index) return index;
    const top = root(up);
    parent.set(index, top);
    return top;
  };
  const byKey = new Map<string, number>();
  const logins = rows.filter(isLoginRow);
  logins.forEach((row, index) => {
    for (const { site, tenant, username } of loginKeysOf(row.details)) {
      const key = `${site}\u0000${tenant}\u0000${username}`;
      const seen = byKey.get(key);
      if (seen === undefined) byKey.set(key, index);
      else parent.set(root(index), root(seen));
    }
  });
  const groups = new Map<number, Row[]>();
  logins.forEach((row, index) => {
    const top = root(index);
    groups.set(top, [...(groups.get(top) ?? []), row]);
  });
  return [...groups.values()];
}

/** The other rows of the login `accountId` belongs to. */
export function loginCopies<Row extends LoginRow>(
  rows: ReadonlyArray<Row>,
  accountId: string,
): Row[] {
  const group = loginGroups(rows).find((rows) => rows.some((row) => row.accountId === accountId));
  return group?.filter((row) => row.accountId !== accountId) ?? [];
}

type Website = Extract<AccountDetails, { kind: "website" }>;
type Peer = NonNullable<Website["passwordPeers"]>[number];

export const HUJI_SIGN_IN_FIELDS = ["hujiId", "hujiPin", "hujiKey"] as const;

/** While a university link is paused it still protects the chosen password.
 * Only passwordWritePlan can authorize writing any other row. */
export function universityPassword(rows: readonly AccountSummary[], id: string) {
  return rows.some(
    ({ accountId, details }) =>
      details.kind === "website" &&
      ((accountId === id && (details.institution || details.proxyUrl)) ||
        details.passwordPeers?.some((peer) => peer.accountId === id)),
  );
}

export function hujiAccount(details: AccountDetails): boolean {
  return (
    details.kind === "website" &&
    details.institution?.domain.toLowerCase() === "huji.ac.il" &&
    details.sites.includes("https://idp.cc.huji.ac.il")
  );
}

/** A directory entry starts with just the university domain. Only the private
 * setup trial may add HUJI's fixed service, persisted on verified success. */
export function hujiSetupDetails(details: AccountDetails) {
  if (details.kind !== "website") return;
  if (hujiAccount(details)) return details;
  if (
    details.institution?.domain.toLowerCase() !== "huji.ac.il" ||
    details.proxyUrl ||
    !details.sites.includes("huji.ac.il")
  )
    return;
  return { ...details, sites: [...details.sites, "https://idp.cc.huji.ac.il"] };
}

export const hujiEmail = (value: string | undefined): value is string =>
  /^[^\s@]+@(?:[a-z0-9-]+\.)*huji\.ac\.il$/i.test(value ?? "");

/** The login with the address its setup used, for the next time. A username it has beside a saved
 * password says whose password that is, so it stays, as does one that isn't a HUJI address. A login
 * that shares its password stays what the person agreed to. */
export function withHujiEmail(
  details: Website,
  email: string | undefined,
  hasPassword = false,
): Website {
  if (!hujiEmail(email) || details.passwordPeers?.length) return details;
  if (details.username && (hasPassword || !hujiEmail(details.username))) return details;
  return { ...details, username: email };
}

export function localPassword(row: AccountSummary) {
  const password = row.secrets.password;
  return (
    password?.source.type === "scient" &&
    !password.copies?.length &&
    row.controls.access !== "off" &&
    row.status === "ready"
  );
}

/** A university may share with an explicitly selected single-origin login. Bind approval
 * to the exact identity and profile, and never cross a tenant or an external store. */
export function universityPeer(details: AccountDetails, row: AccountSummary): Peer | undefined {
  const website = row.details;
  if (
    details.kind !== "website" ||
    !details.institution ||
    !details.username?.trim() ||
    !isLoginRow(row) ||
    website.kind !== "website" ||
    !localPassword(row) ||
    website.sites.length !== 1
  )
    return;
  const origin = loginSiteKey(website.sites[0]!);
  const username = loginUserKey(details.username);
  if (
    !origin?.startsWith("https://") ||
    !details.sites.includes(origin) ||
    username !== loginUserKey(website.username) ||
    (website.loginUrl && loginSiteKey(website.loginUrl) !== origin)
  )
    return;
  const host = new URL(origin).hostname;
  const domain = details.institution.domain.toLowerCase();
  if (host !== domain && !host.endsWith("." + domain)) return;
  return {
    accountId: row.accountId,
    origin,
    username,
    tenant: loginTenant(website.loginUrl),
    profileId: website.profileId ?? "default",
  };
}

export function samePeer(a: Peer, b: Peer) {
  return (
    a.accountId === b.accountId &&
    a.origin === b.origin &&
    a.username === b.username &&
    a.profileId === b.profileId &&
    a.tenant === b.tenant
  );
}

/** One choice per login. Pin every profile at consent time. Never silently extend a
 * university password to a new profile, a multi-site alias or a different university. */
export function universityChoices(
  details: AccountDetails,
  id: string,
  rows: readonly AccountSummary[],
  groups = loginGroups(rows),
) {
  const taken = new Set(
    rows.flatMap((row) =>
      row.accountId !== id && row.details.kind === "website"
        ? (row.details.passwordPeers?.map((p) => p.accountId) ?? [])
        : [],
    ),
  );
  const choices: Peer[][] = [];
  for (const group of groups) {
    const peers: Peer[] = [];
    for (const row of group) {
      const peer = universityPeer(details, row);
      if (!peer || taken.has(row.accountId)) break;
      peers.push(peer);
    }
    if (peers.length === group.length) choices.push(peers);
  }
  return choices;
}

/** Password writes only. This must never join session, authorization, or fallback groups. */
export function passwordWritePlan(rows: readonly AccountSummary[], id: string) {
  const groups = loginGroups(rows);
  const source = groups.find((group) => group.some((row) => row.accountId === id)) ?? [];
  const copies = new Set(source.filter((row) => row.accountId !== id));
  let incomplete = false;
  for (const university of rows) {
    const d = university.details;
    if (d.kind !== "website" || !d.passwordPeers?.length) continue;
    const selected = d.passwordPeers;
    const fromUniversity = university.accountId === id;
    if (
      !fromUniversity &&
      !selected.some(
        (p) => p.accountId === id || source.some((row) => row.accountId === p.accountId),
      )
    )
      continue;
    const approved = localPassword(university)
      ? universityChoices(d, university.accountId, rows, groups)
          .filter((group) => group.every((p) => selected.some((s) => samePeer(p, s))))
          .flat()
      : [];
    if (approved.length !== selected.length) incomplete = true;
    if (!fromUniversity && !approved.some((p) => p.accountId === id)) continue;
    if (!fromUniversity) copies.add(university);
    for (const row of rows)
      if (row.accountId !== id && approved.some((p) => p.accountId === row.accountId))
        copies.add(row);
  }
  return { copies: [...copies], incomplete };
}

export function passwordCopies(rows: readonly AccountSummary[], id: string) {
  return passwordWritePlan(rows, id).copies;
}
