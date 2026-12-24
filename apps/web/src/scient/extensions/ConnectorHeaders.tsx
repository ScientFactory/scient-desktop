import type { ConnectorSummary, EnvironmentId } from "@t3tools/contracts";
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

/** A hosted connector's extra request headers, whose values can be replaced but not read. */
export function ConnectorHeaders({
  environmentId,
  connector,
  disabled,
}: {
  readonly environmentId: EnvironmentId;
  readonly connector: ConnectorSummary;
  readonly disabled: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const names = (connector.headers ?? []).map(({ name }) => name).join(", ");
  return (
    <>
      <span className="min-w-0 truncate text-sm text-muted-foreground">{names}</span>
      <Button size="sm" variant="outline" disabled={disabled} onClick={() => setEditing(true)}>
        <T>Edit</T>
      </Button>
      {editing ? (
        <EditHeadersDialog
          environmentId={environmentId}
          connector={connector}
          onClose={() => setEditing(false)}
        />
      ) : null}
    </>
  );
}

function EditHeadersDialog({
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
    setSaving(true);
    setError(null);
    const result = await update({
      environmentId,
      input: {
        connectorId: connector.connectorId,
        headers: headers
          .filter((header) => header.name.trim() || header.value.trim())
          .map(({ name, value, secret }) => ({
            name: name.trim(),
            secret,
            ...(value.trim() ? { value: value.trim() } : {}),
          })),
      },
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
