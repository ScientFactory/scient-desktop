import { chooseSeparateModel } from "@t3tools/client-runtime/provider-instance-settings";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  isProviderCheckoutInvestigationCapable,
  type ServerProvider,
} from "@t3tools/contracts/server";
import {
  type ClientSettings,
  DEFAULT_SERVER_SETTINGS,
  type ServerSettings,
  type ServerSettingsPatch,
  textGeneratorForSelection,
  type UnifiedSettings,
} from "@t3tools/contracts/settings";
import * as Equal from "effect/Equal";
import { useGT } from "gt-react";

import { getClientSettings, mergeEnvironmentSettings } from "../../hooks/useSettings";
import {
  generationModelCandidates, // SCIENT-FORK
  getCustomModelOptionsByInstance,
  getTextGenerationModelOptionsByInstance,
} from "../../modelSelection";
import {
  applyProviderInstanceSettings,
  deriveProviderInstanceEntries,
  isProviderInstancePickerReady,
  providerInstanceEntriesFor, // SCIENT-FORK
  type ProviderInstanceEntry,
} from "../../providerInstances";
import {
  readEnvironmentProviders,
  useEnvironmentProvidersIgnoringCheckedAt,
} from "../../state/environments";
import type { ScopedSettingsTarget } from "./scopedSettings";
import { useSettingsScope } from "./SettingsScopeContext";

type ModelSettingKey = Extract<keyof ServerSettings, `${string}ModelSelection`>;

const isModelSettingKey = (key: string): key is ModelSettingKey => key.endsWith("ModelSelection");

function lacksModel(
  { settings, projectId }: ScopedSettingsTarget,
  providers: readonly ServerProvider[] | undefined,
  key: ModelSettingKey,
  { instanceId, model }: Pick<ModelSelection, "instanceId" | "model">,
  source: {
    readonly settings: Pick<ServerSettings, "textGenerators">;
    readonly driver: ProviderDriverKind | undefined;
  },
  clientSettings: ClientSettings,
): boolean {
  const textGeneration = key !== "defaultModelSelection" && key !== "fallbackModelSelection";
  if (textGeneration) {
    const shownGenerator = textGeneratorForSelection(source.settings, instanceId);
    const generator = textGeneratorForSelection(settings, instanceId);
    if (shownGenerator !== undefined || generator !== undefined) {
      // Only the shown environment's model list is loaded; elsewhere it must reach the same API.
      return (
        !generator?.enabled ||
        generator.kind !== shownGenerator?.kind ||
        generator.baseUrl !== shownGenerator.baseUrl
      );
    }
  }
  if (!providers) return false;
  const eligibleProviders =
    key === "reviewGuideModelSelection"
      ? providers.filter(isProviderCheckoutInvestigationCapable)
      : providers;
  const entry = applyProviderInstanceSettings(
    deriveProviderInstanceEntries(eligibleProviders),
    settings,
    projectId,
  ).find((option) => option.instanceId === instanceId);
  const optionsForInstance = textGeneration
    ? getTextGenerationModelOptionsByInstance
    : getCustomModelOptionsByInstance;
  const options = optionsForInstance(
    mergeEnvironmentSettings(settings, clientSettings),
    eligibleProviders,
    // SCIENT-FORK: saved models hidden by a curated default remain available.
    instanceId,
    model,
  ).get(instanceId);
  return (
    !entry?.enabled ||
    !entry.isAvailable ||
    (source.driver !== undefined && entry.driverKind !== source.driver) ||
    !options?.some((option) => option.slug === model && !option.isUnavailable)
  );
}

/** The targets that cannot run a model `patch` sets, read when it is saved. */
export function targetsLackingModel(
  targets: readonly ScopedSettingsTarget[],
  source: ScopedSettingsTarget,
  patch: ServerSettingsPatch,
): readonly ScopedSettingsTarget[] {
  return Object.keys(patch)
    .filter(isModelSettingKey)
    .flatMap((key) => {
      const { instanceId, model } = patch[key] ?? {};
      // A reset goes everywhere: a server without the default model falls back by itself.
      if (
        instanceId === undefined ||
        model === undefined ||
        Equal.equals(patch[key], DEFAULT_SERVER_SETTINGS[key])
      ) {
        return [];
      }
      const driver = readEnvironmentProviders(source.environmentId)?.find(
        (provider) => provider.instanceId === instanceId,
      )?.driver;
      return targets.filter((target) =>
        lacksModel(
          target,
          readEnvironmentProviders(target.environmentId),
          key,
          { instanceId, model },
          { settings: source.settings, driver },
          getClientSettings(),
        ),
      );
    });
}

/** `chooseSeparateModel` over the selected environments: `preferred`, then each ready provider's. */
export function separateModelSeed(input: {
  readonly key: ModelSettingKey;
  readonly targets: readonly ScopedSettingsTarget[];
  readonly source: ScopedSettingsTarget | null;
  readonly settings: UnifiedSettings;
  readonly providers: readonly ServerProvider[];
  readonly entries: readonly ProviderInstanceEntry[];
  readonly preferred: ModelSelection;
}): ModelSelection {
  const { key, targets, source, settings, providers, entries, preferred } = input;
  if (source === null) return preferred;
  // SCIENT-FORK:START — the writer can use a shared model hidden by curation in one catalog.
  const ready = (entries: readonly ProviderInstanceEntry[]) =>
    new Set(entries.filter(isProviderInstancePickerReady).map((entry) => entry.instanceId));
  const shown = ready(entries);
  const catalogs = [
    { settings, providers: providers.filter((provider) => shown.has(provider.instanceId)) },
  ];
  if (key === "sourceControlWriterModelSelection") {
    for (const target of targets) {
      if (target.environmentId === source.environmentId) continue;
      const available = readEnvironmentProviders(target.environmentId) ?? [];
      const enabled = ready(
        providerInstanceEntriesFor(available, target.settings, target.projectId),
      );
      catalogs.push({
        settings: mergeEnvironmentSettings(target.settings, settings),
        providers: available.filter(
          (provider) =>
            provider.supportsTextGeneration !== false && enabled.has(provider.instanceId),
        ),
      });
    }
  }
  return chooseSeparateModel({
    candidates: [preferred, ...generationModelCandidates(catalogs)],
    // SCIENT-FORK:END
    shownTarget: source,
    targetsLacking: (selection) => targetsLackingModel(targets, source, { [key]: selection }),
  });
}

/** Why no selected environment can run a model. Saving skips the ones that lack it. */
export function useScopedModelDisabledReason(
  key: ModelSettingKey,
  settings: UnifiedSettings,
  entries: readonly ProviderInstanceEntry[],
) {
  const gt = useGT();
  const { targets } = useSettingsScope();
  const providersByEnvironment = useEnvironmentProvidersIgnoringCheckedAt();
  return (instanceId: ProviderInstanceId, model: string): string | null => {
    const driver = entries.find((entry) => entry.instanceId === instanceId)?.driverKind;
    const first = targets[0];
    return first !== undefined &&
      targets.every((target) =>
        lacksModel(
          target,
          providersByEnvironment.get(target.environmentId),
          key,
          { instanceId, model },
          { settings, driver },
          settings,
        ),
      )
      ? gt`This model is unavailable on ${{ environment: first.label }}. Select that environment to choose its model separately.`
      : null;
  };
}
