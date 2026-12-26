import { RegistryContext, useAtomValue } from "@effect/atom-react";
import type { ProviderStoreEntry } from "@t3tools/contracts/scient/extensions";
import type { ServerProvider, ServerProviderPlugin } from "@t3tools/contracts/server";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as Option from "effect/Option";
import { Link } from "@tanstack/react-router";
import { msg, T, useGT, useMessages } from "gt-react";
import { CheckIcon } from "lucide-react";
import { type ReactNode, useContext, useRef, useState } from "react";

import { Button } from "../../components/ui/button";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  type AccountService,
  type AccountServiceRoute,
  accountServiceAudience,
  accountServicePlugin,
  accountServiceRoutes,
  serviceInventoryRead,
  isAccountRoute,
  type StorePluginRoute,
  TELEGRAM_CLAUDE_PLUGIN,
} from "./accountServices";
import { AgentRow } from "./AgentRow";
import { AgentSetupLink, PluginSetup } from "./PluginSetup";
import { useProviderPluginActions } from "./extensionActions";
import { DetailSection } from "./ExtensionDetailPages";
import { ActionFeedback } from "./ExtensionItems";
import { MutedLine, useExtensionsEnvironment } from "./ExtensionsPage";
import {
  actOnProviderPlugin,
  AGENT_CHECK_WAIT_MS,
  agentCheckWaits,
  extensionsProviderStoreEntry,
  extensionsProviderStorePage,
} from "./extensionsState";
import { areStoreTwins, installedStorePlugin } from "./extensionsView";
import { openAuthorizationPage } from "./openAuthorizationPage";
import {
  primaryServesRoute,
  routeListing,
  servedRouteIds,
  storeInstallKey,
  type StoreInstallKey,
  type StoreListings,
} from "./serviceAgentActions";
import { needsAntigravityConnectionSignIn, storeProviders, useStoreInstall } from "./StoreInstall";
import { useWindowFocusRefresh } from "./useWindowFocusRefresh";

/**
 * The service's place in every agent, from the agents' own inventories when Extensions has read
 * them. Returning from the provider's page, or adding a plugin here, re-reads the agents that may
 * now have it.
 */
export function useAccountService(service: AccountService) {
  const { environmentId, canWrite, providers, providerInventory } = useExtensionsEnvironment();
  const registry = useContext(RegistryContext);
  const waits = useAtomValue(agentCheckWaits(environmentId));
  const act = useAtomCommand(actOnProviderPlugin, { reportFailure: true });
  // While a sign-in may still finish in the browser, returning to Scient re-reads the agents: it
  // can take several visits, so the window stays open for a while rather than one return.
  const waiting = useRef<number | null>(null);
  // A provider page the browser would not open, offered as a link instead.
  const [blocked, setBlocked] = useState<string | null>(null);
  // Each agent counts once its own inventory arrives; a slow one never holds the others back.
  const messages = useMessages();
  // A retained scan can predate a provider install or account change in Settings.
  const current =
    (service.stores && !service.chatgptAppId) || !providerInventory.providers.length
      ? providers
      : providerInventory.providers;
  const routes = accountServiceRoutes(
    service,
    current,
    serviceInventoryRead(providerInventory.phase, waits),
    messages,
  );
  // A Claude plugin added for one agent reaches the others that load Claude's plugins too. Codex's
  // whole store is left alone: what it lists does not change with a connection.
  const reread = () => {
    if (providerInventory.readDenied) return;
    const atom = agentCheckWaits(environmentId);
    // Each agent is waited for again. A check can succeed and still leave a field unreported, so
    // only the wait's own time ends it then.
    const until = Date.now() + AGENT_CHECK_WAIT_MS;
    registry.set(
      atom,
      new Map([
        ...registry.get(atom),
        ...routes.map((route) => [route.instanceId, until] as const),
      ]),
    );
    for (const { instanceId } of routes)
      void act(
        {
          environmentId,
          input: { instanceId, action: { type: "refresh-inventory", connectionsOnly: true } },
        },
        // An agent's checks run one at a time, so one that never answers must not hold the next.
        { signal: AbortSignal.timeout(AGENT_CHECK_WAIT_MS) },
      ).then((result) => {
        // A later check of the same agent has its own wait.
        if (result._tag === "Failure" && registry.get(atom).get(instanceId) === until)
          registry.set(atom, new Map(registry.get(atom)).set(instanceId, 0));
      });
  };
  useWindowFocusRefresh(() => {
    if (waiting.current !== null) reread();
  });
  const open = (page: string) => {
    window.clearTimeout(waiting.current ?? undefined);
    waiting.current = window.setTimeout(() => {
      waiting.current = null;
    }, RETURN_WINDOW_MS);

    setBlocked(null);
    void openAuthorizationPage(async () => page).then((opening) =>
      setBlocked(opening.outcome === "blocked" ? opening.url : null),
    );
  };
  return {
    routes,
    readDenied: providerInventory.readDenied,
    providers: current,
    blocked,
    reread,
    audience: accountServiceAudience(routes),
    canWrite,
    open,
  };
}

/** One agent's Connect for a store plugin: it installs the copy that agent loads. */
function StoreRouteAction({
  label,
  entry,
  sourceInstanceId,
  provider,
  refresh,
}: {
  readonly label: string;
  readonly entry: StorePluginRoute["entry"] | ProviderStoreEntry;
  readonly sourceInstanceId?: string | undefined;
  readonly provider: ServerProvider;
  readonly refresh: () => void;
}) {
  const gt = useGT();
  const { allowed, lock, install } = useStoreInstall(provider, entry, refresh, sourceInstanceId);
  return (
    <>
      <Button
        variant="ghost-primary"
        size="sm"
        aria-label={lock.busy ? undefined : gt`Connect ${{ name: label }}`}
        disabled={!allowed || lock.locked}
        onClick={install}
      >
        {lock.busy ? gt`Connecting…` : gt({ context: "verb, connects a service" })`Connect`}
      </Button>
      <ActionFeedback feedback={lock.feedback} />
    </>
  );
}

function StatusText({ children }: { readonly children: ReactNode }) {
  return <span className="text-xs text-muted-foreground">{children}</span>;
}

function AddedStatus() {
  return (
    <StatusText>
      <CheckIcon aria-hidden className="me-1 inline size-3.5 text-success" />
      <T>Added</T>
    </StatusText>
  );
}

/** How long after opening a provider's page returning to Scient re-reads the agents. */
const RETURN_WINDOW_MS = 10 * 60_000;

const ROUTE_STATE_TEXT = {
  connected: msg("Connected"),
  connect: msg("Not connected"),
  "sign-in": msg("Sign-in needed"),
  off: msg("Off in Codex"),
  checking: msg("Checking…"),
  unavailable: msg("Unavailable"),
  update: msg("Update needed"),
  add: msg("Not added"),
  added: msg("Added"),
};

/**
 * What a person can do for one agent: connect on the provider's page, sign the agent in, or add
 * the service's plugin to it.
 */
function RouteAction({
  service,
  route,
  listing,
  provider,
  open,
  reread,
  served,
}: {
  readonly service: AccountService;
  readonly route: AccountServiceRoute;
  readonly listing: Exclude<ReturnType<typeof routeListing>, "other-store">;
  readonly provider: ServerProvider | undefined;
  readonly open: (page: string) => void;
  readonly reread: () => void;
  /** Another Add on the page installs the same copy, so this row shows only its status. */
  readonly served: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  if (route.state === "connect")
    return (
      <Button variant="ghost-primary" size="sm" onClick={() => open(route.page)}>
        {route.family === "chatgpt"
          ? gt`Connect in ChatGPT`
          : route.failed
            ? gt`Reconnect on claude.ai`
            : service.claude && service.claude.name !== service.name
              ? // claude.ai's own name for it: Outlook is part of Microsoft 365.
                gt`Connect ${{ name: service.claude.name }}`
              : gt`Connect on claude.ai`}
      </Button>
    );
  if (route.state === "add" && listing?.entry.disabledReason)
    return (
      <StatusText>
        <T>Unavailable</T>
      </StatusText>
    );
  if (route.state === "add" && provider && !served)
    return (
      <StoreRouteAction
        label={route.label}
        entry={listing ? { ...listing.entry, id: route.entry.id } : route.entry}
        sourceInstanceId={listing?.sourceInstanceId}
        provider={provider}
        refresh={reread}
      />
    );
  if ((route.state === "sign-in" || route.state === "update") && provider)
    return <AgentSetupLink provider={provider} />;
  // What the account has is unknown, not empty: its own page still shows it and connects it.
  if (route.state === "unavailable" && isAccountRoute(route))
    return (
      <>
        <StatusText>
          <T>Unavailable</T>
        </StatusText>
        <Button variant="ghost-muted" size="sm" onClick={() => open(route.page)}>
          {route.family === "chatgpt" ? <T>Manage in ChatGPT</T> : <T>Manage on claude.ai</T>}
        </Button>
      </>
    );
  return (
    <StatusText>
      {route.state === "connected" || route.state === "added" ? (
        <CheckIcon aria-hidden className="me-1 inline size-3.5 text-success" />
      ) : null}
      {route.state === "off" && !isAccountRoute(route)
        ? gt`Turned off`
        : messages(ROUTE_STATE_TEXT[route.state])}
    </StatusText>
  );
}

function TurnOnInAntigravity({
  provider,
  plugin,
  label,
}: {
  readonly provider: ServerProvider;
  readonly plugin: ServerProviderPlugin;
  readonly label: string;
}) {
  const gt = useGT();
  const actions = useProviderPluginActions(provider, label, plugin, undefined);
  return (
    <>
      <StatusText>
        <T>Off in Antigravity</T>
      </StatusText>
      <Button
        variant="ghost-primary"
        size="sm"
        disabled={actions.locked}
        onClick={() => void actions.setEnabled(true)}
      >
        {actions.busy ? gt`Turning on…` : gt`Turn on`}
      </Button>
      <ActionFeedback feedback={actions.feedback} />
    </>
  );
}

/**
 * An Antigravity agent's row for a service its marketplace has as a plugin. Shown once the store
 * answers; when its runtime can't add plugins, the row links to its settings. Being added
 * claims nothing about the plugin's own sign-in.
 */
function AntigravityServiceRow({
  route,
  provider,
  served,
}: {
  readonly route: StorePluginRoute;
  readonly provider: ServerProvider;
  /** The page's own Add installs this agent's copy, so the row shows only its status. */
  readonly served: boolean;
}) {
  const gt = useGT();
  const { environmentId } = useExtensionsEnvironment();
  const registry = useContext(RegistryContext);
  const atom = extensionsProviderStoreEntry({
    environmentId,
    input: { instanceId: route.instanceId, entryId: route.entry.id },
  });
  const entry = useEnvironmentQuery(atom);
  // The store also knows copies installed before agy recorded origins, by their manifest; those
  // keep their own id, so find them by name and act on that copy.
  const plugin =
    provider.plugins?.find((item) => item.id === route.entry.id) ??
    (entry.data?.installed
      ? provider.plugins?.find((item) => item.name === entry.data?.name)
      : undefined);

  if (entry.data?.storeUnavailable && !plugin && !entry.data.installed) {
    const step = entry.data.storeUnavailableStep;
    return (
      <AgentRow
        route={route}
        iconUrl={provider.iconUrl}
        lines={
          step === "update" ? undefined : (
            <span className="block text-xs text-muted-foreground">
              {step === "install"
                ? gt`Use Scient-managed Antigravity to add its plugins`
                : entry.data.disabledReason}
            </span>
          )
        }
        caption={step === "update" ? gt`Needs an update` : undefined}
        action={<AgentSetupLink provider={provider} />}
      />
    );
  }
  // Antigravity can answer through its store before the provider scan has plugins.
  // Retry refreshes this entry, so its answer must be sufficient to recover the row.
  const state =
    entry.error || entry.data?.installationStateKnown === false
      ? "unavailable"
      : entry.data === null
        ? "checking"
        : plugin
          ? plugin.enabled
            ? "added"
            : "off"
          : entry.data.installed
            ? "added"
            : "add";
  return (
    <AgentRow
      route={route}
      iconUrl={provider.iconUrl}
      lines={
        state === "add" && entry.data?.disabledReason ? (
          <span className="block text-xs text-muted-foreground [overflow-wrap:anywhere]">
            {entry.data.disabledReason}
          </span>
        ) : undefined
      }
      caption={
        state !== "added"
          ? undefined
          : entry.data && needsAntigravityConnectionSignIn(entry.data)
            ? gt`Sign in inside Antigravity`
            : gt`Signs in on first use`
      }
      action={
        state === "unavailable" ? (
          <Button variant="ghost-muted" size="sm" onClick={() => registry.refresh(atom)}>
            <T>Retry</T>
          </Button>
        ) : state === "checking" ? (
          <StatusText>
            <T>Checking…</T>
          </StatusText>
        ) : state === "off" ? (
          plugin?.canSetEnabled ? (
            <TurnOnInAntigravity provider={provider} plugin={plugin} label={route.label} />
          ) : (
            <StatusText>
              <T>Off in Antigravity</T>
            </StatusText>
          )
        ) : state === "added" ? (
          <AddedStatus />
        ) : entry.data?.disabledReason ? (
          // The line above says why it can't be added; offer where to act, never a dead button.
          <Button
            variant="ghost-muted"
            size="sm"
            render={<Link to="/settings/extensions/installed" />}
          >
            <T>Open Installed</T>
          </Button>
        ) : served ? (
          // The page's own Add installs this copy.
          <StatusText>
            <T>Not added</T>
          </StatusText>
        ) : (
          <StoreRouteAction
            label={route.label}
            entry={entry.data!}
            provider={provider}
            refresh={() => registry.refresh(atom)}
          />
        )
      }
    />
  );
}

interface ServiceAgentsProps {
  readonly service: AccountService;
  readonly showPluginLink?: boolean;
  /** The install the page's own Add runs; rows it serves show their status, not a second Add. */
  readonly primary?: StoreInstallKey | undefined;
  /** For a plugin from a store: which listing each agent would install. */
  readonly listings?: StoreListings | undefined;
}

/** Each agent's place for a service, with its action, as on Gmail's page and plugin pages. */
export function ServiceAgents(props: ServiceAgentsProps) {
  return <ServiceAgentsList {...props} access={useAccountService(props.service)} />;
}

/** The same list for a caller that keeps the service's state itself, as a row's card does. */
export function ServiceAgentsList({
  service,
  showPluginLink = false,
  primary,
  listings,
  access,
}: ServiceAgentsProps & { readonly access: ReturnType<typeof useAccountService> }) {
  const gt = useGT();
  const { routes, open, providers, reread, blocked, readDenied } = access;
  const served = servedRouteIds(routes, providers, primary);
  if (!routes.length) {
    if (service.stores?.claude === TELEGRAM_CLAUDE_PLUGIN)
      return (
        <PluginSetup
          candidates={providers.filter(({ driver }) => driver === "claudeAgent")}
          requiredAgent="Claude Code"
        />
      );
    // Scient Agent can install a shared plugin itself, but reads Codex plugins through Codex.
    const candidates = providers.filter(({ driver }) => {
      switch (driver) {
        case "codex":
          return service.chatgptAppId || service.stores?.codex;
        case "scient":
          return service.chatgptAppId || service.stores?.claude;
        case "claudeAgent":
          return service.claude || service.stores?.claude;
        case "antigravity":
          return service.stores?.antigravity;
        default:
          return false;
      }
    });
    const stores = service.stores;
    const onlyCodex =
      stores?.codex && !stores.claude && !stores.antigravity && !service.chatgptAppId;
    return <PluginSetup candidates={candidates} requiredAgent={onlyCodex ? "Codex" : undefined} />;
  }
  // Under the action: the account it uses, or in a few words what the agent needs first.
  const caption = (route: AccountServiceRoute) => {
    if (route.state === "sign-in")
      return route.family === "chatgpt" ? gt`Needs ChatGPT sign-in` : gt`Needs Claude plan sign-in`;
    if (route.state === "update") return gt`Needs an update`;
    if (isAccountRoute(route)) return route.account;
    // Scient Agent loads another agent's plugins, so one Add serves both rows.
    return route.state === "add" && route.driver === "scient"
      ? route.family === "claude-store"
        ? gt`Shares plugins with Claude Code`
        : gt`Shares plugins with Codex`
      : undefined;
  };
  return (
    <div className="@container grid min-w-0 gap-2">
      {blocked ? (
        <MutedLine>
          <T>
            Your browser didn’t open the page.{" "}
            <a href={blocked} target="_blank" rel="noreferrer" className="underline">
              Open it here
            </a>
            .
          </T>
        </MutedLine>
      ) : null}
      <div className="min-w-0 divide-y divide-border overflow-hidden rounded-xl border bg-card">
        {routes.map((route) => {
          const provider = providers.find((entry) => entry.instanceId === route.instanceId);
          if (route.family === "antigravity-store")
            return provider ? (
              <AntigravityServiceRow
                key={route.instanceId}
                route={route}
                provider={provider}
                served={primaryServesRoute(route, primary)}
              />
            ) : null;
          const listing = routeListing(route, providers, listings);
          if (listing === "other-store") return null;
          const unavailable = route.state === "add" ? listing?.entry.disabledReason : undefined;
          const plugin =
            showPluginLink && provider
              ? isAccountRoute(route)
                ? accountServicePlugin(provider, service)
                : installedStorePlugin(provider, route.entry.id)
              : undefined;
          return (
            <AgentRow
              key={route.instanceId}
              route={route}
              iconUrl={provider?.iconUrl}
              lines={
                plugin ? (
                  <Link
                    className="block truncate text-xs text-primary hover:underline"
                    to="/settings/extensions/item/provider/$instanceId/plugin/$pluginId"
                    params={{ instanceId: route.instanceId, pluginId: plugin.id }}
                  >
                    <T>Manage plugin</T>
                  </Link>
                ) : unavailable ? (
                  <span className="block text-xs text-muted-foreground [overflow-wrap:anywhere]">
                    {unavailable}
                  </span>
                ) : undefined
              }
              caption={unavailable ? undefined : caption(route)}
              action={
                <RouteAction
                  service={service}
                  route={route}
                  listing={listing}
                  provider={provider}
                  open={open}
                  reread={reread}
                  served={served.has(route.instanceId)}
                />
              }
            />
          );
        })}
      </div>
      {readDenied ? null : (
        <div>
          <Button size="xs" variant="ghost-muted" onClick={reread}>
            <T>Check again</T>
          </Button>
        </div>
      )}
    </div>
  );
}

const STORE_KINDS = ["shared", "codex", "antigravity"] as const;

/**
 * A store plugin as a service: every agent that can load this listing, or its twin from that
 * agent's own store, once those stores answer. `provider` is the agent whose store lists it.
 */
function useStoreEntryService(entry: ProviderStoreEntry, provider: ServerProvider) {
  const { environmentId, providers } = useExtensionsEnvironment();
  // Every other agent's store, searched for this entry's name: instances can read different
  // homes, so one may list a copy another does not.
  const readers = STORE_KINDS.flatMap((kind) =>
    storeProviders(providers, kind)
      .filter((reader) => reader.instanceId !== provider.instanceId)
      .map((reader) => ({ kind, reader })),
  );
  const matches = useAtomValue(
    Atom.make((get) =>
      readers.flatMap(({ kind, reader }) => {
        const result = get(
          extensionsProviderStorePage({
            environmentId,
            input: {
              instanceId: reader.instanceId,
              query: entry.displayName,
              preview: false,
              // The store's largest page: an exact twin ranks among a name search's first.
              limit: 50,
            },
          }),
        );
        const listing = (Option.getOrNull(AsyncResult.value(result))?.entries ?? []).find(
          (candidate) =>
            kind === entry.kind ? candidate.id === entry.id : areStoreTwins(candidate, entry),
        );
        return listing ? [{ kind, instanceId: reader.instanceId, entry: listing }] : [];
      }),
    ),
  );
  // One copy per other store. Readers of one store that list it under different ids (separate
  // Claude homes with differently named marketplaces) leave that store out: one id serves every
  // agent reading it, and a wrong id would fail to install.
  const found = matches.filter(
    (match, index) =>
      match.kind !== entry.kind &&
      matches.findIndex(({ kind }) => kind === match.kind) === index &&
      matches.every(({ kind, entry: { id } }) => kind !== match.kind || id === match.entry.id),
  );
  const listings: StoreListings = {
    sources: Object.fromEntries([
      [entry.kind, { instanceId: provider.instanceId, entry }],
      ...found.map((match) => [match.kind, match]),
    ]),
    byAgent: new Map([
      [provider.instanceId, entry],
      ...matches.map((match) => [match.instanceId, match.entry] as const),
    ]),
  };
  const ids: Partial<Record<ProviderStoreEntry["kind"], string>> = Object.fromEntries([
    [entry.kind, entry.id],
    ...found.map((match) => [match.kind, match.entry.id]),
  ]);
  const service: AccountService = {
    id: `store:${entry.kind}:${entry.id}`,
    name: entry.displayName,
    tagline: entry.tagline ?? "",
    description: entry.description,
    categories: [],
    stores: {
      ...(ids.shared ? { claude: ids.shared } : {}),
      ...(ids.codex ? { codex: ids.codex } : {}),
      ...(ids.antigravity ? { antigravity: ids.antigravity } : {}),
    },
  };
  return { service, listings, hasTwin: found.length > 0 };
}

/**
 * A store plugin's page lists every agent, when other agents' stores have the same service: each
 * agent's row adds its own store's copy, as a service page does.
 */
export function StoreEntryAgents({
  entry,
  provider,
}: {
  readonly entry: ProviderStoreEntry;
  /** The agent whose store the page shows; its Connect is the page's own. */
  readonly provider: ServerProvider;
}) {
  const gt = useGT();
  const { providers } = useExtensionsEnvironment();
  const { service, listings, hasTwin } = useStoreEntryService(entry, provider);
  if (!hasTwin) return null;
  return (
    <DetailSection title={gt`Your agents`}>
      <ServiceAgents
        service={service}
        listings={listings}
        primary={storeInstallKey(provider, entry, providers)}
      />
    </DetailSection>
  );
}

/** The same agents in a store row's card, where each one has its own Connect. */
export function StoreEntryAgentsCard({
  entry,
  provider,
}: {
  readonly entry: ProviderStoreEntry;
  readonly provider: ServerProvider;
}) {
  const { service, listings } = useStoreEntryService(entry, provider);
  return <ServiceAgents service={service} listings={listings} showPluginLink />;
}
