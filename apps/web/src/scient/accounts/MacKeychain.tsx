import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { msg, T, useGT, useMessages } from "gt-react";
import { useState } from "react";
import { SettingsRow } from "~/components/settings/settingsLayout";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { toastManager } from "~/components/ui/toast";
import { isMacPlatform } from "~/lib/utils";
import { readLocalApi } from "~/localApi";
import { sameHostEnvironmentIdsAtom } from "~/scient/sameHost";
import { StoreTitle } from "./StoreTitle";

const storeName = "macOS Keychain";

export function OpenKeychainAccess() {
  const m = useMessages();
  return (
    <Button
      variant="outline"
      onClick={async () => {
        try {
          await readLocalApi()?.shell.openExternal("scient-accounts://keychain");
        } catch {
          toastManager.add({ type: "error", title: m(msg("Could not open the password store")) });
        }
      }}
    >
      <T>Open Keychain Access</T>
    </Button>
  );
}

export function MacKeychain({
  environmentId,
  available,
}: {
  environmentId: EnvironmentId;
  available: boolean;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const local =
    useAtomValue(sameHostEnvironmentIdsAtom).has(environmentId) &&
    window.desktopBridge?.openExternal !== undefined &&
    isMacPlatform(navigator.platform);
  return (
    <>
      <SettingsRow
        title={
          <StoreTitle
            name={storeName}
            domain="apple.com"
            status={available ? gt`Available` : gt`Unavailable`}
          />
        }
        control={
          local && (
            <Button
              size="xs"
              variant="outline"
              aria-label={gt`Manage macOS Keychain`}
              onClick={() => setOpen(true)}
            >
              <T>Manage</T>
            </Button>
          )
        }
      />
      {open && local && (
        <Dialog open onOpenChange={setOpen}>
          <DialogPopup data-accounts-dialog className="max-w-md">
            <DialogHeader>
              <DialogTitle>{storeName}</DialogTitle>
            </DialogHeader>
            <DialogPanel>
              <p className="text-sm">
                {available ? (
                  <T>
                    To save a password directly in macOS Keychain, select System keychain when you
                    add the account.
                  </T>
                ) : (
                  <T>Saving passwords to Keychain is unavailable on this Mac.</T>
                )}
              </p>
            </DialogPanel>
            <DialogFooter>
              <OpenKeychainAccess />
              <Button onClick={() => setOpen(false)}>
                <T>Done</T>
              </Button>
            </DialogFooter>
          </DialogPopup>
        </Dialog>
      )}
    </>
  );
}
