import type { ServerProvider } from "@t3tools/contracts/server";
import { causeErrorTag } from "@t3tools/shared/observability";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";

import {
  enrichProviderSnapshotWithVersionAdvisory,
  type ProviderMaintenanceCapabilities,
} from "@t3tools/provider-core/server/maintenanceResolver";
import * as ProviderLatestVersions from "@t3tools/provider-core/server/ProviderLatestVersions";

/**
 * Background maintenance enrichment, used as a driver's
 * `makeManagedServerProvider.enrichSnapshot` hook: republishes update/version
 * advisory metadata without performing any model or capability discovery. A
 * failure is only logged as "<label> version advisory enrichment failed".
 */
export const enrichSnapshotWithVersionAdvisory = (
  label: string,
  input: {
    readonly snapshot: ServerProvider;
    readonly maintenanceCapabilities: ProviderMaintenanceCapabilities;
    readonly enableProviderUpdateChecks?: boolean;
    readonly publishSnapshot: (snapshot: ServerProvider) => Effect.Effect<void>;
    readonly stampIdentity?: (snapshot: ServerProvider) => ServerProvider;
    readonly httpClient: HttpClient.HttpClient;
    readonly latestVersions: ProviderLatestVersions.ProviderLatestVersions["Service"];
  },
): Effect.Effect<void> => {
  const stampIdentity = input.stampIdentity ?? ((value) => value);
  return enrichProviderSnapshotWithVersionAdvisory(input.snapshot, input.maintenanceCapabilities, {
    enableProviderUpdateChecks: input.enableProviderUpdateChecks,
  }).pipe(
    Effect.provideService(HttpClient.HttpClient, input.httpClient),
    Effect.provideService(ProviderLatestVersions.ProviderLatestVersions, input.latestVersions),
    Effect.flatMap((enrichedSnapshot) => input.publishSnapshot(stampIdentity(enrichedSnapshot))),
    Effect.catchCause((cause) =>
      Effect.logWarning(`${label} version advisory enrichment failed`, {
        errorTag: causeErrorTag(cause),
      }),
    ),
    Effect.asVoid,
  );
};
