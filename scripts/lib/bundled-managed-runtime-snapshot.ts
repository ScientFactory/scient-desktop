import {
  compareManagedRuntimeReleases,
  MANAGED_RUNTIME_CATALOG_PROVIDERS,
  MANAGED_RUNTIME_POLICY,
  type ManagedRuntimeCatalogProvider,
} from "@scientfactory/provider-runtime";

import {
  approvedTargetKeys,
  validateManagedRuntimeCandidate,
  validateManagedRuntimeCatalog,
  withoutRetiredTargets,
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
 * afterwards: a later step down means that release was withdrawn. Either must itself have been
 * published before the cutoff.
 */
function soakedRelease(
  history: ReadonlyArray<PublishedManagedRuntimeCatalog>,
  provider: ManagedRuntimeCatalogProvider,
  cutoff: number,
): ManagedRuntimeCatalogProviderData | undefined {
  let chosen: ManagedRuntimeCatalogProviderData | undefined;
  const firstPublished = new Map<string, number>();
  for (const { publishedAt, catalog } of history) {
    const release = currentContractRelease(catalog, provider);
    if (!release) continue;
    if (!firstPublished.has(release.version)) firstPublished.set(release.version, publishedAt);
    if (publishedAt <= cutoff || (chosen && isOlder(provider, chosen, release))) chosen = release;
  }
  if (!chosen || firstPublished.get(chosen.version)! > cutoff) return undefined;
  // Later same-version publications may only add approved targets or transport copies.
  const version = chosen.version;
  return history
    .map(({ catalog }) => currentContractRelease(catalog, provider))
    .findLast((release) => release?.version === version);
}

/**
 * Move each bundled provider to the newest qualified feed release that has been published for
 * the soak period and never withdrawn. The bundle is the rollback floor, so it never moves back,
 * and a provider the bundle does not carry stays unbundled. History is in publication order.
 */
export function snapshotBundledManagedRuntimeCatalog(input: {
  readonly bundled: ManagedRuntimeCatalogData;
  readonly history: ReadonlyArray<PublishedManagedRuntimeCatalog>;
  readonly now: number;
  readonly soakMs: number;
  readonly report?: (message: string) => void;
}): { readonly catalog: ManagedRuntimeCatalogData; readonly changes: BundledSnapshotChange[] } {
  const cutoff = input.now - input.soakMs;
  const providers = { ...input.bundled.providers };
  const changes: BundledSnapshotChange[] = [];
  for (const provider of MANAGED_RUNTIME_CATALOG_PROVIDERS) {
    const current = providers[provider];
    if (!current) continue;
    const candidate = soakedRelease(input.history, provider, cutoff);
    if (!candidate || compareManagedRuntimeReleases({ provider, current, candidate }) !== "newer")
      continue;
    const selected = { schemaVersion: 1 as const, providers: { [provider]: candidate } };
    const missing = approvedTargetKeys(provider).filter((key) => !candidate.artifacts[key]);
    if (missing.length > 0) {
      // A soaked release can predate a target expansion. Only a valid historical subset
      // can be deferred. Keep the entire bundled release until a complete one soaks.
      validateManagedRuntimeCatalog(selected);
      input.report?.(
        `Keeping ${provider} ${current.version}: ${candidate.version} lacks ${missing.join(", ")}.`,
      );
      continue;
    }
    providers[provider] = withoutRetiredTargets(
      provider,
      validateManagedRuntimeCandidate(selected, provider),
    );
    changes.push({ provider, from: current.version, to: candidate.version });
  }
  return { catalog: { ...input.bundled, providers }, changes };
}
