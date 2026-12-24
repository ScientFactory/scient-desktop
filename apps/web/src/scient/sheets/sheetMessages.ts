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
      const { cells, titles } = message;
      const detail = [notEntered(message.refused, m)?.detail];
      if (cells.length > 0 && titles.length > 0)
        detail.unshift(m(msg`Not replaced: ${{ cells: listed(titles, m) }}`));
      const details = detail.filter((one) => one !== undefined).join(". ");
      return { label: alsoChanged([...cells, ...titles], m), ...(details && { detail: details }) };
    }
    case "unplaced": {
      const edits = listed(message.cells, m);
      if (message.changed.length === 0)
        return {
          ...notEntered(message.refused, m),
          label: m(msg`Your edits no longer fit the file: ${{ cells: edits }}`),
        };
      const cells = listed(message.changed, m);
      const detail = [m(msg`Your edits: ${{ cells: edits }}`)];
      const refused = notEntered(message.refused, m);
      if (refused) detail.push(refused.detail);
      return {
        label: m(msg`Your edits no longer fit the file. It changed at ${{ cells }}`),
        detail: detail.join(". "),
      };
    }
    case "refused":
      return {
        label: m(msg`Not entered: ${{ cell: message.cell }}`),
        detail: message.titles?.length
          ? `${message.reason}. ${alsoChanged(message.titles, m)}`
          : message.reason,
      };
    case "unkept": {
      const also = message.also && sheetMessage(message.also, m);
      const label = m(msg("Save soon. These edits are not kept if Scient closes."));
      const detail = [also?.label, also?.detail].filter((one) => one !== undefined).join(". ");
      return { label, ...(detail && { detail }) };
    }
  }
}

const alsoChanged = (cells: readonly string[], m: MessageResolver) =>
  m(msg`Also changed in the file: ${{ cells: listed(cells, m) }}`);

/** The first few of them, and how many more there are. */
function listed(all: readonly string[], m: MessageResolver): string {
  const cells = all.slice(0, 5).join(", ");
  return all.length > 5 ? m(msg`${{ cells }} and ${{ more: all.length - 5 }} more`) : cells;
}

const notEntered = (refused: Refusal | undefined, m: MessageResolver) =>
  refused
    ? { detail: `${m(msg`Not entered: ${{ cell: refused.cell }}`)} (${refused.reason})` }
    : undefined;
