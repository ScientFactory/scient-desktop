import {
  AuthOrchestrationOperateScope,
  sessionGrantsScope,
  type ScopedProjectRef,
} from "@t3tools/contracts";
import { T, useGT, plural, part } from "gt-react";
import { ArrowRightIcon } from "lucide-react";
import { lazy, Suspense, useState } from "react";

import { usePrimaryEnvironment } from "../../state/environments";
import { useEnvironmentSessionState } from "../../state/session";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { Button } from "../../components/ui/button";
import { Dialog, DialogPanel, DialogPopup, DialogTitle } from "../../components/ui/dialog";
import { toastManager } from "../../components/ui/toast";

// Merely visiting Settings or onboarding must not load or scan CLI history.
const ProjectImportStep = lazy(() =>
  import("../../components/onboarding/ProjectImportStep").then((module) => ({
    default: module.ProjectImportStep,
  })),
);

export function ScientProjectImportAction({ onImported }: { readonly onImported?: () => void }) {
  const gt = useGT();
  const environment = usePrimaryEnvironment();
  const session = useEnvironmentSessionState(environment?.environmentId ?? null);
  const openNewThread = useNewThreadHandler();
  const [open, setOpen] = useState(false);
  const [importing, setImporting] = useState(false);
  const canImport =
    environment !== null &&
    session.data !== null &&
    !session.hasError &&
    sessionGrantsScope(session.data, AuthOrchestrationOperateScope);

  const busy = canImport && importing;

  const finish = async (
    projectRef?: ScopedProjectRef,
    importWarning?: string,
    importedThreadCount = 0,
  ) => {
    if (projectRef !== undefined) {
      try {
        const opened = await openNewThread(projectRef);
        if (opened === null) return false;
        onImported?.();
      } catch {
        toastManager.add({
          type: "error",
          title: gt`Could not open the imported project`,
          description: gt`Your imported projects are still available in the sidebar.`,
        });
        return false;
      }
    }
    setOpen(false);
    if (importWarning) {
      toastManager.add({
        type: "warning",
        title: gt`Some history was not imported`,
        description: importWarning,
        timeout: 0,
      });
    } else if (importedThreadCount > 0) {
      toastManager.add({
        type: "success",
        title: gt`${plural({ count: importedThreadCount }, { one: part`Imported ${{ count: importedThreadCount }} thread`, other: part`Imported ${{ count: importedThreadCount }} threads` })}`,
      });
    }
    return true;
  };

  return (
    <>
      <Button
        disabled={!canImport}
        onClick={() => setOpen(true)}
        size="sm"
        type="button"
        variant="ghost-muted"
      >
        <T>Import projects and conversations</T>
        <ArrowRightIcon aria-hidden className="size-3.5 text-muted-foreground" />
      </Button>
      {open ? (
        <Dialog
          open
          onOpenChange={(nextOpen) => {
            if (!busy) setOpen(nextOpen);
          }}
        >
          <DialogPopup className="max-w-xl" showCloseButton={!busy}>
            <DialogTitle className="sr-only">
              <T>Import projects and conversations</T>
            </DialogTitle>
            <DialogPanel aria-busy={busy}>
              {canImport ? (
                <Suspense
                  fallback={
                    <p role="status">
                      <T>Loading import…</T>
                    </p>
                  }
                >
                  <ProjectImportStep
                    key={environment.environmentId}
                    environmentId={environment.environmentId}
                    machineLabel={environment.label}
                    onBack={() => setOpen(false)}
                    onDone={finish}
                    onImportingChange={setImporting}
                  />
                </Suspense>
              ) : (
                <p role="status">
                  <T>Connect to a machine with permission to import projects.</T>
                </p>
              )}
            </DialogPanel>
          </DialogPopup>
        </Dialog>
      ) : null}
    </>
  );
}
