import { useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent } from "react";

import { attachShortcutHost } from "../keyboard/host";
import type { ScientMarkdownBlockAction } from "./prosemirror/blocks";
import type { ScientMarkdownEditorView } from "./prosemirror/view";
import {
  SCIENT_MARKDOWN_COMMAND_SHORTCUTS,
  matchesScientMarkdownShortcut,
  type ScientMarkdownShortcutId,
} from "./shortcuts";

const CHROME_BLOCK_SHORTCUTS = [
  ["moveBlockUp", "move-up"],
  ["moveBlockDown", "move-down"],
  ["duplicateBlock", "duplicate"],
] as const satisfies ReadonlyArray<readonly [ScientMarkdownShortcutId, ScientMarkdownBlockAction]>;

// A task checkbox sits inside the editable document but edits no text, like a button.
function targetOwnsTextEditing(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    !target.matches("input[type='checkbox']") &&
    target.closest("input, textarea, select, [contenteditable]:not([contenteditable='false'])") !==
      null
  );
}

/**
 * Document shortcuts pressed outside the document text: on the buttons and menus around it. The
 * text itself and its nested fields handle their own keys first.
 */
export function useDocumentShortcuts(controller: ScientMarkdownEditorView) {
  const shortcutHost = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers this surface with the DOM shortcut host and detaches on unmount
  useEffect(() => {
    const host = shortcutHost.current;
    return host
      ? attachShortcutHost(host, "markdown", {
          native: (event, command) =>
            targetOwnsTextEditing(event.target) &&
            command !== "markdown.find" &&
            command !== "markdown.link",
          execute: (command, event) => {
            if (command === "markdown.find") {
              controller.requestFind(
                event.target instanceof HTMLElement && targetOwnsTextEditing(event.target)
                  ? event.target
                  : null,
              );
              return true;
            }
            if (targetOwnsTextEditing(event.target)) return true;
            return controller.executeKeyboardCommand(command);
          },
          accepts: (event) =>
            !(
              event.target instanceof Element &&
              event.target.closest("[data-keybinding-capture]:not([data-document-shortcut-host])")
            ),
        })
      : undefined;
  }, [controller]);
  const onShortcutKeyDown = (event: ReactKeyboardEvent) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing) return;
    if (matchesScientMarkdownShortcut(event, "find")) {
      // Find spans the rendered document even when a nested math/code
      // source field or a portaled control currently owns text focus.
      event.preventDefault();
      event.stopPropagation();
      const returnFocus =
        event.target instanceof HTMLElement &&
        event.target !== controller.view?.dom &&
        targetOwnsTextEditing(event.target)
          ? event.target
          : null;
      controller.requestFind(returnFocus);
      return;
    }
    if (matchesScientMarkdownShortcut(event, "link")) {
      event.preventDefault();
      event.stopPropagation();
      // Nested source fields own text editing and must not mutate the
      // outer document, but the app palette must not claim their Mod-K.
      if (!targetOwnsTextEditing(event.target)) controller.requestLinkEdit();
      return;
    }
    // ProseMirror and nested source/input editors own their direct text
    // commands. This fallback is only for non-text Markdown chrome whose
    // focus would otherwise strand document shortcuts on a button/menu.
    if (targetOwnsTextEditing(event.target)) return;
    if (matchesScientMarkdownShortcut(event, "selectAll")) {
      event.preventDefault();
      event.stopPropagation();
      controller.selectAll();
      return;
    }
    for (const [shortcutId, command] of SCIENT_MARKDOWN_COMMAND_SHORTCUTS) {
      if (!matchesScientMarkdownShortcut(event, shortcutId)) continue;
      event.preventDefault();
      event.stopPropagation();
      controller.execute(command);
      return;
    }
    for (const [shortcutId, action] of CHROME_BLOCK_SHORTCUTS) {
      if (!matchesScientMarkdownShortcut(event, shortcutId)) continue;
      event.preventDefault();
      event.stopPropagation();
      controller.executeBlock(action);
      return;
    }
  };
  return { shortcutHost, onShortcutKeyDown };
}
