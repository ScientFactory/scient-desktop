import { pluginGlyph } from "./builtInPluginIcons";
import { usePluginKeys, pluginKeyStatusLabel } from "./PluginKeys";
import { AddConnectorDialog } from "./AddConnectorDialog";
import type {
  ConnectorSummary,
  ConnectorTestResult,
  DiscoverEntry,
  ScientPluginSummary,
  ProviderStoreApp,
} from "@t3tools/contracts/scient/extensions";
import type {
  ServerProvider,
  ServerProviderMcpServer,
  ServerProviderPlugin,
} from "@t3tools/contracts/server";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { useNavigate } from "@tanstack/react-router";
import { msg, T, useGT, useMessages, plural, part } from "gt-react";
import { EllipsisIcon } from "lucide-react";
import { createContext, useContext, useRef, useState, type ReactNode } from "react";

import type { MessageResolver } from "../../i18n/messages";
import { useAtomCommand } from "../../state/use-atom-command";
import { actOnProviderPlugin } from "./extensionsState";
import { Button } from "../../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../../components/ui/menu";
import {
  type ActionFeedbackState,
  type ConnectorActionsState,
  type PluginActionsState,
  useAddEntry,
  useActionLock,
  useConnectorActions,
  usePluginActions,
  useProviderPluginActions,
  useProviderServerActions,
} from "./extensionActions";
import {
  fixConnectorPrompt,
  improveConnectorPrompt,
  useConnectorAgentChat,
} from "./connectorAgentChat";
import { ActionError, SignInBlockedNotice } from "./ExtensionsFeedback";
import { useExtensionsEnvironment } from "./ExtensionsPage";
import { ExtensionRow, type ExtensionTarget } from "./ExtensionRow";
import { AddForAgents } from "./AgentPicker";
import {
  providerExtensionAudience,
  providerServerConnectLabel,
  providerServerDisplayName,
  connectorActions,
  connectorStatusText,
  entryName,
  entryNeedsSetup,
  entryTagline,
  MCP_SERVER_STATUS_TEXT,
  TEST_OUTCOME_LABELS,
  connectorAudience,
} from "./extensionsView";
import { useWindowFocusRefresh } from "./useWindowFocusRefresh";

/** Navigates to a detail page, for menu items that cannot be links themselves. */
function useOpenExtension() {
  const navigate = useNavigate();
  return (target: ExtensionTarget) => {
    switch (target.kind) {
      case "provider-store":
        return void navigate({
          to: "/settings/extensions/item/store/$instanceId/$entryId",
          params: { instanceId: target.instanceId, entryId: target.entryId },
        });
      case "connector":
        return void navigate({
          to: "/settings/extensions/item/connector/$connectorId",
          params: { connectorId: target.connectorId },
        });
      case "server":
        return void navigate({
          to: "/settings/extensions/item/server/$",
          params: { _splat: target.name },
        });
      case "plugin":
        return void navigate({
          to: "/settings/extensions/item/plugin/$pluginId",
          params: { pluginId: target.pluginId },
        });
      case "provider-plugin":
        return void navigate({
          to: "/settings/extensions/item/provider/$instanceId/plugin/$pluginId",
          params: { instanceId: target.instanceId, pluginId: target.pluginId },
          search: (previous) => ({
            ...previous,
            ...(target.workspace ? { workspace: target.workspace } : {}),
          }),
        });
      case "provider-server":
        return void navigate({
          to: "/settings/extensions/item/provider/$instanceId/server/$serverName",
          params: { instanceId: target.instanceId, serverName: target.serverName },
        });
      case "account":
        return void navigate({
          to: "/settings/extensions/item/account/$serviceId",
          params: { serviceId: target.serviceId },
        });
    }
  };
}

export function ActionFeedback({
  feedback,
  waitingForSignIn = false,
  testResult = null,
  onSaveAddress,
  locked = false,
}: {
  readonly feedback: ActionFeedbackState;
  readonly waitingForSignIn?: boolean;
  readonly testResult?: ConnectorTestResult | null;
  /** Offered when a Test found the server moved on its own origin. */
  readonly onSaveAddress?: (url: string) => void;
  readonly locked?: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  return (
    <>
      <ActionError message={feedback.error} />
      <SignInBlockedNotice url={feedback.blockedSignInUrl} />
      {waitingForSignIn && feedback.blockedSignInUrl === null ? (
        <p className="text-xs text-muted-foreground">
          <T>Finish signing in in your browser. This updates when the service confirms.</T>
        </p>
      ) : null}
      {testResult ? (
        <p role="status" className="text-xs break-words text-muted-foreground">
          {testResult.movedTo !== undefined
            ? gt`Moved to ${{ url: testResult.movedTo }}.`
            : testResult.outcome === "ok"
              ? gt`${{ outcome: messages(TEST_OUTCOME_LABELS[testResult.outcome]) }} · ${plural({ count: testResult.tools.length }, { one: part`${{ count: testResult.tools.length }} tool`, other: part`${{ count: testResult.tools.length }} tools` })}`
              : testResult.message
                ? gt`${{ outcome: messages(TEST_OUTCOME_LABELS[testResult.outcome]) }} · ${{ message: testResult.message }}`
                : messages(TEST_OUTCOME_LABELS[testResult.outcome])}
        </p>
      ) : null}
      {testResult?.movedTo !== undefined && onSaveAddress !== undefined ? (
        <SaveAddressButton url={testResult.movedTo} locked={locked} onSaveAddress={onSaveAddress} />
      ) : null}
    </>
  );
}

export function SaveAddressButton({
  url,
  locked,
  onSaveAddress,
}: {
  readonly url: string;
  readonly locked: boolean;
  readonly onSaveAddress: (url: string) => void;
}) {
  return (
    <div>
      <Button size="xs" variant="outline" disabled={locked} onClick={() => onSaveAddress(url)}>
        <T>Save new address</T>
      </Button>
    </div>
  );
}

export function hasFeedback(feedback: ActionFeedbackState, extra: boolean): boolean {
  return feedback.error !== null || feedback.blockedSignInUrl !== null || extra;
}

/** The "⋯" of an added item. Open always works; changes need settings permission. */
export function ItemMenu({
  name,
  target,
  children,
}: {
  readonly name: string;
  readonly target: ExtensionTarget | null;
  readonly children?: ReactNode;
}) {
  const gt = useGT();
  const open = useOpenExtension();
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button size="icon-sm" variant="ghost-muted" aria-label={gt`More for ${{ name }}`} />
        }
      >
        <EllipsisIcon aria-hidden />
      </MenuTrigger>
      <MenuPopup align="end">
        {target ? (
          <MenuItem onClick={() => open(target)}>
            {gt({ context: "verb, opens an extension's page" })`Open`}
          </MenuItem>
        ) : null}
        {target && children ? <MenuSeparator /> : null}
        {children}
      </MenuPopup>
    </Menu>
  );
}

/** Menu entries for a connector's row. */
function ConnectorMenuItems({
  connector,
  actions,
}: {
  readonly connector: ConnectorSummary;
  readonly actions: ConnectorActionsState;
}) {
  const gt = useGT();
  const allowed = connectorActions(connector);
  return (
    <>
      <MenuItem disabled={actions.locked || !allowed.canTest} onClick={() => void actions.test()}>
        {gt({ context: "verb, tests a connector" })`Test`}
      </MenuItem>
      {connector.auth.type === "oauth" ? (
        <MenuItem disabled={!actions.canSignIn} onClick={() => void actions.signIn()}>
          {connector.status === "connected" ? gt`Sign in again` : gt`Sign in`}
        </MenuItem>
      ) : null}
      {allowed.tryWithoutSignIn ? (
        <MenuItem disabled={actions.locked} onClick={() => void actions.tryWithoutSignIn()}>
          <T>Try without sign-in</T>
        </MenuItem>
      ) : null}
      <MenuItem
        disabled={actions.locked}
        onClick={() => void actions.setEnabled(!connector.enabled)}
      >
        {connector.enabled ? gt`Turn off` : gt`Turn on`}
      </MenuItem>
      {connector.local !== undefined ? (
        <MenuItem disabled={actions.locked} onClick={() => void actions.restart()}>
          <T>Restart</T>
        </MenuItem>
      ) : null}
      {connector.local !== undefined ? (
        <LocalConnectorMenuItems connector={connector} actions={actions} />
      ) : null}
      <MenuSeparator />
      <MenuItem
        variant="destructive"
        disabled={actions.locked}
        onClick={() => void actions.remove()}
      >
        <T>Remove</T>
      </MenuItem>
    </>
  );
}

/** Problem text an agent fixing the connector starts from: what stops it starting, then its error. */
export function connectorProblem(connector: ConnectorSummary): string | undefined {
  return connector.local?.problem ?? connector.local?.missingProgram ?? connector.lastError;
}

/** A local connector's agent chats, Undo and Export; shared by its row and its page. */
export function LocalConnectorMenuItems({
  connector,
  actions,
}: {
  readonly connector: ConnectorSummary;
  readonly actions: ConnectorActionsState;
}) {
  const { environmentId } = useExtensionsEnvironment();
  const startChat = useConnectorAgentChat(environmentId);
  const problem = connectorProblem(connector);
  return (
    <>
      {startChat !== undefined && problem !== undefined ? (
        <MenuItem
          onClick={() =>
            void startChat(
              fixConnectorPrompt(connector.displayName, connector.serverName, problem),
              "fix",
            )
          }
        >
          <T>Fix with an agent</T>
        </MenuItem>
      ) : null}
      {startChat !== undefined ? (
        <MenuItem
          onClick={() =>
            void startChat(
              improveConnectorPrompt(connector.displayName, connector.serverName),
              "improve",
            )
          }
        >
          <T>Improve with an agent</T>
        </MenuItem>
      ) : null}
      {connector.local?.canUndo ? (
        <MenuItem disabled={actions.locked} onClick={() => void actions.undo()}>
          <T>Undo last change</T>
        </MenuItem>
      ) : null}
      <MenuItem disabled={actions.locked} onClick={() => void actions.exportBundle()}>
        <T>Export</T>
      </MenuItem>
    </>
  );
}

export function ConnectorItem({
  connector,
  entry,
}: {
  readonly connector: ConnectorSummary;
  /** The registry or curated entry it came from, for its icon and tagline. */
  readonly entry?: DiscoverEntry | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const actions = useConnectorActions(connector);
  const target: ExtensionTarget = { kind: "connector", connectorId: connector.connectorId };
  const service = entry ? entryName(entry) : connector.displayName;
  const name = connector.accountLabel ? `${service} · ${connector.accountLabel}` : service;
  return (
    <ExtensionRow
      target={target}
      name={name}
      iconName={service}
      audience={connectorAudience(connector)}
      iconUrl={entry?.iconUrl ?? connector.iconUrl}
      tagline={
        (entry ? entryTagline(entry) : undefined) ??
        connector.description ??
        connector.local?.commandLine ??
        connector.url
      }
      status={
        actions.busy === "sign-in" ? gt`Opening sign-in…` : connectorStatusText(connector, messages)
      }
      trailing={
        <ItemMenu name={name} target={target}>
          <ConnectorMenuItems connector={connector} actions={actions} />
        </ItemMenu>
      }
      feedback={
        hasFeedback(actions.feedback, actions.waitingForSignIn || actions.testResult !== null) ? (
          <ActionFeedback
            feedback={actions.feedback}
            waitingForSignIn={actions.waitingForSignIn}
            testResult={actions.testResult}
            onSaveAddress={(url) => void actions.saveAddress(url)}
            locked={actions.locked}
          />
        ) : null
      }
    />
  );
}

/** Opens the add form for an entry and the agents chosen for it; undefined is every agent. */
type OpenEntrySetup = (
  entry: DiscoverEntry,
  agents: ReadonlyArray<ProviderInstanceId> | undefined,
) => void;

const EntrySetupContext = createContext<OpenEntrySetup | null>(null);

function useEntrySetup(): OpenEntrySetup {
  const open = useContext(EntrySetupContext);
  if (open === null) throw new Error("Render entries inside EntrySetupHost.");
  return open;
}

/**
 * Holds the add form of a list's entries above the list. Adding an entry turns its row into its
 * connector's row, and a search then drops the entry for that connector's own row. The form
 * outlives both, for its check or sign-in step.
 */
export function EntrySetupHost({ children }: { readonly children: ReactNode }) {
  const { environmentId, callbackOrigin } = useExtensionsEnvironment();
  const [setup, setSetup] = useState<{
    readonly entry: DiscoverEntry;
    readonly agents: ReadonlyArray<ProviderInstanceId> | undefined;
  } | null>(null);
  return (
    <EntrySetupContext value={(entry, agents) => setSetup({ entry, agents })}>
      {children}
      {setup ? (
        <AddConnectorDialog
          open
          onOpenChange={(next) => {
            if (!next) setSetup(null);
          }}
          environmentId={environmentId}
          callbackOrigin={callbackOrigin}
          entry={setup.entry}
          agents={setup.agents}
        />
      ) : null}
    </EntrySetupContext>
  );
}

/**
 * A registry or curated server. Once added it is its connector; until then
 * Connect adds it, or opens its page when it cannot be added here.
 */
export function EntryItem({ entry }: { readonly entry: DiscoverEntry }) {
  const { inventory } = useExtensionsEnvironment();
  const connector =
    entry.installedConnectorId === undefined
      ? undefined
      : inventory?.connectors.find((item) => item.connectorId === entry.installedConnectorId);
  if (connector) return <ConnectorItem connector={connector} entry={entry} />;
  return <NewEntryItem entry={entry} />;
}

function NewEntryItem({ entry }: { readonly entry: DiscoverEntry }) {
  const gt = useGT();
  const openSetup = useEntrySetup();
  const actions = useAddEntry(entry);
  const open = useOpenExtension();
  const target: ExtensionTarget = { kind: "server", name: entry.name };
  const name = entryName(entry);
  return (
    <ExtensionRow
      target={target}
      name={name}
      iconUrl={entry.iconUrl}
      tagline={entryTagline(entry)}
      status={actions.busy === "add" ? gt`Connecting…` : null}
      trailing={
        entry.installedConnectorId === undefined ? (
          actions.canAdd || entryNeedsSetup(entry) ? (
            <AddForAgents
              name={name}
              disabled={actions.locked}
              onAdd={(agents) =>
                entryNeedsSetup(entry) ? openSetup(entry, agents) : void actions.add(agents)
              }
              trigger={
                <Button size="sm" variant="outline" aria-label={gt`Connect ${{ name }}`}>
                  {gt({ context: "verb, connects a service" })`Connect`}
                </Button>
              }
            />
          ) : (
            // Its page says why Scient can't connect it.
            <Button
              size="sm"
              variant="ghost-muted"
              aria-label={gt`Details for ${{ name }}`}
              onClick={() => open(target)}
            >
              {gt`Details`}
            </Button>
          )
        ) : null
      }
      feedback={
        hasFeedback(actions.feedback, false) ? <ActionFeedback feedback={actions.feedback} /> : null
      }
    />
  );
}

function PluginMenuItems({
  plugin,
  actions,
}: {
  readonly plugin: ScientPluginSummary;
  readonly actions: PluginActionsState;
}) {
  const gt = useGT();
  if (!plugin.canSetEnabled && !plugin.canRemove) return null;
  return (
    <>
      {plugin.canSetEnabled ? (
        <MenuItem
          disabled={actions.locked}
          onClick={() => void actions.setEnabled(!plugin.enabled)}
        >
          {plugin.enabled ? gt`Turn off` : gt`Turn on`}
        </MenuItem>
      ) : null}
      {plugin.canRemove ? (
        <MenuItem
          variant="destructive"
          disabled={actions.locked}
          onClick={() => void actions.remove()}
        >
          <T>Remove</T>
        </MenuItem>
      ) : null}
    </>
  );
}

export function PluginItem({ plugin }: { readonly plugin: ScientPluginSummary }) {
  const gt = useGT();
  const actions = usePluginActions(plugin);
  const target: ExtensionTarget = { kind: "plugin", pluginId: plugin.pluginId };
  return (
    <ExtensionRow
      target={target}
      name={plugin.displayName}
      glyph={pluginGlyph(plugin)}
      tagline={plugin.description}
      type={plugin.origin === "built-in" ? undefined : gt`Plugin`}
      status={
        plugin.origin === "bundle" && !plugin.enabled
          ? gt({ context: "connector status, turned off" })`Off`
          : null
      }
      trailing={
        <ItemMenu name={plugin.displayName} target={target}>
          <PluginMenuItems plugin={plugin} actions={actions} />
        </ItemMenu>
      }
      feedback={
        hasFeedback(actions.feedback, false) ? <ActionFeedback feedback={actions.feedback} /> : null
      }
    />
  );
}

export function ProviderPluginItem({
  provider,
  label,
  plugin,
  workspace,
}: {
  readonly provider: ServerProvider;
  readonly label: string;
  readonly plugin: ServerProviderPlugin;
  readonly workspace: string | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { providers } = useExtensionsEnvironment();
  const actions = useProviderPluginActions(provider, label, plugin, workspace);
  const keyState = usePluginKeys({
    instanceId: provider.instanceId,
    pluginId: plugin.id,
    ...(workspace ? { cwd: workspace } : {}),
  });
  const keyStatus = pluginKeyStatusLabel(keyState.data, provider, messages);
  const name = plugin.displayName ?? plugin.name;
  const target: ExtensionTarget = {
    kind: "provider-plugin",
    instanceId: provider.instanceId,
    pluginId: plugin.id,
    workspace,
  };
  return (
    <ExtensionRow
      target={target}
      name={name}
      audience={providerExtensionAudience(provider, plugin, providers)}
      tagline={plugin.description}
      status={
        !plugin.enabled
          ? gt({ context: "connector status, turned off" })`Off`
          : keyStatus
            ? keyStatus
            : plugin.apps?.length
              ? plugin.apps.some((app) => !app.enabled)
                ? gt`Disabled in Codex`
                : plugin.apps.every((app) => app.connected)
                  ? gt`Connected`
                  : gt`Needs sign-in`
              : null
      }
      trailing={
        <ItemMenu name={name} target={target}>
          {plugin.canSetEnabled ? (
            <MenuItem
              disabled={actions.locked}
              onClick={() => void actions.setEnabled(!plugin.enabled)}
            >
              {plugin.enabled ? gt`Turn off` : gt`Turn on`}
            </MenuItem>
          ) : null}
          {plugin.canUninstall === true ? (
            <MenuItem
              variant="destructive"
              disabled={actions.locked}
              onClick={() => void actions.uninstall()}
            >
              <T>Uninstall</T>
            </MenuItem>
          ) : null}
        </ItemMenu>
      }
      feedback={
        hasFeedback(actions.feedback, false) ? <ActionFeedback feedback={actions.feedback} /> : null
      }
    />
  );
}

export function mcpServerSummary(
  server: ServerProviderMcpServer,
  resolve: MessageResolver,
): string | undefined {
  return server.toolCount === undefined
    ? undefined
    : resolve(
        msg`${plural({ count: server.toolCount }, { one: part`${{ count: server.toolCount }} tool`, other: part`${{ count: server.toolCount }} tools` })}`,
      );
}

export function ProviderServerItem({
  provider,
  label,
  server,
}: {
  readonly provider: ServerProvider;
  readonly label: string;
  readonly server: ServerProviderMcpServer;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { providers } = useExtensionsEnvironment();
  const actions = useProviderServerActions(provider, label, server);
  const statusText = MCP_SERVER_STATUS_TEXT[server.status];
  const target: ExtensionTarget = {
    kind: "provider-server",
    instanceId: provider.instanceId,
    serverName: server.name,
  };
  return (
    <ExtensionRow
      target={target}
      name={providerServerDisplayName(server)}
      audience={providerExtensionAudience(provider, server, providers)}
      // An app the agent has through its own account, not a server it runs.
      type={
        server.scope === "chatgpt" || server.scope === "claudeai"
          ? gt({ context: "a ChatGPT app" })`App`
          : undefined
      }
      tagline={server.error ?? mcpServerSummary(server, messages)}
      status={statusText === null ? null : messages(statusText)}
      trailing={
        <ItemMenu name={server.name} target={target}>
          {server.canStartSignIn === true || server.connectUrl ? (
            <MenuItem disabled={actions.locked} onClick={() => void actions.signIn()}>
              {providerServerConnectLabel(server, messages) ?? gt`Sign in`}
            </MenuItem>
          ) : null}
        </ItemMenu>
      }
      feedback={
        hasFeedback(actions.feedback, false) ? <ActionFeedback feedback={actions.feedback} /> : null
      }
    />
  );
}

export function ProviderAppConnect({
  provider,
  pluginId,
  app,
  disabled = false,
  onConnectionChange,
}: {
  readonly provider: ServerProvider;
  readonly pluginId: string;
  readonly app: ProviderStoreApp;
  readonly disabled?: boolean;
  readonly onConnectionChange?: (() => void) | undefined;
}) {
  const gt = useGT();
  const { environmentId } = useExtensionsEnvironment();
  const act = useAtomCommand(actOnProviderPlugin);
  const waiting = useRef(false);
  useWindowFocusRefresh(() => {
    if (!waiting.current) return;
    waiting.current = false;
    void act({
      environmentId,
      input: {
        instanceId: provider.instanceId,
        action: { type: "refresh-inventory", connectionsOnly: true },
      },
    }).then(() => onConnectionChange?.());
  });
  const lock = useActionLock(
    JSON.stringify(["provider-app", provider.instanceId, pluginId, app.name]),
  );
  return (
    <>
      <Button
        size="sm"
        variant="ghost-primary"
        disabled={lock.locked || disabled || !app.enabled}
        onClick={() =>
          void lock.signIn(
            "sign-in",
            () => {
              waiting.current = true;
              return Promise.resolve(app.installUrl ?? null);
            },
            null,
          )
        }
      >
        {gt`Connect in ChatGPT`}
      </Button>
      <ActionFeedback feedback={lock.feedback} />
    </>
  );
}
