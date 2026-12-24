import type { ClientSettings } from "@t3tools/contracts/settings";

import { updateClientSettings, useClientSettings } from "../../hooks/useSettings";

const selectFormattingRowVisible = (settings: ClientSettings) => settings.formattingRowVisible;

function setFormattingRowVisible(visible: boolean) {
  void updateClientSettings({ formattingRowVisible: visible });
}

/**
 * Whether the formatting row of the Markdown and LaTeX Visual editors is shown. One choice for
 * both editors and every document, hidden until the user opens it. It is a client setting, which
 * the desktop app writes to its settings file straight away, so quitting soon after keeps it
 * (local storage reaches the disk only after a delay).
 */
export function useFormattingRowVisible(): readonly [boolean, (visible: boolean) => void] {
  return [useClientSettings(selectFormattingRowVisible), setFormattingRowVisible];
}
