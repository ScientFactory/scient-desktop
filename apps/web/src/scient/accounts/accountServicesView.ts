import type {
  AccountSet,
  AccountSummary,
  AccountTaskPin,
  AccountWayRef,
} from "@t3tools/contracts/scient/accounts";
import type { ConnectorSummary } from "@t3tools/contracts/scient/extensions";
import {
  accountServices,
  confirmedWays,
  connectorRow,
  serviceOf,
  wayKey,
  type AccountService,
} from "@t3tools/shared/scientAccountIdentity";
import { loginUserKey } from "@t3tools/shared/scientLoginIdentity";

import type { Sortable } from "./accountSorting";
import type { GitHubIdentity } from "./accountsView";
import { alikeBy, tellApart, wherePlaces, type ProfileName } from "./tellApart";

/** One way into an account, with what its row needs. */
export type ServiceWay =
  | { readonly type: "account"; readonly ref: AccountWayRef; readonly account: AccountSummary }
  | {
      readonly type: "connector";
      readonly ref: AccountWayRef;
      readonly connector: ConnectorSummary;
    }
  /** Source Control's own sign-in: shown here, managed there. */
  | { readonly type: "source-control"; readonly identity: GitHubIdentity };

export interface ServiceAccountView {
  readonly id: string;
  readonly username?: string;
  readonly ways: ReadonlyArray<ServiceWay>;
  /** The scheduled tasks that run as one of its rows. */
  readonly pins: ReadonlyArray<AccountTaskPin>;
}

export interface ServiceView {
  readonly service: string;
  readonly accounts: ReadonlyArray<ServiceAccountView>;
}

/**
 * Whether `way` can be said to be none of the others' beside it. A connector and the one row it
 * signs in with are the same account whatever anyone says.
 */
export const canBeApart = (way: ServiceWay, ways: ReadonlyArray<ServiceWay>) => {
  const rowOf = (each: ServiceWay) =>
    each.type === "account"
      ? each.account.accountId
      : each.type === "connector"
        ? connectorRow(each.connector)
        : undefined;
  const row = rowOf(way);
  return ways.some((other) => other !== way && (row === undefined || rowOf(other) !== row));
};

/**
 * The connectors that are a way in. One to a public server is nobody's: only a sign-in, a key, or
 * a secret request header makes it someone's.
 */
export const signedInConnectors = (connectors: ReadonlyArray<ConnectorSummary>) =>
  connectors.filter(
    ({ auth, headers, local }) =>
      auth.type !== "none" ||
      headers?.some(({ secret }) => secret) === true ||
      local?.signIn !== undefined ||
      local?.setup.some(({ field }) => field.sensitive) === true,
  );

/** Every way in by service and account, joined with the rows that show them. */
export function serviceViews(input: {
  readonly accounts: ReadonlyArray<AccountSummary>;
  readonly connectors: ReadonlyArray<ConnectorSummary>;
  readonly sets: ReadonlyArray<AccountSet>;
  readonly sameKeys?: ReadonlyArray<ReadonlyArray<string>> | undefined;
  readonly pins: ReadonlyArray<AccountTaskPin>;
  readonly github: ReadonlyArray<GitHubIdentity>;
}): ServiceView[] {
  // The server lists what changed last first; here a row stays where it was after a change to it.
  const byAge = (a: { readonly createdAt: string }, b: { readonly createdAt: string }) =>
    a.createdAt.localeCompare(b.createdAt);
  // A saved secret is a value, not a way into a service.
  const accounts = input.accounts
    .filter(({ details }) => details.kind !== "cli-login" || !details.simpleSecret)
    .sort(byAge);
  const connectors = input.connectors.toSorted(byAge);
  const waysBy = new Map<string, ServiceWay>([
    ...accounts.map((account): [string, ServiceWay] => {
      const ref: AccountWayRef = { type: "account", accountId: account.accountId };
      return [wayKey(ref), { type: "account", ref, account }];
    }),
    ...connectors.map((connector): [string, ServiceWay] => {
      const ref: AccountWayRef = { type: "connector", connectorId: connector.connectorId };
      return [wayKey(ref), { type: "connector", ref, connector }];
    }),
  ]);
  const view = ({ id, username, ways }: AccountService["accounts"][number]) => ({
    id,
    ...(username ? { username } : {}),
    ways: ways
      .flatMap((way) => waysBy.get(wayKey(way)) ?? [])
      .sort((a, b) => Number(a.type === "connector") - Number(b.type === "connector")),
    pins: input.pins.filter(({ accountId }) =>
      ways.some((way) => way.type === "account" && way.accountId === accountId),
    ),
  });
  const services: Map<string, ServiceAccountView[]> = new Map(
    accountServices({
      accounts,
      connectors,
      sets: input.sets,
      sameKeys: input.sameKeys,
    }).map((entry) => [entry.service, entry.accounts.map(view)]),
  );
  for (const identity of input.github) {
    if (!identity.sourceControl) continue;
    const service = serviceOf(identity.host);
    const here = services.get(service) ?? [];
    const way: ServiceWay = { type: "source-control", identity };
    const at = here.findIndex(
      ({ username }) => username && loginUserKey(username) === loginUserKey(identity.login),
    );
    services.set(
      service,
      at === -1
        ? [...here, { id: identity.id, username: identity.login, ways: [way], pins: [] }]
        : here.with(at, { ...here[at]!, ways: [...here[at]!.ways, way] }),
    );
  }
  return [...services]
    .map(([service, list]) => ({ service, accounts: list }))
    .sort((a, b) => a.service.localeCompare(b.service));
}

export const wayName = (way: ServiceWay): string =>
  way.type === "account"
    ? way.account.name
    : way.type === "connector"
      ? [way.connector.displayName, way.connector.accountLabel].filter(Boolean).join(" · ")
      : way.identity.login;

/** An account by its username, or by its first way in when it says none. */
export const serviceAccountName = ({ username, ways }: ServiceAccountView): string =>
  username ?? (ways[0] ? wayName(ways[0]) : "");

export function matchesServiceAccount(
  service: string,
  account: ServiceAccountView,
  query: string,
): boolean {
  const text = query.trim().toLowerCase();
  return (
    !text ||
    [
      service,
      account.username,
      ...account.ways.flatMap((way) => [
        wayName(way),
        ...(way.type === "account" && "sites" in way.account.details
          ? way.account.details.sites
          : []),
      ]),
    ].some((value) => value?.toLowerCase().includes(text))
  );
}

/** One account a way may be said to belong to. */
export interface AccountTarget {
  readonly service: string;
  /** Only its confirmed ways: what is merely shown beside them may be someone else's. */
  readonly account: ServiceAccountView;
  /** The way that says who it is. */
  readonly way: AccountWayRef;
  /** What tells it from another that reads the same. */
  readonly place: string;
}

const wayUsername = (way: ServiceWay): string | undefined =>
  way.type === "account"
    ? way.account.details.kind === "website"
      ? way.account.details.username?.trim() || undefined
      : undefined
    : way.type === "connector" && way.connector.auth.type === "source-control"
      ? way.connector.auth.account
      : undefined;

/** The accounts `chosen` may be said to be, once each: not the one it is certainly in already. */
export function accountTargets(
  services: ReadonlyArray<ServiceView>,
  sortable: Sortable,
  chosen: AccountWayRef,
  profileName: ProfileName,
): AccountTarget[] {
  const waysOf = confirmedWays(sortable);
  const seen = new Set(waysOf(chosen).map(wayKey));
  const targets = services.flatMap(({ service, accounts }) =>
    accounts.flatMap((shown) =>
      shown.ways.flatMap((first) => {
        if (first.type === "source-control" || seen.has(wayKey(first.ref))) return [];
        const confirmed = new Set(waysOf(first.ref).map(wayKey));
        for (const key of confirmed) seen.add(key);
        const ways = shown.ways.flatMap((way) =>
          way.type !== "source-control" && confirmed.has(wayKey(way.ref)) ? [way] : [],
        );
        const lead = ways.find(wayUsername) ?? first;
        const username = wayUsername(lead);
        const account: ServiceAccountView = {
          id: wayKey(lead.ref),
          ...(username ? { username } : {}),
          ways: [lead, ...ways.filter((way) => way !== lead)],
          pins: [],
        };
        return [{ service, account, lead }];
      }),
    ),
  );
  const labelOf = ({ service, account }: (typeof targets)[number]) =>
    JSON.stringify([service, serviceAccountName(account)]);
  const alike = alikeBy(targets, labelOf);
  const [site, address, profile] = wherePlaces(profileName).map(
    (say) => (way: ServiceWay) => (way.type === "account" ? say(way.account) : ""),
  );
  return targets.map((target) => {
    const { service, account, lead } = target;
    const others = alike(labelOf(target)).flatMap((other) => (other === target ? [] : other.lead));
    const place = account.username
      ? [tellApart(lead, others, [wayName, site!, address!, profile!])]
      : // A session that says no name always says its profile.
        [tellApart(lead, others, [site!, address!]), profile!(lead)];
    return { service, account, way: lead.ref, place: place.filter(Boolean).join(" · ") };
  });
}

/** Who is at a service, as far as anything says: a way named after its site says no one. */
export const serviceNames = ({ service, accounts }: ServiceView): string =>
  [
    ...new Set(
      accounts.flatMap((account) => {
        const name = serviceAccountName(account);
        return account.username || serviceOf(name) !== service ? [name] : [];
      }),
    ),
  ].join(", ");

/** The services a search finds, each whole, the ones it names first. */
export function matchingServices(services: ReadonlyArray<ServiceView>, query: string) {
  const text = query.trim().toLowerCase();
  const named = ({ service }: ServiceView) => service.toLowerCase().includes(text);
  return text
    ? services
        .filter(({ service, accounts }) =>
          accounts.some((account) => matchesServiceAccount(service, account, text)),
        )
        .sort((a, b) => Number(named(b)) - Number(named(a)))
    : services;
}

/** The ways agents may be let into or kept out of from Accounts; a key kept for one use has none. */
export const controllableWays = (ways: ReadonlyArray<ServiceWay>) =>
  ways.flatMap((way) =>
    way.type === "connector" ||
    (way.type === "account" &&
      !(way.account.details.kind === "api-key" && way.account.details.privateTo))
      ? [way]
      : [],
  );

export const wayIsOff = (way: ServiceWay) =>
  way.type === "connector"
    ? !way.connector.enabled
    : way.type === "account" && way.account.controls.access === "off";
