import { msg, T, useGT, useMessages } from "gt-react";
import { CliPasswordStoreRow } from "./CliPasswordStores";
import { type RefObject, useState } from "react";
import { ACCOUNTS_PROTOCOL_6, type AccountsSnapshot } from "@t3tools/contracts/scient/accounts";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useAtomValue } from "@effect/atom-react";
import { sameHostEnvironmentIdsAtom } from "~/scient/sameHost";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { NativeSelect } from "~/components/ui/select";
import {
  Dialog,
  DialogPopup,
  DialogHeader,
  DialogTitle,
  DialogPanel,
  DialogFooter,
} from "~/components/ui/dialog";
import { SettingsSection, SettingsRow } from "~/components/settings/settingsLayout";
import { useHasSecretProvidersEnvironment } from "~/components/settings/useAvailableSettingsSearchItems";
import { Link } from "@tanstack/react-router";
import { toastManager } from "~/components/ui/toast";
import { accountsState } from "./accountsState";
import { useAccountCommand } from "./useAccounts";
import { readImageQr } from "./imageQr";
import { ControlsMenu } from "./AccountControls";
import { MenuItem } from "~/components/ui/menu";
import { MacKeychain } from "./MacKeychain";
import { StoreTitle } from "./StoreTitle";
import { AccountField } from "./AccountDialog";

export function OnePasswordDialog({
  environmentId,
  canWrite,
  onClose,
}: {
  environmentId: EnvironmentId;
  canWrite: boolean;
  onClose: () => void;
}) {
  const [mode, setMode] = useState<"service-account" | "desktop">("service-account");
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const connect = useAccountCommand(accountsState.connectOnePassword, environmentId);
  const gt = useGT();
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogPopup data-accounts-dialog>
        <DialogHeader>
          <DialogTitle>
            <T>Connect 1Password</T>
          </DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <div className="grid gap-4">
            <AccountField label={gt`Connect with`}>
              <NativeSelect
                value={mode}
                onChange={(event) => {
                  setMode(event.target.value === "desktop" ? "desktop" : "service-account");
                  setValue("");
                }}
              >
                <option value="service-account">{gt`Service account`}</option>
                <option value="desktop">{gt`Desktop app`}</option>
              </NativeSelect>
            </AccountField>
            <AccountField label={mode === "desktop" ? gt`Account name` : gt`Service-account token`}>
              <Input
                autoComplete="off"
                type={mode === "desktop" ? "text" : "password"}
                value={value}
                onChange={(event) => setValue(event.target.value)}
              />
            </AccountField>
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button
            disabled={!canWrite || busy || !value.trim()}
            onClick={async () => {
              if (!canWrite || busy) return;
              setBusy(true);
              const result = await connect(
                mode === "desktop" ? { mode, accountName: value.trim() } : { mode, token: value },
              );
              setBusy(false);
              if (result.ok) {
                setValue("");
                onClose();
              }
            }}
          >
            <T>Connect</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function ScientPasswordStore({
  environmentId,
  snapshot,
  canWrite,
}: {
  environmentId: EnvironmentId;
  snapshot: AccountsSnapshot;
  canWrite: boolean;
}) {
  const gt = useGT();
  const local =
    useAtomValue(sameHostEnvironmentIdsAtom).has(environmentId) && !!window.desktopBridge;
  const move = useAccountCommand(accountsState.moveVaultToKeychain, environmentId);
  const [busy, setBusy] = useState(false);
  const file = snapshot.stores.scient.protection === "file";
  return (
    <SettingsRow
      title={
        <StoreTitle
          name="Scient"
          status={
            file
              ? snapshot.stores.scient.developmentIdentity
                ? gt`Development copy · private file`
                : gt`Encryption key in a local file`
              : gt`Encryption key in the system keychain`
          }
        />
      }
      control={
        file &&
        !snapshot.stores.scient.developmentIdentity &&
        canWrite &&
        local &&
        (snapshot.accountsProtocol ?? 0) >= ACCOUNTS_PROTOCOL_6 ? (
          <Button
            size="xs"
            variant="outline"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              await move({}).finally(() => setBusy(false));
            }}
          >
            <T>Move protection to keychain</T>
          </Button>
        ) : null
      }
    />
  );
}

export function PasswordStores({
  environmentId,
  snapshot,
  canWrite,
  onConnect,
}: {
  environmentId: EnvironmentId;
  snapshot: AccountsSnapshot;
  canWrite: boolean;
  onConnect: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const disconnect = useAccountCommand(accountsState.disconnectOnePassword, environmentId);
  const status = snapshot.stores.onePassword;
  const secretProviders = useHasSecretProvidersEnvironment();
  const gt = useGT();
  return (
    <SettingsSection title={gt`Password stores`} id="accounts-password-stores">
      <ScientPasswordStore environmentId={environmentId} snapshot={snapshot} canWrite={canWrite} />
      {snapshot.stores.keychain.platform === "macos" ? (
        <MacKeychain
          key={JSON.stringify([
            environmentId,
            snapshot.stores.scient.protection,
            snapshot.stores.scient.credentialsHelper,
            snapshot.stores.scient.usesHelper,
          ])}
          environmentId={environmentId}
          canWrite={canWrite}
          store={snapshot.stores.scient}
        />
      ) : (
        <SettingsRow
          title={
            <StoreTitle
              name={
                snapshot.stores.keychain.platform === "windows"
                  ? "Windows Credential Manager"
                  : "Secret Service"
              }
              status={snapshot.stores.keychain.available ? undefined : gt`Unavailable`}
            />
          }
        />
      )}
      <SettingsRow
        title={
          <StoreTitle
            name="1Password"
            domain="1password.com"
            status={
              status.state === "connected"
                ? gt`Connected · ${{ label: status.label }}`
                : status.state === "error"
                  ? gt`Connection needs attention`
                  : undefined
            }
          />
        }
        control={
          status.state === "connected" ? (
            <ControlsMenu disabled={!canWrite || busy}>
              <MenuItem
                onClick={async () => {
                  setBusy(true);
                  await disconnect({});
                  setBusy(false);
                }}
              >
                <T>Disconnect</T>
              </MenuItem>
            </ControlsMenu>
          ) : (
            <Button size="xs" variant="outline" disabled={!canWrite} onClick={onConnect}>
              <T>Connect</T>
            </Button>
          )
        }
      />
      {(snapshot.stores.cli ? (["bitwarden", "proton-pass"] as const) : []).map((store) => (
        <CliPasswordStoreRow
          key={store}
          store={store}
          status={snapshot.stores.cli?.[store]}
          environmentId={environmentId}
          canWrite={canWrite}
        />
      ))}
      {secretProviders ? (
        <SettingsRow
          title={gt`Secrets`}
          control={
            <Button size="xs" variant="outline" render={<Link to="/settings/secrets" />}>
              <T>Open</T>
            </Button>
          }
        />
      ) : null}
    </SettingsSection>
  );
}

/**
 * The hidden file picker behind Accounts ▸ + ▸ Import passwords…: CSV exports from any browser, or
 * photos or screenshots of Google Authenticator's export QR codes, read on this device.
 */
export function PasswordFileInput({
  environmentId,
  canWrite,
  inputRef,
}: {
  environmentId: EnvironmentId;
  canWrite: boolean;
  inputRef: RefObject<HTMLInputElement | null>;
}) {
  const m = useMessages();
  const [busy, setBusy] = useState(false);
  const importPasswords = useAccountCommand(accountsState.importPasswords, environmentId);
  const readFiles = async (files: ReadonlyArray<File>) => {
    const images = files.filter((file) => file.type.startsWith("image/"));
    if (images.length === 0) return files[0] ? await files[0].text() : "";
    const texts = await Promise.all(
      images.map((image) => readImageQr(image).catch(() => undefined)),
    );
    return texts.filter((text) => text?.startsWith("otpauth-migration://")).join("\n");
  };
  return (
    <input
      ref={inputRef}
      type="file"
      accept=".csv,text/csv,image/*"
      multiple
      hidden
      onChange={async (event) => {
        const files = Array.from(event.currentTarget.files ?? []);
        event.currentTarget.value = "";
        if (files.length === 0 || !canWrite || busy) return;
        if (files.some((file) => file.size > 10_000_000)) {
          toastManager.add({ type: "error", title: m(msg("Password file is too large")) });
          return;
        }
        setBusy(true);
        const content = await readFiles(files).catch(() => "");
        if (!content) {
          toastManager.add({ type: "error", title: m(msg("Could not read password file")) });
          setBusy(false);
          return;
        }
        const result = await importPasswords({ format: "auto", content }).catch(() => undefined);
        if (!result)
          toastManager.add({ type: "error", title: m(msg("Could not read password file")) });
        else if (result.ok)
          toastManager.add({
            type: "success",
            title:
              [
                result.value.created ? m(msg`Added ${{ count: result.value.created }}`) : "",
                result.value.updated ? m(msg`Updated ${{ count: result.value.updated }}`) : "",
              ]
                .filter(Boolean)
                .join(" · ") || m(msg("Nothing new to import")),
            ...(result.value.unmatched?.length
              ? {
                  description: m(msg`No login for ${{ names: result.value.unmatched.join(", ") }}`),
                }
              : {}),
          });
        setBusy(false);
      }}
    />
  );
}
