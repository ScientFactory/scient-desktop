import { isProviderTextGenerationCapable, type ServerProvider } from "@t3tools/contracts/server";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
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
  // A selection's own model stays listed when only Scient's curated default hides it.
  const usableOptions = (selection: ModelSelection | null | undefined) => {
    const options = getTextGenerationModelOptionsByInstance(
      settings,
      capable,
      selection?.instanceId,
      selection?.model,
    );
    return new Map(
      available.flatMap(({ instanceId }) => {
        const models = options.get(instanceId)?.filter((option) => !option.isUnavailable);
        return models?.length ? [[instanceId, models] as const] : [];
      }),
    );
  };
  const entriesWith = (options: ReadonlyMap<string, unknown>) =>
    available.filter((entry) => options.has(entry.instanceId));
  const applicable = (selection: ModelSelection | null | undefined) =>
    selection &&
    usableOptions(selection)
      .get(selection.instanceId)
      ?.some(({ slug }) => slug === selection.model)
      ? selection
      : undefined;
  const model =
    applicable(writer) ??
    applicable(chatModel) ??
    applicable(
      resolveAppModelSelectionState(
        settings,
        capable,
        entriesWith(usableOptions(settings.textGenerationModelSelection)),
      ),
    ) ??
    NO_PROVIDER_MODEL_SELECTION;
  // The picker lists the writer in use, even one only a curated default hides.
  const writerOptions = usableOptions(model === NO_PROVIDER_MODEL_SELECTION ? undefined : model);
  return { model, writerEntries: entriesWith(writerOptions), writerOptions };
}
