import type { AccountsSnapshot } from "@t3tools/contracts";
import { T } from "gt-react";
import { TriangleAlertIcon } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";

/** Shown while the key that encrypts saved accounts sits in a plain file, not a keychain. */
export function StoreKeyFileNotice({
  protection,
}: {
  protection: AccountsSnapshot["stores"]["scient"]["protection"];
}) {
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
      </AlertDescription>
    </Alert>
  );
}
