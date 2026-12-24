import { useListState, useRememberListPage } from "./extensionHistory";
import type { McpServerConfig } from "@t3tools/contracts/agentTools";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type {
  RemovedConnectorSummary,
  ScientPluginSummary,
} from "@t3tools/contracts/scient/extensions";
import type { ServerProviderMcpServer } from "@t3tools/contracts/server";
import { AuthProvidersManageScope } from "@t3tools/contracts/auth";
import { useEnvironmentScope } from "../../state/session";
import { T, useGT, useMessages } from "gt-react";
import { Link } from "@tanstack/react-router";
import { RefreshCwIcon } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";

import { useMcpServerDialog } from "../../components/settings/McpServerDialog";
import { SettingsSearchTarget } from "../../components/settings/settingsLayout";
import type { SettingsSearchItemId } from "../../components/settings/settingsSearch";
import { useAtomCommand } from "../../state/use-atom-command";
import { actOnProviderPlugin, undoConnector } from "./extensionsState";
import { openAuthorizationPage } from "./openAuthorizationPage";
import { Button } from "../../components/ui/button";
import { NativeSelect } from "../../components/ui/select";
import { useEnvironment } from "../../state/environments";
import { MoveSettingsServerDialog } from "./MoveSettingsServerDialog";
import { EditSettingsServerDialog, SettingsServerItem } from "./SettingsServerItem";
import { AddYourOwn } from "./AddYourOwn";
import {
  ConnectorItem,
  PluginItem,
  ProviderPluginItem,
  ProviderServerItem,
} from "./ExtensionItems";
import { ActionError, commandFailureMessage } from "./ExtensionsFeedback";
import {
  ExtensionsPage,
  ExtensionsSection,
  ExtensionsTopBar,
  SectionAction,
  SectionShowAllToggle,
  MutedLine,
  useExtensionsEnvironment,
} from "./ExtensionsPage";
import { ExtensionRow, ExtensionTable } from "./ExtensionRow";
import {
  collectProviderExtensionGroups,
  connectorsReach,
  type ExtensionKind,
  type ProviderExtensionGroup,
  canEditSettingsServer,
  providerAvailable,
  providerExtensionAudience,
  showsKind,
  takesSettingsServer,
  worksWithOptions,
} from "./extensionsView";
import { useInstalledEntries } from "./installedEntries";
import { providerInventoryMessage } from "./providerInventoryCopy";
import { useWindowFocusRefresh } from "./useWindowFocusRefresh";
import { AccountServiceItem } from "./AccountServicePages";
import {
  ACCOUNT_SERVICES,
  type AccountService,
  accountServicePlugin,
  accountServiceOfServer,
  installedAccountServices,
} from "./accountServices";
import { isWhatsAppInstalled, useWhatsAppStatus } from "./whatsAppState";
import { AgentSkills } from "../skills/AgentSkills";
import { PersonalSkillsSection } from "../skills/PersonalSkillsSection";
import { ProjectSkills } from "../skills/ProjectSkills";
import { ScientSkillsLibrary, ScientSkillsTitle } from "../skills/ScientSkillsLibrary";

/** Rows the table shows before "Show all". */
const PREVIEW_ROWS = 24;

/** Codex's gateway to the ChatGPT apps, which the list already shows one by one. */
const isAppGateway = (group: ProviderExtensionGroup, server: ServerProviderMcpServer) =>
  group.provider.driver === "codex" && server.name === "codex_apps";

/**
 * Each agent's own plugins and servers, one row per installation. No row for a plugin another
 * agent shares, a project merely echoes, or a single service can manage directly. Skip a server a listed app,
 * its plugin or Codex's apps stand for, unless only its row offers a needed sign-in.
 */
function agentRows(
  groups: ReadonlyArray<ProviderExtensionGroup>,
  services: ReadonlyArray<AccountService>,
) {
  const providers = groups.map((group) => group.provider);
  const installations = new Set<string>();
  const rows: ReactNode[] = [];
  for (const group of groups) {
    const folded = new Set(
      services.flatMap((service) => {
        const wrapper = accountServicePlugin(group.provider, service);
        return wrapper ? [wrapper.id] : [];
      }),
    );
    for (const { plugin, cwd } of group.plugins) {
      // Two agents that load the same plugin share its id; each agent's own plugins do not.
      const owner =
        providerExtensionAudience(group.provider, plugin, providers).layer === "shared"
          ? "shared"
          : group.provider.instanceId;
      // Machine-wide plugins come first, so a project that reports the same one, in the same
      // state, adds nothing; one turned off for that project alone is its own row.
      const everywhere = `${owner}:${plugin.id}:${plugin.enabled}`;
      const id = cwd === undefined ? everywhere : `${everywhere}:${cwd}`;
      if (installations.has(id) || installations.has(everywhere)) continue;
      installations.add(id);
      if (cwd === undefined && folded.has(plugin.id)) continue;
      rows.push(
        <ProviderPluginItem
          key={`${group.provider.instanceId}:plugin:${plugin.id}:${cwd ?? ""}`}
          provider={group.provider}
          label={group.label}
          plugin={plugin}
          workspace={cwd}
        />,
      );
    }
  }
  for (const group of groups)
    for (const server of group.mcpServers) {
      const ofPlugin =
        Boolean(server.pluginId) || server.scope === "plugin" || server.name.startsWith("plugin:");
      // Keep sign-in reachable even when the plugin cannot identify its live server.
      const needsRow = server.canStartSignIn === true || server.status === "needs-auth";
      if (
        (ofPlugin && !needsRow) ||
        isAppGateway(group, server) ||
        accountServiceOfServer(group.provider, server, services)
      )
        continue;
      rows.push(
        <ProviderServerItem
          key={`${group.provider.instanceId}:server:${server.name}`}
          provider={group.provider}
          label={group.label}
          server={server}
        />,
      );
    }
  return rows;
}

/**
 * Everything this environment has, in one table like claude.ai's Connectors page: the services
 * the agents reach through their accounts, Scient's connectors, then each agent's own plugins,
 * apps and servers. A service several agents reach is one row naming them all. What comes built
 * into Scient follows in its own table.
 */
function YoursTable({
  selected,
  connectorsShown,
  connectorsNote,
  groups,
  accountServices,
  curated,
  plugins,
}: {
  readonly selected: ProviderInstanceId | null;
  readonly connectorsShown: boolean;
  readonly connectorsNote: string | undefined;
  readonly groups: ReadonlyArray<ProviderExtensionGroup>;
  readonly accountServices: ReadonlyArray<AccountService>;
  readonly curated: ReturnType<typeof useInstalledEntries>;
  readonly plugins: ReadonlyArray<ScientPluginSummary>;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [expanded, setExpanded] = useListState("expanded", false);
  const [edited, setEdited] = useState<{
    readonly name: string;
    readonly server: McpServerConfig;
  } | null>(null);
  const [moved, setMoved] = useState<{
    readonly name: string;
    readonly server: McpServerConfig;
  } | null>(null);
  const { environmentId, canWrite, inventory, inventoryError, providers, providerInventory } =
    useExtensionsEnvironment();
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const { status: whatsApp } = useWhatsAppStatus(canWrite ? environmentId : null);
  const scientServices = ACCOUNT_SERVICES.filter(
    (service) => service.scientSetup === "whatsapp" && isWhatsAppInstalled(whatsApp?.state),
  );
  const settings = useEnvironment(environmentId)?.serverConfig?.settings;
  const settingsServers = settings?.mcpServers ?? {};
  // T3's full form for what the one-line form can't keep: headers, sign-in
  // settings and environment values.
  const serverDialog = useMcpServerDialog({
    environmentId,
    refusesStaleChanges: true,
  });
  const act = useAtomCommand(actOnProviderPlugin, { reportFailure: true });
  const waitingForConnection = useRef(false);
  const refreshAgents = () => {
    for (const group of groups)
      void act({
        environmentId,
        input: { instanceId: group.provider.instanceId, action: { type: "refresh-inventory" } },
      });
  };
  useWindowFocusRefresh(() => {
    if (!waitingForConnection.current) return;
    waitingForConnection.current = false;
    refreshAgents();
  });

  // What the person added in Scient first, then what each agent brings.
  const rows = [
    ...(connectorsShown ? (inventory?.connectors ?? []) : [])
      .filter(
        (connector) =>
          selected === null ||
          connector.agents === undefined ||
          connector.agents.includes(selected),
      )
      .map((connector) => (
        <ConnectorItem
          key={connector.connectorId}
          connector={connector}
          entry={curated.find((entry) => entry.installedConnectorId === connector.connectorId)}
        />
      )),
    ...Object.entries(settingsServers)
      .filter(
        ([, server]) =>
          selected === null ||
          providers.some(
            (provider) =>
              provider.instanceId === selected && takesSettingsServer(provider.driver, server),
          ),
      )
      .toSorted(([left], [right]) => left.localeCompare(right))
      .map(([name, server]) => (
        <SettingsServerItem
          key={`settings:${name}`}
          name={name}
          server={server}
          editing={edited?.name === name}
          onEdit={() =>
            canEditSettingsServer(server)
              ? setEdited({ name, server })
              : serverDialog.edit(name, server)
          }
          onMove={
            canWrite && canManageProviders && inventory?.movesSettingsServers === true
              ? () => setMoved({ name, server })
              : undefined
          }
        />
      )),
    ...plugins
      .filter((plugin) => plugin.origin !== "built-in")
      .map((plugin) => <PluginItem key={plugin.pluginId} plugin={plugin} />),
    ...[...scientServices, ...accountServices].map((service) => (
      <AccountServiceItem key={`account:${service.id}`} service={service} />
    )),
    ...agentRows(groups, accountServices),
  ];
  const builtIn = plugins.filter((plugin) => plugin.origin === "built-in");
  // Where an agent's own account adds apps: ChatGPT for Codex and Scient Agent, claude.ai for Claude.
  const chatGptApps = groups.some(
    (group) =>
      (group.provider.driver === "scient" && group.provider.accountAppsAvailable === true) ||
      (group.provider.driver === "codex" && group.provider.auth.type === "chatgpt"),
  );
  const claudeConnectors = groups.some(
    (group) =>
      group.provider.driver === "claudeAgent" && group.provider.accountAppsAvailable === true,
  );
  const addMore = (url: string) => {
    waitingForConnection.current = true;
    void openAuthorizationPage(async () => url);
  };
  return (
    <SettingsSearchTarget
      id={"extensions-connected-services" satisfies SettingsSearchItemId}
      className="grid gap-10 outline-none"
    >
      <ExtensionsSection
        title={gt({ context: "the user's own extensions" })`Yours`}
        action={
          <div className="flex items-center gap-2">
            <SectionAction icon={RefreshCwIcon} disabled={!canWrite} onClick={refreshAgents}>
              {gt`Refresh`}
            </SectionAction>
            {rows.length > PREVIEW_ROWS ? (
              <SectionShowAllToggle
                total={rows.length}
                expanded={expanded}
                onExpandedChange={setExpanded}
              />
            ) : null}
          </div>
        }
      >
        {inventory === null && inventoryError ? (
          <MutedLine>
            <T>Unavailable.</T>
          </MutedLine>
        ) : null}
        {canWrite && settings?.disabledAgentMcpServers.length ? (
          <Button
            size="sm"
            variant="outline"
            render={<Link to="/settings/tools" search={{ machine: environmentId }} />}
          >
            {gt`Found in your agents`}
          </Button>
        ) : null}
        {connectorsNote ? <MutedLine>{connectorsNote}</MutedLine> : null}
        {/* A read that ended with gaps says which below; the rows are what the agents reported. */}
        {providerInventory.phase !== "ready" && providerInventory.phase !== "partial" ? (
          <MutedLine>{providerInventoryMessage(providerInventory, messages)}</MutedLine>
        ) : null}
        {providerInventory.errors.map((error) => (
          <MutedLine key={error}>{error}</MutedLine>
        ))}
        {rows.length === 0 ? (
          <MutedLine>
            {inventory === null
              ? gt`Loading…`
              : gt`Nothing yet. Find something in Discover, or add your own.`}
          </MutedLine>
        ) : (
          <ExtensionTable
            label={
              selected
                ? gt`Yours, for this agent`
                : gt({ context: "the user's own extensions" })`Yours`
            }
          >
            {expanded ? rows : rows.slice(0, PREVIEW_ROWS)}
          </ExtensionTable>
        )}
        {edited !== null ? (
          <EditSettingsServerDialog {...edited} onClose={() => setEdited(null)} />
        ) : null}
        {serverDialog.dialog}
        {moved !== null ? (
          <MoveSettingsServerDialog {...moved} onClose={() => setMoved(null)} />
        ) : null}
        {chatGptApps || claudeConnectors ? (
          <div className="flex flex-wrap gap-2">
            {chatGptApps ? (
              <Button variant="ghost-muted" size="sm" onClick={() => addMore(CHATGPT_APPS_PAGE)}>
                <T>Add apps on ChatGPT</T>
              </Button>
            ) : null}
            {claudeConnectors ? (
              <Button
                variant="ghost-muted"
                size="sm"
                onClick={() => addMore(CLAUDE_CONNECTORS_PAGE)}
              >
                <T>Add connectors on claude.ai</T>
              </Button>
            ) : null}
          </div>
        ) : null}
      </ExtensionsSection>
      {builtIn.length > 0 ? (
        <ExtensionsSection
          id={"extensions-scient-plugins" satisfies SettingsSearchItemId}
          title={gt`Built into Scient`}
        >
          <ExtensionTable label={gt`Built into Scient`}>
            {builtIn.map((plugin) => (
              <PluginItem key={plugin.pluginId} plugin={plugin} />
            ))}
          </ExtensionTable>
        </ExtensionsSection>
      ) : null}
    </SettingsSearchTarget>
  );
}

const REMOVED_DATE_FORMAT = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

// SCIENT-FORK: Decision 9 (2026-12-07): removals by the person or an agent stay undoable here.
/** Connectors removed in the last 30 days, the person's or an agent's, each with its Undo. */
function RecentlyRemoved({
  removed,
  canWrite,
}: {
  readonly removed: ReadonlyArray<RemovedConnectorSummary>;
  readonly canWrite: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { environmentId } = useExtensionsEnvironment();
  const undo = useAtomCommand(undoConnector, { reportFailure: true });
  const [pending, setPending] = useState<string | null>(null);
  // The server's reason when an Undo is refused (connected again, the plugin off, too late).
  const [refused, setRefused] = useState<{
    readonly connectorId: string;
    readonly message: string;
  } | null>(null);
  return (
    <ExtensionsSection
      id={"extensions-recently-removed" satisfies SettingsSearchItemId}
      title={gt`Recently removed`}
    >
      <ul aria-label={gt`Recently removed`} className="grid gap-1">
        {removed.map((entry) => {
          const on = REMOVED_DATE_FORMAT.format(Date.parse(entry.removedAt));
          const until = REMOVED_DATE_FORMAT.format(Date.parse(entry.expiresAt));
          return (
            <ExtensionRow
              key={entry.connectorId}
              target={null}
              name={entry.displayName}
              feedback={
                refused?.connectorId === entry.connectorId ? (
                  <ActionError message={refused.message} />
                ) : undefined
              }
              tagline={
                entry.removedBy === "agent"
                  ? gt`Removed by an agent on ${{ on }}. You can bring it back until ${{ until }}.`
                  : gt`Removed on ${{ on }}. You can bring it back until ${{ until }}.`
              }
              trailing={
                <Button
                  size="xs"
                  variant="outline"
                  disabled={!canWrite || pending !== null}
                  onClick={() => {
                    setPending(entry.connectorId);
                    setRefused(null);
                    void undo({ environmentId, input: { connectorId: entry.connectorId } })
                      .then((result) => {
                        const message = commandFailureMessage(result, messages);
                        if (message !== null)
                          setRefused({ connectorId: entry.connectorId, message });
                      })
                      .finally(() => setPending(null));
                  }}
                >
                  {pending === entry.connectorId ? gt`Bringing back…` : gt`Undo`}
                </Button>
              }
            />
          );
        })}
      </ul>
    </ExtensionsSection>
  );
}

const CHATGPT_APPS_PAGE = "https://chatgpt.com/apps";
const CLAUDE_CONNECTORS_PAGE = "https://claude.ai/customize/connectors";

function Installed({ kind }: { readonly kind: ExtensionKind | undefined }) {
  const gt = useGT();
  useRememberListPage(gt`Installed`);
  const { environmentId, inventory, inventoryError, providers, providerInventory, canWrite } =
    useExtensionsEnvironment();
  const [worksWith, setWorksWith] = useListState<ProviderInstanceId | null>("worksWith", null);
  // The agents this person has; ones Scient merely knows about are not worth filtering by.
  const options = worksWithOptions(inventory?.providerSupport ?? [], providers).filter((option) =>
    providers.some(
      (provider) => provider.instanceId === option.instanceId && providerAvailable(provider),
    ),
  );
  const selected = options.find((option) => option.instanceId === worksWith) ?? null;
  const groups = collectProviderExtensionGroups(
    providerInventory.providers,
    selected?.instanceId ?? null,
  );
  const curated = useInstalledEntries();
  // Each agent's inventory counts as it arrives; one that never reports holds nothing back.
  const accountServices = installedAccountServices(
    providerInventory.providers,
    selected?.instanceId ?? null,
  );
  const plugins = inventory?.plugins ?? [];

  return (
    <>
      <ExtensionsTopBar tab="installed" kind={kind}>
        <span className="flex items-center gap-2">
          <AddYourOwn kind={kind} />
          <span className="min-w-0 w-56 max-w-full">
            <NativeSelect
              size="sm"
              aria-label={gt`Works with`}
              value={worksWith ?? ""}
              onChange={(event) =>
                setWorksWith(
                  options.find((option) => option.instanceId === event.target.value)?.instanceId ??
                    null,
                )
              }
            >
              <option value="">{gt`Works with any agent`}</option>
              {options.map((option) => (
                <option key={option.instanceId} value={option.instanceId}>
                  {option.label}
                </option>
              ))}
            </NativeSelect>
          </span>
        </span>
      </ExtensionsTopBar>
      {inventoryError ? <MutedLine>{inventoryError}</MutedLine> : null}
      {inventory?.diagnostics.map((diagnostic) => (
        <p
          key={`${diagnostic.code}:${diagnostic.subject ?? ""}`}
          role="alert"
          className="text-sm text-destructive-foreground"
        >
          {diagnostic.message}
        </p>
      ))}
      {!canWrite ? (
        <MutedLine>
          <T>This connection can view extensions but not change them.</T>
        </MutedLine>
      ) : null}

      {showsKind(kind, "plugins") ? (
        <YoursTable
          selected={selected?.instanceId ?? null}
          connectorsShown={connectorsReach(selected)}
          connectorsNote={
            !connectorsReach(selected)
              ? (selected?.support?.reason ??
                (selected === null
                  ? gt`This agent does not support remote MCP servers.`
                  : gt`${{ agent: selected.label }} does not support remote MCP servers.`))
              : selected?.support?.status === "conditional"
                ? selected.support.reason
                : undefined
          }
          groups={groups}
          accountServices={accountServices}
          curated={curated}
          plugins={plugins}
        />
      ) : null}
      {showsKind(kind, "plugins") && (inventory?.removed?.length ?? 0) > 0 ? (
        <RecentlyRemoved removed={inventory?.removed ?? []} canWrite={canWrite} />
      ) : null}

      {showsKind(kind, "skills") ? (
        <>
          <ExtensionsSection title={gt`Your skills`}>
            <PersonalSkillsSection environmentId={environmentId} providers={providers} />
          </ExtensionsSection>
          <ExtensionsSection title={<ScientSkillsTitle />}>
            <ScientSkillsLibrary environmentId={environmentId} providers={providers} onlyActive />
          </ExtensionsSection>
          <ExtensionsSection title={gt`Agent skills`}>
            <AgentSkills
              environmentId={environmentId}
              providers={providers}
              instanceId={selected?.instanceId ?? null}
            />
          </ExtensionsSection>
          <ExtensionsSection title={gt`Project skills`}>
            <ProjectSkills environmentId={environmentId} />
          </ExtensionsSection>
        </>
      ) : null}
    </>
  );
}

/** Settings ▸ Extensions ▸ Installed: everything this environment already has. */
export function InstalledPage({ kind }: { readonly kind?: ExtensionKind | undefined }) {
  return (
    <ExtensionsPage loadProviderInventory={kind !== "skills"}>
      <Installed kind={kind} />
    </ExtensionsPage>
  );
}
