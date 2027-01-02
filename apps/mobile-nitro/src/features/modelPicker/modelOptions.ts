import { resolveModelShortName } from "@t3tools/client-runtime/provider-clients";
import {
  createProviderInstanceBadgeResolver,
  type ProviderInstanceBadge,
  resolveProviderInstanceDisplayName,
} from "@t3tools/client-runtime/state/provider-instance-display";
import { isManagedDriverAllowed } from "@t3tools/contracts/managedPolicy";
import { isProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { resolveReportedProviderEnabled } from "@t3tools/contracts/settings";
import type { ModelCapabilities, ProviderOptionSelection } from "@t3tools/contracts/model";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import type { ServerConfig } from "@t3tools/contracts/server";
import {
  compatibleProviderOptionSelections,
  getProviderOptionDescriptors,
  preferReadyDefaults,
  resolveHiddenModels,
  resolveInstanceAutomaticModel,
} from "@t3tools/shared/model";

export type ModelOption = {
  readonly key: string;
  readonly label: string;
  readonly shortName: string;
  readonly providerKey: string;
  readonly providerLabel: string;
  readonly providerIconUrl: string | null;
  readonly providerBadge: ProviderInstanceBadge | undefined;
  readonly driver: string;
  readonly isDefault: boolean;
  readonly isLegacy: boolean;
  /** SCIENT-FORK: the thread's own model, kept listed though it is known not to run. */
  readonly isUnavailable?: boolean;
  readonly isHidden: boolean;
  readonly notice?: string;
  readonly supportsAudioInput?: boolean;
  readonly capabilities: ModelCapabilities | null;
  readonly supportedRuntimeModes: ReadonlyArray<RuntimeMode> | undefined;
  readonly selection: ModelSelection;
};

export type ProviderGroup = {
  readonly providerKey: string;
  readonly providerLabel: string;
  readonly providerIconUrl: string | null;
  readonly providerBadge: ProviderInstanceBadge | undefined;
  readonly driver: string;
  readonly models: ReadonlyArray<ModelOption>;
};

type Provider = ServerConfig["providers"][number];

/** A saved selection can name a model by an alias, such as Antigravity's default. */
function findSelectedModel(provider: Provider | undefined, model: string) {
  return (
    provider?.models.find((candidate) => candidate.slug === model) ??
    provider?.models.find((candidate) => candidate.aliases?.includes(model))
  );
}

/**
 * The row `selection` sits on. A saved alias sits on the catalog row of its own instance. The
 * row keeps its catalog slug, so compare with this and not with the row's selection.
 */
export function findModelOption(
  config: ServerConfig | null,
  options: ReadonlyArray<ModelOption>,
  selection: ModelSelection | null,
): ModelOption | null {
  if (!selection) return null;
  const provider = config?.providers.find(
    (candidate) => candidate.instanceId === selection.instanceId,
  );
  const slug = findSelectedModel(provider, selection.model)?.slug ?? selection.model;
  return (
    options.find(
      (option) =>
        option.selection.instanceId === selection.instanceId && option.selection.model === slug,
    ) ?? null
  );
}

/**
 * The models a thread may switch to, as apps/mobile's buildModelOptions lists them: providers the
 * policy allows, enabled for the project, installed and signed in; hidden and unavailable models
 * left out unless selected; each provider's saved order. The current selection is always listed.
 */
export function buildModelOptions(
  config: ServerConfig | null,
  current: ModelSelection | null,
  projectId: ProjectId | null,
): ReadonlyArray<ModelOption> {
  if (config === null) return [];
  let byArguments = modelOptionsCache.get(config);
  if (!byArguments) {
    byArguments = new Map();
    modelOptionsCache.set(config, byArguments);
  }
  const key = JSON.stringify([unofferedSelection(config, current), projectId]);
  let options = byArguments.get(key);
  if (!options) {
    options = computeModelOptions(config, current, projectId);
    byArguments.set(key, options);
  }
  return options;
}

// A config is replaced, never changed, when the server pushes one. The composer, its menus and
// the picker each rebuild options on every render for every model offered, hundreds with some
// providers.
const modelOptionsCache = new WeakMap<ServerConfig, Map<string, ReadonlyArray<ModelOption>>>();

// SCIENT-FORK:START — one answer to "is this model offered", for the list and for its cache key.
const offeredModelsCache = new WeakMap<ServerConfig, Map<string, ReadonlySet<string>>>();

/** The models the picker offers: usable, and not hidden by the person or a curated default. */
function offeredModels(config: ServerConfig, provider: Provider): ReadonlySet<string> {
  let byInstance = offeredModelsCache.get(config);
  if (!byInstance) {
    byInstance = new Map();
    offeredModelsCache.set(config, byInstance);
  }
  let offered = byInstance.get(provider.instanceId);
  if (!offered) {
    const hidden = new Set(
      resolveHiddenModels(
        provider.driver,
        provider.models,
        config.settings?.providerModelPreferences?.[provider.instanceId],
        favoriteSlugs(config, provider),
      ),
    );
    offered = new Set(
      provider.models
        .filter((model) => !model.unavailableReason && (model.isCustom || !hidden.has(model.slug)))
        .map((model) => model.slug),
    );
    byInstance.set(provider.instanceId, offered);
  }
  return offered;
}

const favoriteSlugs = (config: ServerConfig, provider: Provider) =>
  (config.settings?.favorites ?? []).flatMap((favorite) =>
    favorite.provider === provider.instanceId ? [favorite.model] : [],
  );

/** The selection changes the list only when it keeps a model listed that is not offered. */
function unofferedSelection(config: ServerConfig, current: ModelSelection | null) {
  const provider = current
    ? config.providers.find((candidate) => candidate.instanceId === current.instanceId)
    : undefined;
  const model = current ? findSelectedModel(provider, current.model) : undefined;
  return provider && model && !offeredModels(config, provider).has(model.slug)
    ? [provider.instanceId, model.slug]
    : null;
}
// SCIENT-FORK:END

function computeModelOptions(
  config: ServerConfig,
  current: ModelSelection | null,
  projectId: ProjectId | null,
): ReadonlyArray<ModelOption> {
  const options = new Map<string, ModelOption>();
  const usable = (provider: Provider) =>
    (!isProviderDriverKind(provider.driver) ||
      isManagedDriverAllowed(config.managedPolicy, provider.driver)) &&
    (config.settings
      ? resolveReportedProviderEnabled(config.settings, projectId, provider)
      : provider.enabled) &&
    provider.installed &&
    provider.auth.status !== "unauthenticated" &&
    !(provider.driver === "antigravity" && provider.availability === "unavailable");

  const providerBadgeFor = createProviderInstanceBadgeResolver(config);
  for (const provider of config.providers) {
    if (!usable(provider)) continue;
    const providerLabel = resolveProviderInstanceDisplayName({
      instanceId: provider.instanceId,
      driver: provider.driver,
      displayName: provider.displayName,
    });
    const providerBadge = providerBadgeFor(provider.instanceId);
    const preferences = config.settings?.providerModelPreferences?.[provider.instanceId];
    // SCIENT-FORK:START — the default among the models the person shows, in their order.
    const automaticModel = resolveInstanceAutomaticModel({
      driver: provider.driver,
      models: provider.models,
      preferences,
      favoriteSlugs: favoriteSlugs(config, provider),
    });
    const offered = offeredModels(config, provider);
    // SCIENT-FORK:END
    const order = new Map((preferences?.modelOrder ?? []).map((slug, index) => [slug, index]));
    const selectedSlug =
      current?.instanceId === provider.instanceId
        ? findSelectedModel(provider, current.model)?.slug
        : undefined;
    const models = provider.models.filter(
      (model) => offered.has(model.slug) || model.slug === selectedSlug, // SCIENT-FORK
    );
    if (order.size > 0) {
      models.sort((a, b) => (order.get(a.slug) ?? Infinity) - (order.get(b.slug) ?? Infinity));
    }
    for (const model of models) {
      const key = `${provider.instanceId}:${model.slug}`;
      options.set(key, {
        key,
        label: model.name,
        shortName:
          resolveModelShortName(
            model,
            isProviderDriverKind(provider.driver) ? provider.driver : null,
          ) ?? model.name,
        providerKey: provider.instanceId,
        providerLabel,
        providerIconUrl: provider.iconUrl ?? null,
        providerBadge,
        driver: provider.driver,
        isDefault: model.slug === automaticModel, // SCIENT-FORK
        isLegacy: model.isLegacy === true,
        ...(model.unavailableReason ? { isUnavailable: true } : {}), // SCIENT-FORK
        isHidden: !model.unavailableReason && !offered.has(model.slug),
        ...(model.notice ? { notice: model.notice } : {}),
        supportsAudioInput: model.supportsAudioInput === true,
        capabilities: model.capabilities,
        supportedRuntimeModes: provider.supportedRuntimeModes,
        selection: { instanceId: provider.instanceId, model: model.slug },
      });
    }
  }
  return preferReadyDefaults([...options.values()], config.providers); // SCIENT-FORK
}

export function groupByProvider(options: ReadonlyArray<ModelOption>): ReadonlyArray<ProviderGroup> {
  const groups = new Map<string, ProviderGroup & { models: ModelOption[] }>();
  for (const option of options) {
    const group = groups.get(option.providerKey);
    if (group) group.models.push(option);
    else
      groups.set(option.providerKey, {
        providerKey: option.providerKey,
        providerLabel: option.providerLabel,
        providerIconUrl: option.providerIconUrl,
        providerBadge: option.providerBadge,
        driver: option.driver,
        models: [option],
      });
  }
  return [...groups.values()];
}

/** The model's option descriptors (effort, fast mode, ultracode…) with the selection's values. */
export function optionDescriptors(option: ModelOption | null, selection: ModelSelection | null) {
  return option?.capabilities
    ? getProviderOptionDescriptors({ caps: option.capabilities, selections: selection?.options })
    : [];
}

/** `selection` with option `id` set to `value`. Other options the model cannot run with it move. */
export function withOption(
  option: ModelOption | null,
  selection: ModelSelection,
  id: string,
  value: ProviderOptionSelection["value"],
): ModelSelection {
  const picked = { id, value };
  return {
    ...selection,
    options: compatibleProviderOptionSelections(
      option?.capabilities?.optionDescriptors ?? [],
      [...(selection.options ?? []).filter((other) => other.id !== id), picked],
      [picked],
    ),
  };
}

/**
 * apps/mobile's isModelSelectionUnavailable: the selection's provider is off for the project,
 * barred by policy, or an Antigravity model it can no longer run.
 */
export function isModelSelectionUnavailable(
  config: ServerConfig | null,
  selection: ModelSelection | null,
  projectId: ProjectId | null,
): boolean {
  if (!config || !selection) return false;
  const provider = config.providers.find(
    (candidate) => candidate.instanceId === selection.instanceId,
  );
  const projectOverride =
    projectId && config.settings
      ? config.settings.projectSettingsOverrides[projectId]?.providerInstances?.[
          selection.instanceId
        ]?.enabled
      : undefined;
  if (projectOverride === false) return true;
  if (
    provider !== undefined &&
    !(config.settings
      ? resolveReportedProviderEnabled(config.settings, projectId, provider)
      : provider.enabled)
  ) {
    return true;
  }
  const driver =
    provider?.driver ?? config.settings?.providerInstances[selection.instanceId]?.driver;
  if (
    driver !== undefined &&
    isProviderDriverKind(driver) &&
    !isManagedDriverAllowed(config.managedPolicy, driver)
  ) {
    return true;
  }
  return (
    driver === "antigravity" &&
    (!provider ||
      !provider.installed ||
      provider.auth.status === "unauthenticated" ||
      provider.availability === "unavailable" ||
      !findSelectedModel(provider, selection.model))
  );
}
