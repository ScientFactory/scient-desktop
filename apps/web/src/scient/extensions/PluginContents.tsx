import { PluginKeys } from "./PluginKeys";
import { ExtensionContentDialog } from "./ExtensionContentDialog";
import { ConnectorToolsList } from "./ConnectorToolsList";
import { DialogFooter } from "../../components/ui/dialog";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../../components/ui/collapsible";
import { useProviderServerActions } from "./extensionActions";
import { MCP_SERVER_STATUS_TEXT, providerLabel } from "./extensionsView";
import { AddLocalConnectorDialog } from "./AddLocalConnectorDialog";
import { commandFailureMessage } from "./ExtensionsFeedback";
import { useAtomCommand } from "../../state/use-atom-command";
import { toastManager } from "../../components/ui/toast";
import { inspectPersonalSkills, scientSkillsInventory } from "../skills/scientSkillsState";
import type { PersonalSkillInspection } from "@t3tools/contracts/scientSkills";
import type {
  ExtensionPluginContents,
  ExtensionPluginContentsInput,
  ExtensionPluginSkill,
} from "@t3tools/contracts/scient/extensions";
import type { ServerProvider, ServerProviderMcpServer } from "@t3tools/contracts/server";
import { nativePluginSkill } from "./pluginSkillInvocation";
import { formatProviderSkillDisplayName } from "@t3tools/shared/inlineSkills";
import { BookOpenIcon, ChevronDownIcon, ChevronRightIcon, ServerIcon } from "lucide-react";
import { T, useGT, useMessages } from "gt-react";
import { useContext, useEffect, useRef, useState } from "react";
import { RegistryContext } from "@effect/atom-react";
import { Button } from "../../components/ui/button";
import { useEnvironmentQuery } from "../../state/query";
import { SkillCard } from "../skills/SkillCard";
import { useTryComposerSkill } from "../skills/composerSkills";
import { CardRow, DetailSection, GroupsCard } from "./ExtensionDetailPages";
import { ExtensionIcon } from "./ExtensionRow";
import { ActionFeedback, ProviderAppConnect } from "./ExtensionItems";
import { accountServiceForApp } from "./accountServices";
import { ServiceAgents } from "./ServiceAgents";
import { useExtensionsEnvironment, MutedLine } from "./ExtensionsPage";
import {
  extensionsPluginContents,
  extensionsSkillDocument,
  extensionsProviderStoreEntry,
} from "./extensionsState";
import { useWindowFocusRefresh } from "./useWindowFocusRefresh";

/** A skill's description is written for agents; its Markdown marks are noise in a one-line row. */
const plainLine = (text: string | undefined) => text?.replace(/\*\*|__|`/g, "");

function PluginSkillCard({
  skill,
  input,
  provider,
  onClose,
  iconUrl,
}: {
  readonly iconUrl?: string | undefined;
  readonly skill: ExtensionPluginSkill;
  readonly input: ExtensionPluginContentsInput;
  readonly provider?: ServerProvider | undefined;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { environmentId, providers, canWrite } = useExtensionsEnvironment();
  const inspect = useAtomCommand(inspectPersonalSkills, { reportFailure: false });
  const [inspection, setInspection] = useState<Extract<
    PersonalSkillInspection,
    { kind: "skills" }
  > | null>(null);
  const managed = useEnvironmentQuery(
    skill.releaseKey ? scientSkillsInventory({ environmentId, input: {} }) : null,
  );
  const document = useEnvironmentQuery(
    skill.documentAvailable
      ? extensionsSkillDocument({ environmentId, input: { ...input, skillId: skill.id } })
      : null,
  );
  const native = nativePluginSkill(provider, input, skill);
  const managedProvider =
    skill.enabled &&
    skill.releaseKey &&
    managed.data?.skills.some((item) => item.releaseKey === skill.releaseKey && item.active)
      ? providers.find(
          (item) =>
            item.enabled &&
            item.installed &&
            managed.data?.supportedProviders.includes(item.driver) &&
            !item.skills.some((candidate) => candidate.name === skill.name),
        )
      : undefined;
  const trySkill = useTryComposerSkill(
    environmentId,
    managedProvider ?? (native ? provider : undefined),
    native?.name ?? skill.name,
    input.cwd,
  );
  // A personal copy uses the normal review step. Never install plugin hooks or copy its sign-in.
  const path = provider?.driver === "antigravity" && canWrite ? skill.path : undefined;
  const reviewCopy = async (file: string) => {
    const result = await inspect({
      environmentId,
      input: { source: { type: "path", path: file } },
    });
    if (result._tag === "Success" && result.value.kind === "skills") {
      setInspection(result.value);
    } else {
      toastManager.add({
        type: "error",
        title:
          result._tag === "Success"
            ? gt`That is no longer a skill.`
            : commandFailureMessage(result, messages),
      });
    }
  };
  if (inspection)
    return (
      <AddLocalConnectorDialog
        open
        entry={null}
        kind="skills"
        environmentId={environmentId}
        inspectedSkill={inspection}
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
      />
    );
  return (
    <SkillCard
      onImport={path ? () => void reviewCopy(path) : undefined}
      iconUrl={iconUrl}
      name={skill.name}
      displayName={skill.displayName}
      description={skill.description}
      environmentId={environmentId}
      instructions={document.data?.instructions ?? null}
      error={skill.documentAvailable ? document.error : gt`The skill document is unavailable here.`}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      onTry={trySkill}
    />
  );
}

function PluginServerSignIn({
  provider,
  server,
}: {
  readonly provider: ServerProvider;
  readonly server: ServerProviderMcpServer;
}) {
  const actions = useProviderServerActions(provider, providerLabel(provider), server);
  return (
    <>
      <Button
        variant="ghost-primary"
        size="sm"
        disabled={actions.locked}
        onClick={() => void actions.signIn()}
      >
        <T>Sign in</T>
      </Button>
      <ActionFeedback feedback={actions.feedback} />
    </>
  );
}

function PluginContentsView({
  liveServers,
  contents,
  provider,
  pluginId,
  onSkill,
  onSkillPrefetch,
  onConnectionChange,
  canConnectApps = true,
  iconUrl,
}: {
  readonly contents: ExtensionPluginContents;
  readonly liveServers: ReadonlyArray<ServerProviderMcpServer>;
  readonly provider?: ServerProvider | undefined;
  readonly pluginId: string;
  readonly onSkill: (skill: ExtensionPluginSkill) => void;
  readonly onSkillPrefetch: (skill: ExtensionPluginSkill) => void;
  readonly onConnectionChange?: (() => void) | undefined;
  readonly canConnectApps?: boolean | undefined;
  readonly iconUrl?: string | undefined;
}) {
  const gt = useGT();
  const { environmentId, canWrite } = useExtensionsEnvironment();
  const [appDialog, setAppDialog] = useState<ExtensionPluginContents["apps"][number] | null>(null);
  const toolCounts = appDialog?.toolCounts ?? {
    read: appDialog?.toolSummaries?.filter((tool) => tool.isReadOnly).length ?? 0,
    write: appDialog?.toolSummaries?.filter((tool) => !tool.isReadOnly).length ?? 0,
  };
  const [expanded, setExpanded] = useState(false);
  const hidden = contents.skills.slice(5);
  const names = hidden.slice(0, 2).map((skill) => formatProviderSkillDisplayName(skill));
  const more =
    hidden.length > 2
      ? gt`See ${{ first: names[0] ?? "" }}, ${{ second: names[1] ?? "" }}, and ${{ count: hidden.length - 2 }} more`
      : names.length === 2
        ? gt`See ${{ first: names[0] ?? "" }}, ${{ second: names[1] ?? "" }}`
        : gt`See ${{ name: names[0] ?? "" }}`;
  return (
    <>
      {contents.apps.length ? (
        <DetailSection title={gt({ context: "ChatGPT apps" })`Apps`} count={contents.apps.length}>
          <div className="grid min-w-0 grid-cols-1 gap-3">
            {contents.apps.map((app) => {
              const service = accountServiceForApp(app);
              return (
                <div key={app.id ?? app.name} className="grid min-w-0 grid-cols-1 gap-2">
                  <div className="flex items-center gap-3 rounded-lg px-3 hover:bg-muted/50 focus-within:bg-muted/50">
                    <button
                      type="button"
                      aria-label={gt`View ${{ name: app.name }} app`}
                      onClick={() => setAppDialog(app)}
                      className="flex min-w-0 flex-1 items-center gap-3 rounded-lg py-3 text-start outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
                    >
                      <ExtensionIcon name={app.name} iconUrl={app.iconUrl} />
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-medium">{app.name}</p>
                        {app.description ? (
                          <p className="truncate text-sm text-muted-foreground">
                            {app.description}
                          </p>
                        ) : null}
                      </div>
                    </button>
                    {!app.enabled ? (
                      <span className="text-sm text-muted-foreground">
                        <T>Disabled</T>
                      </span>
                    ) : app.connected ? (
                      <span className="text-sm text-muted-foreground">
                        <T>Connected</T>
                      </span>
                    ) : !canConnectApps ? (
                      <span className="text-sm text-muted-foreground">
                        <T>Install to connect</T>
                      </span>
                    ) : service ? null : provider?.driver === "codex" && app.installUrl ? (
                      <ProviderAppConnect
                        provider={provider}
                        pluginId={pluginId}
                        app={app}
                        onConnectionChange={onConnectionChange}
                      />
                    ) : (
                      <span className="text-sm text-muted-foreground">
                        <T>Not connected</T>
                      </span>
                    )}
                  </div>
                  {/* Which agents reach this app through their accounts, each with its step. */}
                  {service ? <ServiceAgents service={service} /> : null}
                </div>
              );
            })}
          </div>
        </DetailSection>
      ) : null}
      {contents.mcpServers.length ? (
        <DetailSection title={gt`MCP servers`} count={contents.mcpServers.length}>
          <div>
            {contents.mcpServers.map((server) => {
              const live = liveServers.find((item) => item.name === server.name);
              return (
                <div
                  key={server.name}
                  className="flex min-h-14 items-center gap-3 rounded-lg px-3 py-3 hover:bg-muted/50"
                >
                  <ServerIcon aria-hidden className="size-5 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 text-sm">{server.name}</span>
                  {provider &&
                  live?.status === "needs-auth" &&
                  canWrite &&
                  (live.canStartSignIn || live.connectUrl) ? (
                    <PluginServerSignIn provider={provider} server={live} />
                  ) : server.status ? (
                    <span className="text-sm text-muted-foreground">{server.status}</span>
                  ) : null}
                </div>
              );
            })}
          </div>
        </DetailSection>
      ) : null}
      {contents.skills.length ? (
        <DetailSection title={gt`Skills`} count={contents.skills.length}>
          <div>
            {(expanded ? contents.skills : contents.skills.slice(0, 5)).map((skill) => (
              <button
                key={skill.id}
                type="button"
                className="flex w-full min-w-0 items-center gap-3 rounded-lg px-3 py-3 text-start outline-none hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
                onClick={() => onSkill(skill)}
                onMouseEnter={() => onSkillPrefetch(skill)}
                onFocus={() => onSkillPrefetch(skill)}
              >
                <ExtensionIcon
                  name={skill.name}
                  iconUrl={iconUrl}
                  glyph={iconUrl ? undefined : BookOpenIcon}
                  unframed
                />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium">
                    {formatProviderSkillDisplayName(skill)}
                  </span>
                  <span className="block truncate text-sm text-muted-foreground">
                    {plainLine(skill.description)}
                  </span>
                </span>
              </button>
            ))}
            {hidden.length && !expanded ? (
              <CardRow>
                <Button
                  size="sm"
                  variant="ghost-muted"
                  onClick={() => setExpanded(true)}
                  aria-expanded={expanded}
                >
                  <ChevronDownIcon aria-hidden />
                  {more}
                </Button>
              </CardRow>
            ) : null}
          </div>
        </DetailSection>
      ) : null}
      {contents.tools?.length ? (
        <ConnectorToolsList tools={contents.tools} environmentId={environmentId} />
      ) : null}
      {appDialog ? (
        <ExtensionContentDialog
          name={appDialog.name}
          kind="App"
          framed={false}
          iconUrl={appDialog.iconUrl}
          description={appDialog.description ?? ""}
          onOpenChange={(open) => {
            if (!open) setAppDialog(null);
          }}
          footer={
            <DialogFooter variant="bare" padding="compact">
              {canConnectApps &&
              appDialog.enabled &&
              provider?.driver === "codex" &&
              appDialog.installUrl &&
              !appDialog.connected ? (
                <ProviderAppConnect
                  provider={provider}
                  pluginId={pluginId}
                  app={appDialog}
                  onConnectionChange={onConnectionChange}
                />
              ) : (
                <Button variant="outline" onClick={() => setAppDialog(null)}>
                  <T>Close</T>
                </Button>
              )}
            </DialogFooter>
          }
        >
          <div className="space-y-3 px-4 pb-4">
            {appDialog.toolSummaries ? (
              <>
                <p className="text-sm text-muted-foreground">
                  {appDialog.toolSummaries.length < toolCounts.read + toolCounts.write
                    ? gt`The ${{ name: appDialog.name }} app contains ${{ total: toolCounts.read + toolCounts.write }} tools (${{ write: toolCounts.write }} write, ${{ read: toolCounts.read }} read). Showing the first ${{ shown: appDialog.toolSummaries.length }}.`
                    : gt`The ${{ name: appDialog.name }} app contains ${{ total: toolCounts.read + toolCounts.write }} tools (${{ write: toolCounts.write }} write, ${{ read: toolCounts.read }} read)`}
                </p>
                <div className="divide-y divide-border overflow-hidden rounded-xl border bg-card">
                  {[false, true].map((readOnly) => {
                    const tools = appDialog.toolSummaries!.filter(
                      (tool) => tool.isReadOnly === readOnly,
                    );
                    if (tools.length === 0) return null;
                    return (
                      <Collapsible key={String(readOnly)}>
                        <CollapsibleTrigger className="group flex w-full items-center gap-2 px-4 py-3 text-start text-sm outline-none transition-colors hover:bg-foreground/[0.035] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
                          {readOnly
                            ? gt({ context: "group of read-only tools" })`Read`
                            : gt({ context: "group of tools that make changes" })`Write`}{" "}
                          <span className="text-muted-foreground">
                            {readOnly ? toolCounts.read : toolCounts.write}
                          </span>
                          <ChevronRightIcon
                            aria-hidden
                            className="ms-auto size-4 text-muted-foreground transition-transform group-data-[panel-open]:rotate-90 rtl:-scale-x-100 rtl:group-data-[panel-open]:scale-x-100"
                          />
                        </CollapsibleTrigger>
                        <CollapsiblePanel>
                          <ConnectorToolsList
                            embedded
                            environmentId={environmentId}
                            tools={tools.map((tool) => ({
                              name: tool.name,
                              ...(tool.title ? { title: tool.title } : {}),
                              description: tool.description,
                              readOnly: tool.isReadOnly,
                            }))}
                          />
                        </CollapsiblePanel>
                      </Collapsible>
                    );
                  })}
                </div>
              </>
            ) : (
              <p className="text-sm text-muted-foreground">
                <T>Tool details are not available.</T>
              </p>
            )}
          </div>
        </ExtensionContentDialog>
      ) : null}
      {contents.commands.length || contents.agents.length || contents.hooks?.length ? (
        <DetailSection title={gt({ context: "other plugin contents" })`More`}>
          <GroupsCard
            label={gt`Other contents`}
            groups={[
              {
                label: gt`Commands`,
                rows: contents.commands.map((name) => ({ key: name, name })),
              },
              { label: gt`Agents`, rows: contents.agents.map((name) => ({ key: name, name })) },
              {
                label: gt`Hooks`,
                rows: [...new Set(contents.hooks ?? [])].map((name) => ({ key: name, name })),
              },
            ]}
          />
        </DetailSection>
      ) : null}
    </>
  );
}

export function PluginContents({
  input,
  pluginName,
  provider,
  canConnectApps = true,
  iconUrl,
}: {
  readonly input: ExtensionPluginContentsInput;
  readonly pluginName: string;
  readonly provider?: ServerProvider | undefined;
  readonly canConnectApps?: boolean | undefined;
  readonly iconUrl?: string | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { environmentId } = useExtensionsEnvironment();
  const registry = useContext(RegistryContext);
  const atom = extensionsPluginContents({ environmentId, input });
  const contents = useEnvironmentQuery(atom);
  const prefetches = useRef(new Map<string, () => void>());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Hover prefetches subscribe to query atoms outside render; release them when the plugin page goes away.
  useEffect(() => {
    const mounted = prefetches.current;
    return () => {
      for (const unmount of mounted.values()) unmount();
      mounted.clear();
    };
  }, []);
  const prefetch = (skill: ExtensionPluginSkill) => {
    const key = JSON.stringify([environmentId, input, skill.id]);
    if (!skill.documentAvailable || prefetches.current.has(key)) return;
    if (prefetches.current.size >= 200) {
      const first = prefetches.current.entries().next().value!;
      first[1]();
      prefetches.current.delete(first[0]);
    }
    prefetches.current.set(
      key,
      registry.mount(
        extensionsSkillDocument({ environmentId, input: { ...input, skillId: skill.id } }),
      ),
    );
  };

  const pluginEntry = useEnvironmentQuery(
    !iconUrl && provider?.driver === "codex" && (input.pluginId || input.entryId)
      ? extensionsProviderStoreEntry({
          environmentId,
          input: { instanceId: provider.instanceId, entryId: (input.pluginId ?? input.entryId)! },
        })
      : null,
  );
  const pluginIcon = iconUrl ?? pluginEntry.data?.iconUrl;

  useWindowFocusRefresh(() => registry.refresh(atom));
  const [selected, setSelected] = useState<ExtensionPluginSkill | null>(null);
  // The same server name can occur in a preview, a workspace or another plugin.
  // Only an installed, machine-scoped plugin can use the provider's live actions.
  const owner = input.pluginId ?? (canConnectApps ? input.entryId : undefined);
  const knownServers =
    !input.cwd && owner && provider && provider.instanceId === input.instanceId
      ? (provider.mcpServers ?? []).filter((server) => server.pluginId === owner)
      : [];
  if (!contents.data) return <MutedLine>{contents.error ?? gt`Loading contents…`}</MutedLine>;
  const value = {
    ...contents.data,
    mcpServers: contents.data.mcpServers.map((server) => ({
      ...server,
      status: (() => {
        const status = knownServers.find((item) => item.name === server.name)?.status;
        const text = status === undefined ? null : MCP_SERVER_STATUS_TEXT[status];
        return status === "connected"
          ? gt`Connected`
          : status
            ? text === null
              ? undefined
              : messages(text)
            : server.status;
      })(),
    })),
  };
  return (
    <>
      {contents.data.deferred ? (
        <MutedLine>
          <T>Skills and tools appear after you install it.</T>
        </MutedLine>
      ) : null}
      <PluginKeys input={input} provider={provider} pluginName={pluginName} />
      <PluginContentsView
        contents={value}
        liveServers={knownServers}
        iconUrl={pluginIcon}
        canConnectApps={canConnectApps}
        provider={provider}
        pluginId={input.pluginId ?? input.entryId ?? ""}
        onSkill={setSelected}
        onSkillPrefetch={prefetch}
        onConnectionChange={() => registry.refresh(atom)}
      />
      {selected ? (
        <PluginSkillCard
          key={selected.id}
          skill={selected}
          iconUrl={pluginIcon}
          input={input}
          provider={provider}
          onClose={() => setSelected(null)}
        />
      ) : null}
    </>
  );
}
