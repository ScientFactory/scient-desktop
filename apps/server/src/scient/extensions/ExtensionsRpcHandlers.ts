/**
 * Mutations belong to each extensions owner; re-read the inventory projection after dispatch rather
 * than predicting its resulting state.
 */
import {
  ExtensionsError,
  type ConnectorAgents,
  type ExtensionsChangedEvent,
  type PluginKeyTarget,
  type ExtensionsInventory,
} from "@t3tools/contracts/scient/extensions";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProviders } from "@t3tools/contracts/server";
import { WS_METHODS, WsExtensionsRpcGroup } from "@t3tools/contracts/rpc";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import type * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import {
  ProviderInstanceRegistry,
  type ProviderInstanceRegistryShape,
} from "../../provider/ProviderInstanceRegistry.ts";
import { ProviderRegistry, type ProviderRegistryShape } from "../../provider/ProviderRegistry.ts";
import type { ProviderPluginActions } from "../../provider/ScientProviderInstanceSeams.ts";
import type { ScientRpcObservers } from "../ScientRpcObservers.ts";
import { resolveBrandIcon } from "./BrandIcons.ts";
import { AccountsService } from "../accounts/AccountsService.ts";
import { PluginKeyBindings, pluginKeyAccountsEligibilityKey } from "./PluginKeyBindings.ts";
import { readPluginKeyTransport } from "./PluginKeyStartup.ts";
import { makePluginContents } from "./PluginContents.ts";
import { connectorProviderSupport } from "./ConnectorProviderSupport.ts";
import { forClientCategories, requestKnownCategories } from "./discover/clientCategories.ts";
import {
  ConnectorRuntime,
  type ConnectorRuntimeShape,
  ExtensionDeliveryReceipts,
  type ExtensionDeliveryReceiptsShape,
  type ExtensionsDiscoverShape,
  type ProviderPluginManagementShape,
  ScientPluginRegistry,
  type ScientPluginRegistryShape,
} from "./ExtensionsServices.ts";
import type { ServerSettingsService } from "../../serverSettings.ts";
import { moveSettingsServer } from "./SettingsServerMove.ts";

/**
 * Use one revision across extension owners and compatibility-changing provider updates.
 * Health/status refreshes alone must not invalidate the inventory. `providerStoreRevision`
 * advances only for the changes provider stores and native inventory can show.
 */
export interface ExtensionsChangeFeedShape {
  readonly notifyProviderStores: Effect.Effect<void>;
  readonly current: Effect.Effect<number>;
  readonly changes: Stream.Stream<ExtensionsChangedEvent>;
}

export class ExtensionsChangeFeed extends Context.Service<
  ExtensionsChangeFeed,
  ExtensionsChangeFeedShape
>()("t3/scient/extensions/ExtensionsRpcHandlers/ExtensionsChangeFeed") {}

/** Provider capabilities and native inventory; health and discovery timestamps stay out. */
const providerSupportKey = (providers: ServerProviders): string =>
  JSON.stringify({
    support: connectorProviderSupport(providers),
    native: providers
      .map((provider) => ({
        instanceId: provider.instanceId,
        plugins: provider.plugins?.toSorted((left, right) => left.id.localeCompare(right.id)),
        mcpServers: provider.mcpServers?.toSorted((left, right) =>
          left.name.localeCompare(right.name),
        ),
        workspaces: provider.workspaceSnapshots
          ?.map((snapshot) => ({
            cwd: snapshot.cwd,
            plugins: snapshot.plugins?.toSorted((left, right) => left.id.localeCompare(right.id)),
          }))
          .toSorted((left, right) => left.cwd.localeCompare(right.cwd)),
      }))
      .toSorted((left, right) => left.instanceId.localeCompare(right.instanceId)),
  });

/**
 * One element per provider snapshot whose connector support or native inventory differs from
 * the one before it (starting from `initial`).
 */
export const providerSupportChanges = (
  initial: ServerProviders,
  snapshots: Stream.Stream<ServerProviders>,
): Stream.Stream<string> =>
  Stream.concat(Stream.succeed(initial), snapshots).pipe(
    Stream.map(providerSupportKey),
    Stream.changes,
    Stream.drop(1),
  );

export const changeFeedLayer = Layer.effect(
  ExtensionsChangeFeed,
  Effect.gen(function* () {
    const keyBindings = yield* Effect.serviceOption(PluginKeyBindings);
    const accounts = yield* Effect.serviceOption(AccountsService);
    const connectors = yield* ConnectorRuntime;
    const plugins = yield* ScientPluginRegistry;
    const receipts = yield* ExtensionDeliveryReceipts;
    const providers = yield* ProviderRegistry;
    const instances = yield* ProviderInstanceRegistry;
    const revision = yield* Ref.make({ revision: 0, providerStoreRevision: 0 });
    const events = yield* PubSub.unbounded<ExtensionsChangedEvent>();
    const supportChanges = providerSupportChanges(
      yield* providers.getProviders,
      providers.streamChanges,
    );
    const notify = (providerStores: boolean) =>
      Ref.updateAndGet(revision, (current) => ({
        revision: current.revision + 1,
        providerStoreRevision: current.providerStoreRevision + (providerStores ? 1 : 0),
      })).pipe(
        Effect.flatMap((next) => PubSub.publish(events, next)),
        Effect.asVoid,
      );
    yield* Stream.mergeAll(
      [
        Stream.as(connectors.changes, false),
        Stream.as(plugins.changes, false),
        ...(Option.isSome(keyBindings) ? [Stream.as(keyBindings.value.changes, false)] : []),
        ...(Option.isSome(accounts)
          ? [
              accounts.value.changes.pipe(
                Stream.map(pluginKeyAccountsEligibilityKey),
                Stream.changes,
                Stream.as(false),
              ),
            ]
          : []),
        Stream.as(receipts.changes, false),
        Stream.as(supportChanges, true),
        // A replaced instance can answer differently (a new runtime, a changed path) while its
        // snapshot reads the same.
        Stream.as(instances.streamChanges, true),
      ],
      { concurrency: "unbounded" },
    ).pipe(Stream.runForEach(notify), Effect.forkScoped);
    return ExtensionsChangeFeed.of({
      notifyProviderStores: notify(true),
      current: Ref.get(revision).pipe(Effect.map((current) => current.revision)),
      changes: Stream.fromPubSub(events),
    });
  }),
);

export const validateConnectorAgents = Effect.fn("ExtensionsRpc.validateConnectorAgents")(
  function* <A extends { readonly agents?: ConnectorAgents | null | undefined }>(
    input: A,
    providers: Effect.Effect<ServerProviders>,
  ) {
    if (input.agents == null) return input;
    const configured = new Set((yield* providers).map((provider) => provider.instanceId));
    const agents = [...new Set(input.agents)].filter((id: ProviderInstanceId) =>
      configured.has(id),
    );
    if (input.agents.length > 0 && agents.length === 0)
      return yield* new ExtensionsError({
        reason: "invalid-input",
        message: "None of the chosen agents is configured. Choose an available agent.",
      });
    return { ...input, agents };
  },
);

/** A generation's inventory read this recently is not read again when Extensions reopens. */
const INVENTORY_READ_FRESH_MS = 60_000;

/**
 * Per generation: when its last read by a subscription succeeded, and whether one is running.
 * Weak, so a retired generation is released; process-wide, so concurrent clients share reads.
 */
const inventoryReads = new WeakMap<
  ProviderPluginActions,
  { readonly readAt: number | undefined; readonly reading: boolean }
>();

/**
 * Announces each provider store's own changes for as long as the caller's scope is open, following
 * every instance replacement to its new store. Opening it reads each generation's inventory unless
 * a read is running or succeeded within INVENTORY_READ_FRESH_MS, so changes made outside Scient
 * (which announce nothing) show on a later visit without every visit re-reading.
 */
export const followProviderStoreChanges = Effect.fn("ExtensionsRpc.followProviderStoreChanges")(
  function* (input: {
    readonly providerRegistry: Pick<
      ProviderRegistryShape,
      "getProviders" | "getProviderPluginActionsForInstance"
    >;
    readonly generations: Pick<ProviderInstanceRegistryShape, "subscribeChanges">;
    readonly notify: Effect.Effect<void>;
  }) {
    const scope = yield* Effect.scope;
    // Subscribed before forking, so a replacement made meanwhile is not missed.
    const generations = yield* input.generations.subscribeChanges;
    const attach = Effect.gen(function* () {
      const stores: Array<Stream.Stream<void>> = [];
      for (const provider of yield* input.providerRegistry.getProviders) {
        if (!provider.enabled) continue;
        const actions = yield* input.providerRegistry.getProviderPluginActionsForInstance(
          provider.instanceId,
        );
        if (!actions) continue;
        if (actions.store?.changes) stores.push(actions.store.changes);
        const last = inventoryReads.get(actions);
        const now = yield* Clock.currentTimeMillis;
        if (
          actions.refreshInventory &&
          !last?.reading &&
          (last?.readAt === undefined || now - last.readAt >= INVENTORY_READ_FRESH_MS)
        ) {
          inventoryReads.set(actions, { readAt: last?.readAt, reading: true });
          yield* actions.refreshInventory({ force: false }).pipe(
            // A read that failed or was cut short keeps the last success time.
            Effect.onExit((exit) =>
              Clock.currentTimeMillis.pipe(
                Effect.map((at) =>
                  inventoryReads.set(actions, {
                    readAt: Exit.isSuccess(exit) ? at : last?.readAt,
                    reading: false,
                  }),
                ),
              ),
            ),
            Effect.ignore,
            Effect.forkIn(scope),
          );
        }
      }
      return Stream.mergeAll(stores, { concurrency: "unbounded" });
    });
    yield* Stream.concat(Stream.succeed(undefined), Stream.fromSubscription(generations)).pipe(
      Stream.switchMap(() => Stream.unwrap(attach)),
      Stream.runForEach(() => input.notify),
      Effect.forkScoped,
    );
  },
);

const providerStoreEntryError = (cause: { readonly message: string }) =>
  new ExtensionsError({
    // Provider stores currently identify a missing entry only by these messages.
    reason:
      cause.message === "This plugin is no longer in the store." ||
      cause.message === "This Codex plugin is no longer available."
        ? "not-found"
        : "state-unavailable",
    message: cause.message,
  });

export const makeExtensionsRpcHandlers = ({
  observeRpcEffect,
  observeRpcStream,
  connectorRuntime,
  pluginRegistry,
  discover,
  receipts,
  providerPlugins,
  providerRegistry,
  providerInstances,
  changeFeed,
  pluginKeys,
  sql,
  settings,
}: Pick<ScientRpcObservers, "observeRpcEffect" | "observeRpcStream"> & {
  readonly connectorRuntime: ConnectorRuntimeShape;
  readonly pluginRegistry: ScientPluginRegistryShape;
  readonly discover: ExtensionsDiscoverShape;
  readonly receipts: ExtensionDeliveryReceiptsShape;
  readonly providerPlugins: ProviderPluginManagementShape;
  readonly providerRegistry: ProviderRegistryShape;
  readonly providerInstances: Pick<ProviderInstanceRegistryShape, "subscribeChanges">;
  readonly changeFeed: ExtensionsChangeFeedShape;
  readonly pluginKeys?: PluginKeyBindings["Service"] | undefined;
  readonly sql: SqlClient.SqlClient;
  readonly settings: Pick<
    ServerSettingsService["Service"],
    "getSettings" | "updateSettings" | "managedPolicy"
  >;
}) => {
  const traceAttributes = { "rpc.aggregate": "extensions" } as const;
  const observe = <A, E, R>(method: string, effect: Effect.Effect<A, E, R>) =>
    observeRpcEffect(method, effect, traceAttributes);
  const inventory = Effect.fn("ExtensionsRpc.inventory")(function* () {
    const [connectors, plugins, providers, revision] = yield* Effect.all([
      connectorRuntime.list(),
      pluginRegistry.list(),
      providerRegistry.getProviders,
      changeFeed.current,
    ]);
    // Logos come only from the curated icon cache; a cold icon never delays the list.
    const icons = yield* discover.connectorIcons(
      connectors.connectors.map((connector) => connector.url),
    );
    return {
      revision,
      connectors: connectors.connectors.map((connector) => {
        const iconUrl = icons.get(connector.url);
        return iconUrl === undefined ? connector : { ...connector, iconUrl };
      }),
      ...(connectors.removed === undefined ? {} : { removed: connectors.removed }),
      providerSupport: connectorProviderSupport(providers),
      plugins: plugins.plugins,
      diagnostics: [...connectors.diagnostics, ...plugins.diagnostics],
      movesSettingsServers: true,
    } satisfies ExtensionsInventory;
  });

  const contents = makePluginContents(providerRegistry, pluginRegistry);
  const keyStatus = Effect.fn("ExtensionsRpc.keyStatus")(function* (input: PluginKeyTarget) {
    if (!pluginKeys)
      return yield* new ExtensionsError({
        reason: "state-unavailable",
        message: "Plugin key bindings are unavailable.",
      });
    const detail = yield* contents.read({
      pluginId: input.pluginId,
      ...(input.agent ? { instanceId: input.agent } : {}),
      ...(input.cwd ? { cwd: input.cwd } : {}),
    });
    const transport = yield* readPluginKeyTransport(providerRegistry, input).pipe(
      Effect.mapError(
        () =>
          new ExtensionsError({
            reason: "state-unavailable",
            message: "Could not check this plugin's key destinations.",
          }),
      ),
    );
    const state = yield* pluginKeys.list(input, detail.requiredKeys, transport.origins);
    return transport.commandLineBlocked
      ? { ...state, status: "needs-key" as const, commandLineBlocked: true }
      : state;
  });
  const keyMutation = Effect.fn("ExtensionsRpc.keyMutation")(function* (
    input: PluginKeyTarget & {
      readonly envName: string;
      readonly accountRef?: import("@t3tools/contracts/scient/secrets").VaultSecretRef;
    },
  ) {
    if (!pluginKeys)
      return yield* new ExtensionsError({
        reason: "state-unavailable",
        message: "Plugin key bindings are unavailable.",
      });
    if (input.accountRef) {
      const status = yield* keyStatus(input);
      if (!status.keys.some((key) => key.envName === input.envName))
        return yield* new ExtensionsError({
          reason: "invalid-input",
          message: "This key is not declared by the installed plugin.",
        });
      yield* pluginKeys.bind({
        ...(input.agent ? { agent: input.agent } : {}),
        pluginId: input.pluginId,
        envName: input.envName,
        accountRef: input.accountRef,
      });
    } else yield* pluginKeys.unbind(input);
    return yield* keyStatus(input);
  });
  return WsExtensionsRpcGroup.of({
    [WS_METHODS.extensionsPluginKeys]: (input) =>
      observe(WS_METHODS.extensionsPluginKeys, keyStatus(input)),
    [WS_METHODS.extensionsPluginKeyBind]: (input) =>
      observe(WS_METHODS.extensionsPluginKeyBind, keyMutation(input)),
    [WS_METHODS.extensionsPluginKeyUnbind]: (input) =>
      observe(WS_METHODS.extensionsPluginKeyUnbind, keyMutation(input)),
    [WS_METHODS.extensionsBrandIcon]: (input) =>
      observe(
        WS_METHODS.extensionsBrandIcon,
        Effect.sync(() => ({
          icons: Object.fromEntries(
            input.names.flatMap((name) => {
              const icon = resolveBrandIcon(name);
              return icon === undefined ? [] : [[name, icon]];
            }),
          ),
        })),
      ),
    [WS_METHODS.extensionsPluginContents]: (input) =>
      observe(WS_METHODS.extensionsPluginContents, contents.read(input)),
    [WS_METHODS.extensionsSkillDocument]: (input) =>
      observe(WS_METHODS.extensionsSkillDocument, contents.document(input)),
    [WS_METHODS.extensionsList]: () => observe(WS_METHODS.extensionsList, inventory()),
    [WS_METHODS.extensionsSubscribeChanges]: () =>
      observeRpcStream(
        WS_METHODS.extensionsSubscribeChanges,
        Stream.unwrap(
          followProviderStoreChanges({
            providerRegistry,
            generations: providerInstances,
            notify: changeFeed.notifyProviderStores,
          }).pipe(Effect.as(changeFeed.changes)),
        ),
        traceAttributes,
      ),
    [WS_METHODS.extensionsConnectorAdd]: (input) =>
      observe(
        WS_METHODS.extensionsConnectorAdd,
        validateConnectorAgents(input, providerRegistry.getProviders).pipe(
          Effect.flatMap((validated) => connectorRuntime.add(validated)),
        ),
      ),
    [WS_METHODS.extensionsConnectorStartSignIn]: (input) =>
      observe(WS_METHODS.extensionsConnectorStartSignIn, connectorRuntime.startSignIn(input)),
    [WS_METHODS.extensionsConnectorUpdate]: (input) =>
      observe(
        WS_METHODS.extensionsConnectorUpdate,
        validateConnectorAgents(input, providerRegistry.getProviders).pipe(
          Effect.flatMap((validated) => connectorRuntime.update(validated)),
          Effect.andThen(inventory()),
        ),
      ),
    [WS_METHODS.extensionsConnectorRemove]: (input) =>
      observe(
        WS_METHODS.extensionsConnectorRemove,
        connectorRuntime.remove(input).pipe(Effect.andThen(inventory())),
      ),
    [WS_METHODS.extensionsConnectorUndo]: (input) =>
      observe(
        WS_METHODS.extensionsConnectorUndo,
        settings.getSettings.pipe(
          Effect.map(
            ({ mcpServers }) =>
              new Set(Object.keys(mcpServers).filter((name) => mcpServers[name]?.enabled)),
          ),
          Effect.orElseSucceed(() => undefined),
          Effect.flatMap((servers) => connectorRuntime.undo(input, servers)),
          Effect.andThen(inventory()),
        ),
      ),
    [WS_METHODS.extensionsConnectorExport]: (input) =>
      observe(WS_METHODS.extensionsConnectorExport, connectorRuntime.exportLocal(input)),
    [WS_METHODS.extensionsSettingsServerMove]: (input) =>
      observe(
        WS_METHODS.extensionsSettingsServerMove,
        moveSettingsServer(input, {
          settings,
          connectors: connectorRuntime,
          sql,
          providers: providerRegistry.getProviders,
        }),
      ),
    [WS_METHODS.extensionsConnectorTest]: (input) =>
      observe(
        WS_METHODS.extensionsConnectorTest,
        connectorRuntime.test({
          connectorId: input.connectorId,
          ...(input.projectId === undefined
            ? {}
            : { location: { projectId: input.projectId, worktreePath: null } }),
        }),
      ),
    [WS_METHODS.extensionsConnectorInspectLocal]: (input) =>
      observe(WS_METHODS.extensionsConnectorInspectLocal, connectorRuntime.inspectLocal(input)),
    [WS_METHODS.extensionsConnectorImportable]: () =>
      observe(WS_METHODS.extensionsConnectorImportable, connectorRuntime.importables()),
    [WS_METHODS.extensionsDiscoverSearch]: (input) => {
      const knownCategories = requestKnownCategories(input.knownCategories);
      return observe(
        WS_METHODS.extensionsDiscoverSearch,
        discover
          .search({ ...input, knownCategories })
          .pipe(Effect.map(forClientCategories(knownCategories).page)),
      );
    },
    [WS_METHODS.extensionsDiscoverCatalog]: (input) => {
      const knownCategories = requestKnownCategories(input.knownCategories);
      return observe(
        WS_METHODS.extensionsDiscoverCatalog,
        discover
          .catalog({ knownCategories })
          .pipe(Effect.map(forClientCategories(knownCategories).catalog)),
      );
    },
    [WS_METHODS.extensionsProviderStoreSearch]: (input) =>
      observe(
        WS_METHODS.extensionsProviderStoreSearch,
        Effect.gen(function* () {
          const actions = yield* providerRegistry.getProviderPluginActionsForInstance(
            input.instanceId,
          );
          if (!actions?.store || (yield* actions.isRetired))
            return yield* new ExtensionsError({
              reason: "unsupported",
              message: "This agent has no available plugin store.",
            });
          return yield* actions.store
            .search({ ...input, knownCategories: requestKnownCategories(input.knownCategories) })
            .pipe(
              Effect.mapError(
                (cause) =>
                  new ExtensionsError({
                    reason: "state-unavailable",
                    message: cause.message,
                  }),
              ),
            );
        }),
      ),
    [WS_METHODS.extensionsProviderStoreEntry]: (input) =>
      observe(
        WS_METHODS.extensionsProviderStoreEntry,
        Effect.gen(function* () {
          const actions = yield* providerRegistry.getProviderPluginActionsForInstance(
            input.instanceId,
          );
          if (!actions?.store || (yield* actions.isRetired))
            return yield* new ExtensionsError({
              reason: "unsupported",
              message: "This agent has no available plugin store.",
            });
          return yield* actions.store
            .entry(input.entryId)
            .pipe(Effect.mapError(providerStoreEntryError));
        }),
      ),
    [WS_METHODS.extensionsDiscoverEntry]: (input) =>
      observe(
        WS_METHODS.extensionsDiscoverEntry,
        discover
          .entry(input)
          .pipe(
            Effect.map(forClientCategories(requestKnownCategories(input.knownCategories)).entry),
          ),
      ),
    [WS_METHODS.extensionsPluginInstall]: (input) =>
      observe(
        WS_METHODS.extensionsPluginInstall,
        ("path" in input
          ? pluginRegistry.install({ path: input.path, replace: input.replace })
          : contents.agentPluginRoot(input).pipe(
              Effect.flatMap((path) =>
                pluginRegistry.install({
                  path,
                  source: `agent:${input.instanceId}:${input.pluginId}`,
                  replace: input.replace,
                }),
              ),
            )
        ).pipe(Effect.andThen(inventory())),
      ),
    [WS_METHODS.extensionsPluginRemove]: (input) =>
      observe(
        WS_METHODS.extensionsPluginRemove,
        pluginRegistry.remove(input).pipe(Effect.andThen(inventory())),
      ),
    [WS_METHODS.extensionsPluginSetEnabled]: (input) =>
      observe(
        WS_METHODS.extensionsPluginSetEnabled,
        pluginRegistry.setEnabled(input).pipe(Effect.andThen(inventory())),
      ),
    [WS_METHODS.extensionsDeliveryReceipt]: (input) =>
      observe(
        WS_METHODS.extensionsDeliveryReceipt,
        receipts
          .get(input.threadId)
          .pipe(
            Effect.map((receipt) => (Option.isSome(receipt) ? { receipt: receipt.value } : {})),
          ),
      ),
    [WS_METHODS.providerPluginsAct]: (input) =>
      observe(WS_METHODS.providerPluginsAct, providerPlugins.act(input)),
  });
};
