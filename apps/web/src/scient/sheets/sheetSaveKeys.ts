import { resolveEventKeys } from "@t3tools/shared/keybindingMatching";
import type { KeyboardEvent } from "react";
import { isMacPlatform } from "~/lib/utils";

import type { SheetDocument } from "./sheetDocument";

/** Marks a workbook open for editing, and saves it with Mod+S wherever in it the focus is. */
export const sheetSaveKeys = (editing: SheetDocument | null) =>
  editing
    ? {
        "data-office-editor": "",
        onKeyDown: (event: KeyboardEvent) => {
          const command = isMacPlatform(navigator.platform) ? event.metaKey : event.ctrlKey;
          if (!command || event.shiftKey || event.altKey) return;
          if (!resolveEventKeys(event.nativeEvent).has("s")) return;
          event.preventDefault();
          if (!event.repeat) void editing.save();
        },
      }
    : {};
