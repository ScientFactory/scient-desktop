import { useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent } from "react";

import { isElementOfAnyWindow } from "~/lib/ownerWindow";

import { attachShortcutHost } from "../keyboard/host";
import type { ScientMarkdownEditorView } from "./prosemirror/view";
import {
  SCIENT_MARKDOWN_COMMAND_SHORTCUTS,
  matchesScientMarkdownShortcut,
  type ScientMarkdownShortcutId,
} from "./shortcuts";

/** The shortcuts a field that edits text gives up; it keeps every other one. */
const FIELD_SHORTCUTS: readonly ScientMarkdownShortcutId[] = ["find", "link"];

/** What `onShortcutKeyDown` answers, in this order. */
const CHROME_SHORTCUTS: readonly ScientMarkdownShortcutId[] = [
  ...FIELD_SHORTCUTS,
  "selectAll",
  ...SCIENT_MARKDOWN_COMMAND_SHORTCUTS.map(([id]) => id),
  "moveBlockUp",
  "moveBlockDown",
  "duplicateBlock",
];

// A task checkbox sits inside the editable document but edits no text, like a button.
function targetOwnsTextEditing(target: EventTarget | null): target is HTMLElement {
  return (
    isElementOfAnyWindow(target) &&
    !target.matches("input[type='checkbox']") &&
    target.closest("input, textarea, select, [contenteditable]:not([contenteditable='false'])") !==
      null
  );
}

function runShortcut(
  controller: ScientMarkdownEditorView,
  id: string,
  target: EventTarget | null,
): boolean {
  if (id === "find") {
    // Find spans the rendered document even when a nested math/code
    // source field or a portaled control currently owns text focus.
    const returnFocus = target !== controller.view?.dom && targetOwnsTextEditing(target);
    controller.requestFind(returnFocus ? target : null);
    return true;
  }
  // Nested source fields own text editing and must not mutate the
  // outer document, but the app palette must not claim their Mod-K.
  if (targetOwnsTextEditing(target)) return true;
  return id === "selectAll" ? controller.selectAll() : controller.executeKeyboardCommand(id);
}

/**
 * Document shortcuts pressed outside the document text, on the buttons and menus around it; the
 * text and its nested fields answer their own keys first. The DOM listener knows the writer's own
 * shortcuts, including sequences. Open menus are drawn outside this element, where only React's
 * event reaches, so that handler covers them, and the keys nobody can change (undo, select all).
 */
export function useDocumentShortcuts(controller: ScientMarkdownEditorView) {
  const shortcutHost = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers this surface with the DOM shortcut host and detaches on unmount
  useEffect(() => {
    const host = shortcutHost.current;
    const idOf = (command: string) => command.replace(/^markdown\./u, "");
    return host
      ? attachShortcutHost(host, "markdown", {
          native: (event, command) =>
            targetOwnsTextEditing(event.target) &&
            !FIELD_SHORTCUTS.some((id) => command === `markdown.${id}`),
          execute: (command, event) => runShortcut(controller, idOf(command), event.target),
          accepts: (event) =>
            !(
              isElementOfAnyWindow(event.target) &&
              event.target.closest("[data-keybinding-capture]:not([data-document-shortcut-host])")
            ),
        })
      : undefined;
  }, [controller]);
  const onShortcutKeyDown = (event: ReactKeyboardEvent) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing) return;
    const answered = targetOwnsTextEditing(event.target) ? FIELD_SHORTCUTS : CHROME_SHORTCUTS;
    const id = answered.find((shortcut) => matchesScientMarkdownShortcut(event, shortcut));
    if (id === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    runShortcut(controller, id, event.target);
  };
  return { shortcutHost, onShortcutKeyDown };
}
