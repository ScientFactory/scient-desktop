import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderRuntimeSummary } from "@t3tools/contracts/providerLifecycle";
import type { ServerProvider } from "@t3tools/contracts/server";
import { useState } from "react";

import { ModelPickerProviderUpdateFooter } from "./ModelPickerProviderUpdateFooter";
import type { ProviderInstanceEntry } from "../../providerInstances";
import {
  currentOptimisticProviderValue,
  type OptimisticProviderValue,
} from "./optimisticProviderValue";
import { startReviewedProviderRuntimeAction } from "./providerLifecycleActions";
import {
  activeProviderRuntimeUpdateOperation,
  isActiveProviderRuntimeOperation,
} from "./providerConnectionPresentation";
import { useProviderLifecycleController } from "./useProviderLifecycleController";

export function canOfferComposerManagedRuntimeUpdate(entry: ProviderInstanceEntry): boolean {
  const runtime = entry.snapshot.connection?.runtime;
  // Includes a system runtime standing in for an installed private copy:
  // updating the private copy is how it gets selected again.
  return (
    (runtime?.source === "scient_managed" ||
      (runtime?.source === "system" && runtime.managedVersion !== null)) &&
    !isActiveProviderRuntimeOperation(runtime.operation) &&
    runtime.actions.includes("update")
  );
}

export function ComposerProviderUpdateFooter(props: {
  readonly environmentId: EnvironmentId;
  readonly entry: ProviderInstanceEntry;
  readonly disabledReason?: string | undefined;
  readonly onPreparingChange: (isPreparing: boolean) => void;
  readonly onUpdateStarted: (provider: ServerProvider) => void;
}) {
  const controller = useProviderLifecycleController({
    environmentId: props.environmentId,
    provider: props.entry.snapshot,
  });
  const [isStarting, setIsStarting] = useState(false);
  const [hasError, setHasError] = useState(false);
  const [localRuntimeUpdate, setLocalRuntimeUpdate] =
    useState<OptimisticProviderValue<ProviderRuntimeSummary> | null>(null);
  const runtime =
    currentOptimisticProviderValue(localRuntimeUpdate, props.entry.snapshot) ??
    props.entry.snapshot.connection?.runtime;
  const activeUpdate = activeProviderRuntimeUpdateOperation(runtime);

  if (!activeUpdate && !canOfferComposerManagedRuntimeUpdate(props.entry)) return null;

  const startUpdate = async () => {
    if (isStarting || props.disabledReason) return;
    setHasError(false);
    setIsStarting(true);
    props.onPreparingChange(true);
    let actionFailure: { readonly cause: unknown } | undefined;
    try {
      try {
        const provider = await startReviewedProviderRuntimeAction(controller, "update");
        const startedRuntime = provider.connection?.runtime;
        if (startedRuntime) {
          setLocalRuntimeUpdate({ baseProvider: props.entry.snapshot, value: startedRuntime });
        }
        props.onUpdateStarted(provider);
      } catch {
        setHasError(true);
      }
    } catch (cause) {
      actionFailure = { cause };
    }
    props.onPreparingChange(false);
    setIsStarting(false);
    if (actionFailure) throw actionFailure.cause;
  };

  return (
    <ModelPickerProviderUpdateFooter
      displayName={props.entry.displayName}
      driverKind={props.entry.driverKind}
      accentColor={props.entry.accentColor}
      disabled={Boolean(props.disabledReason)}
      {...(props.disabledReason ? { disabledReason: props.disabledReason } : {})}
      isStarting={isStarting}
      isUpdating={activeUpdate !== null}
      isWaitingForIdle={activeUpdate?.waitingForIdle === true}
      hasError={hasError}
      onUpdate={() => void startUpdate()}
    />
  );
}
