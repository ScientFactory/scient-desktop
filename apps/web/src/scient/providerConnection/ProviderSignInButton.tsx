import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerProvider } from "@t3tools/contracts/server";
import { T, useGT } from "gt-react";
import { LogInIcon } from "lucide-react";
import { lazy, Suspense, useContext, useEffect, useRef, useState } from "react";

import { Button } from "../../components/ui/button";
import { recordCredentialRepair } from "../analytics/accountBrowserAnalytics";
import { ModelPickerOverlayContext } from "./ModelPickerOverlayContext";

// Imported on demand only to break a cycle: the card shows Scient Agent's own setup, which
// shows this button. The composer and Settings already load the card.
const ProviderConnectionDialog = lazy(() =>
  import("./ProviderConnectionDialog").then((module) => ({
    default: module.ProviderConnectionDialog,
  })),
);

/** Opens the same card as Manage in Settings, for this provider on this environment. */
export function ProviderSignInButton(props: {
  readonly environmentId: EnvironmentId;
  readonly provider: ServerProvider;
  readonly displayName: string;
  /**
   * `banner` matches the other buttons in a composer banner; `reconnect` is a row's repair for a
   * sign-in that ended.
   */
  readonly appearance?: "setup" | "banner" | "reconnect";
}) {
  const gt = useGT();
  const { instanceId } = props.provider;
  const [open, setOpen] = useState(false);
  const overlay = useContext(ModelPickerOverlayContext);
  const setOverlayInstanceId = overlay?.setInstanceId;
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const setDialogOpen = (next: boolean) => {
    setOverlayInstanceId?.(next ? instanceId : null);
    setOpen(next);
    if (!next) triggerRef.current?.focus();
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
      {props.appearance === "reconnect" ? (
        <Button
          ref={triggerRef}
          aria-label={gt`Reconnect ${{ provider: props.displayName }}`}
          // The card records the sign-in itself; whether it worked is the server's
          // `credential.restored`, sent once the provider proves the sign-in again.
          onClick={() => {
            recordCredentialRepair(
              props.environmentId,
              {
                surface: "accounts",
                credentialKind: "provider",
                credentialOwner: props.provider.driver,
              },
              "reconnect",
            );
            setDialogOpen(true);
          }}
          size="xs"
          type="button"
          variant="outline"
        >
          <T>Reconnect</T>
        </Button>
      ) : (
        <Button
          ref={triggerRef}
          // Connect models lists its own "Sign in" for each account, so this one names the agent.
          aria-label={gt`Sign in to ${{ provider: props.displayName }}`}
          onClick={() => setDialogOpen(true)}
          size={props.appearance === "banner" ? "xs" : "sm"}
          type="button"
          variant={props.appearance === "banner" ? "ghost" : "ghost-muted"}
        >
          {props.appearance === "banner" ? null : <LogInIcon aria-hidden />}
          <T>Sign in</T>
        </Button>
      )}
      {open ? (
        // The card has its own Connect models. Closing that must not report this card closed.
        <ModelPickerOverlayContext value={null}>
          <Suspense fallback={null}>
            <ProviderConnectionDialog
              displayName={props.displayName}
              environmentId={props.environmentId}
              onOpenChange={setDialogOpen}
              open
              provider={props.provider}
            />
          </Suspense>
        </ModelPickerOverlayContext>
      ) : null}
    </>
  );
}
