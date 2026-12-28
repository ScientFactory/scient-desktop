import { useAtomValue } from "@effect/atom-react";
import type { AccountsSnapshot } from "@t3tools/contracts/scient/accounts";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Schema from "effect/Schema";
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
import { readLocalStorageValue, writeLocalStorageValue } from "~/hooks/useLocalStorage";
import { isMacPlatform } from "~/lib/utils";
import { readLocalApi } from "~/localApi";
import { sameHostEnvironmentIdsAtom } from "~/scient/sameHost";
import { accountsState } from "./accountsState";
import { StoreTitle } from "./StoreTitle";
import { useAccountCommand } from "./useAccounts";

const storeName = "macOS Keychain";
const offerKey = (environmentId: EnvironmentId) =>
  `scient.accounts.credentials-offer.v1:${environmentId}`;

function rememberOffer(environmentId: EnvironmentId) {
  writeLocalStorageValue(offerKey(environmentId), true, false, Schema.Boolean, {
    keepRejected: true,
  });
}

export function MacKeychain({
  environmentId,
  store,
  canWrite,
}: {
  environmentId: EnvironmentId;
  canWrite: boolean;
  store: AccountsSnapshot["stores"]["scient"];
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const keychain = store.protection === "keychain";
  const local =
    useAtomValue(sameHostEnvironmentIdsAtom).has(environmentId) &&
    window.desktopBridge?.openExternal !== undefined &&
    isMacPlatform(navigator.platform);
  const accounts =
    local && canWrite && store.credentialsHelper ? window.desktopBridge?.accounts : undefined;
  const move = store.usesHelper === false ? accounts?.moveVaultToKeychain : undefined;
  const restore =
    keychain && store.usesHelper && !store.developmentIdentity
      ? accounts?.restoreVaultCompatibility
      : undefined;

  const [seen, setSeen] = useState(() =>
    readLocalStorageValue(offerKey(environmentId), false, Schema.Boolean),
  );
  const offer = move && !store.developmentIdentity && !seen;
  const dismiss = () => {
    rememberOffer(environmentId);
    setSeen(true);
  };
  const manage = () => {
    if (offer) dismiss();
    setOpen(true);
  };
  return (
    <>
      <SettingsRow
        title={
          <StoreTitle
            name={storeName}
            domain="apple.com"
            status={
              keychain
                ? store.usesHelper
                  ? "Scient Credentials"
                  : gt`Protects Scient Accounts`
                : undefined
            }
          />
        }
        control={
          <Button size="xs" variant="outline" onClick={manage}>
            <T>Manage</T>
          </Button>
        }
      />
      {offer && (
        <SettingsRow
          title={<T>Protect your vault with Scient Credentials</T>}
          control={
            <>
              <Button size="xs" variant="ghost" onClick={dismiss}>
                <T>Dismiss</T>
              </Button>
              <Button size="xs" variant="outline" onClick={manage}>
                <T>Review upgrade</T>
              </Button>
            </>
          }
        />
      )}
      {open && (
        <KeychainDialog
          local={local}
          move={move}
          restore={restore}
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
  local,
  move,
  restore,
  onClose,
}: {
  environmentId: EnvironmentId;
  local: boolean;
  move: (() => Promise<boolean>) | undefined;
  restore: (() => Promise<boolean>) | undefined;
  store: AccountsSnapshot["stores"]["scient"];
  onClose: () => void;
}) {
  const m = useMessages();
  const read = useAccountCommand(accountsState.readSnapshot, environmentId);
  const [test, setTest] = useState<"idle" | "checking" | "passed" | "failed">("idle");
  const keychain = store.protection === "keychain";
  const [fresh, setFresh] = useState<typeof store.keychainCheck>();
  const [moving, setMoving] = useState(false);
  const switchVault = async (change: () => Promise<boolean>) => {
    setMoving(true);
    // A restart can replace this renderer before the bridge resolves.
    if (restore) rememberOffer(environmentId);
    try {
      if (!(await change())) setMoving(false);
    } catch {
      setMoving(false);
      toastManager.add({
        type: "error",
        title: m(msg("Could not open the password store")),
      });
    }
  };
  const check = async () => {
    setFresh(undefined);
    setTest("checking");
    const result = await read({ omitExternalIdentities: true, verifyVault: true });
    const checked = result.ok ? result.value.stores.scient : undefined;
    if (checked?.usesHelper && checked.verified && checked.protection === store.protection)
      setFresh(checked.keychainCheck);
    setTest(
      checked?.verified &&
        checked.usesHelper === store.usesHelper &&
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
      <DialogPopup data-accounts-dialog className="max-w-xl">
        <DialogHeader>
          <DialogTitle>{keychain ? storeName : <T>Scient vault</T>}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <div className="grid gap-3 text-sm">
            <p>
              {!keychain ? (
                store.developmentIdentity ? (
                  <T>
                    This development copy keeps its key in a private file. Anyone with both files
                    can read your saved passwords.
                  </T>
                ) : (
                  <T>This vault uses a private file. Testing it won’t request Keychain access.</T>
                )
              ) : store.usesHelper ? (
                <T>
                  Scient Credentials uses the Scient Accounts key to unlock this vault. It doesn’t
                  get access to your other Keychain items.
                </T>
              ) : (
                <T>Scient uses the Scient Accounts key in Keychain to unlock this vault.</T>
              )}
            </p>
            {move && (
              <p>
                <T>
                  Scient Credentials protects this vault with a new Keychain key. Switching restarts
                  Scient. Older versions and the CLI can’t open the upgraded vault.
                </T>
              </p>
            )}
            {restore && (
              <p>
                <T>
                  Standard Keychain lets older versions and the CLI open this vault after you
                  confirm on your Mac and Scient restarts. Previous access grants may apply again.
                </T>
              </p>
            )}
            {store.moveFailed && (
              <p role="alert">
                <T>The move did not finish. Your original vault is still in use.</T>
              </p>
            )}
            {keychain && (
              <p className="text-muted-foreground">
                {store.usesHelper ? (
                  <T>
                    To revoke access, quit Scient and remove Scient Credentials from the item’s
                    Access Control in Keychain Access. Keep the key.
                  </T>
                ) : (
                  <T>
                    To revoke access, quit Scient. In Keychain Access, open Scient Accounts and
                    remove the app from Access Control. Keep the key.
                  </T>
                )}
              </p>
            )}
            {store.credentialsHelper !== undefined && (
              <div role="status">
                {test === "passed" ? (
                  fresh === "verified" ? (
                    <T>The vault is open. Keychain allowed a fresh read without prompting.</T>
                  ) : fresh === "interaction" ? (
                    <T>The vault is open. Keychain needs approval for a new session.</T>
                  ) : fresh === "missing" ? (
                    <T>The vault is open, but its Keychain item is missing.</T>
                  ) : fresh ? (
                    <T>The vault is open, but Keychain access could not be verified.</T>
                  ) : (
                    <T>Verified access to the open vault.</T>
                  )
                ) : test === "failed" ? (
                  <T>Couldn’t verify access. Reopen Scient and try again.</T>
                ) : store.usesHelper ? (
                  <T>
                    Check the open vault and try a fresh Keychain read without prompting. A future
                    restart may still require approval.
                  </T>
                ) : (
                  <T>The test checks the open vault without reading any saved passwords.</T>
                )}
              </div>
            )}
          </div>
        </DialogPanel>
        {((local && keychain) || store.credentialsHelper !== undefined) && (
          <DialogFooter>
            {local && keychain && (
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
            {restore && (
              <Button
                variant="outline"
                disabled={moving || test === "checking"}
                onClick={() => switchVault(restore)}
              >
                <T>Use standard Keychain</T>
              </Button>
            )}
            {store.credentialsHelper !== undefined && (
              <Button
                variant={move ? "outline" : "default"}
                disabled={moving || test === "checking"}
                onClick={check}
              >
                {test === "checking" ? (
                  <T>Checking…</T>
                ) : store.usesHelper ? (
                  <T>Check Keychain</T>
                ) : (
                  <T>Check open vault</T>
                )}
              </Button>
            )}
            {move && (
              <Button disabled={moving || test === "checking"} onClick={() => switchVault(move)}>
                <T>Use Scient Credentials</T>
              </Button>
            )}
          </DialogFooter>
        )}
      </DialogPopup>
    </Dialog>
  );
}
