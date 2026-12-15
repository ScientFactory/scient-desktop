import { RegistryContext, useAtomValue } from "@effect/atom-react";
import type {
  ProviderRuntimeSummary,
  ProviderStoreEntry,
  ServerProvider,
  ServerProviderPlugin,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import * as Option from "effect/Option";
import { Link } from "@tanstack/react-router";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { PlusIcon } from "lucide-react";
import { type ReactNode, useContext, useRef, useState } from "react";

import { ProviderInstanceIcon } from "../../components/chat/ProviderInstanceIcon";
import { Button } from "../../components/ui/button";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  isActiveProviderRuntimeOperation,
  providerLifecycleFailureMessage,
} from "../providerConnection/providerConnectionPresentation";
import {
  currentOptimisticProviderValue,
  type OptimisticProviderValue,
} from "../providerConnection/optimisticProviderValue";
import { ScientAgentAccounts } from "../providerConnection/ScientAgentAccounts";
import { useStartProviderRuntimeAction } from "../providerConnection/useProviderLifecycleController";
import {
  type AccountService,
  type AccountServiceRoute,
  accountServiceAudience,
  accountServicePlugin,
  accountServiceRoutes,
  serviceInventoryRead,
  isAccountRoute,
  NOT_SIGNED_IN_REASON,
  nextAccountServiceStep,
  type StorePluginRoute,
} from "./accountServices";
import { useProviderPluginActions } from "./extensionActions";
import { DetailSection } from "./ExtensionDetailPages";
import { ActionFeedback } from "./ExtensionItems";
import { ActionError } from "./ExtensionsFeedback";
import { MutedLine, useExtensionsEnvironment } from "./ExtensionsPage";
import {
  actOnProviderPlugin,
  extensionsProviderStoreEntry,
  extensionsProviderStorePage,
} from "./extensionsState";
import { CaptureSetup } from "./CaptureSetup";
import { areStoreTwins, CAPTURE_PLUGIN_ID } from "./extensionsView";
import { openAuthorizationPage } from "./openAuthorizationPage";
import {
  primaryServesRoute,
  servedRouteIds,
  storeInstallKey,
  type StoreInstallKey,
} from "./serviceAgentActions";
import {
  needsAntigravityConnectionSignIn,
  StoreInstall,
  storeProviders,
  useStoreInstall,
} from "./StoreInstall";
import { useWindowFocusRefresh } from "./useWindowFocusRefresh";

/**
 * The service's place in every agent, from the agents' own inventories when Extensions has read
 * them, and the one step that connects it next. Returning from the provider's page, or adding a
 * plugin here, re-reads the agents that may now have it.
 */
export function useAccountService(service: AccountService) {
  const { environmentId, canWrite, providers, providerInventory } = useExtensionsEnvironment();
  const act = useAtomCommand(actOnProviderPlugin, { reportFailure: true });
  // While a sign-in may still finish in the browser, returning to Scient re-reads the agents: it
  // can take several visits, so the window stays open for a while rather than one return.
  const waiting = useRef<number | null>(null);
  // A provider page the browser would not open, offered as a link instead.
  const [blocked, setBlocked] = useState<string | null>(null);
  // Each agent counts once its own inventory arrives; a slow one never holds the others back.
  const messages = useMessages();
  // A retained scan can still describe the previous account after sign-in. Capture
  // only needs machine plugins, which the live provider stream also publishes.
  const current =
    service.stores?.codex === CAPTURE_PLUGIN_ID
      ? providers
      : providerInventory.providers.length > 0
        ? providerInventory.providers
        : providers;
  const routes = accountServiceRoutes(
    service,
    current,
    serviceInventoryRead(providerInventory.phase),
    messages,
  );
  const step = nextAccountServiceStep(routes);
  // A Claude plugin added for one agent reaches the others that load Claude's plugins too.
  const reread = () => {
    if (providerInventory.readDenied) return;
    for (const route of routes)
      void act({
        environmentId,
        input: { instanceId: route.instanceId, action: { type: "refresh-inventory" } },
      });
  };
  useWindowFocusRefresh(() => {
    if (waiting.current !== null) reread();
  });
  const expectReturn = () => {
    window.clearTimeout(waiting.current ?? undefined);
    waiting.current = window.setTimeout(() => {
      waiting.current = null;
    }, RETURN_WINDOW_MS);
  };
  const open = (page: string) => {
    expectReturn();
    setBlocked(null);
    void openAuthorizationPage(async () => page).then((opening) =>
      setBlocked(opening.outcome === "blocked" ? opening.url : null),
    );
  };
  return {
    routes,
    readDenied: providerInventory.readDenied,
    step,
    environmentId,
    /** The agents as last read, for an inline sign-in or install. */
    providers: current,
    /** A sign-in finishes in the browser; returning re-reads the agents. */
    expectReturn,
    blocked,
    reread,
    audience: accountServiceAudience(routes),
    /** Opens the next provider page; a store plugin step installs through `AddServicePlugin`. */
    connect: step && isAccountRoute(step) && canWrite ? () => open(step.page) : undefined,
    open,
  };
}

/** The Discover row's +: adds the service's store plugin in place, as the store's own Add does. */
export function AddServicePlugin({
  service,
  route,
  provider,
  refresh,
}: {
  readonly service: AccountService;
  readonly route: StorePluginRoute;
  readonly provider: ServerProvider;
  readonly refresh: () => void;
}) {
  const gt = useGT();
  const { allowed, lock, install } = useStoreInstall(provider, route.entry, refresh);
  return (
    <Button
      size="icon-sm"
      variant="ghost-muted"
      aria-label={gt`Connect ${{ name: service.name }}`}
      disabled={!allowed || lock.locked}
      onClick={install}
    >
      <PlusIcon aria-hidden />
    </Button>
  );
}

/** One agent's Add for a store plugin, named for the agent that keeps it. */
function StoreRouteAction({
  route,
  provider,
  refresh,
}: {
  readonly route: StorePluginRoute;
  readonly provider: ServerProvider;
  readonly refresh: () => void;
}) {
  const gt = useGT();
  const { target, allowed, lock, install } = useStoreInstall(provider, route.entry, refresh);
  return (
    <>
      <Button
        variant="ghost-primary"
        size="sm"
        disabled={!allowed || lock.locked}
        onClick={install}
      >
        {lock.busy
          ? gt`Adding…`
          : route.entry.id === CAPTURE_PLUGIN_ID
            ? gt`Add Capture`
            : target.driver === "codex"
              ? gt`Add to Codex`
              : target.driver === "claudeAgent"
                ? gt`Add to Claude Code`
                : gt`Add to Scient Agent`}
      </Button>
      <ActionFeedback feedback={lock.feedback} />
    </>
  );
}

/**
 * One agent's row: its logo, its name with the lines under it, and its action. When the name and
 * its lines don't fit beside the action, as on a narrow window, the action moves under them
 * instead of cutting the name off.
 */
function AgentRow({
  route,
  iconUrl,
  lines,
  action,
}: {
  readonly route: AccountServiceRoute;
  readonly iconUrl: string | undefined;
  readonly lines?: ReactNode;
  readonly action: ReactNode;
}) {
  return (
    <div className="flex min-h-14 flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
      <span className="flex min-w-0 flex-auto items-center gap-3">
        <ProviderInstanceIcon
          driverKind={route.driver}
          displayName={route.label}
          acpRegistryIconUrl={iconUrl}
          iconClassName="size-6"
          indicatorBackground="var(--card)"
        />
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium [overflow-wrap:anywhere]">{route.label}</span>
          {lines}
        </span>
      </span>
      {action ? (
        <span className="ms-auto flex max-w-full shrink-0 flex-col items-end gap-1">{action}</span>
      ) : null}
    </div>
  );
}

function StatusText({ children }: { readonly children: ReactNode }) {
  return <span className="text-xs text-muted-foreground">{children}</span>;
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
  route,
  provider,
  open,
  reread,
  onSignIn,
  served,
}: {
  readonly route: AccountServiceRoute;
  readonly provider: ServerProvider | undefined;
  readonly open: (page: string) => void;
  readonly reread: () => void;
  /** Signs the agent in where it is, when it can be; otherwise Settings → Providers. */
  readonly onSignIn?: (() => void) | undefined;
  /** Another Add on the page installs the same copy, so this row shows only its status. */
  readonly served: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  if (route.state === "connect")
    return (
      <Button variant="ghost-primary" size="sm" onClick={() => open(route.page)}>
        {route.family === "chatgpt" ? gt`Connect in ChatGPT` : gt`Connect on claude.ai`}
      </Button>
    );
  if (route.state === "add" && provider && !served)
    return <StoreRouteAction route={route} provider={provider} refresh={reread} />;
  if (route.state === "sign-in" && onSignIn)
    return (
      <Button variant="ghost-primary" size="sm" onClick={onSignIn}>
        {route.reason === messages(NOT_SIGNED_IN_REASON)
          ? gt`Sign in with ChatGPT`
          : gt`Add ChatGPT`}
      </Button>
    );
  if (route.state === "sign-in")
    return (
      <Button variant="ghost-muted" size="sm" render={<Link to="/settings/providers" />}>
        <T>Sign in</T>
      </Button>
    );
  return (
    <StatusText>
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

type RuntimeStep = "update" | "install";

/**
 * The runtime step that lets this Antigravity add plugins, when its store names one (its next
 * release is the agy CLI) and Settings offers it: Update for Scient's older copy, Use
 * Scient-managed for one found on this computer.
 */
function antigravityRuntimeStep(
  provider: ServerProvider,
  step: RuntimeStep | undefined,
): RuntimeStep | null {
  const runtime = provider.connection?.runtime;
  const operation = runtime?.operation;
  if (step && operation?.action === step && isActiveProviderRuntimeOperation(operation))
    return step;
  return step && runtime?.actions.includes(step) ? step : null;
}

/**
 * Settings' own runtime step, for an Antigravity whose runtime can't add plugins. One button
 * throughout, so keyboard focus stays on it while the step runs and when it fails. The store's
 * change feed turns the row into Add once the new runtime is active.
 */
function AntigravityRuntimeStep({
  provider,
  step,
}: {
  readonly provider: ServerProvider;
  readonly step: RuntimeStep;
}) {
  const gt = useGT();
  const { environmentId } = useExtensionsEnvironment();
  const canPlan = useAtomValue(serverEnvironment.planProviderRuntime.permissionAtom(environmentId));
  const canStart = useAtomValue(
    serverEnvironment.startProviderRuntime.permissionAtom(environmentId),
  );
  const startRuntimeAction = useStartProviderRuntimeAction();
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The started operation, until the provider stream reports it.
  const [started, setStarted] = useState<OptimisticProviderValue<ProviderRuntimeSummary> | null>(
    null,
  );
  const operation = (
    currentOptimisticProviderValue(started, provider) ?? provider.connection?.runtime
  )?.operation;
  const active = isActiveProviderRuntimeOperation(operation) ? operation : null;
  const busy = starting || active?.action === step;
  const failed =
    error ??
    (operation?.action === step && operation.status === "failed" ? operation.message : null);
  const run = async () => {
    if (busy || active !== null) return;
    setError(null);
    setStarting(true);
    try {
      const next = await startRuntimeAction({
        environmentId,
        instanceId: provider.instanceId,
        action: step,
        refuse: (plan) =>
          plan.nativePlugins === true
            ? null
            : gt`This Antigravity release can't add plugins. Open Settings to choose another.`,
      });
      const runtime = next.connection?.runtime;
      setStarted(runtime ? { baseProvider: provider, value: runtime } : null);
    } catch (cause) {
      setError(providerLifecycleFailureMessage(cause, gt`Scient could not update Antigravity.`));
    }
    setStarting(false);
  };
  const progress = step === "update" ? gt`Updating…` : gt`Installing…`;
  return (
    <>
      <Button
        variant="ghost-primary"
        size="sm"
        disabled={!canPlan || !canStart}
        aria-disabled={busy || active !== null || undefined}
        onClick={() => void run()}
      >
        {busy
          ? progress
          : step === "update"
            ? gt`Update Antigravity`
            : gt`Use Scient-managed ${{ provider: "Antigravity" }}`}
      </Button>
      <span role="status" className="sr-only">
        {busy ? progress : ""}
      </span>
      <ActionError message={failed} />
    </>
  );
}

/**
 * An Antigravity agent's row for a service its marketplace has as a plugin. Shown once the store
 * answers; when its runtime can't add plugins, the row offers the update that can. Being added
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
  const { environmentId, providers } = useExtensionsEnvironment();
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

  if (entry.data?.storeUnavailable) {
    // The live snapshot follows an update as it runs; the inventory's copy is an earlier read.
    const live = providers.find((item) => item.instanceId === route.instanceId) ?? provider;
    const step = antigravityRuntimeStep(live, entry.data.storeUnavailableStep);
    return (
      <AgentRow
        route={route}
        iconUrl={provider.iconUrl}
        lines={
          <span className="block text-xs text-muted-foreground">
            {step === "update"
              ? gt`Update Antigravity to add its plugins`
              : step === "install"
                ? gt`Use Scient-managed Antigravity to add its plugins`
                : entry.data.disabledReason}
          </span>
        }
        action={
          step ? (
            <AntigravityRuntimeStep provider={live} step={step} />
          ) : (
            <Button variant="ghost-muted" size="sm" render={<Link to="/settings/providers" />}>
              <T>Open Settings</T>
            </Button>
          )
        }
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
        <span className="block text-xs text-muted-foreground [overflow-wrap:anywhere]">
          {state === "added"
            ? entry.data && needsAntigravityConnectionSignIn(entry.data)
              ? gt`Added · its connection signs in only in Antigravity’s own plugin manager`
              : gt`Added · signs in the first time a chat uses it`
            : state === "add" && entry.data?.disabledReason
              ? entry.data.disabledReason
              : gt`Through its Antigravity Marketplace plugin`}
        </span>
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
        ) : state === "added" ? null : entry.data?.disabledReason ? (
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
          <StoreInstall
            provider={provider}
            entry={entry.data!}
            refresh={() => registry.refresh(atom)}
          />
        )
      }
    />
  );
}

/** Each agent's place for a service, with its action, as on Gmail's page and plugin pages. */
export function ServiceAgents({
  service,
  showPluginLink = false,
  primary,
}: {
  readonly service: AccountService;
  readonly showPluginLink?: boolean;
  /** The install the page's own Add runs; rows it serves show their status, not a second Add. */
  readonly primary?: StoreInstallKey | undefined;
}) {
  const gt = useGT();
  const { routes, open, environmentId, providers, expectReturn, reread, blocked, readDenied } =
    useAccountService(service);
  const [signingIn, setSigningIn] = useState<string | null>(null);
  const served = servedRouteIds(routes, providers, primary);
  if (routes.length === 0 && service.stores?.codex === CAPTURE_PLUGIN_ID) return <CaptureSetup />;
  if (routes.length === 0)
    return (
      <MutedLine>
        <T>
          None of your agents can reach <Var>{service.name}</Var>.
        </T>
      </MutedLine>
    );
  // The line under an agent's name, when it says more than the action beside it does.
  const note = (route: AccountServiceRoute) =>
    route.state === "connected" || route.state === "added"
      ? route.family === "chatgpt"
        ? gt`Through its ChatGPT account`
        : route.family === "claude"
          ? gt`Through its Claude account`
          : route.family === "claude-store"
            ? gt`Through a Claude Code plugin`
            : gt`Through a Codex plugin`
      : route.state === "add" && route.driver === "scient"
        ? // Scient Agent loads another agent's plugins, so one Add serves both rows.
          route.family === "claude-store"
          ? gt`Shares plugins with Claude Code`
          : gt`Shares plugins with Codex`
        : route.state === "add" || (route.state === "connect" && route.family === "chatgpt")
          ? undefined
          : route.reason;
  return (
    <div className="grid min-w-0 gap-2">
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
          // Scient Agent signs in to ChatGPT right here; the agent runs the sign-in.
          const plugin =
            showPluginLink && provider ? accountServicePlugin(provider, service) : undefined;
          const inline = route.driver === "scient" && provider?.connection?.accounts;
          return (
            <div key={route.instanceId}>
              <AgentRow
                route={route}
                iconUrl={provider?.iconUrl}
                lines={
                  <>
                    {plugin ? (
                      <Link
                        className="block truncate text-xs text-primary hover:underline"
                        to="/settings/extensions/item/provider/$instanceId/plugin/$pluginId"
                        params={{ instanceId: route.instanceId, pluginId: plugin.id }}
                      >
                        <T>Manage plugin</T>
                      </Link>
                    ) : null}
                    {note(route) ? (
                      <span className="block text-xs text-muted-foreground [overflow-wrap:anywhere]">
                        {note(route)}
                      </span>
                    ) : null}
                  </>
                }
                action={
                  <RouteAction
                    route={route}
                    provider={provider}
                    open={open}
                    reread={reread}
                    served={served.has(route.instanceId)}
                    onSignIn={
                      inline
                        ? () => {
                            expectReturn();
                            setSigningIn(signingIn === route.instanceId ? null : route.instanceId);
                          }
                        : undefined
                    }
                  />
                }
              />
              {signingIn === route.instanceId && provider && route.state === "sign-in" ? (
                <div className="px-4 pb-4">
                  <ScientAgentAccounts
                    environmentId={environmentId}
                    provider={provider}
                    only={(account) =>
                      account.id === "openai-codex" || account.sameAccountAs === "openai-codex"
                    }
                  />
                </div>
              ) : null}
            </div>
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
 * A store plugin's page lists every agent, when other agents' stores have the same service: each
 * agent's row adds its own store's copy, as a service page does.
 */
export function StoreEntryAgents({
  entry,
  provider,
}: {
  readonly entry: ProviderStoreEntry;
  /** The agent whose store the page shows; its Add is the page's own. */
  readonly provider: ServerProvider;
}) {
  const gt = useGT();
  const { environmentId, providers } = useExtensionsEnvironment();
  // Every agent reading another store, searched for this entry's name: instances can read
  // different homes, so one may list a copy another does not.
  const others = STORE_KINDS.filter((kind) => kind !== entry.kind).flatMap((kind) =>
    storeProviders(providers, kind).map((reader) => ({ kind, reader })),
  );
  const matches = useAtomValue(
    Atom.make((get) =>
      others.flatMap(({ kind, reader }) => {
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
        const twin = (Option.getOrNull(AsyncResult.value(result))?.entries ?? []).find(
          (candidate) => areStoreTwins(candidate, entry),
        );
        return twin ? [[kind, twin.id] as const] : [];
      }),
    ),
  );
  // One copy per store. Readers of one store that list it under different ids (separate Claude
  // homes with differently named marketplaces) leave that store out: one id serves every agent
  // reading it, and a wrong id would fail to install.
  const found = matches.filter(
    ([kind, id], index) =>
      matches.findIndex(([other]) => other === kind) === index &&
      matches.every(([other, otherId]) => other !== kind || otherId === id),
  );
  if (found.length === 0 && entry.id !== CAPTURE_PLUGIN_ID) return null;
  const ids: Partial<Record<ProviderStoreEntry["kind"], string>> = Object.fromEntries([
    [entry.kind, entry.id],
    ...found,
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
  return (
    <DetailSection title={gt`Your agents`}>
      <ServiceAgents service={service} primary={storeInstallKey(provider, entry, providers)} />
    </DetailSection>
  );
}
