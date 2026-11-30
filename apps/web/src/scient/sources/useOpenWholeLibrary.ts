import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";

import { toastManager } from "../../components/ui/toast";
import { stackedThreadToast } from "../../components/ui/toastHelpers";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { useScratchProject } from "../../hooks/useScratchProject";
import {
  initializeScientProjectForOpening,
  inspectScientProjectForOpening,
} from "../../lib/scientProjectInitialization";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { readPreparedConnection } from "../../state/session";
import { openWholeLibrary } from "./librarySourceRequest";

/**
 * Opens the whole personal Library beside a thread without a project, or one of its watches. The
 * Library lists through a Scient project folder and opens PDFs beside a thread; the scratch project
 * gives it both without borrowing one of the person's projects, so its folder is set up as a
 * Scient project first.
 */
export function useOpenWholeLibrary() {
  const gt = useGT();
  const router = useRouter();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const { scratchEnvironmentId, openScratchProject } = useScratchProject();
  const handleNewThread = useNewThreadHandler();
  const locationKey = () =>
    router.state.location.state.__TSR_key ??
    router.state.location.state.key ??
    router.state.location.href;
  return async (watchId?: string) => {
    // A navigation while the scratch folder is set up cancels the Library. Claiming the new-thread
    // navigation only once setup is done leaves the page's own navigation alone if setup fails.
    const clickedAt = locationKey();
    const environmentId = scratchEnvironmentId(primaryEnvironmentId);
    const prepared = environmentId === null ? null : readPreparedConnection(environmentId);
    if (environmentId === null || prepared === null) {
      toastManager.add(
        stackedThreadToast({
          type: "info",
          title: gt("The Library is not available yet"),
          description: gt("It opens once this computer's server is connected."),
        }),
      );
      return;
    }
    const project = await openScratchProject(environmentId, gt("Could not open the Library"));
    if (!project) return;
    try {
      const inspection = await inspectScientProjectForOpening(prepared, project.workspaceRoot);
      if (inspection.state !== "initialized" && inspection.canInitialize) {
        await initializeScientProjectForOpening({
          prepared,
          root: project.workspaceRoot,
          title: project.title,
        });
      }
    } catch (cause) {
      // The Library still opens and offers its own setup.
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt("Could not set up the Library"),
          description: cause instanceof Error ? cause.message : gt("Scient project setup failed."),
        }),
      );
    }
    if (locationKey() !== clickedAt) return;
    const started = await handleNewThread(scopeProjectRef(project.environmentId, project.id));
    if (!started) return;
    openWholeLibrary({
      threadRef: scopeThreadRef(project.environmentId, started.threadId),
      root: project.workspaceRoot,
      ...(watchId ? { watchId } : {}),
    });
  };
}
