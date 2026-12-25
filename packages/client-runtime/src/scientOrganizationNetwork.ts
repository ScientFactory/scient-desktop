/**
 * Pairing addresses for an environment's organization network listener: one per address of the
 * machine, each naming the listener's certificate so the link can carry its fingerprint.
 */
import { msg, mSource, type M } from "gt-i18n";
import type { AdvertisedEndpoint } from "@t3tools/contracts/remoteAccess";
import type { OrganizationNetworkStatus } from "@t3tools/contracts/scient/organizationNetwork";
import { createAdvertisedEndpoint } from "@t3tools/shared/advertisedEndpoint";
import {
  formatHostForUrl,
  isLocalLoopbackHost,
  isWildcardHost,
} from "@t3tools/shared/hostClassification";
import { parseUrl } from "@t3tools/shared/url";

const ORGANIZATION_NETWORK_ENDPOINT_PREFIX = "organization-network:";

export function isOrganizationNetworkEndpoint(endpoint: Pick<AdvertisedEndpoint, "id">): boolean {
  return endpoint.id.startsWith(ORGANIZATION_NETWORK_ENDPOINT_PREFIX);
}

/** Empty unless the listener is up: a link to a closed port would only fail later. */
export function organizationNetworkEndpoints(
  status: OrganizationNetworkStatus | null,
  resolve: M = mSource,
): ReadonlyArray<AdvertisedEndpoint> {
  const certificateFingerprint = status?.certificateFingerprint;
  if (status?.state !== "listening" || certificateFingerprint === undefined) return [];
  return status.addresses.map((address) => ({
    ...createAdvertisedEndpoint({
      id: `${ORGANIZATION_NETWORK_ENDPOINT_PREFIX}${address}`,
      label: resolve(msg("Organization network")),
      provider: {
        id: "organization-network",
        label: resolve(msg("Organization network")),
        kind: "private-network",
        isAddon: false,
      },
      httpBaseUrl: `https://${formatHostForUrl(address)}:${status.port}/`,
      reachability: "private-network",
      // A browser cannot be told to trust the server's own certificate.
      hostedHttpsCompatibility: "requires-configuration",
      source: "server",
    }),
    certificateFingerprint,
  }));
}

/** The address a browser loaded this client from, when another device could open it too. */
function servedFromEndpoint(servedFrom: string, resolve: M): ReadonlyArray<AdvertisedEndpoint> {
  const url = parseUrl(servedFrom);
  if (
    url === null ||
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    isLocalLoopbackHost(url.hostname) ||
    isWildcardHost(url.hostname) ||
    /(?:^|\.)localhost\.?$/u.test(url.hostname)
  ) {
    return [];
  }
  return [
    createAdvertisedEndpoint({
      id: `served-from:${url.origin}`,
      label: resolve(msg("This address")),
      provider: { id: "served-from", label: "served-from", kind: "core", isAddon: false },
      httpBaseUrl: url.origin,
      reachability: "lan",
      // The link stays on this address, as it did before the list had a second entry.
      hostedHttpsCompatibility: "unknown",
      source: "server",
    }),
  ];
}

/**
 * `endpoints` followed by the organization network's. An address already listed, such as the one
 * this client is connected over, is replaced: only the listener's own entry names its certificate.
 *
 * A client with no list links to the address it was loaded from. `servedFrom` keeps that link
 * first once the organization network gives the list its first entries.
 */
export function withOrganizationNetworkEndpoints(
  endpoints: ReadonlyArray<AdvertisedEndpoint>,
  status: OrganizationNetworkStatus | null,
  resolve: M = mSource,
  servedFrom: string | null = null,
): ReadonlyArray<AdvertisedEndpoint> {
  const added = organizationNetworkEndpoints(status, resolve);
  if (added.length === 0) return endpoints;
  const origins = new Set(added.map((endpoint) => parseUrl(endpoint.httpBaseUrl)?.origin));
  const listed =
    endpoints.length === 0 && servedFrom !== null
      ? servedFromEndpoint(servedFrom, resolve)
      : endpoints;
  return [
    ...listed.filter((endpoint) => !origins.has(parseUrl(endpoint.httpBaseUrl)?.origin)),
    ...added,
  ];
}

/** What the address picker says beside an organization network address. */
export function organizationNetworkShareHint(endpoint: AdvertisedEndpoint, resolve: M): string {
  const address = parseUrl(endpoint.httpBaseUrl)?.hostname ?? endpoint.httpBaseUrl;
  return resolve(
    msg`${{ address }}, for the Scient desktop app on your organization's network or VPN`,
  );
}
