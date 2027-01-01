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
import { useCodesAtPage } from "./codesBesideBox";
import { useAccountCommand, useAccounts } from "./useAccounts";

/** One found code, or the saved authenticator key's, as a button: its id, words and whether it leads. */
export interface CodeChoice {
  readonly id: string;
  readonly label: string;
  /** Where it came from alone, for the line at the page's own box. */
  readonly from: string;
  readonly source: string;
  /** The person checks this code first: it was picked among its message's numbers. */
  readonly note?: string;
  readonly primary: boolean;
}

export function useCodeChoices(
  environmentId: EnvironmentId,
  handoff: AccountHandoff,
): ReadonlyArray<CodeChoice> {
  const gt = useGT();
  const messages = useMessages();
  const protocol = useAccounts(environmentId).data?.accountsProtocol ?? 0;
  const codes = protocol >= ACCOUNTS_PROTOCOL_2 ? (handoff.codes ?? []) : [];
  const unsure = gt`Not sure: that message has more than one number. Check it before inserting.`;
  const found = codes.map((code): CodeChoice => {
    // Named by its sender when the code doesn't name the service itself; a chat by both.
    const source =
      code.app === "whatsapp"
        ? code.from
          ? `${code.from} · WhatsApp`
          : "WhatsApp"
        : (code.from ?? (code.source === "mail" ? gt`Mail` : gt`Messages`));
    return {
      id: code.codeId,
      label:
        codes.length === 1
          ? gt`Insert code from ${{ source }}`
          : gt`Insert · ${{ source }}, ${{ when: formatRelativeTimeLabel(code.at, messages) }}`,
      source,
      from:
        codes.length === 1
          ? gt`From ${{ source }}`
          : gt`${{ source }}, ${{ when: formatRelativeTimeLabel(code.at, messages) }}`,
      ...(code.ambiguous ? { note: unsure } : {}),
      primary: codes.length === 1,
    };
  });
  return handoff.savedKey
    ? [
        ...found,
        {
          id: SAVED_KEY_CODE_ID,
          label: gt`Insert authenticator code`,
          from: gt`Authenticator code`,
          source: gt`Authenticator`,
          primary: codes.length === 0,
        },
      ]
    : found;
}

/**
 * Inserts what Scient found but couldn't be sure of, the saved key's code or a backup code. The
 * click sends an id, and the server types the digits. Codes offered at the page's own code box
 * aren't repeated here.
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
  const choices = useCodeChoices(environmentId, handoff);
  const atPage = useCodesAtPage((state) => state.handoffs.has(handoff.handoffId));
  return (
    <>
      {(atPage ? [] : choices).map(({ id, label, note, primary }) => {
        const button = (
          <Button
            size="xs"
            variant={!subtle && primary ? "default" : "outline"}
            disabled={!canWrite}
            onClick={() => void insert({ handoffId: handoff.handoffId, codeId: id })}
          >
            {label}
          </Button>
        );
        if (note === undefined) return <Fragment key={id}>{button}</Fragment>;
        return inToolbar ? (
          <Tooltip key={id}>
            <TooltipTrigger render={button} />
            <TooltipPopup>{note}</TooltipPopup>
          </Tooltip>
        ) : (
          <Fragment key={id}>
            {button}
            <span className="text-xs text-muted-foreground">{note}</span>
          </Fragment>
        );
      })}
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
  const atPage = useCodesAtPage((state) => handoff && state.handoffs.has(handoff.handoffId));
  return handoff && (!atPage || handoff.backupCodes) ? (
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
