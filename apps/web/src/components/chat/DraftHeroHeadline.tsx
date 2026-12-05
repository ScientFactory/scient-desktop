import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import type { ScopedProjectRef } from "@t3tools/contracts";
import { isTriagePrompt } from "@t3tools/shared/triagePrompt";
import { T } from "gt-react";
import { openCommandPalette } from "~/commandPaletteBus";
import { useComposerDraftStore, type DraftId } from "~/composerDraftStore";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { moveDraftToProject } from "~/lib/moveDraftToProject";
import { useProjectPicker } from "./ProjectPicker";
import { TriageDraftHero } from "./TriageDraftHero";

interface DraftHeroHeadlineProps {
  readonly draftId: DraftId | null;
  readonly activeProjectRef: ScopedProjectRef | null;
  readonly activeProjectTitle: string | null;
}

export function DraftHeroHeadline({
  draftId,
  activeProjectRef,
  activeProjectTitle,
}: DraftHeroHeadlineProps) {
  // A boolean, so typing in a draft does not re-render the hero.
  const isTriageDraftPrompt = useComposerDraftStore((store) =>
    draftId ? isTriagePrompt(store.getComposerDraft(draftId)?.prompt ?? "") : false,
  );
  const openProjectDraft = useNewThreadHandler();
  const draftTargetKey = () => {
    const session = draftId ? useComposerDraftStore.getState().getDraftSession(draftId) : null;
    return session
      ? `${session.environmentId}:${session.projectId}:${session.logicalProjectKey}`
      : null;
  };
  const selectProject = (project: EnvironmentProject) => {
    if (!draftId) {
      return;
    }
    if (!moveDraftToProject(draftId, project)) {
      void openProjectDraft(scopeProjectRef(project.environmentId, project.id));
    }
  };
  const { projectSelector, activeProject, environments, isScratchDraft, hasOptions } =
    useProjectPicker({
      activeProjectRef,
      activeProjectTitle,
      openAddProject: () => openCommandPalette({ open: "add-project", draftId }),
      onSelect: selectProject,
      getTargetKey: draftTargetKey,
    });
  if (activeProject && isScratchDraft && isTriageDraftPrompt) {
    const environment = environments.find(
      (entry) => entry.environmentId === activeProject.environmentId,
    );
    return (
      <TriageDraftHero
        machineLabel={environment?.label ?? null}
        serverVersion={environment?.serverConfig?.environment.serverVersion ?? null}
      />
    );
  }

  // SCIENT-FORK:START — one question, with the project chosen in a chip above the composer.
  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col">
      <h1 className="w-full text-center font-normal text-2xl text-foreground tracking-tight sm:text-3xl [@media(max-height:28rem)]:sr-only">
        {hasOptions ? <T>What should we work on?</T> : <T>Add a project to start</T>}
      </h1>
      <div className="mt-6 flex w-full min-w-0 items-center">{projectSelector}</div>
    </div>
  );
  // SCIENT-FORK:END
}
