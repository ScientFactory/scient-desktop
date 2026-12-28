import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerProvider } from "@t3tools/contracts/server";
import { useMessages } from "gt-react";
import type * as Cause from "effect/Cause";
import { useContext, useEffect, useEffectEvent, useState } from "react";

import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { AGENT_CHECK_WAIT_MS, agentCheckWaits, extensionsChanges } from "./extensionsState";
import {
  createProviderInventoryRequest,
  providerInventoryScope,
  type ProviderInventoryView,
  type RetainedProviderInventory,
  UNKNOWN_PROVIDER_INVENTORY,
} from "./providerInventory";

/** Scopes whose last complete inventory a revisit shows at once; few pages share a session. */
const RETAINED_SCOPES = 8;
const retainedInventories = new Map<string, RetainedProviderInventory>();

function retainInventory(scopeKey: string, inventory: RetainedProviderInventory) {
  retainedInventories.delete(scopeKey);
  retainedInventories.set(scopeKey, inventory);
  for (const key of retainedInventories.keys()) {
    if (retainedInventories.size <= RETAINED_SCOPES) break;
    retainedInventories.delete(key);
  }
}

/**
 * For a page that scans no inventory. There nothing else ends the wait for an agent's own report:
 * the server reads each agent when Extensions opens, and says nothing when that read fails. Every
 * agent still missing its plugins or its servers gets one wait, whenever it first shows up that
 * way, and each wait ends at its time. An agent that reported both is forgotten.
 */
export function useAgentCheckWaits({
  environmentId,
  providers,
  enabled,
}: {
  readonly environmentId: EnvironmentId;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly enabled: boolean;
}): void {
  const registry = useContext(RegistryContext);
  const waits = useAtomValue(agentCheckWaits(environmentId));
  const silentKey = JSON.stringify(
    providers
      .filter(
        (provider) =>
          provider.enabled &&
          provider.installed &&
          (provider.plugins === undefined || provider.mcpServers === undefined),
      )
      .map((provider) => provider.instanceId),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The open page owns the timer that ends its agents' waits.
  useEffect(() => {
    if (!enabled) return;
    const atom = agentCheckWaits(environmentId);
    const silent: ReadonlyArray<string> = JSON.parse(silentKey);
    const now = Date.now();
    const next = new Map(
      silent.map((id) => {
        const until = waits.get(id) ?? now + AGENT_CHECK_WAIT_MS;
        // A wait whose time passed while no page was open has ended too.
        return [id, until <= now ? 0 : until] as const;
      }),
    );
    if (next.size !== waits.size || [...next].some(([id, until]) => waits.get(id) !== until)) {
      // The change runs this again, which then finds nothing to change and sets the timer.
      registry.set(atom, next);
      return;
    }
    const first = Math.min(...[...next.values()].filter((until) => until > 0));
    if (first === Infinity) return;
    const timer = window.setTimeout(
      () =>
        registry.set(
          atom,
          new Map([...next].map(([id, until]) => [id, until === first ? 0 : until])),
        ),
      first - now,
    );
    return () => window.clearTimeout(timer);
  }, [registry, environmentId, enabled, silentKey, waits]);
}

export function useProviderInventory({
  environmentId,
  roots,
  projectsKnown,
  providers,
  enabled,
}: {
  readonly environmentId: EnvironmentId;
  readonly roots: ReadonlyArray<string>;
  readonly projectsKnown: boolean;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly enabled: boolean;
}): ProviderInventoryView {
  const registry = useContext(RegistryContext);
  const messages = useMessages();
  // A translation update must not restart the inventory requests the effect owns.
  const describeFailure = useEffectEvent((cause: Cause.Cause<unknown>) =>
    formatEnvironmentQueryError(cause, messages),
  );
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const permitted = useAtomValue(serverEnvironment.refreshProviders.permissionAtom(environmentId));
  const rootsKey = JSON.stringify([...new Set(roots)].sort());
  const providersKey = providerInventoryScope(providers);
  const scopeKey = JSON.stringify([
    environmentId,
    rootsKey,
    providersKey,
    enabled,
    projectsKnown,
    canRead,
    permitted,
  ]);
  const [result, setResult] = useState<{
    readonly scopeKey: string;
    readonly view: ProviderInventoryView;
  } | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The mounted page owns cancellable inventory requests and its revision subscription.
  useEffect(() => {
    if (!enabled || !projectsKnown || !canRead || !permitted) return;
    let active = true;
    const request = createProviderInventoryRequest({
      roots: new Set<string>(JSON.parse(rootsKey)),
      providerScope: providersKey,
      read: async (input) => {
        if (!active) throw new Error("Inventory request cancelled.");
        const reply = await runAtomCommand(
          registry,
          serverEnvironment.refreshProviders,
          { environmentId, input },
          { reportFailure: false },
        );
        if (reply._tag === "Failure") throw new Error(describeFailure(reply.cause));
        return reply.value;
      },
      publish: (view) => setResult({ scopeKey, view }),
      retained: retainedInventories.get(scopeKey),
      retain: (inventory) => retainInventory(scopeKey, inventory),
    });
    void request.start();
    const unsubscribe = registry.subscribe(
      extensionsChanges({ environmentId, input: {} }),
      (change) => {
        if (change._tag === "Failure") {
          request.changesFailed(describeFailure(change.cause));
        } else if (change._tag === "Success") {
          request.changesFailed(null);
          // Servers without the separate count announce every change through `revision`.
          void request.refresh(change.value.providerStoreRevision ?? change.value.revision);
        }
      },
      { immediate: true },
    );
    return () => {
      active = false;
      request.dispose();
      unsubscribe();
    };
  }, [
    registry,
    environmentId,
    rootsKey,
    providersKey,
    scopeKey,
    enabled,
    projectsKnown,
    canRead,
    permitted,
  ]);

  if (enabled && (!canRead || !permitted)) {
    return {
      providers: [],
      phase: "error",
      readDenied: true,
      errors: ["This connection cannot read agent extensions."],
    };
  }
  if (result?.scopeKey === scopeKey) return result.view;
  const retained = retainedInventories.get(scopeKey);
  return retained === undefined
    ? UNKNOWN_PROVIDER_INVENTORY
    : { providers: retained.providers, phase: "checking", errors: [] };
}
