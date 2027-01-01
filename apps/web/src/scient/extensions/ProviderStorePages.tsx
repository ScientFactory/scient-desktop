import { useSearchAction } from "../analytics/useSearchAction";
import { useListState, useRememberListPage } from "./extensionHistory";
import { PluginContents } from "./PluginContents";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { DiscoverEntry, ProviderStoreEntry } from "@t3tools/contracts/scient/extensions";
import type { ServerProvider } from "@t3tools/contracts/server";
import { Link } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { type Ref, useContext, useImperativeHandle, useRef } from "react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as Option from "effect/Option";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { useDebouncedValue } from "../../state/queries";
import { useActionLock } from "./extensionActions";
import { ActionFeedback } from "./ExtensionItems";
import { AboutCard, DetailHeader, DetailLayout } from "./ExtensionDetailPages";
import {
  BackLink,
  ExtensionsPage,
  ExtensionsSection,
  MutedLine,
  SECTION_TITLE_LINK_CLASS,
  SectionTitleChevron,
  useExtensionsEnvironment,
} from "./ExtensionsPage";
import { ExtensionGrid, ExtensionRow } from "./ExtensionRow";
import {
  actOnProviderPlugin,
  extensionsProviderStoreEntry,
  extensionsProviderStorePage,
} from "./extensionsState";
import { ConnectStoreEntry } from "./ConnectService";
import { StoreCompatibility, storeTitle } from "./StoreHeading";
import { PluginSetup } from "./PluginSetup";
import {
  codexStoreReady,
  codexPluginCompatibility,
  installedStorePlugin,
  providerAvailable,
  listLabels,
  storeMatches,
} from "./extensionsView";
import {
  type AccountService,
  TELEGRAM_CLAUDE_PLUGIN,
  telegramClaudeDescription,
  isAccountServiceStoreEntry,
  storeEntryAudience,
} from "./accountServices";
import { StoreEntryAgents } from "./ServiceAgents";
import { WorksWithValue } from "./WorksWith";
import { useWindowFocusRefresh } from "./useWindowFocusRefresh";
import {
  AntigravityConnectionSignIn,
  isThirdPartyPlugin,
  needsAntigravityConnectionSignIn,
  StoreInstall,
  storeProviders,
  ThirdPartyNotice,
} from "./StoreInstall";

/** One page of one agent's store. */
const storePageInput = (
  instanceId: ProviderInstanceId,
  query: string,
  preview: boolean,
  cursor?: string,
) => ({
  instanceId,
  query,
  preview,
  // A preview shelf shows six; spares replace entries Discover already lists above.
  limit: preview ? 24 : 30,
  ...(cursor ? { cursor } : {}),
});

/** A plugin in an agent's store, on a shelf, in the full store or on a category page. */
export function StoreEntryRow({
  provider,
  entry,
  showPublisher,
}: {
  readonly showPublisher?: boolean;
  readonly provider: ServerProvider;
  readonly entry: ProviderStoreEntry;
}) {
  const gt = useGT();
  const { providers } = useExtensionsEnvironment();
  const telegram = entry.kind === "shared" && entry.id === TELEGRAM_CLAUDE_PLUGIN;
  const tagline = telegram
    ? gt`Anthropic · Text Claude Code in a terminal with --channels`
    : showPublisher && (entry.publisher || entry.marketplace)
      ? [entry.publisher || entry.marketplace, entry.description].filter(Boolean).join(" · ")
      : entry.description;
  // The agent's own list knows of a plugin just connected before the store is read again.
  const installed = entry.installed || installedStorePlugin(provider, entry.id) !== undefined;
  return (
    <ExtensionRow
      target={{ kind: "provider-store", instanceId: provider.instanceId, entryId: entry.id }}
      audience={telegram ? null : storeEntryAudience(provider, entry, providers)}
      name={entry.displayName}
      iconUrl={entry.iconUrl}
      tagline={tagline}
      status={installed ? gt`Added` : null}
      trailing={<ConnectStoreEntry provider={provider} entry={entry} installed={installed} />}
    />
  );
}

interface HomeRows {
  readonly services: readonly AccountService[];
  readonly entries: readonly DiscoverEntry[];
}

/** Keep the store link on Discover even if all its suggestions are already shown above. */
function StoreList({
  ref,
  providers,
  query,
  preview,
  kind,
  shown,
}: {
  readonly ref?: Ref<() => void>;
  readonly shown?: HomeRows | undefined;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly query: string;
  readonly preview: boolean;
  readonly kind: ProviderStoreEntry["kind"];
}) {
  const gt = useGT();
  const title = storeTitle(kind, useMessages());
  const { environmentId, catalog, catalogError } = useExtensionsEnvironment();
  const connectors =
    shown?.entries ?? catalog?.sections.flatMap((section) => section.entries) ?? [];
  const registry = useContext(RegistryContext);
  const act = useAtomCommand(actOnProviderPlugin);
  const allowed = useAtomValue(actOnProviderPlugin.permissionAtom(environmentId));
  const lock = useActionLock(
    JSON.stringify(["store-source", ...providers.map((provider) => provider.instanceId)]),
  );
  // Remember how far the user expanded each directory. A refreshed first
  // page can have a new ranking, so follow its cursors instead of replaying old ones.
  const [more, setMore] = useListState<Readonly<Record<string, number>>>(
    preview ? "shelf-" + providers[0]?.instanceId : "store",
    {},
    query,
  );
  // A compact search shelf still needs the installed matches that Codex
  // excludes from its preview response.
  const searching = query.trim() !== "";
  const pages = useAtomValue(
    Atom.make((get) =>
      providers.flatMap((provider) => {
        const chain = [];
        const visited = new Set<string>();
        let cursor: string | undefined;
        const depth = more[provider.instanceId] ?? 0;
        for (let index = 0; index <= depth; index++) {
          const atom = extensionsProviderStorePage({
            environmentId,
            input: storePageInput(
              provider.instanceId,
              query,
              preview && !(searching && provider.driver === "codex"),
              cursor,
            ),
          });
          const result = get(atom);
          cursor = Option.getOrNull(AsyncResult.value(result))?.nextCursor;
          const hasNext = !!cursor && !visited.has(cursor);
          chain.push({ provider, atom, result, moreAvailable: hasNext && index === depth });
          if (!cursor || !hasNext) break;
          visited.add(cursor);
        }
        return chain;
      }),
    ),
  );
  // Refresh all expanded pages, including failed continuations whose cursor
  // may stay the same after a successful first-page refresh.
  const refreshPages = () => pages.forEach(({ atom }) => registry.refresh(atom));
  useWindowFocusRefresh(refreshPages);
  useImperativeHandle(ref, () => refreshPages, [refreshPages]);
  const seen = new Set<string>();
  const rows: Array<{ provider: ServerProvider; entry: ProviderStoreEntry }> = [];
  for (const { provider, result } of pages) {
    for (const entry of Option.getOrNull(AsyncResult.value(result))?.entries ?? []) {
      const key = `${entry.kind}:${entry.id}`;
      // A shelf leaves out what Discover lists as a service or a Scient connector of its own.
      if (
        seen.has(key) ||
        (preview &&
          ((!searching && entry.kind === "codex" && entry.installed) ||
            isAccountServiceStoreEntry(entry, shown?.services) ||
            connectors.some((connector) => storeMatches(entry, connector))))
      )
        continue;
      seen.add(key);
      rows.push({ provider, entry });
    }
  }
  const messages = [
    ...new Set(
      pages.flatMap(({ provider, result }) => {
        if (AsyncResult.isInitial(result)) return [];
        const name = provider.displayName ?? provider.driver;
        if (result._tag === "Failure") return [gt`Could not read ${{ name }}’s store.`];
        const data = Option.getOrNull(AsyncResult.value(result));
        return [
          ...(data?.message ? [data.message] : []),
          ...(data?.sourceFailures?.length ? [gt`Some plugin stores could not be read.`] : []),
        ];
      }),
    ),
  ];
  // Scient Agent without Claude reads Claude Code's store only once it is added.
  const addStoreTo = providers.some((provider) => provider.driver === "claudeAgent")
    ? undefined
    : pages.find(
        ({ result }) => Option.getOrNull(AsyncResult.value(result))?.canAddOfficialStore === true,
      );
  const next = preview ? [] : pages.filter((page) => page.moreAvailable);
  // Fetch the shelves in parallel, but wait for the home grid to decide which
  // listings duplicate services above. A catalog failure still leaves the stores usable.
  const waitingForHome = !!shown && catalog === null && !catalogError;
  const loading = waitingForHome || pages.some(({ result }) => AsyncResult.isInitial(result));
  const empty = !loading && rows.length === 0 && messages.length === 0;
  if (preview && empty && addStoreTo === undefined && !shown) return null;
  const visible = waitingForHome ? [] : preview ? rows.slice(0, 6) : rows;
  // The page the first plugin came from says how it was chosen; another agent's may differ.
  const order = Option.getOrNull(
    AsyncResult.value(
      pages.find(({ provider }) => provider === visible[0]?.provider)?.result ??
        AsyncResult.initial(),
    ),
  )?.order;
  const counts = new Map<string, number>();
  for (const { entry } of visible) {
    const name = entry.displayName.toLowerCase();
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const contents = (
    <>
      {loading && visible.length === 0 ? (
        <MutedLine>
          <T>Loading plugins…</T>
        </MutedLine>
      ) : null}
      {messages.map((message) => (
        <MutedLine key={message}>{message}</MutedLine>
      ))}
      {addStoreTo ? (
        <Button
          size="sm"
          variant="ghost-primary"
          disabled={!allowed || lock.locked}
          onClick={() =>
            void lock.run("add-store", async () => {
              const result = await act({
                environmentId,
                input: {
                  instanceId: addStoreTo.provider.instanceId,
                  action: { type: "add-official-store" },
                },
              });
              registry.refresh(addStoreTo.atom);
              return result;
            })
          }
        >
          {lock.busy ? gt`Adding store…` : gt`Add Claude Code's store`}
        </Button>
      ) : null}
      <ActionFeedback feedback={lock.feedback} />
      <ExtensionGrid label={title}>
        {visible.map(({ provider, entry }) => (
          <StoreEntryRow
            key={`${entry.kind}:${entry.id}`}
            provider={provider}
            entry={entry}
            showPublisher={searching || (counts.get(entry.displayName.toLowerCase()) ?? 0) > 1}
          />
        ))}
      </ExtensionGrid>
      {empty && !shown ? (
        <MutedLine>
          <T>No plugins found.</T>
        </MutedLine>
      ) : null}
      {next.length > 0 ? (
        <Button
          size="sm"
          variant="ghost-muted"
          onClick={() =>
            setMore((current) => {
              const updated = { ...current };
              for (const { provider } of next) {
                const id = provider.instanceId;
                updated[id] = (updated[id] ?? 0) + 1;
              }
              return updated;
            })
          }
        >
          <T>Load more</T>
        </Button>
      ) : null}
    </>
  );
  if (!preview) return contents;
  return (
    <ExtensionsSection
      note={
        searching || order === undefined || !visible.length
          ? undefined
          : order === "installs"
            ? gt`Most installed`
            : order === "featured"
              ? gt`Featured by OpenAI`
              : gt`Suggested by Scient`
      }
      action={
        <StoreCompatibility
          kind={kind}
          sources={providers}
          {...(visible.length ? { rows: visible } : {})}
        />
      }
      title={
        <Link
          to="/settings/extensions/store/$instanceId"
          params={{ instanceId: providers[0]!.instanceId }}
          search={query ? { q: query } : {}}
          className={SECTION_TITLE_LINK_CLASS}
        >
          {title}
          <SectionTitleChevron />
        </Link>
      }
    >
      {contents}
    </ExtensionsSection>
  );
}

export function ProviderStoreShelves({
  query = "",
  shown,
}: {
  readonly query?: string;
  readonly shown?: HomeRows;
}) {
  const { providers } = useExtensionsEnvironment();
  return (["shared", "codex", "antigravity"] as const).map((kind) => {
    const targets = storeProviders(providers, kind);
    return targets.length ? (
      <StoreList
        key={kind + ":" + query}
        kind={kind}
        providers={targets}
        query={query}
        preview
        shown={shown}
      />
    ) : null;
  });
}

function storeKind(provider: ServerProvider | undefined): ProviderStoreEntry["kind"] {
  if (provider?.driver === "codex") return "codex";
  return provider?.driver === "antigravity" ? "antigravity" : "shared";
}

function canReadStore(provider: ServerProvider) {
  return provider.driver === "codex" ? codexStoreReady(provider) : providerAvailable(provider);
}

function Store({
  instanceId,
  initialQuery,
}: {
  readonly instanceId: string;
  readonly initialQuery: string;
}) {
  const gt = useGT();
  const { environmentId, providers } = useExtensionsEnvironment();
  const provider = providers.find((item) => item.instanceId === instanceId);
  const [search, setSearch] = useListState("search", initialQuery);
  const searchAction = useSearchAction("providers.search.edited");
  const query = useDebouncedValue(search.trim(), 300);
  const refreshPages = useRef<() => void>(null);
  const act = useAtomCommand(actOnProviderPlugin);
  const allowed = useAtomValue(actOnProviderPlugin.permissionAtom(environmentId));
  const lock = useActionLock(JSON.stringify(["refresh-store", instanceId]));
  const kind = storeKind(provider);
  const targets =
    kind === "shared"
      ? storeProviders(providers, kind)
      : provider && canReadStore(provider)
        ? [provider]
        : [];
  const title = storeTitle(kind, useMessages());
  useRememberListPage(title);
  if (provider && !targets.length)
    return (
      <>
        <BackLink to="/settings/extensions">{gt`Discover`}</BackLink>
        <ExtensionsSection title={title}>
          <PluginSetup candidates={[provider]} />
        </ExtensionsSection>
      </>
    );
  return (
    <>
      <BackLink to="/settings/extensions">{gt`Discover`}</BackLink>
      <ExtensionsSection
        title={title}
        action={<StoreCompatibility kind={kind} sources={targets} />}
      >
        <Input
          aria-label={gt`Search plugins`}
          placeholder={gt`Search plugins`}
          value={search}
          onBlur={searchAction.blurred}
          onChange={(event) => {
            searchAction.changed(event.currentTarget.value);
            setSearch(event.currentTarget.value);
          }}
        />
        {provider ? (
          <Button
            size="sm"
            variant="ghost-muted"
            disabled={!allowed || lock.locked}
            onClick={() =>
              void lock.run("refresh", async () => {
                const result = await act({
                  environmentId,
                  input: { instanceId: provider.instanceId, action: { type: "refresh-inventory" } },
                });
                refreshPages.current?.();
                return result;
              })
            }
          >
            {lock.busy ? gt`Refreshing…` : gt`Refresh`}
          </Button>
        ) : null}
        <ActionFeedback feedback={lock.feedback} />
        {provider ? (
          <StoreList
            ref={refreshPages}
            key={query}
            kind={kind}
            providers={targets}
            query={query}
            preview={false}
          />
        ) : (
          <MutedLine>
            <T>This agent is no longer available.</T>
          </MutedLine>
        )}
      </ExtensionsSection>
    </>
  );
}
export function ProviderStorePage({
  instanceId,
  query = "",
}: {
  readonly instanceId: string;
  readonly query?: string | undefined;
}) {
  return (
    <ExtensionsPage>
      <Store instanceId={instanceId} initialQuery={query} />
    </ExtensionsPage>
  );
}
function StoreDetail(props: { readonly instanceId: string; readonly entryId: string }) {
  const gt = useGT();
  const messages = useMessages();
  const { providers, providerInventory } = useExtensionsEnvironment();
  const provider = providers.find((item) => item.instanceId === props.instanceId);
  if (!provider)
    return (
      <MutedLine>
        {providerInventory.phase === "ready" ? (
          <T>This agent is no longer available.</T>
        ) : (
          gt`Loading plugin…`
        )}
      </MutedLine>
    );
  // A saved store link can outlive the sign-in needed to read its listing.
  if (!canReadStore(provider)) {
    const plugin = installedStorePlugin(provider, props.entryId);
    return (
      <DetailLayout
        back="discover"
        header={
          <DetailHeader
            name={
              plugin?.displayName ?? plugin?.name ?? props.entryId.split("@")[0] ?? props.entryId
            }
            actions={
              plugin ? (
                <MutedLine>{plugin.enabled === false ? gt`Turned off` : gt`Added`}</MutedLine>
              ) : null
            }
          />
        }
      >
        {plugin ? (
          <Link
            className="text-sm text-primary hover:underline"
            to="/settings/extensions/item/provider/$instanceId/plugin/$pluginId"
            params={{ instanceId: provider.instanceId, pluginId: plugin.id }}
          >
            <T>Manage plugin</T>
          </Link>
        ) : (
          <PluginSetup candidates={[provider]} />
        )}
        <AboutCard
          rows={[
            [gt`Works with`, storeCompatibility(storeKind(provider), props.entryId, messages)],
          ]}
        />
      </DetailLayout>
    );
  }
  return <ConnectedStoreDetail provider={provider} entryId={props.entryId} />;
}

function storeCompatibility(
  kind: ProviderStoreEntry["kind"],
  id: string,
  messages: ReturnType<typeof useMessages>,
) {
  switch (kind) {
    case "codex":
      return codexPluginCompatibility(id, messages);
    case "shared":
      return listLabels(["Claude Code", "Scient Agent"], messages);
    case "antigravity":
      return "Antigravity";
  }
}

function ConnectedStoreDetail({
  provider,
  entryId,
}: {
  readonly provider: ServerProvider;
  readonly entryId: string;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { environmentId, providers, catalog } = useExtensionsEnvironment();
  const registry = useContext(RegistryContext);
  const atom = extensionsProviderStoreEntry({
    environmentId,
    input: { instanceId: provider.instanceId, entryId },
  });
  const result = useEnvironmentQuery(atom);
  useWindowFocusRefresh(() => registry.refresh(atom));
  if (!result.data) return <MutedLine>{result.error ?? gt`Loading plugin…`}</MutedLine>;
  const entry = result.data;
  const telegram = entry.kind === "shared" && entry.id === TELEGRAM_CLAUDE_PLUGIN;
  // The Scient connector for the same service, which every agent gets from one Add.
  const connector = catalog?.sections
    .flatMap((section) => section.entries)
    .find((item) => storeMatches(entry, item));
  return (
    <DetailLayout
      back="discover"
      header={
        <DetailHeader
          name={entry.displayName}
          iconUrl={entry.iconUrl}
          developer={entry.publisher}
          tagline={telegram ? undefined : entry.tagline}
          actions={
            <StoreInstall
              provider={provider}
              entry={entry}
              refresh={() => registry.refresh(atom)}
            />
          }
        />
      }
      description={telegram ? messages(telegramClaudeDescription) : entry.description}
    >
      {entry.disabledReason ? <MutedLine>{entry.disabledReason}</MutedLine> : null}
      {isThirdPartyPlugin(entry) && !entry.installed ? <ThirdPartyNotice entry={entry} /> : null}
      {needsAntigravityConnectionSignIn(entry) ? (
        <AntigravityConnectionSignIn entry={entry} />
      ) : null}
      <StoreEntryAgents entry={entry} provider={provider} />
      <PluginContents
        key={JSON.stringify([provider.instanceId, entry.id])}
        provider={provider}
        pluginName={entry.displayName}
        canConnectApps={entry.installed}
        iconUrl={entry.iconUrl}
        input={{ instanceId: provider.instanceId, entryId: entry.id }}
      />
      <AboutCard
        rows={[
          telegram
            ? [gt`Works with`, "Claude Code"]
            : entry.kind === "codex" && !entry.apps.length
              ? [gt`Works with`, codexPluginCompatibility(entry.id, messages)]
              : [
                  // Who this listing's copy reaches; other agents' copies are under Your agents.
                  gt`This version`,
                  <WorksWithValue
                    key="works-with"
                    audience={storeEntryAudience(provider, entry, providers)}
                  />,
                ],
          connector
            ? [
                gt`Also available`,
                <Link
                  key="connector"
                  to="/settings/extensions/item/server/$"
                  params={{ _splat: connector.name }}
                >
                  <T>Connect with Scient for all your agents</T>
                </Link>,
              ]
            : null,
          [gt`Marketplace`, entry.marketplace],
          entry.version ? [gt`Version`, entry.version] : null,
          entry.publisher ? [gt`Publisher`, entry.publisher] : null,
          entry.publisherType
            ? [
                gt({ context: "which list of plugins this one comes from" })`Catalog`,
                entry.publisherType === "google"
                  ? gt`Google’s own plugins`
                  : gt`Partner plugins from other developers`,
              ]
            : null,
          entry.review
            ? [
                gt({ context: "noun, who reviewed a plugin" })`Review`,
                entry.review === "anthropic"
                  ? gt`Reviewed by Anthropic`
                  : gt`Reviewed by a partner`,
              ]
            : null,
        ]}
      />
    </DetailLayout>
  );
}
export function ProviderStoreDetailPage(props: {
  readonly instanceId: string;
  readonly entryId: string;
}) {
  return (
    <ExtensionsPage loadProviderInventory>
      <StoreDetail key={JSON.stringify(props)} {...props} />
    </ExtensionsPage>
  );
}
