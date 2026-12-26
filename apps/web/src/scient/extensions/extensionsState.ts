import type { EnvironmentRegistry } from "@t3tools/client-runtime/connection";
import { request } from "@t3tools/client-runtime/rpc";
import {
  awaitAtomResult,
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ExtensionCategory } from "@t3tools/contracts/scient/extensions";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { connectionAtomRuntime } from "../../connection/runtime";

/**
 * Sent with every Discover and store search request, so the server names and filters by only the
 * categories this client decodes.
 */
const knownCategories = ExtensionCategory.literals;

/**
 * Extensions state for one atom runtime. Queries re-read on every event of the
 * one revision feed (connectors, Scient plugins, delivery receipts), so the UI
 * only ever shows what the server committed; provider-store reads follow only
 * the provider-store changes of that feed.
 */
export function createExtensionsAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry.EnvironmentRegistry | R, E>,
) {
  const changes = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:extensions:changes",
    tag: WS_METHODS.extensionsSubscribeChanges,
  });
  const changesOf = ({ environmentId }: { readonly environmentId: EnvironmentId }) =>
    changes({ environmentId, input: {} });
  /**
   * Changes that can alter provider stores or native inventory. Servers without the separate
   * count report every change through `revision`, so nothing they announce is missed.
   */
  const providerStoreChanges = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) =>
      Option.match(AsyncResult.value(get(changes({ environmentId, input: {} }))), {
        onNone: () => undefined,
        onSome: (event) => event.providerStoreRevision ?? event.revision,
      }),
    ).pipe(Atom.withLabel(`environment-data:extensions:provider-store-changes:${environmentId}`)),
  );
  const providerStoreChangesOf = ({ environmentId }: { readonly environmentId: EnvironmentId }) =>
    providerStoreChanges(environmentId);
  /** Re-read on every change; kept a minute after its last reader leaves. */
  const liveQuery = { staleTimeMs: 30_000, idleTtlMs: 60_000, refreshTrigger: changesOf } as const;
  /** Discover reads change rarely: fresh, and kept, for ten minutes. */
  const discoverQuery = {
    staleTimeMs: 10 * 60_000,
    idleTtlMs: 10 * 60_000,
    refreshTrigger: changesOf,
  } as const;

  /** Connectors (with where each is available), Scient plugins and agent support. */
  const inventory = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:extensions:list",
    tag: WS_METHODS.extensionsList,
    ...liveQuery,
  });

  /**
   * A change resolves once the list shows it, so its item stays locked until then. A second
   * switch of agents or projects is worked out from the list on screen: from the old one it
   * would send back what the first switch took away.
   */
  const refreshInventory = (
    { environmentId }: { readonly environmentId: EnvironmentId },
    registry: AtomRegistry.AtomRegistry,
  ) =>
    awaitAtomResult(registry, inventory({ environmentId, input: {} }), { refresh: true }).pipe(
      // The change itself succeeded; a failed read shows on the page that reads the list.
      Effect.ignore,
    );

  /**
   * Every change to connectors and Scient plugins of one
   * environment runs in order, across commands: they share one scheduler.
   */
  const mutationLane = {
    scheduler: createAtomCommandScheduler(),
    concurrency: {
      mode: "serial",
      key: ({ environmentId }: { readonly environmentId: EnvironmentId }) =>
        `extensions:${environmentId}`,
    },
    onSuccess: refreshInventory,
  } as const;

  const perConnector = {
    mode: "singleFlight",
    key: ({
      environmentId,
      input,
    }: {
      readonly environmentId: EnvironmentId;
      readonly input: { readonly connectorId: string };
    }) => JSON.stringify([environmentId, input.connectorId]),
  } as const;

  return {
    changes,
    inventory,
    threadMcpStatus: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:thread:mcp-status",
      tag: WS_METHODS.threadMcpStatusSubscribe,
    }),
    deliveryReceipt: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:extensions:delivery-receipt",
      tag: WS_METHODS.extensionsDeliveryReceipt,
      ...liveQuery,
    }),
    /** Curated home-page sections; `installedConnectorId` follows the change feed. */
    discoverCatalog: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:extensions:discover-catalog",
      tag: WS_METHODS.extensionsDiscoverCatalog,
      execute: (input) =>
        request(WS_METHODS.extensionsDiscoverCatalog, { ...input, knownCategories }),
      ...discoverQuery,
    }),
    /** One curated or registry entry by exact name, whether or not any preview lists it. */
    discoverEntry: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:extensions:discover-entry",
      tag: WS_METHODS.extensionsDiscoverEntry,
      execute: (input) =>
        request(WS_METHODS.extensionsDiscoverEntry, { ...input, knownCategories }),
      ...discoverQuery,
    }),
    /** One registry page per `{ query, category, cursor }`; the server caches registry reads. */
    discoverPage: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:extensions:discover",
      tag: WS_METHODS.extensionsDiscoverSearch,
      execute: (input) =>
        request(WS_METHODS.extensionsDiscoverSearch, { ...input, knownCategories }),
      ...discoverQuery,
    }),
    brandIcon: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:extensions:brand-icon",
      tag: WS_METHODS.extensionsBrandIcon,
      staleTimeMs: 3_600_000,
      idleTtlMs: 3_600_000,
    }),
    providerStorePage: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:extensions:provider-store",
      tag: WS_METHODS.extensionsProviderStoreSearch,
      execute: (input) =>
        request(WS_METHODS.extensionsProviderStoreSearch, { ...input, knownCategories }),
      refreshTrigger: providerStoreChangesOf,
      staleTimeMs: 60_000,
      // Kept for a while after leaving a category, so going back shows it at once.
      idleTtlMs: 10 * 60_000,
    }),
    pluginKeys: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:extensions:plugin-keys",
      tag: WS_METHODS.extensionsPluginKeys,
      ...liveQuery,
    }),
    bindPluginKey: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:extensions:bind-plugin-key",
      tag: WS_METHODS.extensionsPluginKeyBind,
      ...mutationLane,
    }),
    unbindPluginKey: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:extensions:unbind-plugin-key",
      tag: WS_METHODS.extensionsPluginKeyUnbind,
      ...mutationLane,
    }),
    pluginContents: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:extensions:plugin-contents",
      tag: WS_METHODS.extensionsPluginContents,
      ...liveQuery,
    }),
    skillDocument: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:extensions:skill-document",
      tag: WS_METHODS.extensionsSkillDocument,
      ...liveQuery,
    }),
    providerStoreEntry: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:extensions:provider-store-entry",
      tag: WS_METHODS.extensionsProviderStoreEntry,
      refreshTrigger: providerStoreChangesOf,
      staleTimeMs: 60_000,
      idleTtlMs: 60_000,
    }),
    addConnector: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:extensions:add-connector",
      tag: WS_METHODS.extensionsConnectorAdd,
      ...mutationLane,
    }),
    moveSettingsServer: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:extensions:move-settings-server",
      tag: WS_METHODS.extensionsSettingsServerMove,
      ...mutationLane,
    }),
    updateConnector: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:extensions:update-connector",
      tag: WS_METHODS.extensionsConnectorUpdate,
      ...mutationLane,
    }),
    removeConnector: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:extensions:remove-connector",
      tag: WS_METHODS.extensionsConnectorRemove,
      ...mutationLane,
    }),
    /** Undoes the last change to a local connector's folder, or brings a removed one back. */
    undoConnector: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:extensions:undo-connector",
      tag: WS_METHODS.extensionsConnectorUndo,
      ...mutationLane,
    }),
    /** A local connector as an .mcpb file; changes nothing. */
    exportConnector: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:extensions:export-connector",
      tag: WS_METHODS.extensionsConnectorExport,
      concurrency: perConnector,
    }),
    installScientPlugin: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:extensions:install-plugin",
      tag: WS_METHODS.extensionsPluginInstall,
      ...mutationLane,
    }),
    removeScientPlugin: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:extensions:remove-plugin",
      tag: WS_METHODS.extensionsPluginRemove,
      ...mutationLane,
    }),
    setScientPluginEnabled: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:extensions:set-plugin-enabled",
      tag: WS_METHODS.extensionsPluginSetEnabled,
      ...mutationLane,
    }),
    /** Starting sign-in or a test changes nothing until the server reports it. */
    startConnectorSignIn: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:extensions:start-connector-sign-in",
      tag: WS_METHODS.extensionsConnectorStartSignIn,
      concurrency: perConnector,
    }),
    /** Local servers other apps on that computer run, for Add local connector. */
    listImportableConnectors: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:extensions:importable-connectors",
      tag: WS_METHODS.extensionsConnectorImportable,
    }),
    /** Reads a bundle's manifest for the add form; changes nothing. */
    inspectLocalBundle: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:extensions:inspect-local-bundle",
      tag: WS_METHODS.extensionsConnectorInspectLocal,
    }),
    testConnector: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:extensions:test-connector",
      tag: WS_METHODS.extensionsConnectorTest,
      concurrency: perConnector,
      onSuccess: refreshInventory,
    }),
    /** Provider snapshots carry the result; the server pushes them to every client. */
    actOnProviderPlugin: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:provider-plugins:act",
      tag: WS_METHODS.providerPluginsAct,
      concurrency: {
        mode: "serial",
        // A full Codex catalog refresh can take minutes. Keep writes in order, but
        // let them proceed while the server refreshes its inventory.
        key: ({ environmentId, input }) =>
          JSON.stringify([
            environmentId,
            input.instanceId,
            input.action.type === "refresh-inventory",
          ]),
      },
    }),
  };
}

/**
 * The running action of one item and what it left to show. It lives outside
 * the item's component because a successful add replaces the entry's row with
 * its connector's row while that connector's sign-in is still opening.
 */
export interface ExtensionItemOperation {
  readonly busy: string | null;
  readonly error: string | null;
  /** The sign-in page the browser refused to open; offered as a link. */
  readonly blockedSignInUrl: string | null;
  /** The connector's `updatedAt` when its sign-in page opened. */
  readonly signInStartedAt: string | null;
}

const IDLE_EXTENSION_ITEM_OPERATION: ExtensionItemOperation = {
  busy: null,
  error: null,
  blockedSignInUrl: null,
  signInStartedAt: null,
};

/** Keyed by `extensionItemOperationKey`; one per environment and item. */
export const extensionItemOperation = Atom.family((key: string) =>
  Atom.make<ExtensionItemOperation>(IDLE_EXTENSION_ITEM_OPERATION).pipe(
    Atom.keepAlive,
    Atom.withLabel(`extensions:item-operation:${key}`),
  ),
);

export function extensionItemOperationKey(environmentId: EnvironmentId, item: string): string {
  return JSON.stringify([environmentId, item]);
}

/**
 * Per agent of one environment, when the wait for its own plugins and servers ends (epoch ms), or
 * 0 once it ended: its check failed or the time passed. One wait covers both fields, since
 * whatever is still missing at its end is unavailable. For pages that scan no inventory.
 */
export const agentCheckWaits = Atom.family((environmentId: EnvironmentId) =>
  Atom.make<ReadonlyMap<string, number>>(new Map<string, number>()).pipe(
    Atom.keepAlive,
    Atom.withLabel(`extensions:agent-check-waits:${environmentId}`),
  ),
);

/**
 * How long an agent's check may stay unanswered. The server gives an agent's own read up to 30
 * seconds, so one still silent after this has failed, or the reply was lost.
 */
export const AGENT_CHECK_WAIT_MS = 40_000;

const extensionsAtoms = createExtensionsAtoms(connectionAtomRuntime);

export const extensionsChanges = extensionsAtoms.changes;
export const extensionsInventory = extensionsAtoms.inventory;
export const threadMcpStatus = extensionsAtoms.threadMcpStatus;
export const extensionsDeliveryReceipt = extensionsAtoms.deliveryReceipt;
export const extensionsDiscoverCatalog = extensionsAtoms.discoverCatalog;
export const extensionsDiscoverEntry = extensionsAtoms.discoverEntry;
export const extensionsDiscoverPage = extensionsAtoms.discoverPage;
export const addConnector = extensionsAtoms.addConnector;
export const moveSettingsServer = extensionsAtoms.moveSettingsServer;
export const updateConnector = extensionsAtoms.updateConnector;
export const removeConnector = extensionsAtoms.removeConnector;
export const undoConnector = extensionsAtoms.undoConnector;
export const exportConnector = extensionsAtoms.exportConnector;
export const installScientPlugin = extensionsAtoms.installScientPlugin;
export const removeScientPlugin = extensionsAtoms.removeScientPlugin;
export const setScientPluginEnabled = extensionsAtoms.setScientPluginEnabled;
export const startConnectorSignIn = extensionsAtoms.startConnectorSignIn;
export const testConnector = extensionsAtoms.testConnector;
export const inspectLocalBundle = extensionsAtoms.inspectLocalBundle;
export const listImportableConnectors = extensionsAtoms.listImportableConnectors;
export const actOnProviderPlugin = extensionsAtoms.actOnProviderPlugin;

export const extensionsProviderStorePage = extensionsAtoms.providerStorePage;
export const extensionsProviderStoreEntry = extensionsAtoms.providerStoreEntry;

export const extensionsBrandIcon = extensionsAtoms.brandIcon;
export const extensionsPluginContents = extensionsAtoms.pluginContents;
export const extensionsSkillDocument = extensionsAtoms.skillDocument;

export const extensionsPluginKeys = extensionsAtoms.pluginKeys;
export const bindPluginKey = extensionsAtoms.bindPluginKey;
export const unbindPluginKey = extensionsAtoms.unbindPluginKey;
