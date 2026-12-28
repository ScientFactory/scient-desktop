import { useAtomValue } from "@effect/atom-react";
import { ACCOUNTS_PROTOCOL_6, type AccountsSnapshot } from "@t3tools/contracts/scient/accounts";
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
import { Radio, RadioGroup } from "~/components/ui/radio-group";
import { OpenKeychainAccess } from "./MacKeychain";
import { sameHostEnvironmentIdsAtom } from "~/scient/sameHost";
import { accountsState } from "./accountsState";
import { StoreTitle } from "./StoreTitle";
import { useAccountCommand } from "./useAccounts";
import { useVaultCheck, VaultCheckResult } from "./VaultAccess";

type VaultProps = {
  environmentId: EnvironmentId;
  canWrite: boolean;
  snapshot: AccountsSnapshot;
};

export function ScientVault(props: VaultProps) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const store = props.snapshot.stores.scient;
  const status =
    store.protection === "file"
      ? store.developmentIdentity
        ? gt`Development copy · private file`
        : gt`Encryption key in a local file`
      : gt`Built-in · Encrypted`;
  return (
    <>
      <SettingsRow
        title={<StoreTitle name="Scient" status={status} wrapStatus />}
        control={
          <Button
            size="xs"
            variant="outline"
            aria-label={gt`Manage Scient vault`}
            onClick={() => setOpen(true)}
          >
            <T>Manage</T>
          </Button>
        }
      />
      {open && <VaultDialog {...props} onClose={() => setOpen(false)} />}
    </>
  );
}

function VaultDialog({
  environmentId,
  canWrite,
  snapshot,
  onClose,
}: VaultProps & { onClose: () => void }) {
  const gt = useGT();
  const m = useMessages();
  const store = snapshot.stores.scient;
  const local =
    useAtomValue(sameHostEnvironmentIdsAtom).has(environmentId) && !!window.desktopBridge;
  const mac = snapshot.stores.keychain.platform === "macos";
  const localMac =
    local && mac && isMacPlatform(navigator.platform) && !!window.desktopBridge?.openExternal;
  const accounts =
    localMac && canWrite && store.credentialsHelper ? window.desktopBridge?.accounts : undefined;
  const moveFile = useAccountCommand(accountsState.moveVaultToKeychain, environmentId);
  const { status, check, checking } = useVaultCheck(environmentId, store);
  const keychain = store.protection === "keychain";
  const [moving, setMoving] = useState(false);
  const current = keychain ? (store.usesHelper ? "enhanced" : "standard") : "file";
  const [choice, setChoice] = useState<"enhanced" | "standard" | "file">(current);
  const enhance = store.usesHelper === false ? accounts?.moveVaultToKeychain : undefined;
  const restore =
    keychain && store.usesHelper && !store.developmentIdentity
      ? accounts?.restoreVaultCompatibility
      : undefined;
  const canMoveFile =
    !keychain &&
    !store.developmentIdentity &&
    local &&
    canWrite &&
    (snapshot.accountsProtocol ?? 0) >= ACCOUNTS_PROTOCOL_6;
  const selected =
    (choice === "enhanced" && enhance) || (choice === "standard" && (canMoveFile || restore))
      ? choice
      : current;
  const apply = selected !== current;
  const busy = moving || checking;
  const switchVault = async () => {
    setMoving(true);
    try {
      if (selected === "standard" && canMoveFile) {
        const result = await moveFile({});
        setMoving(false);
        if (result.ok) onClose();
        return;
      }
      const change = selected === "enhanced" ? enhance : restore;
      if (!(await change?.())) setMoving(false);
    } catch {
      setMoving(false);
      toastManager.add({
        type: "error",
        title: m(msg("Could not open the password store")),
      });
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && !moving) onClose();
      }}
    >
      <DialogPopup data-accounts-dialog className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            <T>Scient vault</T>
          </DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <div className="grid gap-4 text-sm">
            <p>
              <T>Scient encrypts the passwords and API keys you save here.</T>
            </p>
            <dl className="grid gap-2">
              <div className="flex justify-between gap-3">
                <dt className="text-muted-foreground">
                  <T>Vault access</T>
                </dt>
                <dd>
                  {status === "idle" ? (
                    <T>Not checked</T>
                  ) : status === "checking" ? (
                    <T>Checking…</T>
                  ) : status === "unverified" ? (
                    <T>Not verified</T>
                  ) : (
                    <T>Open</T>
                  )}
                </dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-muted-foreground">
                  <T>Agent access</T>
                </dt>
                <dd>{snapshot.agentAccess ? <T>Enabled</T> : <T>Off</T>}</dd>
              </div>
            </dl>
            {!apply && <VaultCheckResult status={status} />}
            {store.moveFailed && (
              <p role="alert">
                <T>The move did not finish. Your original vault is still in use.</T>
              </p>
            )}
            <details
              onToggle={(event) => {
                if (!event.currentTarget.open) setChoice(current);
              }}
            >
              <summary className="cursor-pointer text-muted-foreground">
                <T>Advanced</T>
              </summary>
              <div className="mt-3 grid gap-3">
                <h3 className="font-medium">{gt`Protection`}</h3>
                <RadioGroup
                  aria-label={gt`Protection`}
                  value={selected}
                  disabled={busy || !(enhance || restore || canMoveFile)}
                  onValueChange={(value) => {
                    if (value === "file" || value === "standard" || value === "enhanced")
                      setChoice(value);
                  }}
                >
                  {(store.usesHelper || enhance) && (
                    <label className="flex items-start gap-3">
                      <Radio value="enhanced" />
                      <span className="grid gap-1">
                        <span className="font-medium">
                          <T>Enhanced</T>{" "}
                          <span className="text-xs font-normal text-muted-foreground">
                            {" "}
                            · <T>Recommended</T>
                          </span>
                        </span>
                        <span className="text-muted-foreground">
                          <T>
                            Scient Credentials runs on your Mac. It unlocks saved items without
                            sharing the vault key with the main app.
                          </T>
                        </span>
                      </span>
                    </label>
                  )}
                  {(current === "standard" || restore || canMoveFile) && (
                    <label className="flex items-start gap-3">
                      <Radio value="standard" />
                      <span className="grid gap-1">
                        <span className="font-medium">
                          <T>Standard</T>
                        </span>
                        <span className="text-muted-foreground">
                          <T>Scient reads the vault key directly from the system keychain.</T>
                        </span>
                      </span>
                    </label>
                  )}
                  {!keychain && (
                    <label className="flex items-start gap-3">
                      <Radio value="file" />
                      <span className="grid gap-1">
                        <span className="font-medium">
                          <T>Local file</T>
                        </span>
                        <span className="text-muted-foreground">
                          {store.developmentIdentity ? (
                            <T>
                              This development copy keeps its key in a private file. Anyone with
                              both files can read your saved passwords.
                            </T>
                          ) : (
                            <T>
                              This vault uses a private file. Testing it won’t request Keychain
                              access.
                            </T>
                          )}
                        </span>
                      </span>
                    </label>
                  )}
                </RadioGroup>
                {apply && (
                  <p role="status">
                    {selected === "enhanced" ? (
                      <T>
                        Scient will restart. Older versions and the CLI can’t open this vault with
                        enhanced protection.
                      </T>
                    ) : keychain ? (
                      <T>Scient will restart. Previous Keychain permissions may apply again.</T>
                    ) : (
                      <T>
                        Scient will move the key to the system keychain and remove the local key
                        file.
                      </T>
                    )}
                  </p>
                )}
                {keychain && mac && !apply && (
                  <div className="grid justify-items-start gap-2 text-xs text-muted-foreground">
                    <p>
                      {store.usesHelper ? (
                        <T>
                          To revoke access, quit Scient and remove Scient Credentials from the
                          item’s Access Control in Keychain Access. Keep the key.
                        </T>
                      ) : (
                        <T>
                          To revoke access, quit Scient. In Keychain Access, open Scient Accounts
                          and remove the app from Access Control. Keep the key.
                        </T>
                      )}
                    </p>
                    {localMac && <OpenKeychainAccess />}
                  </div>
                )}
              </div>
            </details>
          </div>
        </DialogPanel>
        <DialogFooter>
          {apply ? (
            <>
              <Button variant="outline" disabled={busy} onClick={() => setChoice(current)}>
                <T>Cancel</T>
              </Button>
              <Button disabled={busy} onClick={switchVault}>
                {canMoveFile && selected === "standard" ? (
                  <T>Move protection to keychain</T>
                ) : (
                  <T>Continue</T>
                )}
              </Button>
            </>
          ) : (
            <>
              {store.credentialsHelper !== undefined && (
                <Button variant="outline" disabled={busy} onClick={check}>
                  {checking ? <T>Checking…</T> : <T>Check access</T>}
                </Button>
              )}
              <Button disabled={moving} onClick={onClose}>
                <T>Done</T>
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
