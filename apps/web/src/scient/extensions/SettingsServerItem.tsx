import { mcpServerTransportSummary, type McpServerConfig } from "@t3tools/contracts/agentTools";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { MenuItem, MenuSeparator } from "../../components/ui/menu";
import { useSettingsServerActions } from "./extensionActions";
import { ActionFeedback, hasFeedback, ItemMenu } from "./ExtensionItems";
import { ActionError } from "./ExtensionsFeedback";
import { ExtensionRow } from "./ExtensionRow";
import { editedServerTransport, serverTransportText } from "./extensionsView";

/** An MCP server from this environment's settings, which agents receive without a connector. */
export function SettingsServerItem({
  name,
  server,
  editing,
  onEdit,
  onMove,
}: {
  readonly name: string;
  readonly server: McpServerConfig;
  /** Its one-line form is open, and shows its errors. */
  readonly editing: boolean;
  readonly onEdit: () => void;
  /** Absent where it can't become a connector. */
  readonly onMove: (() => void) | undefined;
}) {
  const gt = useGT();
  const actions = useSettingsServerActions(name, server);
  return (
    <ExtensionRow
      target={null}
      // Not every agent takes these, so this is not "All agents".
      audience={null}
      type={gt`MCP server`}
      name={name}
      tagline={mcpServerTransportSummary(server.transport)}
      status={
        [
          server.enabled ? null : gt({ context: "connector status, turned off" })`Off`,
          actions.managedBy === undefined
            ? null
            : gt`Managed by ${{ organization: actions.managedBy }}.`,
        ]
          .filter((text) => text !== null)
          .join(" · ") || null
      }
      trailing={
        actions.canManage ? (
          <ItemMenu name={name} target={null}>
            <MenuItem
              disabled={actions.locked}
              onClick={() => void actions.setEnabled(!server.enabled)}
            >
              {server.enabled ? gt`Turn off` : gt`Turn on`}
            </MenuItem>
            <MenuItem disabled={actions.locked} onClick={onEdit}>
              <T>Edit</T>
            </MenuItem>
            {onMove ? (
              <MenuItem disabled={actions.locked} onClick={onMove}>
                <T>Move to connectors…</T>
              </MenuItem>
            ) : null}
            <MenuSeparator />
            <MenuItem
              variant="destructive"
              disabled={actions.locked}
              onClick={() => void actions.remove()}
            >
              <T>Remove</T>
            </MenuItem>
          </ItemMenu>
        ) : null
      }
      feedback={
        !editing && hasFeedback(actions.feedback, false) ? (
          <ActionFeedback feedback={actions.feedback} />
        ) : null
      }
    />
  );
}

/**
 * Edits `server` as it was when Edit opened. It sits outside the rows, so a change or removal made
 * elsewhere keeps what was typed and the save is refused.
 */
export function EditSettingsServerDialog({
  name,
  server,
  onClose,
}: {
  readonly name: string;
  readonly server: McpServerConfig;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const actions = useSettingsServerActions(name, server);
  const messages = useMessages();
  const [text, setText] = useState(() => serverTransportText(server.transport));
  const [invalid, setInvalid] = useState<string | null>(null);
  // The row's earlier errors are not this form's.
  const [submitted, setSubmitted] = useState(false);
  const save = async () => {
    const transport = editedServerTransport(server.transport, text, messages);
    if (typeof transport === "string") return setInvalid(transport);
    setInvalid(null);
    setSubmitted(true);
    if (await actions.setTransport(transport)) onClose();
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && actions.busy === null) onClose();
      }}
    >
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>{gt`Edit ${{ name }}`}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <form
            id="settings-server"
            className="grid gap-1.5"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <Label htmlFor="settings-server-target">
              {server.transport.type === "http" ? gt`Server URL` : gt`Command`}
            </Label>
            <Input
              id="settings-server-target"
              value={text}
              autoFocus
              spellCheck={false}
              aria-invalid={invalid !== null || undefined}
              onChange={(event) => setText(event.target.value)}
            />
            <ActionError message={invalid ?? (submitted ? actions.feedback.error : null)} />
          </form>
        </DialogPanel>
        <DialogFooter>
          <Button size="sm" variant="outline" disabled={actions.busy !== null} onClick={onClose}>
            <T>Cancel</T>
          </Button>
          <Button size="sm" type="submit" form="settings-server" disabled={actions.locked}>
            <T>Save</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
