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
 * The rows whose Connect the page's own button (`primary`) already offers: they show their status.
 * A Scient Agent that installs through another instance shares that copy only when it reports the
 * plugin home it reads; one with an unknown home keeps its own button.
 */
export function servedRouteIds(
  routes: ReadonlyArray<AccountServiceRoute>,
  providers: ReadonlyArray<ServerProvider>,
  primary?: StoreInstallKey,
): ReadonlySet<string> {
  const served = routes.filter((route) => {
    if (!primary || isAccountRoute(route) || route.state !== "add") return false;
    const provider = providers.find((item) => item.instanceId === route.instanceId);
    if (!provider) return false;
    const key = storeInstallKey(provider, route.entry, providers);
    if (!sameInstall(key, primary)) return false;
    if (key.instanceId === provider.instanceId) return true;
    const homes = provider.pluginHomes;
    return (route.entry.kind === "codex" ? homes?.codex : homes?.claude) !== undefined;
  });
  return new Set(served.map((route) => route.instanceId));
}

/** Where a store plugin's copies were found: ids like `kit@lab` mean different things elsewhere. */
export interface StoreListings {
  /** Each store's listing, and the agent whose store has it. */
  readonly sources: Partial<
    Record<
      ProviderStoreEntry["kind"],
      { readonly instanceId: string; readonly entry: ProviderStoreEntry }
    >
  >;
  /** The same listing as each agent that has it reports it, such as whether its plan allows it. */
  readonly byAgent: ReadonlyMap<string, ProviderStoreEntry>;
}

/**
 * The listing a store row installs and the agent it comes from. `other-store`: this agent cannot
 * install that listing, only one of the same name. Nothing for a service page's fixed plugins.
 */
export function routeListing(
  route: AccountServiceRoute,
  providers: ReadonlyArray<ServerProvider>,
  listings: StoreListings | undefined,
):
  | { readonly entry: ProviderStoreEntry; readonly sourceInstanceId: string }
  | "other-store"
  | null {
  if (!listings || isAccountRoute(route)) return null;
  const source = listings.sources[route.entry.kind];
  const provider = providers.find((item) => item.instanceId === route.instanceId);
  if (!source || !provider) return null;
  const target = storeInstallTarget(provider, route.entry.kind, providers) ?? provider;
  // Claude's installs name their source, which the server checks; Codex's cannot.
  if (
    route.entry.kind === "codex" &&
    target.instanceId !== source.instanceId &&
    !source.entry.marketplace.startsWith("openai-")
  )
    return "other-store";
  return {
    entry: listings.byAgent.get(target.instanceId) ?? source.entry,
    sourceInstanceId: source.instanceId,
  };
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
