import {
  isProviderTextGenerationCapable,
  type ModelSelection,
  type ProjectId,
  type ServerProvider,
} from "@t3tools/contracts";
import type { UnifiedSettings } from "@t3tools/contracts/settings";
import {
  getTextGenerationModelOptionsByInstance,
  resolveAppModelSelectionState,
} from "~/modelSelection";
import {
  applyProviderInstanceSettings,
  deriveProviderInstanceEntries,
  NO_PROVIDER_MODEL_SELECTION,
} from "~/providerInstances";

export function resolvePodcastWriter(
  settings: UnifiedSettings,
  providers: readonly ServerProvider[],
  projectId: ProjectId,
  writer: ModelSelection | undefined,
  chatModel: ModelSelection | null | undefined,
) {
  const capable = providers.filter(
    (provider) =>
      provider.supportsPodcastTextGeneration === true && isProviderTextGenerationCapable(provider),
  );
  const available = applyProviderInstanceSettings(
    deriveProviderInstanceEntries(capable),
    settings,
    projectId,
  ).filter((entry) => entry.enabled && entry.isAvailable && entry.installed);
  const options = getTextGenerationModelOptionsByInstance(settings, capable);
  const writerOptions = new Map(
    available.flatMap(({ instanceId }) => {
      const models = options.get(instanceId)?.filter((option) => !option.isUnavailable);
      return models?.length ? [[instanceId, models] as const] : [];
    }),
  );
  const writerEntries = available.filter((entry) => writerOptions.has(entry.instanceId));
  const applicable = (selection: ModelSelection | null | undefined) =>
    selection &&
    writerOptions.get(selection.instanceId)?.some(({ slug }) => slug === selection.model)
      ? selection
      : undefined;
  const model =
    applicable(writer) ??
    applicable(chatModel) ??
    applicable(resolveAppModelSelectionState(settings, capable, writerEntries)) ??
    NO_PROVIDER_MODEL_SELECTION;
  return { model, writerEntries, writerOptions };
}
