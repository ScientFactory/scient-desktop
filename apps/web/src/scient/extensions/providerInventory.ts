import type { EnvironmentRpcInput } from "@t3tools/client-runtime/rpc";
import type { ServerProvider, ServerProviderUpdatedPayload, WS_METHODS } from "@t3tools/contracts";

export interface ProviderInventoryView {
  readonly readDenied?: true;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly phase: "unknown" | "checking" | "ready" | "partial" | "error";
  readonly errors: ReadonlyArray<string>;
}

export const UNKNOWN_PROVIDER_INVENTORY: ProviderInventoryView = {
  providers: [],
  phase: "unknown",
  errors: [],
};

type RefreshInput = EnvironmentRpcInput<typeof WS_METHODS.serverRefreshProviders>;

export function providerInventoryScope(providers: ReadonlyArray<ServerProvider>): string {
  return JSON.stringify(
    providers
      .map(({ instanceId, enabled, installed, nativeInventoryGeneration }) => [
        instanceId,
        enabled,
        installed,
        nativeInventoryGeneration ?? null,
      ])
      .sort(),
  );
}

/**
 * Missing retained snapshots mean eviction or a reply from before the scan, not an authoritative
 * empty plugin list: within one inventory generation a reply only adds or replaces scans, and an
 * older scan never replaces a newer one. Only a new generation resets them.
 */
export function mergeProviderInventory(
  previous: ReadonlyArray<ServerProvider>,
  incoming: ReadonlyArray<ServerProvider>,
  roots: ReadonlySet<string>,
): ReadonlyArray<ServerProvider> {
  return incoming.map((provider) => {
    const prior = previous.find((entry) => entry.instanceId === provider.instanceId);
    const snapshots = new Map(
      (prior?.nativeInventoryGeneration === provider.nativeInventoryGeneration
        ? (prior?.workspaceSnapshots ?? [])
        : []
      )
        .filter((snapshot) => roots.has(snapshot.cwd))
        .map((snapshot) => [snapshot.cwd, snapshot]),
    );
    for (const snapshot of provider.workspaceSnapshots ?? []) {
      const held = snapshots.get(snapshot.cwd);
      if (!roots.has(snapshot.cwd)) continue;
      if (held && Date.parse(held.checkedAt) > Date.parse(snapshot.checkedAt)) continue;
      snapshots.set(snapshot.cwd, snapshot);
    }
    return { ...provider, workspaceSnapshots: [...snapshots.values()] };
  });
}

/** The agents that report their own plugins and servers; the others have nothing to wait for. */
const INVENTORY_DRIVERS: ReadonlySet<string> = new Set(["codex", "claudeAgent", "scient", "droid"]);

/**
 * Whether an agent that should have reported has not. Agents that are off, not installed or
 * keep no inventory never report, and that is not something missing.
 */
function hasUnknownInventory(providers: ReadonlyArray<ServerProvider>, roots: ReadonlySet<string>) {
  return providers.some(
    (provider) =>
      provider.enabled &&
      provider.installed &&
      INVENTORY_DRIVERS.has(provider.driver) &&
      (provider.plugins === undefined ||
        provider.mcpServers === undefined ||
        [...roots].some(
          (cwd) =>
            provider.workspaceSnapshots?.find((snapshot) => snapshot.cwd === cwd)?.plugins ===
            undefined,
        )),
  );
}

/** Per-workspace reads that may run at once; each scans one project root for one agent. */
const READ_CONCURRENCY = 4;
/** A complete inventory this recent is shown again on a revisit without reading it again. */
export const PROVIDER_INVENTORY_REUSE_MS = 60_000;

/** The last complete inventory of one page scope, kept across visits. */
export interface RetainedProviderInventory {
  readonly providers: ReadonlyArray<ServerProvider>;
  /** The last provider-store revision the inventory reflects. */
  readonly revision: number | null | undefined;
  readonly readAt: number;
}

/**
 * One mounted page's request, retaining replies only for its project roots. Workspace reads run
 * concurrently up to READ_CONCURRENCY; a recent retained inventory is shown without any read.
 */
export function createProviderInventoryRequest({
  roots,
  providerScope,
  read,
  publish,
  retained,
  retain,
  now = Date.now,
}: {
  readonly roots: ReadonlySet<string>;
  readonly providerScope?: string;
  readonly read: (input: RefreshInput) => Promise<ServerProviderUpdatedPayload>;
  readonly publish: (view: ProviderInventoryView) => void;
  readonly retained?: RetainedProviderInventory | undefined;
  readonly retain?: (inventory: RetainedProviderInventory) => void;
  readonly now?: () => number;
}) {
  let providers: ReadonlyArray<ServerProvider> = retained?.providers ?? [];
  let received = retained !== undefined;
  let disposed = false;
  let initial = true;
  let pending = false;
  let lastRevision: number | null | undefined;
  let running: Promise<void> | null = null;
  const errors = new Map<string, string>();
  const emit = (checking: boolean) => {
    if (disposed) return;
    publish({
      providers,
      phase: checking
        ? "checking"
        : !received
          ? "error"
          : errors.size > 0 || hasUnknownInventory(providers, roots)
            ? "partial"
            : "ready",
      errors: [...errors.values()],
    });
  };

  /** Whether this read answered. */
  const fetch = async (target: RefreshInput): Promise<boolean> => {
    if (disposed) return false;
    // Any full raw reply also observes revisions received before this request started.
    pending = false;
    const key = JSON.stringify([target.instanceId ?? null, target.cwd ?? null]);
    try {
      const reply = await read({
        ...target,
        workspaceSnapshotsOnDemand: false,
        refreshModels: false,
        refreshManagedRuntimeCatalog: false,
      });
      if (disposed) return false;
      // The config stream admits the replacement scope; this request cannot publish across it.
      if (
        providerScope !== undefined &&
        providerInventoryScope(reply.providers) !== providerScope
      ) {
        disposed = true;
        return false;
      }
      providers = mergeProviderInventory(providers, reply.providers, roots);
      received = true;
      errors.delete(key);
      emit(true);
      return true;
    } catch (error) {
      if (disposed) return false;
      const message = error instanceof Error ? error.message : "Could not read agent extensions.";
      errors.set(key, target.cwd ? `${target.cwd}: ${message}` : message);
      emit(true);
      return false;
    }
  };

  const drain = async () => {
    emit(true);
    // oxlint-disable-next-line eslint/no-unmodified-loop-condition -- fetch clears pending and can dispose; refresh/dispose also update these flags while reads await.
    while (pending && !disposed) {
      const listed = await fetch({});
      if (initial && listed && !disposed) {
        initial = false;
        const targets = providers
          .filter((provider) => provider.enabled && provider.installed)
          .flatMap((provider) =>
            [...roots].map((cwd) => ({ instanceId: provider.instanceId, cwd })),
          );
        let next = 0;
        await Promise.all(
          Array.from({ length: Math.min(READ_CONCURRENCY, targets.length) }, async () => {
            // oxlint-disable-next-line eslint/no-unmodified-loop-condition -- workers share `next`; dispose sets `disposed` while reads await.
            while (next < targets.length && !disposed) await fetch(targets[next++]!);
          }),
        );
      }
    }
    // Only an inventory every agent and root answered is shown again on a later visit.
    if (!disposed && received && errors.size === 0 && !hasUnknownInventory(providers, roots))
      retain?.({ providers, revision: lastRevision, readAt: now() });
    emit(false);
  };

  const run = (): Promise<void> => {
    running ??= Promise.resolve()
      .then(drain)
      .finally(() => {
        running = null;
        if (pending && !disposed) void run();
      });
    return running;
  };

  const refresh = (revision: number | null): Promise<void> => {
    if (disposed || revision === lastRevision) return running ?? Promise.resolve();
    lastRevision = revision;
    pending = true;
    return run();
  };

  return {
    /** Shows a recent retained inventory as it is; otherwise reads everything again. */
    start(): Promise<void> {
      if (retained !== undefined && now() - retained.readAt < PROVIDER_INVENTORY_REUSE_MS) {
        initial = false;
        lastRevision = retained.revision;
        emit(false);
        return Promise.resolve();
      }
      return refresh(null);
    },
    /** Reads again once per new provider-store revision. */
    refresh,
    changesFailed(message: string | null) {
      if (message === null) errors.delete("changes");
      else errors.set("changes", message);
      emit(running !== null);
    },
    dispose() {
      disposed = true;
    },
  };
}
