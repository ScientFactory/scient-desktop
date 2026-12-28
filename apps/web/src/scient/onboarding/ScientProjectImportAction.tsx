import { AuthOrchestrationOperateScope, sessionGrantsScope } from "@t3tools/contracts/auth";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT, plural, part } from "gt-react";
import { ArrowRightIcon, ImportIcon } from "lucide-react";
import { lazy, Suspense, useState } from "react";

import { usePrimaryEnvironment } from "../../state/environments";
import { useEnvironmentSessionState } from "../../state/session";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { Button } from "../../components/ui/button";
import { Dialog, DialogPanel, DialogPopup, DialogTitle } from "../../components/ui/dialog";
import { toastManager } from "../../components/ui/toast";
import { SCIENT_START_ITEM_CLASS, ScientStartItem } from "./ScientStartItem";

// Merely visiting Settings or onboarding must not load or scan CLI history.
const ProjectImportStep = lazy(() =>
  import("../../components/onboarding/ProjectImportStep").then((module) => ({
    default: module.ProjectImportStep,
  })),
);

export function ScientProjectImportAction({
  onImported,
  card,
  machine,
  settings,
  startItem,
}: {
  readonly settings?: boolean;
  /** One of the items at the top of General settings. */
  readonly startItem?: boolean;
  readonly machine?: { readonly environmentId: EnvironmentId; readonly label: string };
  readonly onImported?: () => void;
  readonly card?: boolean;
}) {
  const gt = useGT();
  const primary = usePrimaryEnvironment();
  const environment = machine ?? primary;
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
      {card ? (
        <button
          type="button"
          disabled={!canImport}
          onClick={() => setOpen(true)}
          aria-label={gt`Import previous work`}
          className="mx-auto mt-5 flex w-full max-w-[23rem] cursor-pointer items-center gap-3 rounded-xl border border-transparent bg-foreground/[0.04] px-3 py-2 text-start outline-none hover:bg-foreground/[0.07] focus-visible:border-primary disabled:cursor-default disabled:opacity-60"
        >
          <ImportIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <span>
            <span className="block text-[13px] font-medium">{gt`Import previous work`}</span>
            <span className="block text-xs text-muted-foreground">{gt`Projects and chats from Codex, Claude Code or Pi`}</span>
          </span>
          <ArrowRightIcon
            aria-hidden
            className="ms-auto size-4 shrink-0 text-muted-foreground rtl:rotate-180"
          />
        </button>
      ) : startItem ? (
        <button
          type="button"
          disabled={!canImport}
          onClick={() => setOpen(true)}
          className={SCIENT_START_ITEM_CLASS}
        >
          <ScientStartItem
            title={gt`Import previous work`}
            description={gt`From Codex, Claude Code or Pi.`}
          />
        </button>
      ) : (
        <Button
          disabled={!canImport}
          onClick={() => setOpen(true)}
          size="sm"
          type="button"
          variant={settings ? "outline" : "ghost-muted"}
        >
          {settings ? gt`Import previous work` : <T>Import projects and conversations</T>}
          <ArrowRightIcon aria-hidden className="size-3.5 text-muted-foreground" />
        </Button>
      )}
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
