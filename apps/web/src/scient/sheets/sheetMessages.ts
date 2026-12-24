import type { Refusal } from "@scientfactory/scient-sheets";
import { msg } from "gt-react";
import type { MessageResolver } from "~/i18n/messages";

import type { SheetMessage } from "./sheetDocument";

const cell = /^\$?[A-Z]{1,3}\$?\d{1,7}(?=\s)/;

/** What stands in the way, in a few words. A stopped save names the cell it would have changed. */
export function sheetMessage(
  message: SheetMessage,
  m: MessageResolver,
): { readonly label: string; readonly detail?: string } {
  switch (message.kind) {
    case "stopped": {
      const { part, what } = message.problem;
      const at = cell.exec(what)?.[0];
      const place = at === undefined ? part : `${part}!${at}`;
      return {
        label: m(msg`Not saved. ${{ place }} would have changed. Your edits are kept.`),
        detail: what,
      };
    }
    case "failed":
      return { label: m(msg`Not saved. ${{ reason: message.text }}`) };
    case "recovery":
      return {
        label: m(msg("Not saved. Look at File versions. Your edits are kept.")),
        detail: message.text,
      };
    case "unconfirmed":
      return {
        label: m(msg("Save not confirmed. Your edits are kept. Save again.")),
        detail: message.text,
      };
    case "clashes": {
      const { cells, more } = few(message.cells);
      return {
        ...notEntered(message.refused, m),
        label:
          more > 0
            ? m(msg`Also changed in the file: ${{ cells }} and ${{ more }} more`)
            : m(msg`Also changed in the file: ${{ cells }}`),
      };
    }
    case "unplaced": {
      const { cells, more } = few(message.cells);
      return {
        ...notEntered(message.refused, m),
        label:
          more > 0
            ? m(msg`Your edits no longer fit the file: ${{ cells }} and ${{ more }} more`)
            : m(msg`Your edits no longer fit the file: ${{ cells }}`),
      };
    }
    case "refused":
      return {
        label: m(msg`Not entered: ${{ cell: message.cell }}`),
        detail: message.reason,
      };
    case "unkept":
      return { label: m(msg("Save soon. These edits are not kept if Scient closes.")) };
  }
}

const few = (cells: readonly string[]) => ({
  cells: cells.slice(0, 5).join(", "),
  more: cells.length - 5,
});

const notEntered = (refused: Refusal | undefined, m: MessageResolver) =>
  refused
    ? { detail: `${m(msg`Not entered: ${{ cell: refused.cell }}`)} (${refused.reason})` }
    : undefined;
