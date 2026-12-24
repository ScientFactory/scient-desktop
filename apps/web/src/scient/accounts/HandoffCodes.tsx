import { Fragment } from "react";
import { useGT, useMessages } from "gt-react";
import {
  ACCOUNTS_PROTOCOL_2,
  BACKUP_CODE_ID,
  SAVED_KEY_CODE_ID,
  type AccountHandoff,
} from "@t3tools/contracts/scient/accounts";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { Button } from "~/components/ui/button";
import { InputGroupAddon } from "~/components/ui/input-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import { accountsState } from "./accountsState";
import { useAccountCommand, useAccounts } from "./useAccounts";

/**
 * One click per code Scient found but couldn't be sure of, one for the saved authenticator key's
 * code where the box may take it, and one for the login's next backup code, which is never used
 * without it. The click sends an id; the server types the digits, which never reach this device.
 * A code picked among its message's numbers says so (in the toolbar, as its Insert's tooltip).
 */
export function HandoffCodeButtons({
  environmentId,
  handoff,
  canWrite,
  inToolbar = false,
  subtle = false,
}: {
  environmentId: EnvironmentId;
  handoff: AccountHandoff;
  canWrite: boolean;
  inToolbar?: boolean;
  subtle?: boolean;
}) {
  const insert = useAccountCommand(accountsState.insertHandoffCode, environmentId);
  const gt = useGT();
  const messages = useMessages();
  const protocol = useAccounts(environmentId).data?.accountsProtocol ?? 0;
  const codes = protocol >= ACCOUNTS_PROTOCOL_2 ? (handoff.codes ?? []) : [];
  const unsure = gt`Not sure: that message has more than one number. Check it before inserting.`;
  const found = codes.map((code) => {
    // Named by its sender when the code doesn't name the service itself; a chat by both.
    const source =
      code.app === "whatsapp"
        ? code.from
          ? `${code.from} · WhatsApp`
          : "WhatsApp"
        : (code.from ?? (code.source === "mail" ? gt`Mail` : gt`Messages`));
    const button = (
      <Button
        size="xs"
        variant={!subtle && codes.length === 1 ? "default" : "outline"}
        disabled={!canWrite}
        onClick={() => void insert({ handoffId: handoff.handoffId, codeId: code.codeId })}
      >
        {codes.length === 1
          ? gt`Insert code from ${{ source }}`
          : gt`Insert · ${{ source }}, ${{ when: formatRelativeTimeLabel(code.at, messages) }}`}
      </Button>
    );
    if (!code.ambiguous) return <Fragment key={code.codeId}>{button}</Fragment>;
    return inToolbar ? (
      <Tooltip key={code.codeId}>
        <TooltipTrigger render={button} />
        <TooltipPopup>{unsure}</TooltipPopup>
      </Tooltip>
    ) : (
      <Fragment key={code.codeId}>
        {button}
        <span className="text-xs text-muted-foreground">{unsure}</span>
      </Fragment>
    );
  });
  const key = handoff.savedKey ? (
    <Button
      key={SAVED_KEY_CODE_ID}
      size="xs"
      variant={!subtle && codes.length === 0 ? "default" : "outline"}
      disabled={!canWrite}
      onClick={() => void insert({ handoffId: handoff.handoffId, codeId: SAVED_KEY_CODE_ID })}
    >
      {gt`Insert authenticator code`}
    </Button>
  ) : null;
  return (
    <>
      {found}
      {key}
      {handoff.backupCodes ? (
        <Button
          size="xs"
          variant="outline"
          disabled={!canWrite}
          onClick={() => void insert({ handoffId: handoff.handoffId, codeId: BACKUP_CODE_ID })}
        >
          {gt`Use a backup code`}
        </Button>
      ) : null}
    </>
  );
}

/** The browser toolbar's Insert, for the sign-in waiting in this tab. */
export function BrowserCodeInsert({
  environmentId,
  tabId,
}: {
  environmentId: EnvironmentId;
  tabId: string;
}) {
  const { data, canWrite } = useAccounts(environmentId);
  const handoff = data?.handoffs?.find(
    (entry) =>
      entry.tabId === tabId && (entry.codes?.length || entry.backupCodes || entry.savedKey),
  );
  return handoff ? (
    <InputGroupAddon align="inline-end">
      <HandoffCodeButtons
        environmentId={environmentId}
        handoff={handoff}
        canWrite={canWrite}
        inToolbar
      />
    </InputGroupAddon>
  ) : null;
}
