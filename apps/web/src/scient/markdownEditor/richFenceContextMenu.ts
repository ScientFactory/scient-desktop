import type { ContextMenuItem } from "@t3tools/contracts/ipc";
import { msg } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";

import type { ScientRichFenceContextMenuAction } from "~/scient/presentation/RichFenceSourceActions";

const RICH_FENCE_CONTEXT_MENU_ITEMS = [
  { id: "edit-source", label: msg("Edit source") },
  { id: "copy-source", label: msg("Copy source") },
] as const satisfies readonly ContextMenuItem<ScientRichFenceContextMenuAction>[];

export function showScientRichFenceContextMenu(
  position: { readonly x: number; readonly y: number },
  showContextMenu: (
    items: readonly ContextMenuItem<ScientRichFenceContextMenuAction>[],
    position: { readonly x: number; readonly y: number },
  ) => Promise<ScientRichFenceContextMenuAction | null>,
  m: MessageResolver,
): Promise<ScientRichFenceContextMenuAction | null> {
  return showContextMenu(
    RICH_FENCE_CONTEXT_MENU_ITEMS.map((item) => ({ ...item, label: m(item.label) })),
    position,
  );
}
