import type { ConnectorSummary } from "@t3tools/contracts/scient/extensions";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../components/ui/dialog";
import { useAtomCommand } from "../../state/use-atom-command";
import { ActionError, commandFailureMessage } from "./ExtensionsFeedback";
import { updateConnector } from "./extensionsState";
import { type NamedValue, NamedValueRows, newNamedValue } from "./NamedValueRows";

/** Whether a connector can send extra request headers: hosted ones with a sign-in of their own. */
export const takesHeaders = (connector: ConnectorSummary) =>
  connector.local === undefined &&
  connector.source.type !== "plugin" &&
  connector.auth.type !== "source-control";

/** Changes a hosted connector's extra request headers; saved values can be replaced, not read. */
export function EditHeadersDialog({
  environmentId,
  connector,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly connector: ConnectorSummary;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const update = useAtomCommand(updateConnector, { reportFailure: false });
  const [headers, setHeaders] = useState<ReadonlyArray<NamedValue>>(() =>
    (connector.headers ?? []).map((header) => newNamedValue({ ...header, saved: true })),
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    const input = headers
      .filter((header) => header.name.trim() || header.value.trim())
      .map(({ name, value, secret }) => ({
        name: name.trim(),
        secret,
        ...(value.trim() ? { value: value.trim() } : {}),
      }));
    setSaving(true);
    setError(null);
    // Keys leave the form as soon as they are sent, whatever the outcome.
    setHeaders(headers.map((header) => (header.secret ? { ...header, value: "" } : header)));
    const result = await update({
      environmentId,
      input: { connectorId: connector.connectorId, headers: input },
    });
    setSaving(false);
    if (result._tag === "Success") onClose();
    else setError(commandFailureMessage(result, messages));
  };
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{gt`Request headers for ${{ name: connector.displayName }}`}</DialogTitle>
          <DialogDescription>
            <T>Sent with every request. A saved value stays until you type another.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="grid gap-3">
            <NamedValueRows kind="header" values={headers} onChange={setHeaders} />
            <ActionError message={error} />
          </div>
        </DialogPanel>
        <DialogFooter variant="bare">
          <Button variant="outline" onClick={onClose}>
            <T>Cancel</T>
          </Button>
          <Button disabled={saving} onClick={() => void save()}>
            <T>Save</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
