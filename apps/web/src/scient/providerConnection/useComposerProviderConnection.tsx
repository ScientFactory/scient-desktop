import { msg, useGT } from "gt-react";
import type {
  EnvironmentId,
  ModelSelection,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderRuntimeSummary,
} from "@t3tools/contracts";
import type { UnifiedSettings } from "@t3tools/contracts/settings";
import { useEffect, useLayoutEffect, useState } from "react";

import { useComposerDraftStore, type ComposerThreadTarget } from "../../composerDraftStore";
import type { ProviderInstanceEntry } from "../../providerInstances";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { ComposerProviderUpdateFooter } from "./ComposerProviderUpdateFooter";
import { ProviderLifecycleSetupSurface } from "./ProviderOnboardingPicker";
import { scientAgentSignedOutAccount } from "./scientAgentAccountList";
import {
  activeProviderRuntimeUpdateOperation,
  composerNamesProviderToReconnect,
  shouldShowProviderLifecycleSetupInComposer,
} from "./providerConnectionPresentation";
import {
  currentOptimisticProviderValue,
  type OptimisticProviderValue,
} from "./optimisticProviderValue";
import { m, type MessageResolver } from "~/i18n/messages";

type ModelDisabledReason = (instanceId: ProviderInstanceId, model: string) => string | null;

/**
 * The composer's view of the selected provider's managed runtime: an update
 * the user just started (held optimistically until the snapshot catches up),
 * whether sends must wait for it, and whether the provider needs connecting
 * before it can run a turn.
 */
export function useComposerProviderRuntimeUpdate(input: {
  readonly environmentId: EnvironmentId;
  readonly selectedProviderEntry: ProviderInstanceEntry | undefined;
  readonly selectedInstanceId: ProviderInstanceId;
  readonly selectedModel: string;
  readonly lockedProvider: ProviderDriverKind | null;
  /** The instance the draft, thread or project chose, before any automatic pick. */
  readonly requestedInstanceId: ProviderInstanceId | null | undefined;
  readonly getModelDisabledReason: ModelDisabledReason;
}) {
  const { selectedProviderEntry, selectedInstanceId, lockedProvider, getModelDisabledReason } =
    input;
  useObserveProviderPick(input.environmentId, selectedProviderEntry);
  const gt = useGT();
  const [localRuntimeUpdate, setLocalRuntimeUpdate] =
    useState<OptimisticProviderValue<ProviderRuntimeSummary> | null>(null);
  const [preparingRuntimeUpdateInstanceId, setPreparingRuntimeUpdateInstanceId] =
    useState<ProviderInstanceId | null>(null);
  const optimisticRuntimeUpdate = selectedProviderEntry
    ? currentOptimisticProviderValue(localRuntimeUpdate, selectedProviderEntry.snapshot)
    : null;
  const selectedProviderRuntime =
    optimisticRuntimeUpdate ?? selectedProviderEntry?.snapshot.connection?.runtime;
  const activeSelectedProviderRuntimeUpdate =
    activeProviderRuntimeUpdateOperation(selectedProviderRuntime);
  const selectedProviderIsUpdating =
    preparingRuntimeUpdateInstanceId === selectedInstanceId ||
    activeSelectedProviderRuntimeUpdate !== null;
  const selectedProviderUpdateLabel = selectedProviderEntry
    ? gt`Updating ${{ provider: selectedProviderEntry.displayName }}…`
    : gt`Updating provider…`;
  const providerRuntimeUpdateSendDisabledReason = selectedProviderIsUpdating
    ? selectedProviderEntry
      ? gt`${{ provider: selectedProviderEntry.displayName }} is updating.`
      : gt`Provider is updating.`
    : null;
  const getComposerModelDisabledReason = (instanceId: ProviderInstanceId, model: string) =>
    instanceId === selectedInstanceId && providerRuntimeUpdateSendDisabledReason
      ? providerRuntimeUpdateSendDisabledReason
      : getModelDisabledReason(instanceId, model);
  // One Scient Agent holds many model accounts; the selected model's own may have signed out.
  const reconnectAccount = scientAgentSignedOutAccount(
    selectedProviderEntry?.snapshot,
    input.selectedModel,
  );
  const selectedProviderNeedsConnection =
    selectedProviderEntry !== undefined &&
    (reconnectAccount !== undefined ||
      shouldShowProviderLifecycleSetupInComposer(
        selectedProviderEntry.snapshot,
        selectedProviderRuntime,
      ));
  // A signed-out model account, or a provider the new chat chose, is named before a send fails.
  const reconnectProviderEntry =
    selectedProviderEntry !== undefined &&
    (reconnectAccount !== undefined ||
      composerNamesProviderToReconnect(selectedProviderEntry.snapshot, {
        lockedToProvider: lockedProvider !== null,
        requested: input.requestedInstanceId === selectedProviderEntry.instanceId,
      }))
      ? selectedProviderEntry
      : undefined;
  return {
    setLocalRuntimeUpdate,
    preparingRuntimeUpdateInstanceId,
    setPreparingRuntimeUpdateInstanceId,
    providerRuntimeUpdateSendDisabledReason,
    getComposerModelDisabledReason,
    selectedProviderNeedsConnection,
    reconnectProviderEntry,
    reconnectAccount,
    /** Model picker trigger props while the selected provider updates. */
    modelPickerUpdateStatusProps: selectedProviderIsUpdating
      ? {
          statusLabel: selectedProviderUpdateLabel,
          triggerAriaLabel: selectedProviderEntry
            ? gt`${{ provider: selectedProviderEntry.displayName }} update in progress`
            : gt`Provider update in progress`,
        }
      : {},
  };
}

/** Tells the server Scient Agent was picked; it records how ready it was, once per installation. */
function useObserveProviderPick(
  environmentId: EnvironmentId,
  entry: ProviderInstanceEntry | undefined,
) {
  const observePick = useAtomCommand(serverEnvironment.observeProviderRuntimePick, {
    reportFailure: false,
  });
  const pickedInstanceId = entry?.snapshot.driver === "scient" ? entry.instanceId : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports a selection to the server's analytics
  useEffect(() => {
    if (pickedInstanceId === null) return;
    void observePick({ environmentId, input: { instanceId: pickedInstanceId } });
  }, [environmentId, observePick, pickedInstanceId]);
}

/**
 * Translate a historical Antigravity family selection on the composer draft
 * into one of the selected instance's live variants.
 */
export function useReconcileAntigravityComposerSelection(input: {
  readonly composerDraftTarget: ComposerThreadTarget;
  readonly selectedProviderEntry: ProviderInstanceEntry | undefined;
  readonly hasStartedModelSession: boolean;
  readonly fallbackModelSelection: ModelSelection | null | undefined;
  readonly draftActiveProvider: ProviderInstanceId | null | undefined;
  readonly draftModelSelectionByProvider: Partial<Record<ProviderInstanceId, ModelSelection>>;
  readonly providerModelPreferences: UnifiedSettings["providerModelPreferences"];
}): void {
  const {
    composerDraftTarget,
    selectedProviderEntry,
    hasStartedModelSession,
    fallbackModelSelection,
    draftActiveProvider,
    draftModelSelectionByProvider,
    providerModelPreferences,
  } = input;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reconciles the composer draft store's provider and model selection with the connected provider
  useLayoutEffect(() => {
    if (!selectedProviderEntry) return;
    if (draftActiveProvider && draftActiveProvider !== selectedProviderEntry.instanceId) return;
    const source =
      draftModelSelectionByProvider[selectedProviderEntry.instanceId] ?? fallbackModelSelection;
    if (!source) return;
    useComposerDraftStore.getState().reconcileAntigravityDraftSelection({
      threadRef: composerDraftTarget,
      provider: selectedProviderEntry.snapshot,
      hasStartedSession: hasStartedModelSession,
      fallbackSelection: fallbackModelSelection,
      hiddenModels: providerModelPreferences[selectedProviderEntry.instanceId]?.hiddenModels,
    });
  }, [
    composerDraftTarget,
    selectedProviderEntry,
    hasStartedModelSession,
    fallbackModelSelection,
    draftActiveProvider,
    draftModelSelectionByProvider,
    providerModelPreferences,
  ]);
}

/** Inline setup inside the model picker for providers that can be set up. */
export function createComposerProviderSetupRenderers(environmentId: EnvironmentId) {
  const isProviderSetupAvailable = (entry: ProviderInstanceEntry) =>
    entry.enabled && entry.isAvailable;
  const renderProviderSetup = (entry: ProviderInstanceEntry) => (
    <ProviderLifecycleSetupSurface environmentId={environmentId} entry={entry} />
  );
  return { isProviderSetupAvailable, renderProviderSetup };
}

/** The model picker footer that offers and tracks a managed runtime update. */
export function createComposerProviderUpdateFooter(input: {
  readonly environmentId: EnvironmentId;
  readonly environmentUnavailable: { readonly label: string } | null;
  readonly runtimeUpdate: Pick<
    ReturnType<typeof useComposerProviderRuntimeUpdate>,
    | "preparingRuntimeUpdateInstanceId"
    | "setPreparingRuntimeUpdateInstanceId"
    | "setLocalRuntimeUpdate"
  >;
  /** Components pass `useMessages()`. */
  readonly resolve?: MessageResolver;
}) {
  const { environmentId, environmentUnavailable } = input;
  const resolve = input.resolve ?? m;
  const {
    preparingRuntimeUpdateInstanceId,
    setPreparingRuntimeUpdateInstanceId,
    setLocalRuntimeUpdate,
  } = input.runtimeUpdate;
  // The server stages an update while turns run and switches runtimes only
  // once the provider is idle, so a running turn does not block starting one.
  const providerUpdateDisabledReason =
    environmentUnavailable !== null
      ? resolve(msg("Available when this environment reconnects."))
      : undefined;
  return (entry: ProviderInstanceEntry) => (
    <ComposerProviderUpdateFooter
      key={entry.instanceId}
      environmentId={environmentId}
      entry={entry}
      {...(preparingRuntimeUpdateInstanceId !== null &&
      preparingRuntimeUpdateInstanceId !== entry.instanceId
        ? { disabledReason: resolve(msg("Another provider update is being prepared.")) }
        : providerUpdateDisabledReason
          ? { disabledReason: providerUpdateDisabledReason }
          : {})}
      onPreparingChange={(isPreparing) => {
        setPreparingRuntimeUpdateInstanceId(isPreparing ? entry.instanceId : null);
      }}
      onUpdateStarted={(provider) => {
        const runtime = provider.connection?.runtime;
        if (runtime) {
          setLocalRuntimeUpdate({ baseProvider: entry.snapshot, value: runtime });
        }
      }}
    />
  );
}
