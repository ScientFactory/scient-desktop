import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { AccountsSnapshot } from "@t3tools/contracts/scient/accounts";
import { T, useGT } from "gt-react";
import { KeyRoundIcon, BotIcon } from "lucide-react";
import { useState } from "react";
import { previewBridge } from "~/components/preview/previewBridge";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Switch } from "~/components/ui/switch";
import { accountsState } from "./accountsState";
import { BrowserImportDialog } from "./BrowserProfiles";
import { ProfilePicture } from "./ProfilePicture";
import { useAccountCommand, useAccounts } from "./useAccounts";
import { useVaultCheck, VaultCheckResult } from "./VaultAccess";
import "./accounts.css";

const browsers = [
  { id: "chrome", name: "Chrome" },
  { id: "safari", name: "Safari" },
] as const;
type Browser = (typeof browsers)[number]["id"];
type Props = { environmentId: EnvironmentId; onClose: () => void };

export default function AccessSetup(props: Props) {
  const { data, canWrite, error, refresh } = useAccounts(props.environmentId);
  if (data && canWrite && data.stores.keychain.platform === "macos") {
    const store = data.stores.scient;
    return (
      <AccessChoices
        key={JSON.stringify([
          props.environmentId,
          store.protection,
          store.credentialsHelper,
          store.usesHelper,
        ])}
        {...props}
        snapshot={data}
      />
    );
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogPopup data-accounts-dialog className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            <T>Set up access</T>
          </DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <p role="status" className="text-sm">
            {error ? (
              <T>Couldn't load accounts</T>
            ) : data ? (
              <T>Read only on this device</T>
            ) : (
              <T>Loading…</T>
            )}
          </p>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" onClick={props.onClose}>
            <T>Skip for now</T>
          </Button>
          {error && (
            <Button onClick={refresh}>
              <T>Retry</T>
            </Button>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function AccessChoices({
  environmentId,
  snapshot,
  onClose,
}: Props & { snapshot: AccountsSnapshot }) {
  const gt = useGT();
  const store = snapshot.stores.scient;
  const vault = useVaultCheck(environmentId, store);
  const setAccess = useAccountCommand(accountsState.setAgentAccess, environmentId);
  const [agentChoice, setAgentChoice] = useState<boolean>();
  const [selected, setSelected] = useState<Browser[]>([]);
  const [saving, setSaving] = useState(false);
  const [review, setReview] = useState(false);
  const changeAccess = agentChoice !== undefined && agentChoice !== snapshot.agentAccess;
  const busy = saving || vault.checking;
  const apply = async () => {
    if (changeAccess) {
      setSaving(true);
      const result = await setAccess({ enabled: agentChoice });
      setSaving(false);
      if (!result.ok) return;
    }
    if (selected.length) setReview(true);
    else onClose();
  };
  if (review)
    return (
      <BrowserImportDialog
        environmentId={environmentId}
        snapshot={snapshot}
        canWrite
        setupBrowsers={selected}
        onClose={onClose}
      />
    );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogPopup data-accounts-dialog className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            <T>Set up access</T>
          </DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <div className="grid gap-4 text-sm">
            {store.credentialsHelper !== undefined && (
              <div className="grid gap-2">
                <div className="flex items-center gap-3">
                  <KeyRoundIcon aria-hidden className="size-5 shrink-0 text-muted-foreground" />
                  <span className="flex-1 font-medium">
                    <T>Scient vault</T>
                  </span>
                  <Button size="xs" variant="outline" disabled={busy} onClick={vault.check}>
                    <T>Check access</T>
                  </Button>
                </div>
                <VaultCheckResult status={vault.status} />
              </div>
            )}
            {previewBridge && (
              <fieldset disabled={busy} className="grid gap-3 border-y py-4">
                <legend className="sr-only">
                  <T>Import browser sign-ins</T>
                </legend>
                <p className="text-muted-foreground">
                  <T>Choose browsers now. Review profiles before importing sign-ins.</T>
                </p>
                {browsers.map(({ id, name }) => (
                  <label key={id} className="flex cursor-pointer items-center gap-3">
                    <ProfilePicture name={name} browser={id} size="sm" />
                    <span className="min-w-0 flex-1 font-medium">{name}</span>
                    {snapshot.profiles.some((p) => p.source?.browser === id) && (
                      <span className="text-xs text-muted-foreground">
                        <T>Previously imported</T>
                      </span>
                    )}
                    <Checkbox
                      aria-label={name}
                      disabled={busy}
                      checked={selected.includes(id)}
                      onCheckedChange={(checked) =>
                        setSelected((current) =>
                          checked ? [...current, id] : current.filter((value) => value !== id),
                        )
                      }
                    />
                  </label>
                ))}
                {selected.includes("chrome") && (
                  <p className="text-xs text-muted-foreground">
                    <T>
                      For Chrome, Always Allow gives the named app ongoing access to that Keychain
                      item across profiles.
                    </T>
                  </p>
                )}
                {selected.includes("safari") && (
                  <p className="text-xs text-muted-foreground">
                    <T>Safari import requires Full Disk Access. You can revoke it afterward.</T>
                  </p>
                )}
              </fieldset>
            )}
            <label className="flex items-center gap-3">
              <BotIcon aria-hidden className="size-5 shrink-0 text-muted-foreground" />
              <span className="grid flex-1 gap-1">
                <span className="font-medium">
                  <T>Agent access</T>
                </span>
                <span className="text-xs text-muted-foreground">
                  <T>Let agents use accounts on this Mac. Each account’s rules still apply.</T>
                </span>
              </span>
              <Switch
                aria-label={gt`Agent access`}
                checked={agentChoice ?? snapshot.agentAccess}
                onCheckedChange={setAgentChoice}
                disabled={busy}
              />
            </label>
            {changeAccess && selected.length > 0 && (
              <p role="status" className="text-xs text-muted-foreground">
                <T>
                  Agent access changes before you review browser profiles, even if you cancel the
                  import.
                </T>
              </p>
            )}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" disabled={saving} onClick={onClose}>
            <T>Skip for now</T>
          </Button>
          <Button disabled={busy || !(selected.length || changeAccess)} onClick={apply}>
            <T>Set up selected access</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
