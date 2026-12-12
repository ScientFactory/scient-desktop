import { useState } from "react";
import { useAtomValue } from "@effect/atom-react";
import { Button } from "~/components/ui/button";
import { sameHostEnvironmentIdsAtom } from "~/scient/sameHost";
import { useAccounts, useAccountCommand } from "./useAccounts";
import { accountsState } from "./accountsState";
import { ACCOUNTS_PROTOCOL_6, type EnvironmentId, type AccountsSnapshot } from "@t3tools/contracts";
import { T } from "gt-react";
import { TriangleAlertIcon } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";

/** Shown while the key that encrypts saved accounts sits in a plain file, not a keychain. */
export function StoreKeyFileNotice({
  environmentId,
  canWrite,
  protection,
}: {
  environmentId: EnvironmentId;
  canWrite: boolean;
  protection: AccountsSnapshot["stores"]["scient"]["protection"];
}) {
  const { data } = useAccounts(environmentId);
  const local =
    useAtomValue(sameHostEnvironmentIdsAtom).has(environmentId) && !!window.desktopBridge;
  const move = useAccountCommand(accountsState.moveVaultToKeychain, environmentId);
  const [busy, setBusy] = useState(false);
  if (protection !== "file") return null;
  return (
    <Alert variant="warning" role="note">
      <TriangleAlertIcon aria-hidden />
      <AlertTitle>
        <T>Saved passwords are protected only by a file</T>
      </AlertTitle>
      <AlertDescription>
        <T>
          No keychain was available when Accounts was set up, so the key that encrypts saved
          passwords is kept in a plain file. Anyone who can read your user files can decrypt them.
        </T>
        {canWrite && local && (data?.accountsProtocol ?? 0) >= ACCOUNTS_PROTOCOL_6 ? (
          <Button
            size="xs"
            className="mt-2"
            variant="outline"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await move({});
              } finally {
                setBusy(false);
              }
            }}
          >
            <T>Move protection to keychain</T>
          </Button>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}
