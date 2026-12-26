import { resolveTextGenerationProvider } from "@t3tools/client-runtime/provider-instance-settings";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  DEFAULT_TEXT_GENERATION_MODEL,
  DEFAULT_TEXT_GENERATION_MODEL_BY_PROVIDER,
} from "@t3tools/contracts/model";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  defaultInstanceIdForDriver,
  ProviderDriverKind,
  ProviderInstanceId,
} from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  type ServerSettings,
  type ClientSettings,
  UnifiedSettings,
} from "@t3tools/contracts/settings";
import {
  type CustomModelDefinition,
  createModelSelection,
  hasCuratedModelDefaults,
  normalizeCustomModelSlug,
  readCustomModelEntries,
  resolveAutomaticModel,
  resolveChatModelFromOptions,
  resolveProviderModelPreferences,
  resolveSelectableModel,
} from "@t3tools/shared/model";
import { getComposerProviderState } from "./components/chat/composerProviderState";
import { resolveModelPreferences } from "@t3tools/shared/serverSettings";
import * as Arr from "effect/Array";
import * as Equal from "effect/Equal";
import * as Result from "effect/Result";
import {
  getDefaultServerModel,
  getProviderModels,
  hasRuntimeModelCatalog,
  isRuntimeModelDefaultAlias,
  resolveSelectableProvider,
} from "./providerModels";
import { ModelEsque } from "./components/chat/providerIconUtils";
// SCIENT-FORK:START — a saved Antigravity 1.3 model ID shows as its 1.4 model and level.
import { resolveAntigravityDraftSelection } from "./scient/providerConnection/antigravityDraftSelection";
// SCIENT-FORK:END
import {
  type ProviderInstanceEntry,
  deriveProviderInstanceEntries,
  NO_PROVIDER_MODEL_SELECTION,
  resolveDefaultProviderModelSelection,
  resolveProjectDefaultProviderModelSelection,
} from "./providerInstances";
import { MAX_CUSTOM_MODEL_LENGTH } from "@t3tools/client-runtime/custom-model-editor";
import { sortModelsForProviderInstance } from "@t3tools/client-runtime/model-ordering";
import { resolveModelShortName } from "@t3tools/client-runtime/provider-clients";

const DEFAULT_TEXT_GENERATION_INSTANCE_ID = ProviderInstanceId.make("codex");

// Legacy per-driver buckets would leak custom-instance models into stock instances.
export function readInstanceCustomModels(
  settings: UnifiedSettings,
  instanceId: ProviderInstanceId,
  driverKind: ProviderDriverKind,
): ReadonlyArray<CustomModelDefinition> {
  if (driverKind === "antigravity") return [];
  const instance = settings.providerInstances?.[instanceId];
  const config = instance?.config;
  if (config !== null && typeof config === "object") {
    const value = (config as Record<string, unknown>).customModels;
    if (Array.isArray(value)) {
      return readCustomModelEntries(value);
    }
  }
  return [];
}

export interface AppModelOption {
  slug: string;
  name: string;
  shortName?: string;
  subProvider?: string;
  aliases?: ReadonlyArray<string>;
  badge?: "new";
  isCustom: boolean;
  isDefault?: boolean;
  isLegacy?: boolean;
  /** Opaque provider-formatted cost label (e.g. Droid's `"0.5×"`); absent when unknown. */
  providerCostLabel?: string;
  notice?: string;
  isUnavailable?: boolean;
  unavailableReason?: string;
}

function appendUnavailableDynamicModelSelection(
  options: AppModelOption[],
  rawModels: ReadonlyArray<ServerProvider["models"][number]>,
  provider: ProviderDriverKind,
  selectedModel: string | null | undefined,
  hiddenModels: ReadonlyArray<string>,
): AppModelOption[] {
  if (!hasRuntimeModelCatalog(provider)) return options;
  const slug = normalizeCustomModelSlug(selectedModel);
  if (!slug) return options;
  if (isRuntimeModelDefaultAlias(provider, slug)) return options;
  if (rawModels.some((model) => model.slug === slug && model.unavailableReason)) return options;

  if (resolveSelectableModel(provider, slug, rawModels) !== null) return options;
  if (hiddenModels.includes(slug)) return options;
  if (options.some((option) => option.slug === slug)) return options;

  return [...options, { slug, name: slug, isCustom: false, isUnavailable: true }];
}

function toAppModelOption(
  model: ServerProvider["models"][number],
  driverKind: ProviderDriverKind,
): AppModelOption {
  const option: AppModelOption = {
    slug: model.slug,
    name: model.name,
    isCustom: model.isCustom,
  };
  const shortName = resolveModelShortName(model, driverKind);
  if (shortName) option.shortName = shortName;
  if (model.subProvider) option.subProvider = model.subProvider;
  if (model.aliases) option.aliases = model.aliases;
  if (model.badge) option.badge = model.badge;
  if (model.isDefault) option.isDefault = true;
  if (model.isLegacy) option.isLegacy = true;
  if (model.providerCostLabel) option.providerCostLabel = model.providerCostLabel;
  if (model.unavailableReason) option.unavailableReason = model.unavailableReason;
  if (model.notice) option.notice = model.notice;
  return option;
}

function readInstanceModelPreferences(
  settings: UnifiedSettings,
  instanceId: ProviderInstanceId,
  driver: ProviderDriverKind,
  models: ServerProvider["models"],
): { readonly hiddenModels: ReadonlyArray<string>; readonly modelOrder: ReadonlyArray<string> } {
  const preferences = settings.providerModelPreferences?.[instanceId];
  // SCIENT-FORK:START — Scient fills default hidden models and agent account order.
  return resolveProviderModelPreferences(
    driver,
    models,
    preferences?.hiddenModels ? preferences : undefined,
    (settings.favorites ?? []).flatMap((favorite) =>
      favorite.provider === instanceId ? [favorite.model] : [],
    ),
  );
  // SCIENT-FORK:END
}

// SCIENT-FORK:START
/**
 * A saved or selected model hidden only by Scient's curated default stays selectable, so a
 * curation change never replaces an explicit choice; one the person hid does not.
 */
function curatedOnlyHiddenSelection(
  settings: UnifiedSettings,
  instanceId: ProviderInstanceId,
  selectedModel: string | null | undefined,
): string | null {
  if (!selectedModel) return null;
  const preferences = settings.providerModelPreferences?.[instanceId];
  // A record without `shownModels` lists every hidden model as the person's choice.
  return preferences?.hiddenModels.includes(selectedModel) ? null : selectedModel;
}
// SCIENT-FORK:END

function applyInstanceModelPreferences(
  options: ReadonlyArray<AppModelOption>,
  preferences: {
    readonly hiddenModels: ReadonlyArray<string>;
    readonly modelOrder: ReadonlyArray<string>;
  },
  keptSlug?: string | null,
): AppModelOption[] {
  const hiddenModels = new Set(preferences.hiddenModels);
  return sortModelsForProviderInstance(
    options.filter(
      (option) => option.isCustom || !hiddenModels.has(option.slug) || option.slug === keptSlug,
    ),
    { modelOrder: preferences.modelOrder },
  );
}

function normalizeCustomModelEntries(
  models: ReadonlyArray<CustomModelDefinition>,
  builtInModelSlugs: ReadonlySet<string>,
): CustomModelDefinition[] {
  const normalizedModels: CustomModelDefinition[] = [];
  const seen = new Set<string>();

  for (const candidate of models) {
    if (
      candidate.slug.length > MAX_CUSTOM_MODEL_LENGTH ||
      builtInModelSlugs.has(candidate.slug) ||
      seen.has(candidate.slug)
    ) {
      continue;
    }

    seen.add(candidate.slug);
    normalizedModels.push(candidate);
  }

  return normalizedModels;
}

function getAppModelOptions(
  settings: UnifiedSettings,
  providers: ReadonlyArray<ServerProvider>,
  provider: ProviderDriverKind,
  selectedModel?: string | null,
): AppModelOption[] {
  const rawModels = getProviderModels(providers, provider);
  // Server custom-model snapshots can lag removals; rebuild custom rows from settings.
  const options: AppModelOption[] = rawModels
    .filter((model) => !model.isCustom && !model.unavailableReason)
    .map((model) => toAppModelOption(model, provider));
  const seen = new Set(options.map((option) => option.slug));
  const builtInModelSlugs = new Set(
    Arr.filterMap(getProviderModels(providers, provider), (model) =>
      model.isCustom ? Result.failVoid : Result.succeed(model.slug),
    ),
  );

  const defaultInstanceId = defaultInstanceIdForDriver(provider);
  const customModels = readInstanceCustomModels(settings, defaultInstanceId, provider);
  for (const entry of normalizeCustomModelEntries(customModels, builtInModelSlugs)) {
    if (rawModels.some((model) => model.slug === entry.slug && model.unavailableReason)) continue;
    if (seen.has(entry.slug)) {
      continue;
    }

    seen.add(entry.slug);
    const shortName = resolveModelShortName(entry, provider);
    options.push({
      slug: entry.slug,
      name: entry.name,
      isCustom: true,
      ...(shortName ? { shortName } : {}),
    });
  }

  const preferences = readInstanceModelPreferences(
    settings,
    defaultInstanceId,
    provider,
    rawModels,
  );
  return appendUnavailableDynamicModelSelection(
    applyInstanceModelPreferences(options, preferences),
    rawModels,
    provider,
    selectedModel,
    preferences.hiddenModels,
  );
}

export function getAppModelOptionsForInstance(
  settings: UnifiedSettings,
  entry: ProviderInstanceEntry,
  selectedModel?: string | null,
  // Started threads and saved tasks keep a model the user hid later; hiding only affects new choices.
  listOptions?: {
    readonly keepHiddenSelection?: boolean;
    // SCIENT-FORK: a saved choice keeps its model listed when only Scient's curated default hides it.
    readonly curatedSelection?: string | null | undefined;
  },
): AppModelOption[] {
  const options: AppModelOption[] = entry.models
    .filter((model) => !model.isCustom && !model.unavailableReason)
    .map((model) => toAppModelOption(model, entry.driverKind));
  const seen = new Set(options.map((option) => option.slug));
  const builtInModelSlugs = new Set(
    Arr.filterMap(entry.models, (model) =>
      model.isCustom ? Result.failVoid : Result.succeed(model.slug),
    ),
  );

  const customModels = readInstanceCustomModels(settings, entry.instanceId, entry.driverKind);
  for (const custom of normalizeCustomModelEntries(customModels, builtInModelSlugs)) {
    if (entry.models.some((model) => model.slug === custom.slug && model.unavailableReason))
      continue;
    if (seen.has(custom.slug)) {
      continue;
    }

    seen.add(custom.slug);
    const shortName = resolveModelShortName(custom, entry.driverKind);
    options.push({
      slug: custom.slug,
      name: custom.name,
      isCustom: true,
      ...(shortName ? { shortName } : {}),
    });
  }

  const preferences = readInstanceModelPreferences(
    settings,
    entry.instanceId,
    entry.driverKind,
    entry.models,
  );
  return appendUnavailableDynamicModelSelection(
    applyInstanceModelPreferences(
      options,
      preferences,
      listOptions?.keepHiddenSelection
        ? selectedModel
        : curatedOnlyHiddenSelection(settings, entry.instanceId, listOptions?.curatedSelection), // SCIENT-FORK
    ),
    entry.models,
    entry.driverKind,
    selectedModel,
    preferences.hiddenModels,
  );
}

export function resolveAppModelSelection(
  provider: ProviderDriverKind,
  settings: UnifiedSettings,
  providers: ReadonlyArray<ServerProvider>,
  selectedModel: string | null | undefined,
): string {
  const resolvedProvider = resolveSelectableProvider(providers, provider);
  const options = getAppModelOptions(settings, providers, resolvedProvider, selectedModel);
  if (resolvedProvider === "pi" || resolvedProvider === "omp" || resolvedProvider === "scient") {
    if (options.length === 0) return "";
    return (
      resolveSelectableModel(resolvedProvider, selectedModel, options) ??
      resolveAutomaticModel(resolvedProvider, options) ??
      ""
    );
  }
  return (
    resolveSelectableModel(resolvedProvider, selectedModel, options) ??
    getDefaultServerModel(providers, resolvedProvider)
  );
}

export function resolveAppModelSelectionForInstance(
  instanceId: ProviderInstanceId,
  settings: UnifiedSettings,
  providers: ReadonlyArray<ServerProvider>,
  selectedModel: string | null | undefined,
  resolutionOptions?: {
    readonly preserveUnavailableSelection?: boolean;
    readonly preserveHiddenSelection?: boolean;
    // SCIENT-FORK: keep a saved choice that Scient's curated default alone hides.
    readonly preserveCuratedSelection?: boolean;
  },
): string | null {
  const entry = deriveProviderInstanceEntries(providers).find(
    (candidate) => candidate.instanceId === instanceId,
  );
  if (!entry) return null;
  const options = getAppModelOptionsForInstance(
    settings,
    entry,
    resolutionOptions?.preserveUnavailableSelection || resolutionOptions?.preserveHiddenSelection
      ? selectedModel
      : null,
    {
      keepHiddenSelection: resolutionOptions?.preserveHiddenSelection === true,
      // SCIENT-FORK
      curatedSelection: resolutionOptions?.preserveCuratedSelection ? selectedModel : null,
    },
  );
  const resolvedSelection = resolveSelectableModel(entry.driverKind, selectedModel, options);
  if (resolvedSelection) {
    return resolvedSelection;
  }
  if (resolutionOptions?.preserveUnavailableSelection && hasRuntimeModelCatalog(entry.driverKind)) {
    const unavailableSelection = normalizeCustomModelSlug(selectedModel);
    const hiddenModels = readInstanceModelPreferences(
      settings,
      entry.instanceId,
      entry.driverKind,
      entry.models,
    ).hiddenModels;
    if (
      unavailableSelection &&
      !hiddenModels.includes(unavailableSelection) &&
      resolveSelectableModel(entry.driverKind, selectedModel, entry.models) === null &&
      !isRuntimeModelDefaultAlias(entry.driverKind, unavailableSelection) &&
      // SCIENT-FORK: a model the provider reports unavailable is not a catalog gap.
      !entry.models.some((model) => model.slug === unavailableSelection && model.unavailableReason)
    ) {
      return unavailableSelection;
    }
  }
  return options.length > 0
    ? resolveChatModelFromOptions(entry.driverKind, selectedModel, options)
    : null;
}

// New drafts carry the stored selection; capabilities resolve its raw options later.
export function resolveEffectiveDefaultModelSelection(
  settings: UnifiedSettings,
  providers: ReadonlyArray<ServerProvider>,
  selection: ModelSelection,
): ModelSelection {
  // SCIENT-FORK:START — a saved Antigravity 1.3 model ID shows as its 1.4 model and level.
  const provider = providers.find((entry) => entry.instanceId === selection.instanceId);
  const antigravity = provider && resolveAntigravityDraftSelection(selection, provider);
  if (antigravity) return antigravity;
  // SCIENT-FORK:END
  const model = resolveAppModelSelectionForInstance(
    selection.instanceId,
    settings,
    providers,
    selection.model,
    { preserveUnavailableSelection: true, preserveCuratedSelection: true }, // SCIENT-FORK
  );
  return model === null || model === selection.model ? selection : { ...selection, model };
}

export function defaultModelSelectionsAreMixed(
  clientSettings: ClientSettings,
  targets: ReadonlyArray<{
    projectId: ProjectId | null;
    settings: ServerSettings;
    providers: ReadonlyArray<ServerProvider>;
  }>,
): boolean {
  const selections = targets.map(({ projectId, settings, providers }) => {
    const stored = settings.defaultModelSelection;
    const selection =
      stored === null
        ? resolveProjectDefaultProviderModelSelection(providers, settings, projectId)
        : resolveDefaultProviderModelSelection(providers, stored);
    return {
      stored,
      effective: selection
        ? resolveEffectiveDefaultModelSelection(
            {
              ...clientSettings,
              ...settings,
              ...resolveModelPreferences(settings, clientSettings),
            },
            providers,
            selection,
          )
        : null,
    };
  });
  return selections.some((selection) => !Equal.equals(selection, selections[0]));
}

export function getCustomModelOptionsByInstance(
  settings: UnifiedSettings,
  providers: ReadonlyArray<ServerProvider>,
  selectedInstanceId?: ProviderInstanceId | null,
  selectedModel?: string | null,
  listOptions?: { readonly keepHiddenSelection?: boolean },
): ReadonlyMap<ProviderInstanceId, ReadonlyArray<ModelEsque>> {
  const out = new Map<ProviderInstanceId, ReadonlyArray<ModelEsque>>();
  for (const entry of deriveProviderInstanceEntries(providers)) {
    out.set(
      entry.instanceId,
      getAppModelOptionsForInstance(
        settings,
        entry,
        entry.instanceId === selectedInstanceId ? selectedModel : null,
        // SCIENT-FORK: a saved choice stays listed when only a curated default hides it.
        {
          ...listOptions,
          curatedSelection: entry.instanceId === selectedInstanceId ? selectedModel : null,
        },
      ),
    );
  }
  return out;
}

function getTextGenerationModelOptionsForInstance(
  settings: UnifiedSettings,
  entry: ProviderInstanceEntry,
  selectedModel?: string | null,
  curatedSelection?: string | null, // SCIENT-FORK
): AppModelOption[] {
  const unsupported = new Set(
    entry.models
      .filter((model) => model.supportsTextGeneration === false)
      .map((model) => model.slug),
  );
  // Filter after custom entries are rebuilt so a display-name override cannot restore a model.
  return getAppModelOptionsForInstance(settings, entry, selectedModel, {
    curatedSelection, // SCIENT-FORK
  }).filter((option) => !unsupported.has(option.slug));
}

export function getTextGenerationModelOptionsByInstance(
  settings: UnifiedSettings,
  providers: ReadonlyArray<ServerProvider>,
  selectedInstanceId?: ProviderInstanceId | null,
  selectedModel?: string | null,
): ReadonlyMap<ProviderInstanceId, ReadonlyArray<ModelEsque>> {
  return new Map(
    deriveProviderInstanceEntries(
      providers.filter((provider) => provider.supportsTextGeneration !== false),
    ).map((entry) => [
      entry.instanceId,
      getTextGenerationModelOptionsForInstance(
        settings,
        entry,
        entry.instanceId === selectedInstanceId ? selectedModel : null,
        entry.instanceId === selectedInstanceId ? selectedModel : null, // SCIENT-FORK
      ),
    ]),
  );
}

// SCIENT-FORK:START
/**
 * A dedicated model's first value: the default text-generation selection when `usable` accepts
 * it, else the first accepted provider default, then other listed generation model, environment
 * by environment with its own settings (the shown environment's first).
 */
export function dedicatedModelSeed(
  catalogs: ReadonlyArray<{
    readonly settings: UnifiedSettings;
    readonly providers: ReadonlyArray<ServerProvider>;
  }>,
  defaultSelection: ModelSelection,
  usable: (selection: ModelSelection) => boolean,
): ModelSelection {
  if (defaultSelection.model !== "" && usable(defaultSelection)) return defaultSelection;
  for (const { settings, providers } of catalogs) {
    const providerDefaults = providers.map((provider) =>
      resolveAppModelSelectionState(settings, [provider]),
    );
    const listed = [...getTextGenerationModelOptionsByInstance(settings, providers)].flatMap(
      ([instanceId, options]) =>
        options.flatMap((option) =>
          option.isUnavailable ? [] : [createModelSelection(instanceId, option.slug)],
        ),
    );
    const seed = [...providerDefaults, ...listed].find(
      (candidate) => candidate.model !== "" && usable(candidate),
    );
    if (seed !== undefined) return seed;
  }
  return defaultSelection;
}
// SCIENT-FORK:END

export function selectsPlanAgent(options: ModelSelection["options"]): boolean {
  return options?.some((option) => option.id === "agent" && option.value === "plan") ?? false;
}

export function resolveAppModelSelectionState(
  settings: UnifiedSettings,
  providers: ReadonlyArray<ServerProvider>,
  // Project-scoped entries; snapshots alone carry only the environment's enabled flag.
  scopedEntries?: ReadonlyArray<ProviderInstanceEntry>,
): ModelSelection {
  const selection = settings.textGenerationModelSelection ?? {
    instanceId: DEFAULT_TEXT_GENERATION_INSTANCE_ID,
    model: DEFAULT_TEXT_GENERATION_MODEL,
  };
  const provider = resolveTextGenerationProvider(
    selection.instanceId,
    scopedEntries
      ? providers.filter((candidate) =>
          scopedEntries.some(
            (scoped) => scoped.instanceId === candidate.instanceId && scoped.enabled,
          ),
        )
      : providers,
  );
  const entry = provider && deriveProviderInstanceEntries([provider])[0];
  const selectedEntry = entry?.instanceId === selection.instanceId ? entry : undefined;
  if (entry) {
    const selectedModel = selectedEntry ? selection.model : null;
    // Use the cheap generation default; the catalog default is the expensive chat flagship.
    // SCIENT-FORK: a saved model hidden only by a curated default stays selected.
    const options = getTextGenerationModelOptionsForInstance(settings, entry, null, selectedModel);
    // SCIENT-FORK:START — the catalog fallback prefers models the person didn't hide.
    const personHidden = hasCuratedModelDefaults(entry.driverKind)
      ? (settings.providerModelPreferences?.[entry.instanceId]?.hiddenModels ?? [])
      : [];
    const rawCandidates = entry.models.filter(
      (model) => model.supportsTextGeneration !== false && !model.unavailableReason,
    );
    // SCIENT-FORK:END
    const model =
      resolveSelectableModel(entry.driverKind, selectedModel, options) ??
      resolveSelectableModel(
        entry.driverKind,
        DEFAULT_TEXT_GENERATION_MODEL_BY_PROVIDER[entry.driverKind],
        options,
      ) ??
      // SCIENT-FORK:START — Scient's automatic pick ranks the generation options first.
      (options.length > 0 ? resolveAutomaticModel(entry.driverKind, options) : undefined) ??
      // SCIENT-FORK:END
      options.find((option) => option.isDefault)?.slug ??
      options[0]?.slug ??
      // SCIENT-FORK:START — an unavailable model is never picked, and a native agent picks only
      // from the models it shows, so one its curated defaults hide is never chosen. Another
      // curated driver prefers a model only its defaults hide over one the person hid.
      (entry.driverKind === "pi" || entry.driverKind === "omp" || entry.driverKind === "scient"
        ? undefined
        : (rawCandidates.find((model) => !personHidden.includes(model.slug)) ?? rawCandidates[0])
            ?.slug) ??
      // SCIENT-FORK:END
      // SCIENT-FORK:START — Native agent automatic markers are resolved from a discovered
      // catalog. Do not render one as a selectable native model before discovery succeeds.
      (entry.driverKind === "pi" ||
      entry.driverKind === "omp" ||
      entry.driverKind === "scient" ||
      (entry.models.length > 0 && entry.models.every((model) => model.unavailableReason))
        ? undefined
        : DEFAULT_TEXT_GENERATION_MODEL_BY_PROVIDER[entry.driverKind]);
    // SCIENT-FORK:END
    if (!model) {
      return createModelSelection(entry.instanceId, "", []);
    }
    const provider = entry.driverKind;
    const { modelOptionsForDispatch } = getComposerProviderState({
      provider,
      model,
      models: entry.models,
      modelOptions: selectedEntry ? selection.options : undefined,
      includePlanAgent: selectsPlanAgent(selection.options),
    });

    return createModelSelection(entry.instanceId, model, modelOptionsForDispatch);
  }

  return NO_PROVIDER_MODEL_SELECTION;
}
