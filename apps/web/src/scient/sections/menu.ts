import type { ContextMenuItem } from "@t3tools/contracts/ipc";
import { msg } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";

/** The thread menu's Section entry, which opens the section picker. */
export type SectionMenuId = "section";

export function sectionMenuItem(
  threadCount: number,
  resolve: MessageResolver,
): ContextMenuItem<SectionMenuId> {
  return {
    id: "section",
    label:
      threadCount > 1
        ? resolve(msg`Move to section (${{ count: threadCount }})…`)
        : resolve(msg("Move to section…")),
    icon: "list-filter",
  };
}
