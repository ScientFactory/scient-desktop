/**
 * Mutations belong to each extensions owner; re-read the inventory projection after dispatch rather
 * than predicting its resulting state.
 */
import {
  ExtensionsError,
  type ConnectorAgents,
  type ProviderInstanceId,
  type ExtensionsChangedEvent,
  type PluginKeyTarget,
  type ExtensionsInventory,
  type ServerProviders,
  WS_METHODS,
  WsExtensionsRpcGroup,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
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

/**
 * Use one revision across extension owners and compatibility-changing provider updates.
 * Health/status refreshes alone must not invalidate the inventory.
 */
export interface ExtensionsChangeFeedShape {
  readonly notify: Effect.Effect<void>;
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
    const revision = yield* Ref.make(0);
    const events = yield* PubSub.unbounded<ExtensionsChangedEvent>();
    const supportChanges = Stream.map(
      providerSupportChanges(yield* providers.getProviders, providers.streamChanges),
      () => undefined,
    );
    const notify = Ref.updateAndGet(revision, (value) => value + 1).pipe(
      Effect.flatMap((next) => PubSub.publish(events, { revision: next })),
      Effect.asVoid,
    );
    yield* Stream.mergeAll(
      [
        Stream.map(connectors.changes, () => undefined),
        plugins.changes,
        ...(Option.isSome(keyBindings) ? [keyBindings.value.changes] : []),
        ...(Option.isSome(accounts)
          ? [
              accounts.value.changes.pipe(
                Stream.map(pluginKeyAccountsEligibilityKey),
                Stream.changes,
                Stream.map(() => undefined),
              ),
            ]
          : []),
        Stream.map(receipts.changes, () => undefined),
        supportChanges,
        // A replaced instance can answer differently (a new runtime, a changed path) while its
        // snapshot reads the same.
        instances.streamChanges,
      ],
      { concurrency: "unbounded" },
    ).pipe(
      Stream.runForEach(() => notify),
      Effect.forkScoped,
    );
    return ExtensionsChangeFeed.of({
      notify,
      current: Ref.get(revision),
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

/**
 * Announces each provider store's own changes for as long as the caller's scope is open, following
 * every instance replacement to its new store, and reads each new store's inventory once.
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
    // Weak, so a retired generation's store is released while the subscription stays open.
    const read = new WeakSet<ProviderPluginActions>();
    const attach = Effect.gen(function* () {
      const stores: Array<Stream.Stream<void>> = [];
      for (const provider of yield* input.providerRegistry.getProviders) {
        if (!provider.enabled) continue;
        const actions = yield* input.providerRegistry.getProviderPluginActionsForInstance(
          provider.instanceId,
        );
        if (!actions) continue;
        if (actions.store?.changes) stores.push(actions.store.changes);
        if (actions.refreshInventory && !read.has(actions)) {
          read.add(actions);
          yield* actions
            .refreshInventory({ force: false })
            .pipe(Effect.ignore, Effect.forkIn(scope));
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

export const providerStoreEntryError = (cause: { readonly message: string }) =>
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
}) => {
  const traceAttributes = { "rpc.aggregate": "extensions" } as const;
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
      readonly accountRef?: import("@t3tools/contracts").VaultSecretRef;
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
      observeRpcEffect(WS_METHODS.extensionsPluginKeys, keyStatus(input), traceAttributes),
    [WS_METHODS.extensionsPluginKeyBind]: (input) =>
      observeRpcEffect(WS_METHODS.extensionsPluginKeyBind, keyMutation(input), traceAttributes),
    [WS_METHODS.extensionsPluginKeyUnbind]: (input) =>
      observeRpcEffect(WS_METHODS.extensionsPluginKeyUnbind, keyMutation(input), traceAttributes),
    [WS_METHODS.extensionsBrandIcon]: (input) =>
      observeRpcEffect(
        WS_METHODS.extensionsBrandIcon,
        Effect.sync(() => ({
          icons: Object.fromEntries(
            input.names.flatMap((name) => {
              const icon = resolveBrandIcon(name);
              return icon === undefined ? [] : [[name, icon]];
            }),
          ),
        })),
        traceAttributes,
      ),
    [WS_METHODS.extensionsPluginContents]: (input) =>
      observeRpcEffect(WS_METHODS.extensionsPluginContents, contents.read(input), traceAttributes),
    [WS_METHODS.extensionsSkillDocument]: (input) =>
      observeRpcEffect(
        WS_METHODS.extensionsSkillDocument,
        contents.document(input),
        traceAttributes,
      ),
    [WS_METHODS.extensionsList]: () =>
      observeRpcEffect(WS_METHODS.extensionsList, inventory(), traceAttributes),
    [WS_METHODS.extensionsSubscribeChanges]: () =>
      observeRpcStream(
        WS_METHODS.extensionsSubscribeChanges,
        Stream.unwrap(
          followProviderStoreChanges({
            providerRegistry,
            generations: providerInstances,
            notify: changeFeed.notify,
          }).pipe(Effect.as(changeFeed.changes)),
        ),
        traceAttributes,
      ),
    [WS_METHODS.extensionsConnectorAdd]: (input) =>
      observeRpcEffect(
        WS_METHODS.extensionsConnectorAdd,
        validateConnectorAgents(input, providerRegistry.getProviders).pipe(
          Effect.flatMap((validated) => connectorRuntime.add(validated)),
        ),
        traceAttributes,
      ),
    [WS_METHODS.extensionsConnectorStartSignIn]: (input) =>
      observeRpcEffect(
        WS_METHODS.extensionsConnectorStartSignIn,
        connectorRuntime.startSignIn(input),
        traceAttributes,
      ),
    [WS_METHODS.extensionsConnectorUpdate]: (input) =>
      observeRpcEffect(
        WS_METHODS.extensionsConnectorUpdate,
        validateConnectorAgents(input, providerRegistry.getProviders).pipe(
          Effect.flatMap((validated) => connectorRuntime.update(validated)),
          Effect.andThen(inventory()),
        ),
        traceAttributes,
      ),
    [WS_METHODS.extensionsConnectorRemove]: (input) =>
      observeRpcEffect(
        WS_METHODS.extensionsConnectorRemove,
        connectorRuntime.remove(input).pipe(Effect.andThen(inventory())),
        traceAttributes,
      ),
    [WS_METHODS.extensionsConnectorUndo]: (input) =>
      observeRpcEffect(
        WS_METHODS.extensionsConnectorUndo,
        connectorRuntime.undo(input).pipe(Effect.andThen(inventory())),
        traceAttributes,
      ),
    [WS_METHODS.extensionsConnectorExport]: (input) =>
      observeRpcEffect(
        WS_METHODS.extensionsConnectorExport,
        connectorRuntime.exportLocal(input),
        traceAttributes,
      ),
    [WS_METHODS.extensionsConnectorTest]: (input) =>
      observeRpcEffect(
        WS_METHODS.extensionsConnectorTest,
        connectorRuntime.test(input),
        traceAttributes,
      ),
    [WS_METHODS.extensionsConnectorInspectLocal]: (input) =>
      observeRpcEffect(
        WS_METHODS.extensionsConnectorInspectLocal,
        connectorRuntime.inspectLocal(input),
        traceAttributes,
      ),
    [WS_METHODS.extensionsConnectorImportable]: () =>
      observeRpcEffect(
        WS_METHODS.extensionsConnectorImportable,
        connectorRuntime.importables(),
        traceAttributes,
      ),
    [WS_METHODS.extensionsDiscoverSearch]: (input) => {
      const knownCategories = requestKnownCategories(input.knownCategories);
      return observeRpcEffect(
        WS_METHODS.extensionsDiscoverSearch,
        discover
          .search({ ...input, knownCategories })
          .pipe(Effect.map(forClientCategories(knownCategories).page)),
        traceAttributes,
      );
    },
    [WS_METHODS.extensionsDiscoverCatalog]: (input) => {
      const knownCategories = requestKnownCategories(input.knownCategories);
      return observeRpcEffect(
        WS_METHODS.extensionsDiscoverCatalog,
        discover
          .catalog({ knownCategories })
          .pipe(Effect.map(forClientCategories(knownCategories).catalog)),
        traceAttributes,
      );
    },
    [WS_METHODS.extensionsProviderStoreSearch]: (input) =>
      observeRpcEffect(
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
        traceAttributes,
      ),
    [WS_METHODS.extensionsProviderStoreEntry]: (input) =>
      observeRpcEffect(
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
        traceAttributes,
      ),
    [WS_METHODS.extensionsDiscoverEntry]: (input) =>
      observeRpcEffect(
        WS_METHODS.extensionsDiscoverEntry,
        discover
          .entry(input)
          .pipe(
            Effect.map(forClientCategories(requestKnownCategories(input.knownCategories)).entry),
          ),
        traceAttributes,
      ),
    [WS_METHODS.extensionsPluginInstall]: (input) =>
      observeRpcEffect(
        WS_METHODS.extensionsPluginInstall,
        pluginRegistry.install(input).pipe(Effect.andThen(inventory())),
        traceAttributes,
      ),
    [WS_METHODS.extensionsPluginRemove]: (input) =>
      observeRpcEffect(
        WS_METHODS.extensionsPluginRemove,
        pluginRegistry.remove(input).pipe(Effect.andThen(inventory())),
        traceAttributes,
      ),
    [WS_METHODS.extensionsPluginSetEnabled]: (input) =>
      observeRpcEffect(
        WS_METHODS.extensionsPluginSetEnabled,
        pluginRegistry.setEnabled(input).pipe(Effect.andThen(inventory())),
        traceAttributes,
      ),
    [WS_METHODS.extensionsDeliveryReceipt]: (input) =>
      observeRpcEffect(
        WS_METHODS.extensionsDeliveryReceipt,
        receipts
          .get(input.threadId)
          .pipe(
            Effect.map((receipt) => (Option.isSome(receipt) ? { receipt: receipt.value } : {})),
          ),
        traceAttributes,
      ),
    [WS_METHODS.providerPluginsAct]: (input) =>
      observeRpcEffect(WS_METHODS.providerPluginsAct, providerPlugins.act(input), traceAttributes),
  });
};
