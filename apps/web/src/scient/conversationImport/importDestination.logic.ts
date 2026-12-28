import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { OrchestrationProjectShell } from "@t3tools/contracts/orchestrationProject";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerConfig } from "@t3tools/contracts/server";
import type { UnifiedSettings } from "@t3tools/contracts/settings";
import {
  resolveProjectSettings,
  type LegacyProjectSettingsFields,
} from "@t3tools/shared/projectSettings";

import { resolveComposerProviderSelection } from "../../components/ChatView.logic";
import { deriveEffectiveComposerModelState } from "../../composerDraftStore";
import { resolveNewThreadModelSelectionOverride } from "../../lib/chatThreadActions";
import { sortThreads, type ThreadSortInput } from "@t3tools/client-runtime/state/thread-sort";
import {
  NO_PROVIDER_MODEL_SELECTION,
  providerInstanceEntriesFor,
  type ProviderInstanceEntry,
} from "../../providerInstances";
import { resolveAntigravityDraftSelection } from "../providerConnection/antigravityDraftSelection";

/**
 * Where an import goes and what continues it: the project (the one in view
 * by default) and the model a new chat there would open on.
 */

type ImportProject = Pick<OrchestrationProjectShell, "id"> & LegacyProjectSettingsFields;

/** The composer's remembered model choices, which every new draft starts from. */
export interface StickyModelSelection {
  readonly modelSelectionByProvider: Partial<Record<ProviderInstanceId, ModelSelection>>;
  readonly activeProvider: ProviderInstanceId | null;
}

/**
 * Resolve the destination project's model through the same sticky selection, new-thread overrides,
 * and composer resolution as an ordinary new draft; otherwise import can choose a different
 * provider.
 */
export function newChatModelSelection(input: {
  /** The environment's provider statuses; undefined while it is not connected. */
  readonly providers: ServerConfig["providers"] | undefined;
  readonly settings: UnifiedSettings;
  readonly project: ImportProject | null;
  /** What a new thread carries from the chat in view (`readCarriedModelSelection`). */
  readonly carrySelection: ModelSelection | null;
  readonly sticky: StickyModelSelection;
}): ModelSelection | null {
  const { providers, settings, project, sticky } = input;
  if (providers === undefined || project === null) return null;
  const projectDefault =
    resolveProjectSettings(settings, project.id, project).settings.defaultModelSelection ?? null;
  const override = resolveNewThreadModelSelectionOverride({
    projectDefaultSelection: projectDefault,
    carrySelection: input.carrySelection,
    // The import's thread is always new, never the draft in view.
    carrySourceDraftId: null,
    destinationDraftId: "",
  });
  // `applyStickyState`, then `setModelSelection` with the override.
  const seeded = {
    modelSelectionByProvider:
      override === null
        ? sticky.modelSelectionByProvider
        : { ...sticky.modelSelectionByProvider, [override.instanceId]: override },
    activeProvider: override?.instanceId ?? sticky.activeProvider,
  };
  // A draft thread's own selection, as the chat view builds it.
  const threadModelSelection = projectDefault ?? NO_PROVIDER_MODEL_SELECTION;
  const entries = providerInstanceEntriesFor(providers, settings, project.id);
  const { selectedProviderEntry } = resolveComposerProviderSelection({
    entries,
    candidateInstanceIds: [
      seeded.activeProvider,
      threadModelSelection.instanceId,
      projectDefault?.instanceId,
    ],
    lockedProvider: null,
    lockedInstanceId: null,
  });
  if (selectedProviderEntry === undefined) return null;
  const draft = reconciledAntigravityDraft(
    seeded,
    selectedProviderEntry,
    threadModelSelection,
    settings,
  );
  const { selectedModel } = deriveEffectiveComposerModelState({
    draft,
    // The import opens a new thread, so its seeded draft applies.
    threadStarted: false,
    providers,
    selectedProvider: selectedProviderEntry.driverKind,
    selectedInstanceId: selectedProviderEntry.instanceId,
    threadModelSelection,
    projectModelSelection: projectDefault,
    settings,
  });
  if (!selectedModel) return null;
  const drafted = draft.modelSelectionByProvider[selectedProviderEntry.instanceId];
  return drafted?.model === selectedModel
    ? drafted
    : { instanceId: selectedProviderEntry.instanceId, model: selectedModel };
}

type SeededDraft = {
  readonly modelSelectionByProvider: StickyModelSelection["modelSelectionByProvider"];
  readonly activeProvider: ProviderInstanceId | null;
};

/**
 * The composer's Antigravity step for a new draft
 * (`reconcileAntigravityDraftSelection`): a historical family slug, carried
 * or remembered, becomes this instance's live variant. An imported thread has
 * history, so the composer never takes this step for it later.
 */
function reconciledAntigravityDraft(
  draft: SeededDraft,
  entry: ProviderInstanceEntry,
  fallbackSelection: ModelSelection,
  settings: UnifiedSettings,
): SeededDraft {
  const instanceId = entry.instanceId;
  if (entry.driverKind !== "antigravity") return draft;
  if (draft.activeProvider && draft.activeProvider !== instanceId) return draft;
  const source = draft.modelSelectionByProvider[instanceId] ?? fallbackSelection;
  const next = resolveAntigravityDraftSelection(
    source,
    entry.snapshot,
    settings.providerModelPreferences[instanceId]?.hiddenModels,
  );
  return next === null
    ? draft
    : {
        activeProvider: instanceId,
        modelSelectionByProvider: { ...draft.modelSelectionByProvider, [instanceId]: next },
      };
}

/** A project, identified in the environment that holds it. */
export interface ImportProjectRef {
  readonly environmentId: EnvironmentId;
  readonly projectId: string;
}

/**
 * The project an import goes to unless the person picks another: the one in
 * view, else the one with the most recently active conversation, else the
 * first listed. Only projects in `available` qualify.
 */
export function defaultImportProject<
  P extends { readonly id: string; readonly environmentId: EnvironmentId },
>(input: {
  readonly available: ReadonlyArray<P>;
  readonly current: ImportProjectRef | null;
  readonly threads: ReadonlyArray<
    ThreadSortInput & {
      readonly id: string;
      readonly environmentId: EnvironmentId;
      readonly projectId: string | null;
      readonly archivedAt?: string | null;
    }
  >;
}): P | null {
  const find = (ref: ImportProjectRef | null) =>
    ref === null
      ? undefined
      : input.available.find(
          (project) => project.environmentId === ref.environmentId && project.id === ref.projectId,
        );
  const recent = sortThreads(
    input.threads.filter((thread) => thread.projectId !== null && !thread.archivedAt),
    "updated_at",
  )
    .map((thread) => find({ environmentId: thread.environmentId, projectId: thread.projectId! }))
    .find((project) => project !== undefined);
  return find(input.current) ?? recent ?? input.available[0] ?? null;
}
