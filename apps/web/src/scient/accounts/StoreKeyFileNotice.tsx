import type { AccountsSnapshot } from "@t3tools/contracts";
import { T } from "gt-react";
import { TriangleAlertIcon } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";

/** Shown while the key that encrypts saved accounts sits in a plain file, not a keychain. */
export function StoreKeyFileNotice({
  protection,
  developmentIdentity,
}: {
  developmentIdentity?: boolean | undefined;
  protection: AccountsSnapshot["stores"]["scient"]["protection"];
}) {
  if (protection !== "file" || developmentIdentity) return null;
  return (
    <Alert variant="warning" role="note">
      <TriangleAlertIcon aria-hidden />
      <AlertTitle>
        <T>Saved passwords are protected only by a file</T>
      </AlertTitle>
      <AlertDescription>
        <T>
          Anyone who can read both the key file and the encrypted vault can read your saved
          passwords.
        </T>
      </AlertDescription>
    </Alert>
  );
}
