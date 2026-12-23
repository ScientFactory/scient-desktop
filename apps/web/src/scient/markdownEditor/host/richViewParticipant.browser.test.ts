import { mSource } from "gt-react";
import { describe, expect, it, vi } from "vite-plus/test";

import "../../../index.css";
import "../scient-markdown-editor.css";
import type { MarkdownPersistenceLease } from "../persistence/markdownPersistenceRegistry";
import { ScientMarkdownEditorView } from "../prosemirror/view";
import { richViewParticipant } from "./richViewParticipant";

const SOURCE = Array.from({ length: 80 }, (_, index) => `Paragraph ${index}.`).join("\n\n");

/** A dormant rich view in a 300px scroller, taking over with Source's caret at paragraph 40. */
function activated(caretVisible: boolean) {
  const controller = new ScientMarkdownEditorView({
    messages: () => mSource,
    source: SOURCE,
    revision: "r0",
    ariaLabel: "Document",
    mode: "write",
    onUserSourceChange: vi.fn(),
  });
  const scroller = document.createElement("div");
  scroller.style.cssText = "height:300px;width:600px;overflow-y:auto;";
  const host = document.createElement("div");
  scroller.append(host);
  document.body.append(scroller);
  const view = controller.mount(host);
  controller.setActive(false);
  // The view already shows the accepted text: activation only reads it back.
  const persistence = {
    getSnapshot: () => controller.session.session,
  } as unknown as MarkdownPersistenceLease;
  const participant = richViewParticipant({
    controller,
    persistence: () => persistence,
    shownVersion: () => 0,
    onShown: () => {},
    canEdit: () => true,
  });
  const caret = SOURCE.indexOf("Paragraph 40.") + 3;
  participant.activate(
    {
      selection: { anchor: caret, head: caret },
      top: { sourceOffset: 0, pixelOffset: 0 },
      caretVisible,
    },
    { focus: false },
  );
  const bounds = scroller.getBoundingClientRect();
  const head = view.coordsAtPos(view.state.selection.head);
  return {
    result: {
      caretInView: head.top >= bounds.top - 1 && head.bottom <= bounds.bottom + 1,
      // Source's first line, at the top as Source showed it, or moved up for the caret.
      lineOffset:
        Math.round(
          view.coordsAtPos(controller.session.documentPositionForSourceOffset(0)!).top - bounds.top,
        ) || 0,
    },
    [Symbol.dispose]() {
      controller.destroy();
      scroller.remove();
    },
  };
}

describe("rich view activation", () => {
  it("keeps Source's caret in view when the writer could see it there", () => {
    using screen = activated(true);
    expect(screen.result.caretInView).toBe(true);
    expect(screen.result.lineOffset).toBeLessThan(0);
  });

  it("leaves Source's caret off screen, at Source's first line, when the writer could not see it", () => {
    using screen = activated(false);
    expect(screen.result).toEqual({ caretInView: false, lineOffset: 0 });
  });
});
