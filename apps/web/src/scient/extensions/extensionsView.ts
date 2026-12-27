import { matchesExtensionAddressTemplate } from "@t3tools/contracts/scient/extensions";
import {
  CONNECTOR_HEADER_NAME,
  type ConnectorAddInput,
  type ConnectorProviderSupport,
  type ConnectorStatus,
  type ConnectorSummary,
  type ConnectorTestResult,
  type DiscoverCatalog,
  type DiscoverEntry,
  ExtensionCategory,
  isCodexRemoteCatalogPlugin,
  supportsScientClaudePlugins,
  type ExtensionAudience,
  type ExtensionDeliverySkipReason,
  type ProviderStoreEntry,
} from "@t3tools/contracts/scient/extensions";
import type {
  AgentMcpServer,
  McpServerConfig,
  McpServerTransport,
} from "@t3tools/contracts/agentTools";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type {
  ServerProvider,
  ServerProviderMcpServer,
  ServerProviderMcpServerStatus,
  ServerProviderPlugin,
} from "@t3tools/contracts/server";
import { msg, type Msg } from "gt-react";

import { AVAILABLE_PROVIDER_OPTIONS } from "../../components/chat/providerIconUtils";
import type { MessageResolver } from "../../i18n/messages";
import { normalizeSearchText } from "../../lib/utils";
import { compareSemverVersions, parseSemver } from "@t3tools/shared/semver";
import { settingsServerReachesDriver } from "@t3tools/shared/settingsServerDelivery";
import { parseUrl } from "@t3tools/shared/url";

/** Shown after a row's name; healthy entries show nothing. `msg()` strings. */
const CONNECTOR_STATUS_TEXT: Readonly<Record<ConnectorStatus, string | null>> = {
  connected: null,
  "needs-auth": msg("Needs sign-in"),
  "needs-credential": msg("Needs credential"),
};

/** `msg()` strings: resolve them where they are shown. */
export const MCP_SERVER_STATUS_TEXT: Readonly<
  Record<ServerProviderMcpServerStatus, string | Msg | null>
> = {
  connected: null,
  failed: msg({ context: "connector status" })`Failed`,
  "needs-auth": msg("Needs sign-in"),
  pending: msg({ context: "connector status" })`Starting`,
  disabled: msg({ context: "connector status, turned off" })`Off`,
  unknown: null,
};

/** `msg()` strings: resolve them where they are shown. */
export const SKIP_REASON_LABELS: Readonly<Record<ExtensionDeliverySkipReason, string>> = {
  "needs-auth": msg("Needs sign-in"),
  "needs-credential": msg("Credential missing"),
  disabled: msg("Turned off"),
  "project-deselected": msg("Off for this project"),
  "agent-deselected": msg("Not chosen for this agent"),
  "transport-unsupported": msg("Not supported by this agent"),
  "name-collision": msg("Name taken by the agent's own server"),
  "same-service": msg("Same service already provided by another server"),
  "native-servers-unknown": msg("Agent's own servers couldn't be checked"),
  "registration-failed": msg("The agent couldn't connect it"),
  "plugin-in-agent": msg("The agent already has this plugin server"),
};

/** `msg()` strings: resolve them where they are shown. */
export const TEST_OUTCOME_LABELS: Readonly<Record<ConnectorTestResult["outcome"], string | Msg>> = {
  ok: msg("Reachable"),
  "needs-auth": msg("Needs sign-in"),
  "needs-setup": msg("Needs setup"),
  unreachable: msg("Unreachable"),
  error: msg({ context: "connector test outcome" })`Error`,
};

/** A turned-off connector says so first; otherwise its health. */
export function connectorStatusText(
  connector: Pick<ConnectorSummary, "status" | "enabled" | "lastError" | "local">,
  resolve: MessageResolver,
) {
  if (!connector.enabled) return resolve(msg({ context: "connector status, turned off" })`Off`);
  if (connector.local?.problem !== undefined) return resolve(msg("Can't read its folder"));
  if (connector.local?.missingProgram !== undefined) return resolve(msg("Program not installed"));
  if (connector.local?.signIn?.state === "needs-user") return resolve(msg("Needs sign-in"));
  if (connector.local !== undefined && connector.local.missing.length > 0)
    return resolve(msg("Needs setup"));
  if (connector.local !== undefined && connector.lastError !== undefined)
    return resolve(msg("Stopped with an error"));
  const text = CONNECTOR_STATUS_TEXT[connector.status];
  return text === null ? null : resolve(text);
}

export interface ConnectorActions {
  /** The primary action appears only when a grant is needed. */
  readonly signIn: "sign-in" | null;
  readonly canTest: boolean;
  /**
   * A call was refused though the handshake asks for no sign-in, and it has none: the person may
   * have it checked once and used without one again (after new headers, or once it has opened).
   */
  readonly tryWithoutSignIn: boolean;
}

/**
 * A refused or missing key cannot be repaired by sign-in. Test sends the key once more, so it
 * reconnects a connector whose key works again, for example after its headers were corrected.
 */
export function connectorActions(
  connector: Pick<ConnectorSummary, "status" | "auth">,
): ConnectorActions {
  const actions: Readonly<Record<ConnectorStatus, Omit<ConnectorActions, "tryWithoutSignIn">>> = {
    connected: { signIn: null, canTest: true },
    "needs-auth": { signIn: "sign-in", canTest: false },
    "needs-credential": { signIn: null, canTest: true },
  };
  return {
    ...actions[connector.status],
    tryWithoutSignIn: connector.auth.type === "oauth" && connector.auth.refusedCall === true,
  };
}

export function connectorAuthLabel(
  auth: ConnectorSummary["auth"],
  resolve: MessageResolver,
): string {
  switch (auth.type) {
    case "none":
      return resolve(msg("No sign-in"));
    case "oauth":
      return auth.usesOwnClient ? resolve(msg("OAuth with your own client")) : "OAuth";
    case "credential": {
      const bound = auth.storage === "bound";
      if (auth.strategy === "bearer")
        return resolve(bound ? msg("Bearer token from Accounts") : msg("Bearer token"));
      if (auth.strategy === "basic")
        return resolve(bound ? msg("Basic auth from Accounts") : msg("Basic auth"));
      const name = auth.headerName ?? "";
      if (name.trim() === "")
        return resolve(
          bound ? msg("Header from Accounts") : msg({ context: "HTTP header sign-in" })`Header`,
        );
      return resolve(
        bound
          ? msg`Header ${{ name }} from Accounts`
          : msg({ context: "HTTP header sign-in" })`Header ${{ name }}`,
      );
    }
    case "source-control":
      return resolve(msg`${{ account: auth.account }} from Source Control`);
  }
}

/**
 * Where a connector came from. Curated servers are added by their URL, so the
 * entry they match decides between "Scient catalog" and "Added by URL".
 */
export function connectorSourceLabel(
  source: ConnectorSummary["source"],
  curated: boolean,
  pluginName: string | undefined,
  resolve: MessageResolver,
): string {
  switch (source.type) {
    case "registry":
      // oxlint-disable-next-line t3code/no-untranslated-copy -- MCP Registry is the registry's name
      return curated ? resolve(msg("Scient catalog")) : "MCP Registry";
    case "url":
      return resolve(curated ? msg("Scient catalog") : msg("Added by URL"));
    case "catalog":
      return resolve(msg("Scient catalog"));
    case "plugin":
      return resolve(msg`Plugin ${{ name: pluginName ?? source.pluginId }}`);
    case "local":
      return resolve(
        source.registry === undefined
          ? msg("Runs on this computer")
          : msg("MCP Registry, runs locally"),
      );
  }
}

export function entrySourceLabel(entry: DiscoverEntry, resolve: MessageResolver): string {
  return isCatalogOnlyEntry(entry) || entry.categories.length > 0
    ? resolve(msg("Scient catalog"))
    : // oxlint-disable-next-line t3code/no-untranslated-copy -- MCP Registry is the registry's name
      "MCP Registry";
}

/** Whether a package's version is newer than the installed one; only versions that compare count. */
export const isNewerPackageVersion = (offered: string | undefined, installed: string): boolean =>
  offered !== undefined &&
  parseSemver(offered) !== null &&
  parseSemver(installed) !== null &&
  compareSemverVersions(offered, installed) > 0;

/** `example.com` from `https://www.example.com/path`; null for anything unparsable. */
export function urlHost(url: string): string | null {
  return parseUrl(url)?.hostname.replace(/^www\./u, "") ?? null;
}

export function isExtensionCategory(value: string): value is ExtensionCategory {
  return (ExtensionCategory.literals as ReadonlyArray<string>).includes(value);
}

/** Remotes Scient can reach as a connector without extra user input. */
export function installableRemotes(entry: DiscoverEntry) {
  return entry.remotes.filter(
    (remote) =>
      remote.type === "streamable-http" && (!remote.requiresInput || entry.address !== undefined),
  );
}

/** Curated entries outside the MCP Registry are named `scient.curated/<id>`. */
const CURATED_ONLY_PREFIX = "scient.curated/";

/** The entry exists only in Scient's catalog, not in the MCP Registry. */
export function isCatalogOnlyEntry(entry: DiscoverEntry): boolean {
  return entry.name.startsWith(CURATED_ONLY_PREFIX);
}

/**
 * What `connectors.add` targets for an entry's remote: registry entries by name and version,
 * curated-only entries by catalog name, whose address the server takes from its own catalog.
 */
export function entryAddTarget(entry: DiscoverEntry, url: string): ConnectorAddInput["target"] {
  return isCatalogOnlyEntry(entry)
    ? { type: "catalog", name: entry.name, url }
    : { type: "registry", name: entry.name, version: entry.version, url };
}

export function entryName(entry: DiscoverEntry): string {
  return entry.title ?? entry.name;
}

export function entryTagline(entry: DiscoverEntry): string | undefined {
  return entry.tagline ?? entry.description?.split("\n")[0]?.trim() ?? undefined;
}

/** Curated entries in catalog order, each once. */
export function catalogEntries(catalog: DiscoverCatalog | null): ReadonlyArray<DiscoverEntry> {
  const entries: DiscoverEntry[] = [];
  for (const section of catalog?.sections ?? []) {
    for (const entry of section.entries) {
      if (!entries.some((existing) => existing.name === entry.name)) entries.push(entry);
    }
  }
  return entries;
}

/** Whether every word of the query appears in one of the texts. */
export function matchesQuery(query: string, texts: ReadonlyArray<string | undefined>): boolean {
  const words = normalizeSearchText(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const haystack = normalizeSearchText(texts.filter(Boolean).join(" "));
  return words.every((word) => haystack.includes(word));
}

export function providerLabel(provider: Pick<ServerProvider, "driver" | "displayName">): string {
  if (provider.driver === "scient" && (!provider.displayName || provider.displayName === "Scient"))
    return "Scient Agent";
  if (provider.displayName) return provider.displayName;
  return (
    AVAILABLE_PROVIDER_OPTIONS.find((option) => option.value === provider.driver)?.label ??
    provider.driver
  );
}

export interface WorksWithOption {
  readonly instanceId: ProviderInstanceId;
  readonly label: string;
  readonly support: ConnectorProviderSupport | undefined;
}

/** Every provider instance the environment reports, in provider-snapshot order. */
export function worksWithOptions(
  providerSupport: ReadonlyArray<ConnectorProviderSupport>,
  providers: ReadonlyArray<ServerProvider>,
): ReadonlyArray<WorksWithOption> {
  const options: WorksWithOption[] = providers.map((provider) => ({
    instanceId: provider.instanceId,
    label: providerLabel(provider),
    support: providerSupport.find((entry) => entry.providerInstanceId === provider.instanceId),
  }));
  for (const support of providerSupport) {
    if (options.some((option) => option.instanceId === support.providerInstanceId)) continue;
    options.push({
      instanceId: support.providerInstanceId,
      label: support.displayName,
      support,
    });
  }
  return options;
}

/** An agent the person has and can use now: installed, turned on and ready. */
export function providerAvailable(provider: ServerProvider): boolean {
  return (
    provider.enabled &&
    provider.installed &&
    (provider.status === "ready" || provider.status === "warning") &&
    provider.availability !== "unavailable"
  );
}

/** Local inventory remains readable even when the store account is signed out. */
export function installedStorePlugin(provider: ServerProvider, id: string) {
  return provider.plugins?.find((plugin) => plugin.id === id || plugin.name === id);
}

/** The Codex store is backed by a ChatGPT account, even for local plugin installs. */
export function codexStoreReady(provider: ServerProvider): boolean {
  return (
    provider.driver === "codex" &&
    providerAvailable(provider) &&
    !provider.probePending &&
    provider.auth.status === "authenticated" &&
    provider.auth.type === "chatgpt"
  );
}

/** Compatible agents even before they are set up. Actual sharing also needs a matching home. */
export function codexPluginCompatibility(id: string, resolve: MessageResolver, alsoClaude = false) {
  if (alsoClaude) return listLabels(["Codex", "Claude Code", "Scient Agent"], resolve);
  return scientAgentLoadsCodexPlugin({ usesCodexPlugins: true, usesCodexRemotePlugins: true }, id)
    ? resolve(msg("Codex and Scient Agent"))
    : resolve(msg("Codex only"));
}

/** A Scient connector's audience: every agent, or the ones the person chose. */
export function connectorAudience(connector: Pick<ConnectorSummary, "agents">): ExtensionAudience {
  return connector.agents === undefined
    ? { layer: "scient" }
    : { layer: "scient", agents: connector.agents };
}

/** Connectors reach an agent only when its instance reports remote MCP support. */
export function connectorsReach(option: WorksWithOption | null): boolean {
  if (option === null) return true;
  return option.support?.status === "supported" || option.support?.status === "conditional";
}

export interface ProviderPluginEntry {
  readonly plugin: ServerProviderPlugin;
  /** Workspace whose snapshot lists the plugin; absent for global plugins. */
  readonly cwd: string | undefined;
}

export interface ProviderExtensionGroup {
  readonly provider: ServerProvider;
  readonly label: string;
  readonly plugins: ReadonlyArray<ProviderPluginEntry>;
  readonly mcpServers: ReadonlyArray<ServerProviderMcpServer>;
}

export function collectProviderExtensionGroups(
  providers: ReadonlyArray<ServerProvider>,
  worksWith: ProviderInstanceId | null,
): ReadonlyArray<ProviderExtensionGroup> {
  const groups: ProviderExtensionGroup[] = [];
  for (const provider of providers) {
    const plugins: ProviderPluginEntry[] = (provider.plugins ?? []).map((plugin) => ({
      plugin,
      cwd: undefined,
    }));
    for (const snapshot of provider.workspaceSnapshots ?? []) {
      for (const plugin of snapshot.plugins ?? []) {
        if (plugins.some((entry) => entry.plugin.id === plugin.id && entry.cwd === snapshot.cwd)) {
          continue;
        }
        plugins.push({ plugin, cwd: snapshot.cwd });
      }
    }
    const selected = providers.find((candidate) => candidate.instanceId === worksWith);
    const visiblePlugins = selected
      ? plugins.filter(({ plugin }) =>
          audienceReaches(providerExtensionAudience(provider, plugin, providers), selected),
        )
      : plugins;
    const mcpServers = (provider.mcpServers ?? []).filter(
      (server) =>
        !selected ||
        audienceReaches(providerExtensionAudience(provider, server, providers), selected),
    );
    if (
      selected &&
      provider.instanceId !== selected.instanceId &&
      visiblePlugins.length === 0 &&
      mcpServers.length === 0
    )
      continue;
    if (
      visiblePlugins.length === 0 &&
      mcpServers.length === 0 &&
      provider.driver !== "claudeAgent" &&
      provider.driver !== "codex" &&
      provider.driver !== "scient"
    )
      continue;
    groups.push({ provider, label: providerLabel(provider), plugins: visiblePlugins, mcpServers });
  }
  return groups;
}

export function workspaceLabel(cwd: string): string {
  const parts = cwd.split(/[\\/]/).filter((part) => part.length > 0);
  return parts.at(-1) ?? cwd;
}

/**
 * An http or https address. Which hosts may use plain http is the environment server's call: it
 * resolves names where they run and allows local and private addresses the user typed.
 */
export function validateConnectorUrl(raw: string, resolve: MessageResolver): string | null {
  const value = raw.trim();
  if (value.length === 0) return resolve(msg("Enter the server URL."));
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return resolve(msg("Enter a full URL, for example https://mcp.example.com/mcp."));
  }
  if (url.protocol === "https:" || url.protocol === "http:") return null;
  return resolve(msg("Use an https:// URL, or http:// for a server on this computer or network."));
}

export function validateHeaderName(raw: string, resolve: MessageResolver): string | null {
  const value = raw.trim();
  if (value.length === 0) return resolve(msg("Enter the header name."));
  if (!CONNECTOR_HEADER_NAME.test(value))
    return resolve(msg("Header names use letters, digits and dashes."));
  return null;
}

/** The server origin as this client reaches it; OAuth returns there. */
export function callbackOriginOf(httpBaseUrl: string | null): string | null {
  if (httpBaseUrl === null) return null;
  try {
    return new URL(httpBaseUrl).origin;
  } catch {
    return null;
  }
}

/**
 * Whether Scient Agent `agent` loads Codex's plugin `id` (`<name>@<marketplace>`) from a Codex home
 * it reads: never OpenAI's host-coupled bundled ones, which only Codex can run, and those from
 * Codex's online catalogs, which Codex keeps out of its `config.toml`, only when it reads the list
 * of them Scient gives it.
 */
export function scientAgentLoadsCodexPlugin(
  agent: Pick<ServerProvider, "usesCodexPlugins" | "usesCodexRemotePlugins">,
  id: string,
): boolean {
  return (
    agent.usesCodexPlugins === true &&
    !id.endsWith("@openai-bundled") &&
    (agent.usesCodexRemotePlugins === true || !isCodexRemoteCatalogPlugin(id))
  );
}

/** The Codex home a Codex instance installs plugins into, or the one a Scient Agent reads. */
function codexPluginHome(provider: Pick<ServerProvider, "pluginHomes">): string | undefined {
  return provider.pluginHomes?.codex;
}

/** Two plugin homes are the same unless both are known and differ. */
const sameHome = (a: string | undefined, b: string | undefined) =>
  a === undefined || b === undefined || a === b;

/**
 * The agent that installs a store entry for `provider`: itself, except that Scient Agent takes a
 * Claude Code plugin through the Claude instance reading the same Claude home (else its own
 * installer) and a Codex plugin through the Codex instance whose home it reads. `undefined` when
 * no instance can install it for that agent.
 */
export function storeInstallTarget(
  provider: ServerProvider,
  kind: ProviderStoreEntry["kind"],
  providers: ReadonlyArray<ServerProvider>,
): ServerProvider | undefined {
  if (provider.driver !== "scient" || kind === "antigravity") return provider;
  if (kind === "shared") {
    const home = provider.pluginHomes?.claude;
    return (
      providers.find(
        (item) =>
          providerAvailable(item) &&
          item.driver === "claudeAgent" &&
          (home === undefined || item.pluginHomes?.claude === home),
      ) ?? provider
    );
  }
  const home = provider.pluginHomes?.codex;
  return home === undefined
    ? undefined
    : providers.find((item) => codexStoreReady(item) && codexPluginHome(item) === home);
}

/**
 * A Codex plugin that Scient Agents loading Codex's installed plugins (its skills and servers)
 * from the same Codex home reach too, when one does; `undefined` leaves it Codex's own.
 */
function codexPluginAudience(
  provider: Pick<ServerProvider, "driver" | "instanceId" | "pluginHomes">,
  /** The plugin's `<name>@<marketplace>` id; absent for the store as a whole. */
  id: string | undefined,
  providers: ReadonlyArray<ServerProvider>,
): ExtensionAudience | undefined {
  const home = codexPluginHome(provider);
  return providers.some(
    (agent) =>
      agent.driver === "scient" &&
      sameHome(agent.pluginHomes?.codex, home) &&
      (id === undefined ? agent.usesCodexPlugins === true : scientAgentLoadsCodexPlugin(agent, id)),
  )
    ? {
        layer: "codex",
        ownerInstanceId: provider.instanceId,
        ...(home ? { pluginHome: home } : {}),
        ...(id !== undefined && isCodexRemoteCatalogPlugin(id) ? { remoteCatalog: true } : {}),
      }
    : undefined;
}

/** A Claude Code plugin's audience: the agents reading the Claude home that holds it. */
function sharedAudience(
  provider: Pick<ServerProvider, "instanceId" | "pluginHomes">,
): ExtensionAudience {
  const home = provider.pluginHomes?.claude;
  return {
    layer: "shared",
    ownerInstanceId: provider.instanceId,
    ...(home ? { pluginHome: home } : {}),
  };
}

export function providerExtensionAudience(
  provider: ServerProvider,
  entry: ServerProviderPlugin | ServerProviderMcpServer,
  providers: ReadonlyArray<ServerProvider>,
): ExtensionAudience {
  const shared =
    provider.driver === "claudeAgent"
      ? "id" in entry ||
        Boolean(entry.pluginId) ||
        entry.scope === "plugin" ||
        entry.name.startsWith("plugin:")
      : provider.driver === "scient" &&
        ("id" in entry
          ? Boolean(entry.marketplace)
          : Boolean(entry.pluginId?.includes("@") && !entry.pluginId.startsWith("npm:")));
  if (shared) return sharedAudience(provider);
  const codex =
    provider.driver === "codex" && "id" in entry
      ? codexPluginAudience(provider, entry.id, providers)
      : undefined;
  if (codex) return codex;
  return {
    layer: "agent",
    driver: provider.driver,
    instanceId: provider.instanceId,
    label:
      provider.driver === "codex"
        ? "Codex"
        : provider.driver === "claudeAgent"
          ? "Claude"
          : providerLabel(provider),
    reason:
      provider.driver === "codex" && "source" in entry && entry.source === "remote"
        ? msg("Uses Codex's own ChatGPT account")
        : provider.driver === "claudeAgent" && "scope" in entry && entry.scope === "claudeai"
          ? msg("Uses Claude's own Claude account")
          : provider.driver === "scient" && "scope" in entry && entry.scope === "chatgpt"
            ? msg("Uses Scient Agent's own ChatGPT account")
            : provider.driver === "codex" && "scope" in entry && entry.scope === "chatgpt"
              ? msg("Uses Codex's own ChatGPT account")
              : msg("Managed by this agent"),
  };
}

/**
 * Who a store's plugin is for: Claude's stores serve Claude and Scient Agent; Codex's serve Codex,
 * and Scient Agent too when it loads Codex's plugins, except OpenAI's host-coupled ones; the
 * Antigravity Marketplace serves Antigravity.
 */
export function providerStoreAudience(
  provider: Pick<ServerProvider, "driver" | "instanceId" | "pluginHomes">,
  kind: ProviderStoreEntry["kind"],
  providers: ReadonlyArray<ServerProvider>,
  /** One entry's plugin id; absent for the store as a whole. */
  entryId?: string,
): ExtensionAudience {
  if (kind === "shared") return sharedAudience(provider);
  if (kind === "antigravity")
    return {
      layer: "agent",
      driver: provider.driver,
      instanceId: provider.instanceId,
      label: "Antigravity",
      reason: msg("Installed through Antigravity’s own plugin manager"),
    };
  return (
    codexPluginAudience(provider, entryId, providers) ?? {
      layer: "agent",
      driver: provider.driver,
      instanceId: provider.instanceId,
      label: "Codex",
      reason: msg("Uses Codex’s own ChatGPT account"),
    }
  );
}

// A Scient instance can list the Claude marketplace before it can load its plugins.
export function canLoadClaudePlugins(provider: ServerProvider): boolean {
  return (
    provider.driver === "claudeAgent" ||
    (provider.driver === "scient" &&
      provider.usesClaudePlugins === true &&
      supportsScientClaudePlugins(provider.version))
  );
}

export function audienceReaches(audience: ExtensionAudience, provider: ServerProvider): boolean {
  switch (audience.layer) {
    case "scient":
      return audience.agents === undefined || audience.agents.includes(provider.instanceId);
    case "shared":
      return (
        provider.instanceId === audience.ownerInstanceId ||
        (sameHome(provider.pluginHomes?.claude, audience.pluginHome) &&
          canLoadClaudePlugins(provider))
      );
    case "codex":
      return (
        provider.instanceId === audience.ownerInstanceId ||
        (provider.driver === "scient" &&
          provider.usesCodexPlugins === true &&
          (audience.remoteCatalog !== true || provider.usesCodexRemotePlugins === true) &&
          sameHome(provider.pluginHomes?.codex, audience.pluginHome))
      );
    case "agent":
      return provider.instanceId === audience.instanceId;
    case "account":
      return audience.connected.some((agent) => agent.instanceId === provider.instanceId);
  }
}

/** "Codex", "Codex and Claude", "Codex, Claude and Scient Agent". */
export function listLabels(labels: ReadonlyArray<string>, resolve: MessageResolver): string {
  return labels.length <= 1
    ? (labels[0] ?? "")
    : resolve(
        msg({
          context: "a list of agent names",
        })`${{ items: labels.slice(0, -1).join(", ") }} and ${{ last: labels.at(-1) ?? "" }}`,
      );
}

/** Who can use it, as the value beside a "Works with" label: "All your agents", "Codex only". */
export function audienceNames(audience: ExtensionAudience, resolve: MessageResolver): string {
  switch (audience.layer) {
    case "scient":
      return resolve(
        audience.agents === undefined ? msg("All your agents") : msg("The agents you chose"),
      );
    case "shared":
      return resolve(msg("Claude and Scient Agent"));
    case "codex":
      return resolve(msg("Codex and Scient Agent"));
    case "agent":
      return resolve(msg`${{ agent: audience.label }} only`);
    case "account":
      return audience.connected.length === 0
        ? resolve(
            audience.pending.length === 0
              ? msg("Through your ChatGPT or Claude account")
              : msg("Not connected yet"),
          )
        : listLabels([...new Set(audience.connected.map((agent) => agent.label))], resolve);
  }
}

/** The same as a sentence of its own: "Works with all your agents", "Codex only". */
export function audienceLabel(audience: ExtensionAudience, resolve: MessageResolver): string {
  switch (audience.layer) {
    case "scient":
      return resolve(
        audience.agents === undefined
          ? msg("Works with all your agents")
          : msg("Works with the agents you chose"),
      );
    case "shared":
      return resolve(msg("Works with Claude and Scient Agent"));
    case "codex":
      return resolve(msg("Works with Codex and Scient Agent"));
    case "agent":
      return audienceNames(audience, resolve);
    case "account":
      return audience.connected.length === 0
        ? audienceNames(audience, resolve)
        : resolve(msg`Works with ${{ names: audienceNames(audience, resolve) }}`);
  }
}

export function audienceSupport(
  audience: ExtensionAudience,
  providers: ReadonlyArray<ServerProvider>,
  connectorSupport: ReadonlyArray<ConnectorProviderSupport>,
  resolve: MessageResolver,
): ReadonlyArray<ConnectorProviderSupport> {
  return providers.map((provider) => {
    const supported = audienceReaches(audience, provider);
    const connector = connectorSupport.find(
      (entry) => entry.providerInstanceId === provider.instanceId,
    );
    // An agent left out of a connector's chosen agents shows as such, not as unable to take it.
    if (audience.layer === "scient" && connector && !supported)
      return {
        ...connector,
        status: "unsupported",
        reason: resolve(msg("Not chosen for this agent")),
      };
    if (audience.layer === "scient" && connector) return connector;
    const pending =
      audience.layer === "account"
        ? audience.pending.find((agent) => agent.instanceId === provider.instanceId)
        : undefined;
    // An agent one step away from a service (a sign-in, a connect) shows with that step.
    if (!supported && pending)
      return {
        providerInstanceId: provider.instanceId,
        driver: provider.driver,
        displayName: providerLabel(provider),
        status: "conditional",
        reason: pending.reason,
      };
    return {
      providerInstanceId: provider.instanceId,
      driver: provider.driver,
      displayName: providerLabel(provider),
      status: supported ? "supported" : "unsupported",
      ...(!supported
        ? {
            reason:
              audience.layer === "agent"
                ? resolve(audience.reason)
                : audience.layer === "account"
                  ? resolve(msg("This agent has no account that offers it"))
                  : audience.layer === "codex"
                    ? resolve(msg("Uses Codex’s plugin format"))
                    : resolve(msg("Uses Claude Code's plugin format")),
          }
        : {}),
    };
  });
}

/**
 * Agents shown in the works-with card. An agent-specific label ("Codex only") already names who can
 * use the item, so other agents are left out; Scient connectors keep every agent, with the reason
 * an agent can't use it.
 */
export function worksWithCardAgents(
  audience: ExtensionAudience,
  support: ReadonlyArray<ConnectorProviderSupport>,
): ReadonlyArray<ConnectorProviderSupport> {
  return audience.layer === "scient" && audience.agents === undefined
    ? support
    : support.filter((entry) => entry.status !== "unsupported");
}

/** The action that opens an agent's account page for this server, or none. */
export function providerServerConnectLabel(
  server: Pick<ServerProviderMcpServer, "connectUrl" | "scope" | "status">,
  resolve: MessageResolver,
): string | undefined {
  if (!server.connectUrl) return undefined;
  if (server.scope === "chatgpt") return resolve(msg("Open in ChatGPT"));
  return resolve(
    server.status === "connected" ? msg("Manage on claude.ai") : msg("Connect on claude.ai"),
  );
}

export function providerServerDisplayName(
  server: Pick<ServerProviderMcpServer, "name" | "scope">,
): string {
  return server.scope === "claudeai" ? server.name.replace(/^claude\.ai\s+/i, "") : server.name;
}

export function entryNeedsToken(entry: DiscoverEntry | null): boolean {
  return (
    entry?.remotes.some((remote) => remote.url === "https://api.githubcopilot.com/mcp/") === true
  );
}

/** The Extensions page's two lists; an address without `?kind=` shows plugins. */
export const EXTENSION_KINDS = ["plugins", "skills"] as const;
export type ExtensionKind = (typeof EXTENSION_KINDS)[number];

/** `msg()` strings: resolve them where they are shown. */
export const EXTENSION_KIND_LABELS: Readonly<Record<ExtensionKind, string>> = {
  plugins: msg("Plugins"),
  skills: msg("Skills"),
};

/** `?kind=skills` from an Extensions address; anything else is the plugins list. */
export function extensionKindSearch(raw: Record<string, unknown>): { kind?: "skills" } {
  return raw.kind === "skills" ? { kind: "skills" } : {};
}

/** `?q=papers` opens a store or the registry already searched. */
export function extensionQuerySearch(raw: Record<string, unknown>): { q?: string } {
  return typeof raw.q === "string" && raw.q !== "" ? { q: raw.q } : {};
}

/** Whether a section of `kind` shows on the list `selected` names. */
export function showsKind(selected: ExtensionKind | undefined, kind: ExtensionKind): boolean {
  return (selected ?? "plugins") === kind;
}

export function entryNeedsSetup(entry: DiscoverEntry): boolean {
  return (
    (entry.localPackage !== undefined && entry.localPackage.environment.length > 0) ||
    entry.oauthClientRequired === true ||
    entryNeedsToken(entry) ||
    entry.apiKey !== undefined ||
    entry.address !== undefined
  );
}

const ACCESS_FACT = msg({ context: "what a connector needs to be used" })`Access`;

export function entryFacts(
  entry: DiscoverEntry | undefined,
  resolve: MessageResolver,
): ReadonlyArray<readonly [string, string]> {
  if (!entry) return [];
  const access = resolve(ACCESS_FACT);
  return [
    ...(entry.hosting ? [[resolve(msg("Hosting")), entry.hosting] as const] : []),
    ...(entry.paidPlan ? [[resolve(msg("Plan")), resolve(msg("Paid plan"))] as const] : []),
    ...(entry.beta
      ? [[resolve(msg("Status")), resolve(msg({ context: "release stage" })`Beta`)] as const]
      : []),
    ...(entry.apiKey
      ? [[access, resolve(msg("API key needed"))] as const]
      : entry.accountRequired === true
        ? [[access, resolve(msg("Account needed"))] as const]
        : entry.accountRequired === false
          ? [[access, resolve(msg("No account needed"))] as const]
          : []),
    ...(entry.address
      ? [[resolve(msg({ context: "noun" })`Setup`), resolve(msg("Your address needed"))] as const]
      : []),
    ...(entry.accessNote ? [[resolve(msg("Requirements")), entry.accessNote] as const] : []),
  ];
}

/** Who runs a hosted connector, and so receives what passes through it. */
function connectorHost(
  connector: Pick<ConnectorSummary, "url"> & { readonly local?: unknown },
): string | undefined {
  if (connector.local !== undefined) return undefined;
  const url = parseUrl(connector.url);
  if (url === null) return undefined;
  return url.protocol === "https:" || url.protocol === "http:" ? url.host : undefined;
}

/**
 * A connector's card facts: where it is hosted, then the catalog's. Once its sign-in works, the
 * catalog's access words give way to whose account it uses, or to nothing when the service
 * does not say.
 */
export function connectorFacts(
  entry: DiscoverEntry | undefined,
  connector: Pick<ConnectorSummary, "status" | "auth" | "url"> & { readonly local?: unknown },
  resolve: MessageResolver,
): ReadonlyArray<readonly [string, string]> {
  const signedIn = connector.status === "connected" && connector.auth.type !== "none";
  // Without a sign-in, the Connection card already says so.
  const settled = signedIn || connector.auth.type === "none";
  const host = connectorHost(connector);
  const access = resolve(ACCESS_FACT);
  return [
    ...(host === undefined
      ? []
      : [[resolve(msg({ context: "who hosts a server" })`Host`), host] as const]),
    ...entryFacts(entry, resolve).flatMap(([label, value]) =>
      !settled || label !== access
        ? [[label, value] as const]
        : connector.auth.type === "source-control"
          ? [[label, resolve(msg`Signed in as ${{ account: connector.auth.account }}`)] as const]
          : [],
    ),
  ];
}

export function validateCuratedAddress(
  value: string,
  template: string,
  resolve: MessageResolver,
): string | null {
  return matchesExtensionAddressTemplate(value, template)
    ? null
    : resolve(msg`Enter an https address matching ${{ template }}.`);
}

/**
 * Splits a typed command line into a program and its arguments. Quotes group words, and `\"`
 * inside double quotes is a quote; other backslashes stay, as in Windows paths. Null when a quote
 * is left open.
 */
export function splitCommandLine(text: string): ReadonlyArray<string> | null {
  const parts: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  let started = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index]!;
    if (quote !== null) {
      if (char === quote) quote = null;
      else if (quote === '"' && char === "\\" && text[index + 1] === '"') current += text[++index];
      else current += char;
    } else if (char === '"' || char === "'") {
      quote = char;
      started = true;
    } else if (/\s/.test(char)) {
      if (started) parts.push(current);
      current = "";
      started = false;
    } else {
      current += char;
      started = true;
    }
  }
  if (quote !== null) return null;
  if (started) parts.push(current);
  return parts;
}

/**
 * Whether an agent is sent this settings server. Some take URL servers only in certain sessions,
 * like an agent whose connector support is conditional; those are listed for it.
 */
export const takesSettingsServer = (driver: string, server: McpServerConfig) =>
  settingsServerReachesDriver(driver, server.transport, { acpSupportsHttp: true });

/** Whether removing a settings server also deletes a key Scient stores for it. */
export function settingsServerHasStoredKey({ transport }: McpServerConfig): boolean {
  const values =
    transport.type === "stdio"
      ? transport.env
      : [
          ...transport.headers,
          ...(transport.oauth?.clientSecret ? [transport.oauth.clientSecret] : []),
        ];
  return values.some((value) => value.valueRedacted === true);
}

/**
 * Whether its URL or command can change by itself: no keys that would follow it to a new
 * destination, including a `${NAME}` filled in when a session starts, and nothing a one-line
 * field would drop.
 */
export function canEditSettingsServer({ transport }: McpServerConfig): boolean {
  const hasValues =
    transport.type === "stdio"
      ? transport.env.length > 0
      : transport.headers.length > 0 || transport.oauth !== undefined;
  return !hasValues && !/\$\{|[\r\n]/u.test(serverTransportText(transport));
}

/** A server's URL, or its command line quoted so `splitCommandLine` reads it back unchanged. */
export function serverTransportText(transport: McpServerTransport): string {
  if (transport.type === "http") return transport.url;
  return [transport.command, ...transport.args]
    .map((part) => (/^[^\s'"]+$/u.test(part) ? part : `'${part.replaceAll("'", `'"'"'`)}'`))
    .join(" ");
}

/** Whether a connector already reaches the same address or runs the same command. */
export function isAgentServerConnector(
  { transport }: Pick<AgentMcpServer, "transport">,
  connectors: ReadonlyArray<ConnectorSummary>,
): boolean {
  if (transport === undefined) return false;
  if (transport.type === "http") {
    if (!URL.canParse(transport.url)) return false;
    const { href } = new URL(transport.url);
    return connectors.some((connector) => connector.url === href);
  }
  const plain = (commandLine: string) => commandLine.replaceAll(/["']/gu, "");
  const command = plain([transport.command, ...transport.args].join(" "));
  return connectors.some(({ local }) => plain(local?.commandLine ?? "") === command);
}

/** `transport` with its URL or command replaced by what was typed, or why it can't be. */
export function editedServerTransport(
  transport: McpServerTransport,
  text: string,
  resolve: MessageResolver,
): McpServerTransport | string {
  const typed = text.trim();
  if (transport.type === "http") {
    return /^https?:$/u.test(parseUrl(typed)?.protocol ?? "")
      ? { ...transport, url: typed }
      : resolve(msg("Enter an http or https URL."));
  }
  const parts = splitCommandLine(typed);
  if (parts === null) return resolve(msg("A quote in the command is not closed."));
  const [command, ...args] = parts;
  return command?.trim()
    ? { ...transport, command: command.trim(), args }
    : resolve(msg("Enter the command that starts the server."));
}

function canonicalUrl(value: string): string {
  try {
    const url = new URL(value);
    url.hash = "";
    return url.href.replace(/\/$/u, "");
  } catch {
    return value;
  }
}

/** GhostPaw and the Claude channel plugin share a name only. */
export const TELEGRAM_BOT_SERVER = "scient.curated/telegram";

/** Whether an agent-store entry is the same service as one of Scient's curated connectors. */
export function storeMatches(entry: ProviderStoreEntry, curated: DiscoverEntry) {
  return (
    curated.agentStores?.claude === entry.id ||
    curated.agentStores?.codex === entry.name ||
    curated.agentStores?.antigravity === entry.id ||
    curated.name === entry.id ||
    curated.name === entry.name ||
    (curated.name !== TELEGRAM_BOT_SERVER &&
      curated.title?.toLowerCase() === entry.displayName.toLowerCase()) ||
    (entry.website !== undefined &&
      [curated.websiteUrl, ...curated.remotes.map((remote) => remote.url)].some(
        (url) => url !== undefined && canonicalUrl(url) === canonicalUrl(entry.website!),
      ))
  );
}

/**
 * The same service listed in several agents' stores: entries whose names agree once case and
 * punctuation go, and whose websites, when both give one, share a domain.
 */
function storeTwinKey(entry: Pick<ProviderStoreEntry, "displayName">): string {
  return entry.displayName.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/** Hosts where every subdomain is somebody else's site. */
const SHARED_HOSTS = [
  "github.io",
  "gitlab.io",
  "vercel.app",
  "netlify.app",
  "pages.dev",
  "workers.dev",
  "web.app",
  "firebaseapp.com",
  "herokuapp.com",
  "onrender.com",
  "fly.dev",
  "azurewebsites.net",
  "readthedocs.io",
  "gitbook.io",
  "notion.site",
  "substack.com",
  "webflow.io",
  "wixsite.com",
  "blogspot.com",
];
/** Second-level labels country suffixes use: co.uk, com.au, ac.il. */
const COUNTRY_SECOND_LEVEL: Readonly<Record<string, true>> = {
  co: true,
  com: true,
  org: true,
  net: true,
  ac: true,
  gov: true,
  edu: true,
  ne: true,
  or: true,
  go: true,
};

/** Hosts of code and packages: a plugin's homepage there says where it lives, not whose it is. */
const CODE_HOSTS: Readonly<Record<string, true>> = {
  "github.com": true,
  "gitlab.com": true,
  "bitbucket.org": true,
  "npmjs.com": true,
  "www.npmjs.com": true,
  "pypi.org": true,
};

/**
 * The site a website belongs to: developers.zoom.us and zoom.us are one site; foo.co.uk and
 * bar.co.uk, or two github.io pages, are not. A repository page names no site.
 */
const siteDomain = (url: string | undefined) => {
  let host: string;
  try {
    if (!url) return undefined;
    host = new URL(url).hostname.toLowerCase().replace(/\.$/u, "");
  } catch {
    return undefined;
  }
  if (CODE_HOSTS[host] === true) return undefined;
  if (SHARED_HOSTS.some((shared) => host === shared || host.endsWith(`.${shared}`))) return host;
  const labels = host.split(".");
  const countrySuffix =
    labels.length >= 3 &&
    labels.at(-1)!.length === 2 &&
    COUNTRY_SECOND_LEVEL[labels.at(-2)!] === true;
  return labels.slice(countrySuffix ? -3 : -2).join(".");
};

export function areStoreTwins(
  a: Pick<ProviderStoreEntry, "displayName" | "website">,
  b: Pick<ProviderStoreEntry, "displayName" | "website">,
): boolean {
  if (storeTwinKey(a) !== storeTwinKey(b)) return false;
  const [domainA, domainB] = [siteDomain(a.website), siteDomain(b.website)];
  return domainA === undefined || domainB === undefined || domainA === domainB;
}
