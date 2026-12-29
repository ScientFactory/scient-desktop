import type {
  AccountId,
  AccountSet,
  AccountSummary,
  AccountWayRef,
  AccountsSortInput,
} from "@t3tools/contracts/scient/accounts";
import type { ConnectorSummary } from "@t3tools/contracts/scient/extensions";
import { loginSiteKey, loginTenant, loginUserKey } from "./scientLoginIdentity.ts";
import { siteHost, siteOf, siteUnder } from "./scientSiteMatch.ts";

/**
 * Which ways in (saved sign-ins, sessions, keys, connectors) are one account at its service.
 * `accountServices` puts them together to look at, guesses included; only `confirmedWays` may be
 * acted on.
 */

/** A connector, as far as whose it is goes. */
export type IdentityConnector = Pick<
  ConnectorSummary,
  | "connectorId"
  | "displayName"
  | "accountLabel"
  | "url"
  | "auth"
  | "authRevision"
  | "toolsRevision"
  | "usesAccounts"
  | "enabled"
> & {
  readonly local?: { readonly signIn?: { readonly site: string } | undefined } | undefined;
};

type IdentityRow = Pick<AccountSummary, "accountId" | "name" | "details" | "secrets">;

export const wayKey = (way: AccountWayRef): string =>
  way.type === "account" ? `account:${way.accountId}` : `connector:${way.connectorId}`;

/** Domains of one service whose addresses share no registrable domain. */
const ALSO: ReadonlyArray<readonly [domain: string, service: string]> = [
  ["googleapis.com", "google.com"],
  ["gmail.com", "google.com"],
  ["youtube.com", "google.com"],
  ["live.com", "microsoft.com"],
  ["microsoftonline.com", "microsoft.com"],
  ["login.windows.net", "microsoft.com"],
  ["office.com", "microsoft.com"],
  ["microsoft365.com", "microsoft.com"],
  ["outlook.com", "microsoft.com"],
  ["icloud.com", "apple.com"],
  ["notion.so", "notion.com"],
];

/** The service a site belongs to: its registrable domain, such as `huji.ac.il`. */
export function serviceOf(site: string): string {
  return ALSO.find(([domain]) => siteUnder(site, domain))?.[1] ?? siteOf(siteHost(site));
}

/**
 * The address a row signs in at. `north.example.com`, `/login/acme`, `/login?org=acme` and
 * `/#/login/acme` can each be another tenant of one site, where one username is another person.
 */
export const signInAddress = ({
  loginUrl,
  sites,
}: {
  readonly loginUrl?: string | undefined;
  readonly sites: ReadonlyArray<string>;
}): string => {
  const { search = "", hash = "" } = loginUrl && URL.canParse(loginUrl) ? new URL(loginUrl) : {};
  return (loginSiteKey(loginUrl ?? sites[0] ?? "") ?? "") + loginTenant(loginUrl) + search + hash;
};

/**
 * What a row is right now: who it signs in as, and where. A key says no name, so it is the key it
 * holds, as far as Scient shows it: another put in its place may be anyone's, alike as its last
 * characters may be (`changedAt`). `AccountSet` remembers it.
 */
export function rowMark({ details, secrets }: Pick<IdentityRow, "details" | "secrets">): string {
  return details.kind === "website"
    ? JSON.stringify([loginUserKey(details.username), signInAddress(details)])
    : JSON.stringify([
        details.kind,
        ...Object.keys(secrets)
          .sort()
          .map((field) => {
            const { source, hint = "", changedAt } = secrets[field] ?? {};
            return [field, source, hint, ...(changedAt === undefined ? [] : [changedAt])];
          }),
      ]);
}

/** Every service `rows` open, each once. */
export const servicesOf = (rows: ReadonlyArray<Pick<IdentityRow, "details">>): string[] => [
  ...new Set(
    rows.flatMap(({ details }) => ("sites" in details ? details.sites.map(serviceOf) : [])),
  ),
];

/** What a task's choice of a row means: who it is, in which profile, and what it opens. */
export const choiceMark = (row: Pick<IdentityRow, "details" | "secrets">): string =>
  row.details.kind === "website"
    ? JSON.stringify([rowMark(row), row.details.profileId ?? "", row.details.sites])
    : rowMark(row);

/**
 * Signed in again, or given another key, a connector may be anyone's: its grant and rows say so.
 * A restart or a new tool list moves the grant too, and says nothing of whose it is.
 */
export const connectorMark = (
  {
    authRevision,
    toolsRevision = 0,
    usesAccounts = [],
  }: Pick<IdentityConnector, "authRevision" | "toolsRevision" | "usesAccounts">,
  accounts: ReadonlyArray<IdentityRow>,
) =>
  JSON.stringify([
    authRevision - toolsRevision,
    ...usesAccounts.map((id) => {
      const row = accounts.find(({ accountId }) => accountId === id);
      return [id, row ? rowMark(row) : ""];
    }),
  ]);

/**
 * The same sign-in kept twice, in two profiles or two rows: one username, exactly the same sites,
 * and the same address on them. No username, or a university's own rules: never the same as another.
 */
function signInKey({ details }: Pick<IdentityRow, "details">): string | undefined {
  if (details.kind !== "website" || details.institution || details.proxyUrl) return undefined;
  const username = loginUserKey(details.username?.trim());
  const sites = details.sites.map(loginSiteKey);
  if (username === "" || sites.length === 0 || sites.includes(undefined)) return undefined;
  return JSON.stringify([username, signInAddress(details), [...new Set(sites)].sort()]);
}

/** The one saved row a connector acts as: the key or sign-in it uses, and nothing else. */
export const connectorRow = ({
  usesAccounts = [],
}: Pick<IdentityConnector, "usesAccounts">): AccountId | undefined =>
  new Set(usesAccounts).size === 1 ? usesAccounts[0] : undefined;

export interface IdentityInput {
  readonly accounts: ReadonlyArray<IdentityRow>;
  readonly connectors?: ReadonlyArray<IdentityConnector> | undefined;
  readonly sets?: ReadonlyArray<AccountSet> | undefined;
  /** Saved keys holding one value (`AccountsSnapshot.sameKeys`), shown as one account. */
  readonly sameKeys?: ReadonlyArray<ReadonlyArray<string>> | undefined;
}

/** What the person said, by way: the first set naming it, and whether it still is what it was. */
function sorting({ accounts, connectors, sets }: IdentityInput) {
  const marks = new Map<string, string>([
    ...accounts.map((row) => [`account:${row.accountId}`, rowMark(row)] as const),
    ...(connectors ?? []).map(
      (connector) =>
        [`connector:${connector.connectorId}`, connectorMark(connector, accounts)] as const,
    ),
  ]);
  const saidOf = new Map<string, { readonly set: AccountSet; readonly current: boolean }>();
  for (const set of sets ?? [])
    for (const { way, as } of set.ways) {
      const key = wayKey(way);
      if (marks.has(key) && !saidOf.has(key))
        saidOf.set(key, { set, current: marks.get(key) === as });
    }
  return saidOf;
}

/**
 * The ways certainly into the same account as one, itself first: the same sign-in kept again, a
 * connector that acts as one of those rows, and what the person put together and hasn't changed
 * since. What they sorted is all there is to that account: likeness adds nothing to it, or a way
 * they set apart would be back with the first thing they put beside it.
 */
export function confirmedWays(input: IdentityInput): (way: AccountWayRef) => AccountWayRef[] {
  const saidOf = sorting(input);
  /** The account the person's own sorting puts a way in. */
  const saidIn = (key: string): AccountSet | string | undefined => {
    const said = saidOf.get(key);
    return said && (said.current && said.set.ways.length > 1 ? said.set : key);
  };
  const accountOf = new Map<string, AccountSet | string>();
  const waysOf = new Map<AccountSet | string, AccountWayRef[]>();
  const put = (way: AccountWayRef, account: AccountSet | string) => {
    accountOf.set(wayKey(way), account);
    waysOf.set(account, [...(waysOf.get(account) ?? []), way]);
  };
  for (const row of input.accounts) {
    const way: AccountWayRef = { type: "account", accountId: row.accountId };
    put(way, saidIn(wayKey(way)) ?? signInKey(row) ?? wayKey(way));
  }
  for (const connector of input.connectors ?? []) {
    const way: AccountWayRef = { type: "connector", connectorId: connector.connectorId };
    // One the person didn't sort is whoever its row is.
    const row = accountOf.get(`account:${connectorRow(connector) ?? ""}`);
    put(way, saidIn(wayKey(way)) ?? row ?? wayKey(way));
  }
  return (way) => [
    way,
    ...(waysOf.get(accountOf.get(wayKey(way)) ?? "") ?? []).filter(
      (other) => wayKey(other) !== wayKey(way),
    ),
  ];
}

type SortedWays = Pick<AccountsSortInput, "ways" | "sets">;
const sortedKeys = ({ ways, sets }: SortedWays) =>
  new Set([...ways, ...sets.flatMap((set) => set.ways.map(({ way }) => way))].map(wayKey));

/** The sets a sorting would change. */
export function setsTouched(said: ReadonlyArray<AccountSet>, sorted: SortedWays): AccountSet[] {
  const keys = sortedKeys(sorted);
  return said.filter((set) => set.ways.some(({ way }) => keys.has(wayKey(way))));
}

/** What the person said once `sorted` is said too: a way is in one set at a time. */
export function withSorting(said: ReadonlyArray<AccountSet>, sorted: SortedWays): AccountSet[] {
  const keys = sortedKeys(sorted);
  const kept = said.flatMap((set) => {
    const left = set.ways.filter(({ way }) => !keys.has(wayKey(way)));
    // One left alone stays so: a row apart from its copies, a connector from who it was put with.
    return left.length === set.ways.length ? [set] : left.length ? [{ ...set, ways: left }] : [];
  });
  return [...kept, ...sorted.sets];
}

/** The same sets, saying the same. */
export const sameSets = (a: ReadonlyArray<AccountSet>, b: ReadonlyArray<AccountSet>) => {
  const said = (sets: ReadonlyArray<AccountSet>) =>
    JSON.stringify(
      sets.map(({ ways, services }) => [ways.map(({ way, as }) => [wayKey(way), as]), services]),
    );
  return said(a) === said(b);
};

export interface ServiceAccount {
  /** Stable while its ways are: the first way's key. */
  readonly id: string;
  readonly username?: string;
  readonly ways: ReadonlyArray<AccountWayRef>;
}

export interface AccountService {
  /** `huji.ac.il`; a key or login with no site has its own name. */
  readonly service: string;
  readonly accounts: ReadonlyArray<ServiceAccount>;
}

interface Way {
  readonly key: string;
  readonly ref: AccountWayRef;
  readonly service: string;
  readonly username: string | undefined;
  /** The way it is only another form of. */
  readonly under: string | undefined;
}

function rowWay(row: IdentityRow, firstOf: ReadonlyMap<string, string>): Way {
  const { details } = row;
  const site = "sites" in details ? details.sites[0] : undefined;
  return {
    key: `account:${row.accountId}`,
    ref: { type: "account", accountId: row.accountId },
    service:
      site !== undefined ? serviceOf(site) : details.kind === "database" ? details.host : row.name,
    username: details.kind === "website" ? details.username?.trim() || undefined : undefined,
    under: firstOf.get(row.accountId),
  };
}

/** The service a connector reaches; a local one with no sign-in is its own. */
export function connectorService({ auth, displayName, local, url }: IdentityConnector): string {
  const site =
    local?.signIn?.site ?? (auth.type === "source-control" ? auth.host : local ? undefined : url);
  return site === undefined
    ? displayName
    : serviceOf(URL.canParse(site) ? new URL(site).hostname : site);
}

function connectorWay(connector: IdentityConnector): Way {
  const { auth } = connector;
  const row = connectorRow(connector);
  return {
    key: `connector:${connector.connectorId}`,
    ref: { type: "connector", connectorId: connector.connectorId },
    service: connectorService(connector),
    username: auth.type === "source-control" ? auth.account : undefined,
    under: row === undefined ? undefined : `account:${row}`,
  };
}

/** `ada`, `CC\\ada` and `ada@northfield.edu` are most likely one person at `northfield.edu`. */
function bareName(service: string, username: string): string {
  const name = username.toLowerCase().split("\\").at(-1)!;
  const at = name.lastIndexOf("@");
  return at > 0 && serviceOf(name.slice(at + 1)) === service ? name.slice(0, at) : name;
}

/**
 * Every way in, by service and account, to look at: what the person sorted first, then ways of one
 * service with one username, and a connector or a key kept twice beside the row it is. A way that
 * says no name is an account of its own.
 */
export function accountServices(input: IdentityInput): AccountService[] {
  const rowOf = new Map<string, AccountId | undefined>(
    (input.connectors ?? []).map((each) => [each.connectorId, connectorRow(each)] as const),
  );
  /** Set apart: one way, or one row with the connectors that are only another form of it. */
  const isApart = ({ ways }: AccountSet) => {
    const rows = new Set(
      ways.map(({ way }) => (way.type === "account" ? way.accountId : undefined)),
    );
    const own = ways.filter(({ way }) => {
      const row = way.type === "connector" ? rowOf.get(way.connectorId) : undefined;
      return row === undefined || !rows.has(row);
    });
    return own.length === 1;
  };
  // A saved row put with others that is someone else since isn't theirs any more, even to look at.
  // A connector says no name, so one signed in again stays where the person put it, as a guess.
  const saidOf = new Map(
    [...sorting(input)].filter(
      ([key, { set, current }]) => current || isApart(set) || key.startsWith("connector:"),
    ),
  );
  const firstOf = new Map(
    (input.sameKeys ?? []).flatMap(([first, ...rest]) =>
      rest.map((id) => [id, `account:${first}`] as const),
    ),
  );
  const ways = [
    ...input.accounts.map((row) => rowWay(row, firstOf)),
    ...(input.connectors ?? []).map(connectorWay),
  ];
  const nameKey = (way: Way) =>
    way.username === undefined
      ? undefined
      : JSON.stringify([way.service, bareName(way.service, way.username)]);
  const groups: Way[][] = [];
  const groupOf = new Map<string, Way[]>();
  const named = new Map<string, Way[]>();
  const bySet = new Map<AccountSet, Way[]>();
  const put = (way: Way, group: Way[] | undefined) => {
    const target = group ?? [];
    if (!group) groups.push(target);
    target.push(way);
    groupOf.set(way.key, target);
    return target;
  };
  for (const way of ways) {
    const said = saidOf.get(way.key);
    if (!said) continue;
    bySet.set(said.set, put(way, bySet.get(said.set)));
  }
  // A row like one the person sorted with others is that account's too; one set apart takes none.
  for (const [set, group] of bySet)
    if (!isApart(set))
      for (const way of group) {
        const key = nameKey(way);
        if (key !== undefined && !named.has(key)) named.set(key, group);
      }
  const free = ways.filter((way) => !saidOf.has(way.key));
  for (const way of free.filter(({ under }) => under === undefined)) {
    const key = nameKey(way);
    const group = put(way, key === undefined ? undefined : named.get(key));
    if (key !== undefined) named.set(key, group);
  }
  for (const way of free.filter(({ under }) => under !== undefined))
    put(way, groupOf.get(way.under!));
  const services = new Map<string, ServiceAccount[]>();
  for (const group of groups) {
    // A connector can live at an address of its own; the saved sign-in says whose service it is.
    const lead = group.find(({ username }) => username !== undefined) ?? group[0]!;
    const username = lead.username;
    services.set(lead.service, [
      ...(services.get(lead.service) ?? []),
      { id: lead.key, ...(username ? { username } : {}), ways: group.map(({ ref }) => ref) },
    ]);
  }
  return [...services]
    .map(([service, accounts]) => ({
      service,
      accounts: [...accounts].sort(
        (a, b) =>
          Number(a.username === undefined) - Number(b.username === undefined) ||
          (a.username ?? "").localeCompare(b.username ?? ""),
      ),
    }))
    .sort((a, b) => a.service.localeCompare(b.service));
}
