import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { AuthProvidersManageScope } from "@t3tools/contracts/auth";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import type { McpServerConfig, McpServerTransport } from "@t3tools/contracts/agentTools";
import type {
  ConnectorAddInput,
  ConnectorAddResult,
  ConnectorSummary,
  ConnectorTestResult,
  DiscoverEntry,
  ScientPluginSummary,
} from "@t3tools/contracts/scient/extensions";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { GrantScope } from "@t3tools/contracts/scient/secrets";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type {
  ServerProvider,
  ServerProviderMcpServer,
  ServerProviderPlugin,
} from "@t3tools/contracts/server";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { msg, useMessages } from "gt-react";
import { useContext, useEffect, useRef, useState } from "react";

import { toastManager } from "../../components/ui/toast";
import type { MessageResolver } from "../../i18n/messages";
import { ensureLocalApi } from "../../localApi";
import { useEnvironment } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { observeCredentialRepair } from "../analytics/accountBrowserAnalytics";
import { connectorRepairPrompt, openingOutcome } from "../accounts/credentialRepair";
import { commandFailureMessage } from "./ExtensionsFeedback";
import { useExtensionsEnvironment } from "./ExtensionsPage";
import {
  actOnProviderPlugin,
  addConnector,
  type ExtensionItemOperation,
  extensionItemOperation,
  extensionItemOperationKey,
  removeConnector,
  installScientPlugin,
  removeScientPlugin,
  setScientPluginEnabled,
  startConnectorSignIn,
  exportConnector,
  testConnector,
  undoConnector,
  updateConnector,
} from "./extensionsState";
import {
  entryAddTarget,
  entryName,
  installableRemotes,
  settingsServerHasStoredKey,
} from "./extensionsView";
import { installOrReplacePlugin } from "./installOrReplacePlugin";
import { openAuthorizationPage, type SignInOpening } from "./openAuthorizationPage";
import { useWindowFocusRefresh } from "./useWindowFocusRefresh";

/**
 * What one item's last action left to show. Nothing here predicts the server:
 * lists re-read after every change, and only failures and notices stay local.
 */
export interface ActionFeedbackState {
  readonly error: string | null;
  /** The sign-in page the browser refused to open; offered as a link. */
  readonly blockedSignInUrl: string | null;
}

/** What every item's actions share: one action at a time, and its outcome. */
export interface ItemActionsState {
  readonly busy: string | null;
  /** No permission to change settings, or another action of this item is running. */
  readonly locked: boolean;
  readonly feedback: ActionFeedbackState;
}

export interface ConnectorActionsState extends ItemActionsState {
  readonly testResult: ConnectorTestResult | null;
  readonly waitingForSignIn: boolean;
  readonly canSignIn: boolean;
  readonly signIn: () => Promise<void>;
  readonly test: () => Promise<void>;
  readonly setEnabled: (enabled: boolean) => Promise<unknown>;
  /** Local connectors: stops every running copy; the next request starts a fresh one. */
  readonly restart: () => Promise<unknown>;
  /** Sends the whole new scope; the list re-reads the server's answer. */
  readonly setAvailability: (availability: GrantScope) => Promise<unknown>;
  /** The agents that get it; null gives it to every agent again. */
  readonly setAgents: (agents: ReadonlyArray<ProviderInstanceId> | null) => Promise<unknown>;
  /** Whether it was removed; false when the person cancelled or it failed. */
  readonly remove: () => Promise<boolean>;
  /** Local connectors: back to the folder's earlier version, or back after a removal. */
  readonly undo: () => Promise<void>;
  /** Local connectors: saves it as an .mcpb file to share. */
  readonly exportBundle: () => Promise<void>;
  /** Saves the same-origin address a Test reported it moved to; the server checks it again. */
  readonly saveAddress: (url: string) => Promise<void>;
}

export interface PluginActionsState extends ItemActionsState {
  readonly setEnabled: (enabled: boolean) => Promise<unknown>;
  readonly remove: () => Promise<void>;
}

export interface SettingsServerActionsState extends ItemActionsState {
  /** Whether this connection may change them, on a server that refuses stale changes. */
  readonly canManage: boolean;
  /** The organization whose policy locks it, or part of it. */
  readonly managedBy: string | undefined;
  readonly setEnabled: (enabled: boolean) => Promise<unknown>;
  /** Whether it was saved. */
  readonly setTransport: (transport: McpServerTransport) => Promise<boolean>;
  readonly remove: () => Promise<void>;
}

type OperationPatch = (patch: Partial<ExtensionItemOperation>) => void;

/** Writes one item's shared operation state, whichever component shows that item now. */
function operationPatch(
  registry: AtomRegistry.AtomRegistry,
  environmentId: EnvironmentId,
  item: string,
): OperationPatch {
  const atom = extensionItemOperation(extensionItemOperationKey(environmentId, item));
  return (patch) => registry.set(atom, { ...registry.get(atom), ...patch });
}

const connectorItem = (connectorId: string) => `connector:${connectorId}`;

/**
 * Records how opening a sign-in page ended. `startedAt` is the connector's
 * `updatedAt`, so its views can wait for the server to report a change; null
 * for sign-ins that no connector tracks.
 */
function finishSignIn(patch: OperationPatch, opening: SignInOpening, startedAt: string | null) {
  patch({
    blockedSignInUrl: opening.outcome === "blocked" ? opening.url : null,
    ...(opening.outcome === "not-started" || startedAt === null
      ? {}
      : { signInStartedAt: startedAt }),
  });
}

/**
 * One action at a time for `item` (a connector, entry or plugin key), with its
 * outcome. The state is shared per environment and item, so it survives the
 * component that started the action being replaced by another view of the
 * same item. `permitted` replaces the plugin permission for an item that needs a different one.
 */
export function useActionLock(item: string, permitted?: boolean) {
  const m = useMessages();
  const { environmentId, canWrite } = useExtensionsEnvironment();
  const registry = useContext(RegistryContext);
  const operation = useAtomValue(
    extensionItemOperation(extensionItemOperationKey(environmentId, item)),
  );
  const patch = operationPatch(registry, environmentId, item);
  const allowed = useAtomValue(actOnProviderPlugin.permissionAtom(environmentId));
  const locked = !(permitted ?? (canWrite && allowed)) || operation.busy !== null;

  /** Runs one command for this item (`null`: the person stopped it); the item unlocks after it. */
  const run = async <A>(
    action: string,
    execute: () => Promise<AtomCommandResult<A, unknown> | null>,
  ): Promise<AtomCommandResult<A, unknown> | null> => {
    if (locked) return null;
    patch({ busy: action, error: null, blockedSignInUrl: null });
    // `Promise#finally`, not a `finally` block: React Compiler cannot compile
    // `try`/`finally`, and the item must unlock even on a defect.
    const result = await execute().finally(() => patch({ busy: null }));
    patch({ error: result === null ? null : commandFailureMessage(result, m) });
    return result;
  };

  /**
   * Starts a sign-in whose URL `request` obtains. The page opens in the user's
   * browser, or its URL stays here as a link when the browser blocks it.
   */
  const signIn = async (
    action: string,
    request: () => Promise<string | null>,
    startedAt: string | null,
  ): Promise<SignInOpening["outcome"]> => {
    if (locked) return "not-started";
    patch({ busy: action, error: null, blockedSignInUrl: null });
    const opening = await openAuthorizationPage(request).finally(() => patch({ busy: null }));
    finishSignIn(patch, opening, startedAt);
    return opening.outcome;
  };

  return {
    busy: operation.busy,
    locked,
    feedback: {
      error: operation.error,
      blockedSignInUrl: operation.blockedSignInUrl,
    } satisfies ActionFeedbackState,
    signInStartedAt: operation.signInStartedAt,
    patch,
    setError: (error: string | null) => patch({ error }),
    run,
    signIn,
  };
}

async function confirmDestructive(message: string): Promise<boolean> {
  return ensureLocalApi().dialogs.confirm(message, { variant: "destructive" });
}

/** Asks whether a plugin may take the place of the installed one that has its name. */
export const confirmPluginReplace = (m: MessageResolver) => (installedName: string) =>
  confirmDestructive(
    m(
      msg`Replace “${{ name: installedName }}”?\n\nIt is a different plugin with the same name. Replacing it removes its saved data and sign-ins.`,
    ),
  );

export function useConnectorActions(connector: ConnectorSummary): ConnectorActionsState {
  const m = useMessages();
  const { environmentId, callbackOrigin, inventory } = useExtensionsEnvironment();
  const connectorId = connector.connectorId;
  const lock = useActionLock(connectorItem(connectorId));
  // SCIENT-FORK: Decision 9 (2026-12-07): a server that lists removals keeps them for Undo.
  const keepsRemoval = connector.local !== undefined || inventory?.removed !== undefined;
  const update = useAtomCommand(updateConnector, { reportFailure: true });
  const remove = useAtomCommand(removeConnector, { reportFailure: true });
  const undoChange = useAtomCommand(undoConnector, { reportFailure: true });
  const exportLocal = useAtomCommand(exportConnector, { reportFailure: true });
  const test = useAtomCommand(testConnector, { reportFailure: true });
  const startSignIn = useAtomCommand(startConnectorSignIn, { reportFailure: true });
  // A test result belongs to one environment, connector and sign-in
  // (`authRevision` moves on every sign-in, sign-out and credential change).
  // A result from an older sign-in is deleted, not hidden, and an answer that
  // arrives after the sign-in changed is dropped.
  const toolsIdentity = JSON.stringify([environmentId, connectorId, connector.authRevision]);
  const [tested, setTested] = useState<{
    readonly identity: string;
    readonly result: ConnectorTestResult;
  } | null>(null);
  if (tested !== null && tested.identity !== toolsIdentity) setTested(null);
  const liveToolsIdentity = useRef(toolsIdentity);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps a ref mirroring the tools identity for async sign-in handlers to read
  useEffect(() => {
    liveToolsIdentity.current = toolsIdentity;
  }, [toolsIdentity]);
  const testResult = tested?.identity === toolsIdentity ? tested.result : null;

  return {
    busy: lock.busy,
    locked: lock.locked,
    feedback: lock.feedback,
    testResult,
    /** Sign-in opened and the server has not reported a change since. */
    waitingForSignIn: lock.signInStartedAt !== null && lock.signInStartedAt === connector.updatedAt,
    canSignIn: !lock.locked && callbackOrigin !== null,
    signIn: async () => {
      if (callbackOrigin === null) return;
      const start = () =>
        lock.signIn(
          "sign-in",
          async () => {
            const result = await startSignIn({
              environmentId,
              input: { connectorId, callbackOrigin },
            });
            lock.setError(commandFailureMessage(result, m));
            return result._tag === "Success" ? result.value.authorizationUrl : null;
          },
          connector.updatedAt,
        );
      // A locked item starts nothing, so only an unlocked one answers the prompt.
      const repair = lock.locked ? undefined : connectorRepairPrompt(connector, "connector_card");
      await (repair
        ? observeCredentialRepair(environmentId, repair, "reconnect", start, openingOutcome)
        : start());
    },
    test: async () => {
      const identity = toolsIdentity;
      const result = await lock.run("test", () => test({ environmentId, input: { connectorId } }));
      if (identity !== liveToolsIdentity.current) return;
      setTested(
        result?._tag === "Success" && result.value.connectorId === connectorId
          ? { identity, result: result.value }
          : null,
      );
    },
    setEnabled: (enabled: boolean) =>
      lock.run("enable", () => update({ environmentId, input: { connectorId, enabled } })),
    restart: () =>
      lock.run("restart", () => update({ environmentId, input: { connectorId, restart: true } })),
    setAvailability: (availability: GrantScope) =>
      lock.run("availability", () =>
        update({ environmentId, input: { connectorId, availability } }),
      ),
    setAgents: (agents: ReadonlyArray<ProviderInstanceId> | null) =>
      lock.run("availability", () => update({ environmentId, input: { connectorId, agents } })),
    remove: async () => {
      if (lock.locked) return false;
      // Kept for Undo for 30 days; an older server deletes a remote one's sign-in or key at once.
      if (keepsRemoval) {
        const removed = await lock.run("remove", () =>
          remove({ environmentId, input: { connectorId } }),
        );
        if (removed?._tag !== "Success") return false;
        toastManager.add({
          type: "success",
          title: m(msg`Removed ${{ name: connector.displayName }}`),
          actionProps: {
            children: m(msg("Undo")),
            onClick: () =>
              void undoChange({ environmentId, input: { connectorId } }).then((result) => {
                const message = commandFailureMessage(result, m);
                if (message === null) return;
                toastManager.add({
                  type: "error",
                  title: m(msg`Couldn't bring back ${{ name: connector.displayName }}`),
                  description: message,
                });
              }),
          },
        });
        return true;
      }
      const confirmed = await confirmDestructive(
        connector.auth.type === "none"
          ? m(msg`Remove ${{ name: connector.displayName }}? Agents stop receiving it.`)
          : m(
              msg`Remove ${{ name: connector.displayName }}? Its stored sign-in or key is deleted and agents stop receiving it.`,
            ),
      );
      if (!confirmed) return false;
      const removed = await lock.run("remove", () =>
        remove({ environmentId, input: { connectorId } }),
      );
      return removed?._tag === "Success";
    },
    undo: async () => {
      await lock.run("undo", () => undoChange({ environmentId, input: { connectorId } }));
    },
    exportBundle: async () => {
      const exported = await lock.run("export", () =>
        exportLocal({ environmentId, input: { connectorId } }),
      );
      if (exported?._tag === "Success")
        downloadFile(exported.value.fileName, exported.value.base64);
    },
    saveAddress: async (url: string) => {
      const saved = await lock.run("move", () =>
        update({ environmentId, input: { connectorId, url } }),
      );
      if (saved?._tag === "Success") setTested(null);
    },
  };
}

/**
 * Whether this connection can add servers to the environment's settings: the same permission and
 * stale-change check as changing one, and no policy locking the whole list.
 */
export function useCanAddSettingsServer(): boolean {
  const { environmentId } = useExtensionsEnvironment();
  const config = useEnvironment(environmentId)?.serverConfig;
  return (
    useEnvironmentScope(environmentId, AuthProvidersManageScope) &&
    config?.mcpServersExpected === true &&
    config.managedPolicy?.lockedSettings.includes("mcpServers") !== true
  );
}

/** Changes one server in the environment's settings, only while it is still `server`. */
export function useSettingsServerActions(
  name: string,
  server: McpServerConfig,
): SettingsServerActionsState {
  const m = useMessages();
  const { environmentId } = useExtensionsEnvironment();
  const config = useEnvironment(environmentId)?.serverConfig;
  const policy = config?.managedPolicy;
  const managedBy = isManagedSettingPath(policy, `mcpServers.${name}`)
    ? policy?.organization
    : undefined;
  const refusesStaleChanges = config?.mcpServersExpected === true;
  const canManage =
    useEnvironmentScope(environmentId, AuthProvidersManageScope) &&
    refusesStaleChanges &&
    managedBy === undefined;
  const lock = useActionLock(`settings-server:${name}`, canManage);
  const update = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  /** Whether it was saved; false when it failed or the saved server is no longer `server`. */
  const write = async (action: string, next: McpServerConfig | null) => {
    const result = await lock.run(action, () =>
      update({
        environmentId,
        input: {
          patch: { mcpServers: { [name]: next }, mcpServersExpected: { [name]: server } },
        },
      }),
    );
    return result?._tag === "Success";
  };
  return {
    busy: lock.busy,
    locked: lock.locked,
    feedback: lock.feedback,
    canManage,
    managedBy,
    setEnabled: (enabled) => write("enable", { ...server, enabled }),
    setTransport: (transport) => write("edit", { ...server, transport }),
    remove: async () => {
      if (lock.locked) return;
      const confirmed = await confirmDestructive(
        settingsServerHasStoredKey(server)
          ? m(
              msg`Remove ${{ name }}? Its stored sign-in or key is deleted and agents stop receiving it.`,
            )
          : m(msg`Remove ${{ name }}? Agents stop receiving it.`),
      );
      if (confirmed) await write("remove", null);
    },
  };
}

function downloadFile(fileName: string, base64: string) {
  const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: "application/zip" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/**
 * Adds a registry or curated entry in one step, then starts sign-in when the
 * server asks for it. The sign-in belongs to the new connector: its row and
 * page replace this entry's as soon as the lists re-read, and they show the
 * sign-in's progress and outcome.
 */
export function useAddEntry(entry: DiscoverEntry) {
  const m = useMessages();
  const { environmentId, callbackOrigin } = useExtensionsEnvironment();
  const registry = useContext(RegistryContext);
  const lock = useActionLock(`entry:${entry.name}`);
  const add = useAtomCommand(addConnector, { reportFailure: true });
  const startSignIn = useAtomCommand(startConnectorSignIn, { reportFailure: true });
  const remote = installableRemotes(entry)[0];

  return {
    busy: lock.busy,
    locked: lock.locked,
    feedback: lock.feedback,
    canAdd:
      entry.installable &&
      (remote !== undefined || entry.localPackage !== undefined || entry.localBundle !== undefined),
    add: async (agents?: ReadonlyArray<ProviderInstanceId>) => {
      const details = {
        displayName: entryName(entry),
        ...(entry.description?.trim()
          ? { description: entry.description.trim().slice(0, 1000) }
          : {}),
        ...(agents === undefined ? {} : { agents }),
      };
      // Something Scient runs on the computer: a registry bundle, or a package that asks nothing.
      const local: ConnectorAddInput["target"] | undefined =
        remote !== undefined
          ? undefined
          : entry.localBundle !== undefined
            ? {
                type: "registry-bundle",
                name: entry.name,
                version: entry.version,
                bundle: entry.localBundle,
              }
            : entry.localPackage !== undefined && entry.localPackage.environment.length === 0
              ? {
                  type: "local-package",
                  name: entry.name,
                  version: entry.version,
                  package: entry.localPackage,
                  environment: [],
                }
              : undefined;
      if (entry.installable && local !== undefined) {
        const added = await lock.run("add", () =>
          add({ environmentId, input: { target: local, ...details } }),
        );
        if (added?._tag === "Success")
          toastManager.add({
            type: "success",
            title: `${added.value.connector.displayName} added`,
          });
        return;
      }
      if (!entry.installable || remote === undefined || lock.locked) return;
      const addEntry = () =>
        add({
          environmentId,
          input: { target: entryAddTarget(entry, remote.url), ...details },
        });
      const announceReady = (result: AtomCommandResult<ConnectorAddResult, unknown> | null) => {
        if (result?._tag === "Success" && result.value.nextStep === "ready") {
          toastManager.add({
            type: "success",
            title: `${result.value.connector.displayName} added`,
          });
        }
      };
      if (callbackOrigin === null) {
        announceReady(await lock.run("add", addEntry));
        return;
      }
      // The sign-in page is opened through `openAuthorizationPage` from this
      // click, so the web build reserves its tab before the add is awaited.
      const steps: {
        added: AtomCommandResult<ConnectorAddResult, unknown> | null;
        signIn: { readonly patch: OperationPatch; readonly startedAt: string } | null;
      } = { added: null, signIn: null };
      lock.patch({ busy: "add", error: null, blockedSignInUrl: null });
      const opening = await openAuthorizationPage(async () => {
        const added = await addEntry();
        steps.added = added;
        if (added._tag !== "Success" || added.value.nextStep === "ready") return null;
        const connector = added.value.connector;
        const patchConnector = operationPatch(
          registry,
          environmentId,
          connectorItem(connector.connectorId),
        );
        steps.signIn = { patch: patchConnector, startedAt: connector.updatedAt };
        patchConnector({ busy: "sign-in", error: null, blockedSignInUrl: null });
        const started = await startSignIn({
          environmentId,
          input: { connectorId: connector.connectorId, callbackOrigin },
        });
        patchConnector({ error: commandFailureMessage(started, m) });
        return started._tag === "Success" ? started.value.authorizationUrl : null;
      }).finally(() => {
        lock.patch({ busy: null });
        steps.signIn?.patch({ busy: null });
      });
      lock.patch({ error: steps.added === null ? null : commandFailureMessage(steps.added, m) });
      announceReady(steps.added);
      if (steps.signIn !== null) finishSignIn(steps.signIn.patch, opening, steps.signIn.startedAt);
    },
  };
}

export function usePluginActions(plugin: ScientPluginSummary): PluginActionsState {
  const m = useMessages();
  const { environmentId } = useExtensionsEnvironment();
  const lock = useActionLock(`plugin:${plugin.pluginId}`);
  const setEnabled = useAtomCommand(setScientPluginEnabled, { reportFailure: true });
  const remove = useAtomCommand(removeScientPlugin, { reportFailure: true });
  const pluginId = plugin.pluginId;
  return {
    ...lock,
    setEnabled: (enabled: boolean) =>
      lock.run("enable", () => setEnabled({ environmentId, input: { pluginId, enabled } })),
    remove: async () => {
      if (lock.locked) return;
      const confirmed = await confirmDestructive(
        m(
          msg`Remove ${{ name: plugin.displayName }}? Its skills and connected services are removed too.`,
        ),
      );
      if (confirmed) await lock.run("remove", () => remove({ environmentId, input: { pluginId } }));
    },
  };
}

export function useProviderPluginActions(
  provider: ServerProvider,
  label: string,
  plugin: ServerProviderPlugin,
  workspace: string | undefined,
) {
  const m = useMessages();
  const { environmentId } = useExtensionsEnvironment();
  // One installation per workspace; null is the provider's global installation.
  const lock = useActionLock(
    JSON.stringify(["provider-plugin", provider.instanceId, plugin.id, workspace ?? null]),
  );
  const act = useAtomCommand(actOnProviderPlugin, { reportFailure: true });
  const install = useAtomCommand(installScientPlugin, { reportFailure: true });
  return {
    ...lock,
    /** Copies this agent's Agent Plugins package into Scient, or updates the copy there. */
    addToScient: async (updating: boolean) => {
      if (lock.locked) return;
      const name = plugin.displayName ?? plugin.name;
      const result = await lock.run("add", () =>
        installOrReplacePlugin(
          (replace) =>
            install({
              environmentId,
              input: {
                instanceId: provider.instanceId,
                pluginId: plugin.id,
                ...(workspace ? { cwd: workspace } : {}),
                ...(replace ? { replace } : {}),
              },
            }),
          confirmPluginReplace(m),
        ),
      );
      if (result?._tag === "Success")
        toastManager.add({
          type: "success",
          title: updating
            ? m(msg`${{ name }} was updated in Scient`)
            : m(msg`${{ name }} was added to Scient`),
        });
    },
    setEnabled: (enabled: boolean) =>
      lock.run("enable", () =>
        act({
          environmentId,
          input: {
            instanceId: provider.instanceId,
            action: { type: "set-enabled", pluginId: plugin.id, enabled },
            ...(workspace ? { cwd: workspace } : {}),
          },
        }),
      ),
    uninstall: async () => {
      if (lock.locked || plugin.canUninstall !== true) return;
      const name = plugin.displayName ?? plugin.name;
      // Antigravity keeps one plugin folder per OS user, shared with the Antigravity app.
      const confirmed = await confirmDestructive(
        provider.driver === "antigravity"
          ? m(
              msg`Remove ${{ name }} from Antigravity? It is removed from Antigravity for your user account on the computer Scient runs on, including the Antigravity app and every Antigravity agent there.`,
            )
          : m(msg`Remove ${{ name }} from ${{ agent: label }}?`),
      );
      if (!confirmed) return;
      await lock.run("uninstall", () =>
        act({
          environmentId,
          input: {
            instanceId: provider.instanceId,
            action: { type: "uninstall", pluginId: plugin.id },
            ...(workspace ? { cwd: workspace } : {}),
          },
        }),
      );
    },
  };
}

export function useProviderServerActions(
  provider: ServerProvider,
  label: string,
  server: ServerProviderMcpServer,
) {
  const m = useMessages();
  const { environmentId } = useExtensionsEnvironment();
  const lock = useActionLock(JSON.stringify(["provider-server", provider.instanceId, server.name]));
  const act = useAtomCommand(actOnProviderPlugin, { reportFailure: true });
  const waiting = useRef(false);
  useWindowFocusRefresh(() => {
    if (!waiting.current) return;
    waiting.current = false;
    void act({
      environmentId,
      input: { instanceId: provider.instanceId, action: { type: "refresh-inventory" } },
    });
  });
  return {
    ...lock,
    signIn: () =>
      lock.signIn(
        "sign-in",
        async () => {
          if (server.connectUrl) {
            waiting.current = true;
            return server.connectUrl;
          }
          const result = await act({
            environmentId,
            input: {
              instanceId: provider.instanceId,
              action: { type: "mcp-sign-in", serverName: server.name },
            },
          });
          lock.setError(commandFailureMessage(result, m));
          if (result._tag !== "Success") return null;
          if (!result.value.authorizationUrl) {
            toastManager.add({
              type: "info",
              title: m(msg`${{ agent: label }} started sign-in for ${{ server: server.name }}`),
            });
          }
          return result.value.authorizationUrl ?? null;
        },
        null,
      ),
  };
}
