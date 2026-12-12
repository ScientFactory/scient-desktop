import { useAtomValue } from "@effect/atom-react";
import type { AccountsSnapshot, EnvironmentId } from "@t3tools/contracts";
import { msg, T, useGT } from "gt-react";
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
import { m } from "~/i18n/messages";
import { isMacPlatform } from "~/lib/utils";
import { readLocalApi } from "~/localApi";
import { sameHostEnvironmentIdsAtom } from "~/scient/sameHost";
import { accountsState } from "./accountsState";
import { StoreTitle } from "./StoreTitle";
import { useAccountCommand } from "./useAccounts";

const storeName = "macOS Keychain";

export function MacKeychain({
  environmentId,
  store,
}: {
  environmentId: EnvironmentId;
  store: AccountsSnapshot["stores"]["scient"];
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const keychain = store.protection === "keychain";
  return (
    <>
      <SettingsRow
        title={
          <StoreTitle
            name={storeName}
            domain="apple.com"
            status={keychain ? gt`Protects Scient Accounts` : gt`Vault uses a local file`}
          />
        }
        control={
          <Button size="xs" variant="outline" onClick={() => setOpen(true)}>
            <T>Manage</T>
          </Button>
        }
      />
      {open && (
        <KeychainDialog
          environmentId={environmentId}
          store={store}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

function KeychainDialog({
  environmentId,
  store,
  onClose,
}: {
  environmentId: EnvironmentId;
  store: AccountsSnapshot["stores"]["scient"];
  onClose: () => void;
}) {
  const local =
    useAtomValue(sameHostEnvironmentIdsAtom).has(environmentId) &&
    window.desktopBridge?.openExternal !== undefined &&
    isMacPlatform(navigator.platform);
  const read = useAccountCommand(accountsState.readSnapshot, environmentId);
  const [test, setTest] = useState<"idle" | "checking" | "passed" | "failed">("idle");
  const keychain = store.protection === "keychain";
  const check = async () => {
    setTest("checking");
    const result = await read({ omitExternalIdentities: true, verifyVault: true });
    const checked = result.ok ? result.value.stores.scient : undefined;
    setTest(
      checked?.verified &&
        checked.protection === store.protection &&
        checked.credentialsHelper === store.credentialsHelper
        ? "passed"
        : "failed",
    );
  };
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogPopup data-accounts-dialog>
        <DialogHeader>
          <DialogTitle>{storeName}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <div className="grid gap-3 text-sm">
            <p>
              {!keychain ? (
                <T>This vault uses a private file. Testing it won’t request Keychain access.</T>
              ) : store.credentialsHelper ? (
                <T>
                  Scient Credentials uses the Scient Accounts key to unlock this vault. It doesn’t
                  get access to your other Keychain items.
                </T>
              ) : (
                <T>Scient uses the Scient Accounts key in Keychain to unlock this vault.</T>
              )}
            </p>
            {!keychain && store.credentialsHelper && (
              <p>
                <T>Scient Credentials is installed but unused by this vault.</T>
              </p>
            )}
            {store.credentialsHelper === false && (
              <p>
                <T>Scient Credentials is unavailable on the selected computer.</T>
              </p>
            )}
            {keychain && (
              <p className="text-muted-foreground">
                <T>
                  To revoke access, quit Scient. In Keychain Access, open Scient Accounts and remove
                  the app from Access Control. Keep the key.
                </T>
              </p>
            )}
            {store.credentialsHelper !== undefined && (
              <div role="status">
                {test === "passed" ? (
                  <T>Verified access to the open vault.</T>
                ) : test === "failed" ? (
                  <T>Couldn’t verify access. Reopen Scient and try again.</T>
                ) : (
                  <T>The test checks the open vault without reading any saved passwords.</T>
                )}
              </div>
            )}
          </div>
        </DialogPanel>
        {(local || store.credentialsHelper !== undefined) && (
          <DialogFooter>
            {local && (
              <Button
                variant="outline"
                onClick={async () => {
                  try {
                    await readLocalApi()?.shell.openExternal("scient-accounts://keychain");
                  } catch {
                    toastManager.add({
                      type: "error",
                      title: m(msg("Could not open the password store")),
                    });
                  }
                }}
              >
                <T>Open Keychain Access</T>
              </Button>
            )}
            {store.credentialsHelper !== undefined && (
              <Button disabled={test === "checking"} onClick={check}>
                {test === "checking" ? <T>Checking…</T> : <T>Test access</T>}
              </Button>
            )}
          </DialogFooter>
        )}
      </DialogPopup>
    </Dialog>
  );
}
