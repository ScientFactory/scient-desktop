import { T, useGT } from "gt-react";
import { lazy, Suspense, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { PlugIcon } from "lucide-react";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogPopup,
  DialogTitle,
  DialogDescription,
  DialogHeader,
  DialogPanel,
} from "../../components/ui/dialog";

import { ModelPickerOverlayContext } from "./ModelPickerOverlayContext";

const CustomModelsContent = lazy(() =>
  import("../../components/settings/CustomModelsPanel").then((module) => ({
    default: module.CustomModelsContent,
  })),
);

type ConnectModelsButtonProps = {
  /**
   * `setup-action` is an assisted setup frame's one primary action;
   * `setup-secondary` sits quietly under another primary action;
   * `banner` matches the other buttons in a composer banner.
   */
  appearance?: "outline" | "setup-action" | "setup-secondary" | "banner";
  environmentId: EnvironmentId;
  instanceId: ProviderInstanceId;
  /** Provider-owned sign-in flow; absent for agents without account capabilities. */
  accountContent?: ReactNode;
};

export function ConnectModelsButton(props: ConnectModelsButtonProps) {
  return <ConnectModelsDialog key={`${props.environmentId}:${props.instanceId}`} {...props} />;
}

function ConnectModelsDialog({
  appearance = "outline",
  environmentId,
  instanceId,
  accountContent,
}: ConnectModelsButtonProps) {
  const [open, setOpen] = useState(false);
  const gt = useGT();
  const overlay = useContext(ModelPickerOverlayContext);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const setOverlayInstanceId = overlay?.setInstanceId;
  const setDialogOpen = (next: boolean) => {
    setOverlayInstanceId?.(next ? instanceId : null);
    setOpen(next);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the overlay instance id in the parent store if unmounted while open
  useEffect(
    () => () => {
      if (open) setOverlayInstanceId?.(null);
    },
    [open, setOverlayInstanceId],
  );
  return (
    <>
      {appearance === "outline" ? (
        <Button size="sm" variant="outline" ref={triggerRef} onClick={() => setDialogOpen(true)}>
          <T>Connect models</T>
        </Button>
      ) : appearance === "banner" ? (
        <Button
          size="xs"
          type="button"
          variant="ghost"
          ref={triggerRef}
          onClick={() => setDialogOpen(true)}
        >
          <T>Connect models</T>
        </Button>
      ) : (
        <Button
          size="sm"
          type="button"
          variant={appearance === "setup-action" ? "ghost-primary" : "ghost-muted"}
          ref={triggerRef}
          onClick={() => setDialogOpen(true)}
        >
          <PlugIcon aria-hidden />
          <T>Connect models</T>
        </Button>
      )}
      <Dialog open={open} onOpenChange={setDialogOpen}>
        <DialogPopup
          className="max-w-xl"
          onSubmit={(event) => event.stopPropagation()}
          finalFocus={() =>
            triggerRef.current?.isConnected
              ? triggerRef.current
              : (overlay?.pickerTriggerRef.current ?? false)
          }
        >
          <DialogHeader>
            <DialogTitle>{accountContent ? gt`Connect models` : gt`Custom models`}</DialogTitle>
            <DialogDescription className="sr-only">
              <T>Connect models to this agent.</T>
            </DialogDescription>
          </DialogHeader>
          {open ? (
            <DialogPanel>
              {accountContent ? <div className="mb-6">{accountContent}</div> : null}
              <Suspense
                fallback={
                  <p className="text-sm text-muted-foreground">
                    <T>Loading…</T>
                  </p>
                }
              >
                <CustomModelsContent environmentId={environmentId} instanceId={instanceId} />
              </Suspense>
            </DialogPanel>
          ) : null}
        </DialogPopup>
      </Dialog>
    </>
  );
}
