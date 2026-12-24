import type { ProviderStoreEntry } from "@t3tools/contracts/scient/extensions";
import type { ServerProvider } from "@t3tools/contracts/server";

import { type AccountServiceRoute, isAccountRoute } from "./accountServices";
import { storeInstallTarget } from "./extensionsView";

/** One install: the instance a store entry goes into and the entry itself. */
export interface StoreInstallKey {
  readonly instanceId: string;
  readonly kind: ProviderStoreEntry["kind"];
  readonly id: string;
}

const sameInstall = (a: StoreInstallKey, b: StoreInstallKey) =>
  a.instanceId === b.instanceId && a.kind === b.kind && a.id === b.id;

/** The install an Add for `entry` runs from `provider`'s page or row, as `useStoreInstall` runs it. */
export function storeInstallKey(
  provider: ServerProvider,
  entry: Pick<ProviderStoreEntry, "kind" | "id">,
  providers: ReadonlyArray<ServerProvider>,
): StoreInstallKey {
  const target = storeInstallTarget(provider, entry.kind, providers) ?? provider;
  return { instanceId: target.instanceId, kind: entry.kind, id: entry.id };
}

/**
 * The install a row's Add would run, for a store route still waiting for its Add. A Scient Agent
 * that installs through another instance shares that Add only when it reports the plugin home it
 * reads: one with an unknown home keeps its own button rather than being claimed served.
 */
function routeInstallKey(
  route: AccountServiceRoute,
  providers: ReadonlyArray<ServerProvider>,
): StoreInstallKey | undefined {
  if (isAccountRoute(route) || route.state !== "add") return undefined;
  const provider = providers.find((item) => item.instanceId === route.instanceId);
  if (!provider) return undefined;
  const key = storeInstallKey(provider, route.entry, providers);
  if (key.instanceId === provider.instanceId) return key;
  const home =
    route.entry.kind === "shared"
      ? provider.pluginHomes?.claude
      : route.entry.kind === "codex"
        ? provider.pluginHomes?.codex
        : undefined;
  return home === undefined ? undefined : key;
}

/**
 * The rows whose Add another control already offers: the page's own Add (`primary`), or another
 * row installing the same entry into the same instance, as Claude Code and a Scient Agent reading
 * its home do. The row of the instance that installs keeps the button; the rest show their status.
 * Rows still being read, or adding into different instances or entries, keep their own.
 */
export function servedRouteIds(
  routes: ReadonlyArray<AccountServiceRoute>,
  providers: ReadonlyArray<ServerProvider>,
  primary?: StoreInstallKey,
): ReadonlySet<string> {
  const keyed = routes.flatMap((route) => {
    const key = routeInstallKey(route, providers);
    return key ? [{ route, key }] : [];
  });
  const served = new Set<string>();
  for (const { route, key } of keyed) {
    if (primary && sameInstall(key, primary)) {
      served.add(route.instanceId);
      continue;
    }
    const sharing = keyed.filter((other) => sameInstall(other.key, key));
    const keeper = sharing.find((other) => other.route.instanceId === key.instanceId) ?? sharing[0];
    if (keeper && keeper.route.instanceId !== route.instanceId) served.add(route.instanceId);
  }
  return served;
}

/** Whether the page's own Add installs this Antigravity row's entry, whose state the row reads. */
export function primaryServesRoute(
  route: AccountServiceRoute,
  primary: StoreInstallKey | undefined,
): boolean {
  return (
    primary !== undefined &&
    !isAccountRoute(route) &&
    sameInstall(
      { instanceId: route.instanceId, kind: route.entry.kind, id: route.entry.id },
      primary,
    )
  );
}
