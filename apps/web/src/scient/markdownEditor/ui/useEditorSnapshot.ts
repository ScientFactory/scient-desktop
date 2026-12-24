import { useSyncExternalStore } from "react";

import type { ScientMarkdownEditorSnapshot, ScientMarkdownEditorView } from "../prosemirror/view";

/**
 * The editor's state, which is new after every key. A menu's items read it themselves, so a
 * closed menu does not render while the writer types.
 */
export function useEditorSnapshot(
  controller: ScientMarkdownEditorView,
): ScientMarkdownEditorSnapshot {
  return useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
}
