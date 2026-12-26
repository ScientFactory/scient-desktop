import { useListState, useRememberListPage } from "./extensionHistory";
import {
  type ConnectorSummary,
  type DiscoverCatalogSection,
  type DiscoverEntry,
  type DiscoverSearchInput,
  EXTENSION_CATEGORIES_BEFORE_KNOWN_CATEGORIES,
  type ExtensionCategory,
  type ProviderStoreEntry,
} from "@t3tools/contracts/scient/extensions";
import type { ServerProvider } from "@t3tools/contracts/server";
import { extensionSearchTerms, rankExtensions } from "@t3tools/shared/scientExtensionSearch";
import { AccountServiceItem, accountServicesFor } from "./AccountServicePages";
import {
  accountServiceSearchText,
  isAccountServiceStoreEntry,
  type AccountService,
} from "./accountServices";
import { extensionCategoryDescription, extensionCategoryTitle } from "./extensionCategoryCopy";
import { Link, Navigate } from "@tanstack/react-router";
import { SearchIcon } from "lucide-react";
import { T, useGT, useMessages } from "gt-react";
import { useContext, useEffect, useEffectEvent, useState } from "react";

import {
  SettingsSearchTarget,
  useSettingsSearchTargetId,
} from "../../components/settings/settingsLayout";
import type { SettingsSearchItemId } from "../../components/settings/settingsSearch";
import { Button } from "../../components/ui/button";
import type { MessageResolver } from "../../i18n/messages";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../../components/ui/input-group";
import { useDebouncedValue } from "../../state/queries";
import { useEnvironmentQuery } from "../../state/query";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as Option from "effect/Option";
import { AddYourOwn } from "./AddYourOwn";
import { StoreCompatibility, storeTitle } from "./StoreHeading";
import { ProviderStoreShelves, StoreEntryRow } from "./ProviderStorePages";
import { storeProviders } from "./StoreInstall";
import { ConnectorItem, EntryItem, EntrySetupHost, PluginItem } from "./ExtensionItems";
import {
  BackLink,
  ExtensionsPage,
  ExtensionsSection,
  ExtensionsTopBar,
  MutedLine,
  SECTION_TITLE_LINK_CLASS,
  SectionTitleChevron,
  useExtensionsEnvironment,
} from "./ExtensionsPage";
import { ExtensionGrid } from "./ExtensionRow";
import {
  AGENT_CHECK_WAIT_MS,
  extensionsDiscoverPage,
  extensionsProviderStorePage,
  failedAgentChecks,
} from "./extensionsState";
import {
  catalogEntries,
  codexStoreReady,
  providerAvailable,
  type ExtensionKind,
  isExtensionCategory,
  showsKind,
  areStoreTwins,
  storeMatches,
} from "./extensionsView";
import { AgentSkills } from "../skills/AgentSkills";
import { ScientSkillsLibrary, ScientSkillsTitle } from "../skills/ScientSkillsLibrary";

/** Search results that live on Installed; Discover forwards them there. */
const INSTALLED_SEARCH_TARGETS: Readonly<Record<string, true>> = {
  ["extensions-connected-services" satisfies SettingsSearchItemId]: true,
  ["extensions-scient-plugins" satisfies SettingsSearchItemId]: true,
  ["extensions-provider-plugins" satisfies SettingsSearchItemId]: true,
};

function SearchField({
  label,
  value,
  onChange,
}: {
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
}) {
  return (
    // A pill: the control radius is a theme variable the input group reads.
    <div className="w-full [--control-radius:9999px] sm:w-72">
      <InputGroup>
        <InputGroupAddon>
          <SearchIcon aria-hidden />
        </InputGroupAddon>
        <InputGroupInput
          type="search"
          aria-label={label}
          placeholder={label}
          value={value}
          onChange={(event) => onChange(event.currentTarget.value)}
        />
      </InputGroup>
    </div>
  );
}

const NO_NAMES: ReadonlySet<string> = new Set();

/**
 * One Discover page, then the pages after it. Each page skips names an earlier
 * page already listed, so an entry appears once.
 */
function DiscoverResultsPage({
  input,
  cursors,
  seen,
  onMore,
}: {
  readonly input: Omit<DiscoverSearchInput, "cursor">;
  /** This page's cursor first (undefined for the first page), then the later pages'. */
  readonly cursors: readonly [string | undefined, ...ReadonlyArray<string>];
  readonly seen: ReadonlySet<string>;
  readonly onMore: (cursor: string) => void;
}) {
  const gt = useGT();
  const { environmentId } = useExtensionsEnvironment();
  const [cursor, ...later] = cursors;
  const page = useEnvironmentQuery(
    extensionsDiscoverPage({ environmentId, input: { ...input, ...(cursor ? { cursor } : {}) } }),
  );
  if (page.error) {
    return (
      <li className="col-span-full px-2" data-discover-error={input.scope}>
        <MutedLine>{page.error}</MutedLine>
      </li>
    );
  }
  if (page.data === null) {
    return (
      <li className="col-span-full px-2" data-discover-pending={input.scope}>
        <MutedLine>
          <T>Loading…</T>
        </MutedLine>
      </li>
    );
  }
  const listed = new Set(seen);
  const shown: DiscoverEntry[] = [];
  for (const entry of page.data.entries) {
    if (listed.has(entry.name)) continue;
    listed.add(entry.name);
    shown.push(entry);
  }
  const nextCursor = page.data.nextCursor;
  const [nextPage, ...afterNext] = later;
  return (
    <>
      {page.data.message ? (
        <li className="col-span-full px-2">
          <MutedLine>{page.data.message}</MutedLine>
        </li>
      ) : null}
      {!shown.length && !nextCursor && !page.data.message ? (
        <li className="col-span-full px-2">
          <MutedLine>
            <T>No more matches.</T>
          </MutedLine>
        </li>
      ) : null}
      {shown.map((entry) => (
        <EntryItem key={entry.name} entry={entry} />
      ))}
      {nextPage !== undefined ? (
        <DiscoverResultsPage
          key={nextPage}
          input={input}
          cursors={[nextPage, ...afterNext]}
          seen={listed}
          onMore={onMore}
        />
      ) : nextCursor ? (
        <li className="col-span-full px-2 pt-2">
          <Button
            size="xs"
            variant="ghost-muted"
            className="-ms-2"
            onClick={() => onMore(nextCursor)}
          >
            {input.category ? gt`Show more` : gt`Load more`}
          </Button>
        </li>
      ) : null}
    </>
  );
}

/**
 * Discover pages, one query per cursor, appended in order. Renders list items
 * so callers can put them in the same grid as their own rows.
 */
function DiscoverPager({ input }: { readonly input: Omit<DiscoverSearchInput, "cursor"> }) {
  const inputKey = JSON.stringify(input);
  const [pages, setPages] = useListState<{
    readonly inputKey: string;
    readonly cursors: ReadonlyArray<string>;
  }>("pages-" + input.scope, { inputKey, cursors: [] });
  let cursors = pages.cursors;
  if (pages.inputKey !== inputKey) {
    cursors = [];
    setPages({ inputKey, cursors });
  }
  return (
    <DiscoverResultsPage
      key={inputKey}
      input={input}
      cursors={[undefined, ...cursors]}
      seen={NO_NAMES}
      onMore={(next) =>
        setPages((current) =>
          current.inputKey === inputKey && !current.cursors.includes(next)
            ? { inputKey, cursors: [...current.cursors, next] }
            : current,
        )
      }
    />
  );
}

/** A home field section's longest preview: four rows of the two-column grid. */
const HOME_SECTION_MAX_ROWS = 8;

/**
 * How many of a field's `available` items its home section shows: full grid rows only, so no
 * item sits alone at the end. The category page lists the rest. Most used shows all of itself.
 */
function homeSectionRows(available: number): number {
  const shown = Math.min(available, HOME_SECTION_MAX_ROWS);
  return shown - (shown % 2);
}

/** Only fold a catalog entry when its exact link is available from a visible service. */
function linkedPick(services: readonly AccountService[], entry: DiscoverEntry) {
  return services.some((service) =>
    service.alternatives?.some((option) => "catalog" in option && option.catalog === entry.name),
  );
}

// Use the same rows for rendering and for suppressing duplicates on the store shelves.
function homeSection(section: DiscoverCatalogSection, resolve: MessageResolver) {
  const all = accountServicesFor(section.category, "", resolve);
  if (section.category !== "most-used" && section.total + all.length < 4)
    return { section, preview: null };
  const services = all.filter((service) => !service.categoryPageOnly?.includes(section.category));
  const entries = section.entries.filter((entry) => !linkedPick(all, entry));
  const available = services.length + entries.length;
  const rows = section.category === "most-used" ? available : homeSectionRows(available);
  return {
    section,
    preview: {
      services: services.slice(0, rows),
      entries: entries.slice(0, Math.max(0, rows - services.length)),
    },
  };
}

function DiscoverHome({ kind }: { readonly kind: ExtensionKind | undefined }) {
  const gt = useGT();
  const messages = useMessages();
  const { catalog, catalogError, inventory } = useExtensionsEnvironment();
  const prefetchCategory = usePrefetchCategory();
  const sections =
    !catalogError && showsKind(kind, "plugins")
      ? (catalog?.sections.map((section) => homeSection(section, messages)) ?? [])
      : [];
  const builtIns = inventory?.plugins.filter((plugin) => plugin.origin === "built-in") ?? [];
  return (
    <SettingsSearchTarget
      id={"extensions-discover" satisfies SettingsSearchItemId}
      className="grid gap-10 outline-none"
    >
      {!showsKind(kind, "plugins") ? null : catalogError ? (
        <MutedLine>{catalogError}</MutedLine>
      ) : catalog === null ? (
        <MutedLine>
          <T>Loading…</T>
        </MutedLine>
      ) : (
        <>
          {sections.map(({ section, preview }) => {
            if (!preview) return null;
            return (
              <ExtensionsSection
                key={section.category}
                title={
                  <Link
                    to="/settings/extensions/category/$category"
                    params={{ category: section.category }}
                    className={SECTION_TITLE_LINK_CLASS}
                    onPointerEnter={() => prefetchCategory(section.category)}
                    onFocus={() => prefetchCategory(section.category)}
                  >
                    {extensionCategoryTitle(section, messages)}
                    <SectionTitleChevron />
                  </Link>
                }
              >
                <ExtensionGrid label={extensionCategoryTitle(section, messages)}>
                  {preview.services.map((service) => (
                    <AccountServiceItem key={`account:${service.id}`} service={service} />
                  ))}
                  {preview.entries.map((entry) => (
                    <EntryItem key={entry.name} entry={entry} />
                  ))}
                </ExtensionGrid>
              </ExtensionsSection>
            );
          })}
          <nav aria-label={gt`More categories`} className="flex flex-wrap gap-x-6 gap-y-3">
            {sections
              .filter(({ preview }) => !preview)
              .map(({ section }) => (
                <Link
                  key={section.category}
                  to="/settings/extensions/category/$category"
                  params={{ category: section.category }}
                  className={SECTION_TITLE_LINK_CLASS}
                  onPointerEnter={() => prefetchCategory(section.category)}
                  onFocus={() => prefetchCategory(section.category)}
                >
                  {extensionCategoryTitle(section, messages)}
                  <SectionTitleChevron />
                </Link>
              ))}
          </nav>
        </>
      )}
      {showsKind(kind, "plugins") && builtIns.length > 0 ? (
        <ExtensionsSection title={gt`Built into Scient`}>
          <ExtensionGrid label={gt`Built into Scient`}>
            {builtIns.map((plugin) => (
              <PluginItem key={plugin.pluginId} plugin={plugin} />
            ))}
          </ExtensionGrid>
        </ExtensionsSection>
      ) : null}
      {showsKind(kind, "plugins") ? (
        <ProviderStoreShelves
          shown={{
            services: sections.flatMap(({ preview }) => preview?.services ?? []),
            entries: sections.flatMap(({ preview }) => preview?.entries ?? []),
          }}
        />
      ) : null}
      {showsKind(kind, "skills") ? <SkillSections /> : null}
    </SettingsSearchTarget>
  );
}

/** How many of the public registry's servers a search shows; its own page has the rest. */
const REGISTRY_SEARCH_ROWS = 6;

const pickSearchText = (entry: DiscoverEntry) => ({
  name: entry.title ?? entry.name,
  tagline: entry.tagline,
  // The last part of its id, which may be the name people know: "wandb" for Weights & Biases.
  description: `${entry.name.split("/").at(-1)} ${entry.description ?? ""}`,
});

const connectorSearchText = (connector: ConnectorSummary) => ({
  name: connector.displayName,
  tagline: connector.accountLabel,
  description: `${connector.serverName} ${connector.description ?? ""} ${connector.url}`,
});

/** Anyone can publish to the registry, so its matches come last, a few of them. */
function RegistrySearchResults({
  query,
  hide,
}: {
  readonly query: string;
  readonly hide: (entry: DiscoverEntry) => boolean;
}) {
  const gt = useGT();
  const { environmentId } = useExtensionsEnvironment();
  const page = useEnvironmentQuery(
    extensionsDiscoverPage({ environmentId, input: { scope: "registry", query } }),
  );
  const entries = page.data?.entries.filter((entry) => !hide(entry)) ?? [];
  const more = page.data?.nextCursor !== undefined || page.data?.message !== undefined;
  if (page.data && entries.length === 0 && !more) return null;
  return (
    <ExtensionsSection
      note={gt`Anyone can publish here`}
      title={
        <Link
          to="/settings/extensions/all"
          search={{ q: query }}
          className={SECTION_TITLE_LINK_CLASS}
        >
          {gt`MCP Registry`}
          <SectionTitleChevron />
        </Link>
      }
    >
      {page.error ? <MutedLine>{page.error}</MutedLine> : null}
      {!page.data && !page.error ? <MutedLine>{gt`Searching the MCP Registry…`}</MutedLine> : null}
      {page.data && entries.length === 0 ? (
        <MutedLine>
          <T>Open the registry for more matches.</T>
        </MutedLine>
      ) : null}
      <ExtensionGrid label={gt`MCP Registry`}>
        {entries.slice(0, REGISTRY_SEARCH_ROWS).map((entry) => (
          <EntryItem key={entry.name} entry={entry} />
        ))}
      </ExtensionGrid>
    </ExtensionsSection>
  );
}

/**
 * What a search finds, from most to least vetted: Scient's own services and picks with what the
 * user already added, then each agent's store, then the public MCP Registry.
 */
function DiscoverSearchResults({ query }: { readonly query: string }) {
  const gt = useGT();
  const messages = useMessages();
  const slow = useAfterDelay(LOADING_NOTE_DELAY_MS);
  const { environmentId, catalog, inventory } = useExtensionsEnvironment();
  const curated = useEnvironmentQuery(
    extensionsDiscoverPage({ environmentId, input: { scope: "curated", query } }),
  );
  // Rows join one ranked list, so it waits for the picks rather than moving when they arrive.
  const pending = curated.data === null && !curated.error;
  const terms = extensionSearchTerms(query);
  const catalogList = catalogEntries(catalog);
  const services = accountServicesFor(undefined, query, messages);
  const curatedEntries = curated.data?.entries ?? [];
  const linked = curatedEntries.filter((entry) => linkedPick(services, entry));
  // A catalog page opens its installed connector. Keep other accounts and custom names reachable.
  const connectors = rankExtensions(inventory?.connectors ?? [], terms, connectorSearchText).filter(
    (connector) =>
      connector.accountLabel ||
      !linked.some(
        (entry) =>
          entry.installedConnectorId === connector.connectorId &&
          entry.title === connector.displayName,
      ),
  );
  const shownConnectorIds = new Set(connectors.map((connector) => connector.connectorId));
  const installedHere = (entry: DiscoverEntry) =>
    entry.installedConnectorId !== undefined && shownConnectorIds.has(entry.installedConnectorId);
  const picks = curatedEntries.filter((entry) => !installedHere(entry) && !linked.includes(entry));
  const pickNames = new Set(curated.data?.entries.map((entry) => entry.name));
  const pickRows = picks.map((entry) => ({
    text: pickSearchText(entry),
    leads: entry.categories.includes("most-used"),
    row: <EntryItem key={entry.name} entry={entry} />,
  }));
  const candidates = [
    ...connectors.map((connector) => ({
      text: connectorSearchText(connector),
      leads: true,
      row: (
        <ConnectorItem
          key={connector.connectorId}
          connector={connector}
          entry={catalogList.find((entry) => entry.installedConnectorId === connector.connectorId)}
        />
      ),
    })),
    ...services.map((service) => ({
      text: accountServiceSearchText(service, messages),
      leads: service.categories.includes("most-used"),
      row: <AccountServiceItem key={`account:${service.id}`} service={service} />,
    })),
    ...(inventory?.plugins ?? []).map((plugin) => ({
      text: {
        name: plugin.displayName,
        tagline: plugin.description,
        description: plugin.publisher,
      },
      leads: false,
      row: <PluginItem key={plugin.pluginId} plugin={plugin} />,
    })),
    ...pickRows,
  ];
  // Of equal matches, what the user added and what nearly everyone uses come first.
  const matches = rankExtensions(candidates, terms, ({ text }) => text, {
    tie: (left, right) => Number(right.leads) - Number(left.leads),
  });
  // A subject no pick names ("chemistry") answers with its category's picks: they follow.
  const rows = [...new Set([...matches, ...pickRows])].map(({ row }) => row);
  return (
    <div className="group/results grid min-w-0 gap-10">
      <div className="hidden gap-3 has-[li]:grid">
        <ExtensionGrid label={gt`Search results`}>
          {pending ? (
            <li className="col-span-full px-2" data-discover-pending="curated">
              {slow ? (
                <MutedLine>
                  <T>Loading…</T>
                </MutedLine>
              ) : null}
            </li>
          ) : (
            rows
          )}
          {curated.error ? (
            <li className="col-span-full px-2" data-discover-error="curated">
              <MutedLine>{curated.error}</MutedLine>
            </li>
          ) : null}
        </ExtensionGrid>
      </div>
      <ProviderStoreShelves query={query} />
      {pending ? null : (
        <RegistrySearchResults
          query={query}
          hide={(entry) => pickNames.has(entry.name) || installedHere(entry)}
        />
      )}
      {/* Pending and failed sections count as content; empty ones render nothing. */}
      <div className="group-has-[li]/results:hidden group-has-[section]/results:hidden">
        <MutedLine>
          <T>No matching plugins.</T>
        </MutedLine>
      </div>
    </div>
  );
}

/** Scient's skills, then each agent's; a query narrows both. */
function SkillSections({ query = "" }: { readonly query?: string }) {
  const gt = useGT();
  const { environmentId, providers } = useExtensionsEnvironment();
  return (
    <>
      <ExtensionsSection title={<ScientSkillsTitle />}>
        <ScientSkillsLibrary environmentId={environmentId} providers={providers} query={query} />
      </ExtensionsSection>
      <ExtensionsSection title={gt`Agent skills`}>
        <AgentSkills environmentId={environmentId} providers={providers} query={query} />
      </ExtensionsSection>
    </>
  );
}

/**
 * Ends the wait for the agents' own checks. The server reads each agent when Extensions opens and
 * reports only what it could read, and these pages scan nothing themselves: an agent still silent
 * after the wait is recorded as failed, so its rows say Unavailable instead of Checking….
 */
function useAgentCheckDeadline() {
  const { environmentId, providers } = useExtensionsEnvironment();
  const registry = useContext(RegistryContext);
  const expire = useEffectEvent(() => {
    const checks = failedAgentChecks(environmentId);
    const silent = providers.filter(
      (provider) =>
        provider.enabled &&
        provider.installed &&
        (provider.plugins === undefined || provider.mcpServers === undefined),
    );
    if (silent.length > 0)
      registry.set(
        checks,
        new Set([...registry.get(checks), ...silent.map((provider) => provider.instanceId)]),
      );
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a timer, held while the page is open, that ends the wait for the agents' checks
  useEffect(() => {
    const timer = window.setTimeout(expire, AGENT_CHECK_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, []);
}

function Discover({ kind }: { readonly kind: ExtensionKind | undefined }) {
  const gt = useGT();
  useAgentCheckDeadline();
  useRememberListPage(gt`Discover`);
  const searchTargetId = useSettingsSearchTargetId();
  const [search, setSearch] = useListState("search", "");
  const query = useDebouncedValue(search.trim(), 300);
  if (searchTargetId !== null && INSTALLED_SEARCH_TARGETS[searchTargetId] === true) {
    return <Navigate to="/settings/extensions/installed" hash={searchTargetId} replace />;
  }
  return (
    <>
      <SettingsSearchTarget
        id={"extensions" satisfies SettingsSearchItemId}
        className="outline-none"
      >
        <ExtensionsTopBar tab="discover" kind={kind}>
          <span className="flex w-full items-center gap-2 sm:w-auto">
            <AddYourOwn kind={kind} />
            <SearchField
              label={kind === "skills" ? gt`Search skills` : gt`Search plugins`}
              value={search}
              onChange={setSearch}
            />
          </span>
        </ExtensionsTopBar>
      </SettingsSearchTarget>
      {query ? (
        <>
          {showsKind(kind, "plugins") ? <DiscoverSearchResults key={query} query={query} /> : null}
          {showsKind(kind, "skills") ? <SkillSections query={query} /> : null}
          <AddYourOwn variant="link" kind={kind} />
        </>
      ) : (
        <DiscoverHome kind={kind} />
      )}
    </>
  );
}

/** Settings ▸ Extensions: curated sections, built-ins, and search across everything. */
export function DiscoverPage({ kind }: { readonly kind?: ExtensionKind | undefined }) {
  return (
    <ExtensionsPage>
      <EntrySetupHost>
        <Discover kind={kind} />
      </EntrySetupHost>
    </ExtensionsPage>
  );
}

interface StoreGroup {
  readonly kind: ProviderStoreEntry["kind"];
  readonly title: string;
  readonly providers: ReadonlyArray<ServerProvider>;
}

function storeGroups(
  targets: ReadonlyArray<ServerProvider>,
  resolve: MessageResolver,
): ReadonlyArray<StoreGroup> {
  return (["shared", "codex", "antigravity"] as const).flatMap((kind) => {
    const providers = storeProviders(targets, kind);
    return providers.length ? [{ kind, title: storeTitle(kind, resolve), providers }] : [];
  });
}

interface StorePage {
  readonly provider: ServerProvider;
  readonly cursor: string | undefined;
  readonly result: AsyncResult.AsyncResult<
    {
      readonly nextCursor?: string | null | undefined;
      readonly message?: string | null | undefined;
      readonly sourceFailures?: ReadonlyArray<string> | null | undefined;
    } | null,
    unknown
  >;
}

function StoreSection({
  group,
  ready,
  slow,
  pages,
  rows,
  more,
  onMore,
}: {
  readonly group: StoreGroup;
  readonly ready: boolean;
  /** Loading has taken long enough to say so. */
  readonly slow: boolean;
  readonly pages: ReadonlyArray<StorePage>;
  readonly rows: ReadonlyArray<{
    provider: ServerProvider;
    entry: ProviderStoreEntry;
  }>;
  readonly more: Readonly<Record<string, readonly string[]>>;
  readonly onMore: (cursors: ReadonlyArray<readonly [string, string]>) => void;
}) {
  const gt = useGT();
  // Each store's latest page says whether it has more; one button asks every store in the group.
  const next = group.providers.flatMap((provider): Array<readonly [string, string]> => {
    const latest = pages.filter((page) => page.provider === provider).at(-1);
    const cursor = latest ? Option.getOrNull(AsyncResult.value(latest.result))?.nextCursor : null;
    return cursor && !(more[provider.instanceId] ?? []).includes(cursor)
      ? [[provider.instanceId, cursor]]
      : [];
  });
  const settled = pages.every(({ result }) => !AsyncResult.isInitial(result));
  const messages = [
    ...new Set(
      pages.flatMap(({ provider, result }) => {
        const label = provider.displayName ?? provider.driver;
        if (AsyncResult.isInitial(result))
          return slow ? [gt`Checking ${{ name: label }}’s store…`] : [];
        if (result._tag === "Failure") return [gt`Could not read ${{ name: label }}’s store.`];
        const data = Option.getOrNull(AsyncResult.value(result));
        return [
          ...(data?.message ? [data.message] : []),
          ...(data?.sourceFailures?.length ? [gt`Some plugin stores could not be read.`] : []),
        ];
      }),
    ),
  ];
  return (
    <ExtensionsSection
      title={group.title}
      action={<StoreCompatibility kind={group.kind} sources={group.providers} rows={rows} />}
    >
      {messages.map((message) => (
        <MutedLine key={message}>{message}</MutedLine>
      ))}
      <ExtensionGrid label={group.title}>
        {ready
          ? rows.map(({ provider, entry }) => (
              <StoreEntryRow
                key={`${entry.kind}:${entry.id}`}
                provider={provider}
                entry={entry}
                showPublisher
              />
            ))
          : null}
      </ExtensionGrid>
      {ready && settled && rows.length === 0 && messages.length === 0 ? (
        <MutedLine>
          <T>No matching plugins.</T>
        </MutedLine>
      ) : null}
      {next.length > 0 ? (
        <div>
          <Button size="xs" variant="ghost-muted" onClick={() => onMore(next)}>
            <T>Show more plugins</T>
          </Button>
        </div>
      ) : null}
    </ExtensionsSection>
  );
}

/** The agents whose own stores a category page lists. Most used lists only Scient's picks. */
function categoryStoreTargets(
  providers: ReadonlyArray<ServerProvider>,
  category: ExtensionCategory,
): ReadonlyArray<ServerProvider> {
  return providers.filter(
    (provider) =>
      category !== "most-used" &&
      (provider.driver === "codex" ? codexStoreReady(provider) : providerAvailable(provider)) &&
      ["codex", "claudeAgent", "scient", "antigravity"].includes(provider.driver),
  );
}

function categoryStoreInput(
  provider: ServerProvider,
  category: ExtensionCategory,
  query: string,
  cursor: string | undefined,
) {
  return {
    instanceId: provider.instanceId,
    category,
    ...(query ? { query } : {}),
    limit: 50,
    ...(cursor ? { cursor } : {}),
  };
}

/** How long a prefetched category stays held before its normal idle time applies. */
const CATEGORY_PREFETCH_HOLD_MS = 30_000;

/**
 * Starts loading a category's picks and first store pages when its link is
 * pointed at or focused, so the page opens already filled.
 */
function usePrefetchCategory(): (category: ExtensionCategory) => void {
  const { environmentId, providers } = useExtensionsEnvironment();
  const registry = useContext(RegistryContext);
  return (category) => {
    const atoms = [
      extensionsDiscoverPage({ environmentId, input: { scope: "curated", category } }),
      ...categoryStoreTargets(providers, category).map((provider) =>
        extensionsProviderStorePage({
          environmentId,
          input: categoryStoreInput(provider, category, "", undefined),
        }),
      ),
    ];
    for (const atom of atoms) {
      const release = registry.mount(atom as Atom.Atom<unknown>);
      setTimeout(release, CATEGORY_PREFETCH_HOLD_MS);
    }
  };
}

/** True once `ms` have passed since mount: loading notes wait, so a quick load shows none. */
function useAfterDelay(ms: number): boolean {
  const [passed, setPassed] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a timer: loading notes appear only after a delay
  useEffect(() => {
    const timer = setTimeout(() => setPassed(true), ms);
    return () => clearTimeout(timer);
  }, [ms]);
  return passed;
}

/** A note about loading appears only when loading takes longer than this. */
const LOADING_NOTE_DELAY_MS = 700;

function CategoryContents({
  category,
  query,
}: {
  readonly category: ExtensionCategory;
  readonly query: string;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { environmentId, providers, catalog } = useExtensionsEnvironment();
  const slow = useAfterDelay(LOADING_NOTE_DELAY_MS);
  const picks = useEnvironmentQuery(
    extensionsDiscoverPage({ environmentId, input: { scope: "curated", category } }),
  );
  const targets = categoryStoreTargets(providers, category);
  const [more, setMore] = useListState<Readonly<Record<string, readonly string[]>>>(
    "category",
    {},
    query,
  );
  const storeAtom = Atom.make((get) =>
    targets.flatMap((provider) =>
      [undefined, ...(more[provider.instanceId] ?? [])].map((cursor) => {
        const atom = extensionsProviderStorePage({
          environmentId,
          input: categoryStoreInput(provider, category, query, cursor),
        });
        return { provider, atom, cursor, result: get(atom) };
      }),
    ),
  );
  const pages = useAtomValue(storeAtom);
  const stores: Array<{
    provider: ServerProvider;
    entry: ProviderStoreEntry;
  }> = [];
  const seen = new Set<string>();
  for (const { provider, result } of pages) {
    const data = Option.getOrNull(AsyncResult.value(result));
    for (const entry of data?.entries ?? []) {
      const key = `${entry.kind}:${entry.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      stores.push({ provider, entry });
    }
  }
  // Until the full list arrives, the picks the Discover page already showed stand in for it.
  const curated =
    picks.data?.entries ??
    catalog?.sections.find((section) => section.category === category)?.entries ??
    [];
  const services = accountServicesFor(category, query, messages);
  const visiblePicks = rankExtensions(curated, extensionSearchTerms(query), pickSearchText).filter(
    (entry) => !linkedPick(services, entry),
  );
  const ready = picks.data !== null || picks.error !== null;
  // A service several stores list shows once, in the first store's section; its page then lists
  // every agent's copy.
  const listed: Array<ProviderStoreEntry> = [];
  const groupRows = (group: StoreGroup) =>
    stores.filter(({ provider, entry }) => {
      if (
        !group.providers.includes(provider) ||
        curated.some((pick) => storeMatches(entry, pick)) ||
        isAccountServiceStoreEntry(entry) ||
        listed.some((kept) => areStoreTwins(kept, entry))
      )
        return false;
      listed.push(entry);
      return true;
    });
  return (
    <>
      <ExtensionsSection title={gt`Scient’s picks`}>
        {picks.error ? (
          <MutedLine>{picks.error}</MutedLine>
        ) : !ready && slow && curated.length === 0 ? (
          <MutedLine>
            <T>Loading picks…</T>
          </MutedLine>
        ) : null}
        <ExtensionGrid label={gt`Scient’s picks`}>
          {services.map((service) => (
            <AccountServiceItem key={`account:${service.id}`} service={service} />
          ))}
          {visiblePicks.map((entry) => (
            <EntryItem key={entry.name} entry={entry} />
          ))}
        </ExtensionGrid>
        {ready && services.length === 0 && visiblePicks.length === 0 ? (
          <MutedLine>
            <T>No picks match this search.</T>
          </MutedLine>
        ) : null}
      </ExtensionsSection>
      {category !== "most-used" ? (
        <>
          {storeGroups(targets, messages).map((group) => (
            <StoreSection
              key={group.kind}
              group={group}
              ready={ready}
              slow={slow}
              pages={pages.filter(({ provider }) => group.providers.includes(provider))}
              rows={groupRows(group)}
              more={more}
              onMore={(cursors) =>
                setMore((current) => {
                  const next = { ...current };
                  for (const [instanceId, cursor] of cursors)
                    next[instanceId] = [...(next[instanceId] ?? []), cursor];
                  return next;
                })
              }
            />
          ))}
          {!targets.length ? (
            <ExtensionsSection title={gt`From your agents’ stores`}>
              <MutedLine>
                <T>No agent stores are available.</T>
              </MutedLine>
            </ExtensionsSection>
          ) : null}
        </>
      ) : null}
    </>
  );
}

function Category({ category }: { readonly category: string }) {
  const gt = useGT();
  const messages = useMessages();
  useAgentCheckDeadline();
  const { catalog, catalogError } = useExtensionsEnvironment();
  const [search, setSearch] = useListState("search", "");
  const query = useDebouncedValue(search.trim(), 300);
  const section = catalog?.sections.find((candidate) => candidate.category === category);
  const title = section
    ? extensionCategoryTitle(section, messages)
    : category.charAt(0).toUpperCase() + category.slice(1);
  const description = section ? extensionCategoryDescription(section, messages) : undefined;
  useRememberListPage(title);
  if (!isExtensionCategory(category))
    return (
      <>
        <BackLink to="/settings/extensions">{gt`Discover`}</BackLink>
        <MutedLine>
          <T>This category does not exist.</T>
        </MutedLine>
      </>
    );
  // A category added after `knownCategories` exists only on servers that list it: an older one
  // would reject it, so its page loads only once a catalog lists it.
  const unlisted =
    !EXTENSION_CATEGORIES_BEFORE_KNOWN_CATEGORIES.includes(category) && section === undefined;
  const missing = unlisted && catalog !== null;
  return (
    <>
      <BackLink to="/settings/extensions">{gt`Discover`}</BackLink>
      <ExtensionsSection
        title={title}
        action={
          unlisted ? undefined : (
            <SearchField label={gt`Search this category`} value={search} onChange={setSearch} />
          )
        }
      >
        {description ? <MutedLine>{description}</MutedLine> : null}
        {missing ? (
          <MutedLine>
            <T>Scient on this machine doesn’t have this category yet. Update it to browse here.</T>
          </MutedLine>
        ) : unlisted && catalogError !== null ? (
          <MutedLine>{catalogError}</MutedLine>
        ) : null}
      </ExtensionsSection>
      {unlisted ? null : (
        <CategoryContents key={`${category}:${query}`} category={category} query={query} />
      )}
    </>
  );
}

export function CategoryPage({ category }: { readonly category: string }) {
  return (
    <ExtensionsPage>
      <EntrySetupHost>
        <Category category={category} />
      </EntrySetupHost>
    </ExtensionsPage>
  );
}

function AllServers({ initialQuery }: { readonly initialQuery: string }) {
  const gt = useGT();
  useRememberListPage(gt`All MCP servers`);
  const [search, setSearch] = useListState("search", initialQuery);
  const query = useDebouncedValue(search.trim(), 300);
  return (
    <>
      <BackLink to="/settings/extensions">{gt`Discover`}</BackLink>
      <ExtensionsSection
        title={gt`All MCP servers`}
        action={<SearchField label={gt`Search MCP servers`} value={search} onChange={setSearch} />}
      >
        <MutedLine>
          <T>
            Servers from the public MCP Registry, where anyone can publish. Scient hasn’t checked
            them.
          </T>
        </MutedLine>
        <ExtensionGrid label={gt`All MCP servers`}>
          <DiscoverPager input={query ? { scope: "registry", query } : { scope: "registry" }} />
        </ExtensionGrid>
      </ExtensionsSection>
    </>
  );
}

export function AllServersPage({ query = "" }: { readonly query?: string | undefined }) {
  return (
    <ExtensionsPage>
      <EntrySetupHost>
        <AllServers initialQuery={query} />
      </EntrySetupHost>
    </ExtensionsPage>
  );
}
