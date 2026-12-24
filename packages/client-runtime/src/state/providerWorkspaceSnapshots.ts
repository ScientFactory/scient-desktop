import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerConfig, ServerProviderWorkspaceSnapshot } from "@t3tools/contracts/server";
import * as Equal from "effect/Equal";

type ServerProviderEntry = ServerConfig["providers"][number];

/**
 * The provider-wide fields a workspace snapshot builds on. A live session, a sign-out, a
 * /usage-limits change, or a server rescan that changed the skills shows up here, so a snapshot
 * fetched before it no longer applies.
 */
// SCIENT-FORK:START — a full inventory reply's own machine fields decide its provenance. Replies
// leave out the models and the catalog digest, so those come from the config's provider, as upstream.
const snapshotBasis = (
  provider: ServerProviderEntry | undefined,
  configProvider: ServerProviderEntry | undefined = provider,
) =>
  provider && {
    nativeInventoryGeneration: provider.nativeInventoryGeneration,
    enabled: provider.enabled,
    models: configProvider?.models,
    // The digest stands for the lists, which load with a snapshot and must not unseat it.
    ...(configProvider?.catalogDigest === undefined
      ? { slashCommands: provider.slashCommands, skills: provider.skills }
      : { catalogDigest: configProvider.catalogDigest }),
    ...(configProvider?.workspaceRescannedAt === undefined
      ? {}
      : { workspaceRescannedAt: configProvider.workspaceRescannedAt }),
  };
// SCIENT-FORK:END

export interface FetchedWorkspaceSnapshot {
  readonly instanceId: ProviderInstanceId;
  readonly snapshot: ServerProviderWorkspaceSnapshot;
  readonly basis: ReturnType<typeof snapshotBasis>;
}

const MAX_FETCHED_WORKSPACE_SNAPSHOTS = 32;

/**
 * Servers with `providerWorkspaceSnapshotsOnDemand` leave per-cwd snapshots out of the config,
 * so the ones this client fetched are merged back in. Older servers send every snapshot and
 * their drops, so their config is used as is.
 */
export function withFetchedWorkspaceSnapshots(
  config: ServerConfig,
  fetched: ReadonlyArray<FetchedWorkspaceSnapshot>,
): ServerConfig {
  if (
    fetched.length === 0 ||
    config.environment.capabilities.providerWorkspaceSnapshotsOnDemand !== true
  ) {
    return config;
  }
  return {
    ...config,
    providers: config.providers.map((provider) => {
      // A dropped snapshot reads as lost, and the composer fetches it again.
      const own = fetched.filter(
        (entry) =>
          entry.instanceId === provider.instanceId &&
          Equal.equals(entry.basis, snapshotBasis(provider)),
      );
      return own.length === 0
        ? provider
        : { ...provider, workspaceSnapshots: own.map((entry) => entry.snapshot) };
    }),
  };
}

export function recordFetchedWorkspaceSnapshot(
  current: ReadonlyArray<FetchedWorkspaceSnapshot>,
  input: { readonly instanceId: ProviderInstanceId; readonly cwd: string; readonly fresh: boolean },
  providers: ServerConfig["providers"],
  configProvider: ServerProviderEntry | undefined,
  // The config's provider when the reply lands: a reply from a retired inventory never applies,
  // even when the request started under it.
  currentProvider: ServerProviderEntry | undefined = configProvider,
): ReadonlyArray<FetchedWorkspaceSnapshot> {
  const provider = providers.find((candidate) => candidate.instanceId === input.instanceId);
  if (provider?.nativeInventoryGeneration !== currentProvider?.nativeInventoryGeneration) {
    return current;
  }
  // A cwd reply leaves out the machine lists, so its basis is the config's, as upstream.
  const basis = snapshotBasis(configProvider);
  const snapshot = provider?.workspaceSnapshots?.find((candidate) => candidate.cwd === input.cwd);
  const stored = current.find(
    (entry) => entry.instanceId === input.instanceId && entry.snapshot.cwd === input.cwd,
  );
  // A cached answer from the server would otherwise re-render every config reader.
  if (
    !input.fresh &&
    snapshot &&
    stored &&
    Equal.equals(stored.snapshot, snapshot) &&
    Equal.equals(stored.basis, basis)
  ) {
    return current;
  }
  // A fresh scan drops the cwd's snapshots for every provider, as the server does.
  const kept = current.filter(
    (entry) =>
      entry.snapshot.cwd !== input.cwd || (!input.fresh && entry.instanceId !== input.instanceId),
  );
  if (!snapshot) return kept.length === current.length ? current : kept;
  return [...kept, { instanceId: input.instanceId, snapshot, basis }].slice(
    -MAX_FETCHED_WORKSPACE_SNAPSHOTS,
  );
}

// SCIENT-FORK:START — full refreshes update the same bounded composer cache.
export function recordFetchedWorkspaceInventory(
  current: ReadonlyArray<FetchedWorkspaceSnapshot>,
  providers: ServerConfig["providers"],
  configProviders: ServerConfig["providers"],
): ReadonlyArray<FetchedWorkspaceSnapshot> {
  // A full reply replaces every entry; reject a retired scope before clearing any of them.
  if (
    providers.some(
      (provider) =>
        provider.nativeInventoryGeneration !==
        configProviders.find((candidate) => candidate.instanceId === provider.instanceId)
          ?.nativeInventoryGeneration,
    ) ||
    configProviders.some(
      (provider) =>
        provider.nativeInventoryGeneration !==
        providers.find((candidate) => candidate.instanceId === provider.instanceId)
          ?.nativeInventoryGeneration,
    )
  ) {
    return current;
  }
  const next = providers
    .flatMap((provider) => {
      const basis = snapshotBasis(
        provider,
        configProviders.find((candidate) => candidate.instanceId === provider.instanceId),
      );
      return (provider.workspaceSnapshots ?? []).map((snapshot) => ({
        instanceId: provider.instanceId,
        snapshot,
        basis,
      }));
    })
    .slice(-MAX_FETCHED_WORKSPACE_SNAPSHOTS);
  return Equal.equals(current, next) ? current : next;
}
// SCIENT-FORK:END
