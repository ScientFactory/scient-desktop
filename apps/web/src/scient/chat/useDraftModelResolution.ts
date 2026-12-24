import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { ServerSettings } from "@t3tools/contracts/settings";
import {
  type LegacyProjectSettingsFields,
  resolveProjectSettings,
} from "@t3tools/shared/projectSettings";
import {
  newThreadFallbackInstanceIds,
  resolveNewThreadModelSelection,
  usageEvaluationDeadlines,
} from "@t3tools/shared/usageLimits";

import { useComposerDraftStore } from "~/composerDraftStore";
import { useNowAfterDeadlines } from "~/hooks/useDeadline";
import { resolveProjectDefaultProviderModelSelection } from "~/providerInstances";

const EMPTY_DEADLINES: ReadonlyArray<number> = [];

function isSameModel(a: ModelSelection | null, b: ModelSelection | null): boolean {
  return a !== null && b !== null && a.instanceId === b.instanceId && a.model === b.model;
}

/**
 * The model a draft starts on. T3 resolves the project's default and swaps in the fallback model
 * at a usage limit. Scient adds the project's own fallback, an automatic alternative when none is
 * set, and three cases that keep the reader's choice: a sticky provider skips the implicit
 * default, an explicit pick is never replaced, and a model carried from another thread stands.
 */
export function useDraftModelResolution(input: {
  readonly draftThread: { readonly projectId: ProjectId | null } | null;
  readonly project: (LegacyProjectSettingsFields & { readonly id: ProjectId }) | null;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly settings: ServerSettings;
  readonly composerSelection: ModelSelection | null;
  readonly composerSelectionExplicit: boolean;
}) {
  const { draftThread, project, providers, settings, composerSelection } = input;
  const stickyActiveProvider = useComposerDraftStore((store) => store.stickyActiveProvider);
  const projectSettings = draftThread
    ? resolveProjectSettings(settings, project?.id ?? null, project ?? undefined).settings
    : null;
  const defaultSelection = projectSettings?.defaultModelSelection ?? null;
  const fallbackSelection = projectSettings?.fallbackModelSelection ?? null;
  const implicitDefaultSelection =
    draftThread && defaultSelection === null && stickyActiveProvider === null
      ? resolveProjectDefaultProviderModelSelection(providers, settings, draftThread.projectId)
      : null;
  const resolvedDefaultSelection = defaultSelection ?? implicitDefaultSelection;
  const explicitSelection = input.composerSelectionExplicit ? composerSelection : null;
  const resetDeadlines = (() => {
    if (!draftThread || !resolvedDefaultSelection || explicitSelection !== null) {
      return EMPTY_DEADLINES;
    }
    const deadlines: number[] = [];
    // The quota of every instance the automatic search may pick can change the start model.
    for (const instanceId of [
      resolvedDefaultSelection.instanceId,
      ...newThreadFallbackInstanceIds(fallbackSelection, providers),
    ]) {
      const provider = providers.find((entry) => entry.instanceId === instanceId);
      for (const window of provider?.usageLimits?.windows ?? []) {
        if ((window.usedPercent ?? 0) < 100 || !window.resetsAt) continue;
        const resetsAtMs = Date.parse(window.resetsAt);
        if (Number.isFinite(resetsAtMs)) deadlines.push(resetsAtMs);
      }
      // The evaluation also changes when a reading goes stale or any window resets.
      deadlines.push(...usageEvaluationDeadlines(provider));
    }
    return deadlines;
  })();
  const now = useNowAfterDeadlines(resetDeadlines);
  const resolution = draftThread
    ? resolveNewThreadModelSelection({
        defaultSelection: resolvedDefaultSelection,
        explicitSelection,
        fallbackSelection,
        providers,
        settings,
        projectId: draftThread.projectId,
        now,
      })
    : null;
  // A carried model from another thread on an unconfigured-default project stands rather than
  // being replaced by an unrelated provider's implicit-default fallback.
  const hasCarriedSelection =
    defaultSelection === null &&
    composerSelection !== null &&
    resolution?.fallback != null &&
    !isSameModel(composerSelection, implicitDefaultSelection) &&
    !isSameModel(composerSelection, resolution.selection);
  return {
    draftDefaultModelSelection: defaultSelection,
    draftImplicitDefaultModelSelection: implicitDefaultSelection,
    draftFallback: resolution?.fallback && !hasCarriedSelection ? resolution : null,
  };
}
