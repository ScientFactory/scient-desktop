import { createModelSelection, pickModelSelection } from "@t3tools/shared/model";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { useGT } from "gt-react";
import { ProviderModelPicker } from "../../components/chat/ProviderModelPicker";
import { TraitsPicker } from "../../components/chat/TraitsPicker";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { getTextGenerationModelOptionsByInstance } from "../../modelSelection";
import { useEnvironmentProviders, usePrimaryEnvironmentId } from "../../state/environments";
import { useTextGenerationTargets } from "../../textGenerators";

type Props = {
  selection: ModelSelection | undefined;
  label?: string;
  providerOnly?: boolean;
  onChange: (selection: ModelSelection) => void;
};

// Correcting a transcript needs only reasoning and speed, not an agent or a context window.
const chatOnlyOptions = new Set(["agent", "contextWindow"]);
type PickerModel = Parameters<typeof TraitsPicker>[0]["models"][number];
const correctionTraits = (model: PickerModel): PickerModel =>
  model.capabilities?.optionDescriptors
    ? {
        ...model,
        capabilities: {
          ...model.capabilities,
          optionDescriptors: model.capabilities.optionDescriptors.filter(
            ({ id }) => !chatOnlyOptions.has(id),
          ),
        },
      }
    : model;

export function CorrectionModelPicker(props: Props) {
  const environmentId = usePrimaryEnvironmentId();
  return environmentId ? (
    <EnvironmentCorrectionModelPicker {...props} environmentId={environmentId} />
  ) : null;
}

function EnvironmentCorrectionModelPicker({
  selection,
  onChange,
  environmentId,
  label,
  providerOnly,
}: Props & { environmentId: EnvironmentId }) {
  const gt = useGT();
  const settings = useEnvironmentSettings(environmentId);
  const providersByEnvironment = useEnvironmentProviders();
  const providers = environmentId ? (providersByEnvironment.get(environmentId) ?? []) : [];
  const selected = selection ?? settings.textGenerationModelSelection;
  const targets = useTextGenerationTargets({
    environmentId,
    settings,
    providers: providers.filter((provider) => provider.supportsTextGeneration !== false),
    projectId: null,
    selections: [selected],
  });
  const pickerLabel = label ?? gt`Correction model`;
  const instanceEntry = targets.entries.find((entry) => entry.instanceId === selected.instanceId);
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
      <span>{pickerLabel}</span>
      <span className="flex items-center gap-1">
        <ProviderModelPicker
          environmentId={environmentId}
          activeInstanceId={selected.instanceId}
          model={selected.model}
          lockedProvider={null}
          instanceEntries={
            providerOnly
              ? targets.entries.filter((entry) =>
                  providers.some(({ instanceId }) => entry.instanceId === instanceId),
                )
              : targets.entries
          }
          modelOptionsByInstance={getTextGenerationModelOptionsByInstance(
            settings,
            targets.providers,
            selected.instanceId,
            selected.model,
          )}
          {...(label && !selection ? { triggerLabel: label } : {})}
          triggerAriaLabel={pickerLabel}
          onInstanceModelChange={(instanceId, model) =>
            onChange(pickModelSelection(selected, instanceId, model))
          }
        />
        {/* Reasoning effort and speed, where the model offers them. */}
        {instanceEntry && (
          <TraitsPicker
            provider={instanceEntry.driverKind}
            models={instanceEntry.models.map(correctionTraits)}
            model={selected.model}
            modelOptions={selected.options ?? []}
            allowPromptInjectedEffort={false}
            onModelOptionsChange={(options) =>
              onChange(createModelSelection(selected.instanceId, selected.model, options))
            }
          />
        )}
      </span>
    </div>
  );
}
