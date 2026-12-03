import {
  compareManagedRuntimeReleases,
  MANAGED_RUNTIME_CATALOG_PROVIDERS,
  MANAGED_RUNTIME_POLICY,
  type ManagedRuntimeCatalogProvider,
} from "@scientfactory/provider-runtime";

import {
  mergeQualifiedManagedRuntimeProvider,
  type ManagedRuntimeCatalogData,
  type ManagedRuntimeCatalogProviderData,
} from "./managed-runtime-catalog.ts";

export interface PublishedManagedRuntimeCatalog {
  /** Commit time of the generated-branch publication, in epoch milliseconds. */
  readonly publishedAt: number;
  readonly catalog: ManagedRuntimeCatalogData;
}

export interface BundledSnapshotChange {
  readonly provider: ManagedRuntimeCatalogProvider;
  readonly from: string;
  readonly to: string;
}

const isOlder = (
  provider: ManagedRuntimeCatalogProvider,
  current: ManagedRuntimeCatalogProviderData,
  candidate: ManagedRuntimeCatalogProviderData,
) => compareManagedRuntimeReleases({ provider, current, candidate }) === "older";

function currentContractRelease(
  catalog: ManagedRuntimeCatalogData,
  provider: ManagedRuntimeCatalogProvider,
) {
  const release = catalog.providers[provider];
  return release?.contractRevision === MANAGED_RUNTIME_POLICY[provider].revision
    ? release
    : undefined;
}

/**
 * The release the feed offered at the soak cutoff, or an older one the feed fell back to
 * afterwards: a later step down means that release was withdrawn.
 */
function soakedRelease(
  history: ReadonlyArray<PublishedManagedRuntimeCatalog>,
  provider: ManagedRuntimeCatalogProvider,
  cutoff: number,
): ManagedRuntimeCatalogProviderData | undefined {
  let chosen: ManagedRuntimeCatalogProviderData | undefined;
  for (const { publishedAt, catalog } of history) {
    const release = currentContractRelease(catalog, provider);
    if (!release) continue;
    if (publishedAt <= cutoff || (chosen && isOlder(provider, chosen, release))) chosen = release;
  }
  if (!chosen) return undefined;
  // Later same-version publications may only add approved targets or transport copies.
  const version = chosen.version;
  return history
    .map(({ catalog }) => currentContractRelease(catalog, provider))
    .findLast((release) => release?.version === version);
}

/**
 * Move each bundled provider to the newest qualified feed release that has been published for
 * the soak period and never withdrawn. The bundle is the rollback floor, so it never moves back,
 * and a provider the bundle does not carry stays unbundled.
 */
export function snapshotBundledManagedRuntimeCatalog(input: {
  readonly bundled: ManagedRuntimeCatalogData;
  readonly history: ReadonlyArray<PublishedManagedRuntimeCatalog>;
  readonly now: number;
  readonly soakMs: number;
}): { readonly catalog: ManagedRuntimeCatalogData; readonly changes: BundledSnapshotChange[] } {
  const history = input.history.toSorted((left, right) => left.publishedAt - right.publishedAt);
  const cutoff = input.now - input.soakMs;
  let catalog = input.bundled;
  const changes: BundledSnapshotChange[] = [];
  for (const provider of MANAGED_RUNTIME_CATALOG_PROVIDERS) {
    const current = catalog.providers[provider];
    if (!current) continue;
    const candidate = soakedRelease(history, provider, cutoff);
    if (!candidate || compareManagedRuntimeReleases({ provider, current, candidate }) !== "newer")
      continue;
    catalog = mergeQualifiedManagedRuntimeProvider({
      current: catalog,
      candidate: { schemaVersion: 1, providers: { [provider]: candidate } },
      provider,
    });
    changes.push({ provider, from: current.version, to: candidate.version });
  }
  return { catalog, changes };
}
