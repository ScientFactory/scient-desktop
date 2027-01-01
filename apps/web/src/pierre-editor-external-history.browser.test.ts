// Scient's Pierre patch: `externalHistory` lets a paired Markdown Source view leave undo to the
// document history. The editor then records no native history, so external updates never have to
// rebase one, whatever the document's size. Default editors keep native history unchanged.
import { EditStateManager } from "@pierre/diffs/edit";
import { describe, expect, it } from "vite-plus/test";
import { attach, insert } from "./pierreEditorTestkit";

let keys = 0;
const uniqueKey = () => `pierre-external-history-test:${++keys}`;

describe("Pierre externalHistory", () => {
  it("keeps native undo by default and still declines a rebase it cannot bound", async () => {
    const big = `${"x".repeat(300_000)}\n`;
    const view = await attach(big);
    try {
      insert(view.editor, 0, 0, "L");
      expect(view.editor.canUndo).toBe(true);
      expect(view.editor.prepareExternalEdits(`L${big}`, [{ start: 1, end: 1, text: "E" }])).toBe(
        null,
      );
      view.editor.undo();
      expect(view.editor.getText()).toBe(big);
    } finally {
      view.detach();
    }
  });

  it("records no native history and never runs a native undo", async () => {
    const view = await attach("A\n", { externalHistory: true });
    try {
      insert(view.editor, 0, 1, "B");
      expect(view.editor.getText()).toBe("AB\n");
      expect(view.editor.canUndo).toBe(false);
      expect(view.editor.canRedo).toBe(false);
      view.editor.undo();
      expect(view.editor.getText()).toBe("AB\n");
      view.content().focus();
      view.content().dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "z",
          code: "KeyZ",
          metaKey: true,
          ctrlKey: true,
          bubbles: true,
          composed: true,
          cancelable: true,
        }),
      );
      view.content().dispatchEvent(
        new InputEvent("beforeinput", {
          inputType: "historyUndo",
          bubbles: true,
          composed: true,
          cancelable: true,
        }),
      );
      expect(view.editor.getText()).toBe("AB\n");
    } finally {
      view.detach();
    }
  });

  it("prepares external edits over local edits in a 512 KiB document, overlapping ones too", async () => {
    const line = `${"a".repeat(79)}\n`;
    const big = line.repeat(Math.ceil((512 * 1024) / line.length));
    const view = await attach(big, { externalHistory: true });
    try {
      insert(view.editor, 0, 0, "L");
      const local = `L${big}`;
      view.editor.setSelections([
        { start: { line: 3, character: 2 }, end: { line: 3, character: 2 }, direction: "none" },
      ]);
      // Replaces the local insertion and inserts a line above the caret.
      const prepared = view.editor.prepareExternalEdits(local, [
        { start: 0, end: 2, text: "Z" },
        { start: line.length + 1, end: line.length + 1, text: "new\n" },
      ]);
      expect(prepared).not.toBeNull();
      prepared!();
      const expected = `Z${big.slice(1, line.length)}new\n${big.slice(line.length)}`;
      expect(view.editor.getText()).toBe(expected);
      expect(view.editor.getViewState().selections?.at(-1)?.start).toEqual({
        line: 4,
        character: 2,
      });
      expect(view.editor.canUndo).toBe(false);
    } finally {
      view.detach();
    }
  });

  it("keeps the composition, exact-source and staleness safeguards", async () => {
    const view = await attach("AB", { externalHistory: true });
    try {
      expect(view.editor.prepareExternalEdits("AX", [{ start: 2, end: 2, text: "C" }])).toBeNull();
      const prepared = view.editor.prepareExternalEdits("AB", [{ start: 2, end: 2, text: "C" }]);
      expect(prepared).not.toBeNull();
      insert(view.editor, 0, 0, "X");
      expect(() => prepared!()).toThrow("External editor update became stale");
      expect(view.editor.getText()).toBe("XAB");

      const composing = view.editor.prepareExternalEdits("XAB", [{ start: 3, end: 3, text: "C" }]);
      view
        .content()
        .dispatchEvent(
          new CompositionEvent("compositionstart", { bubbles: true, composed: true, data: "" }),
        );
      expect(view.editor.isComposing).toBe(true);
      expect(view.editor.prepareExternalEdits("XAB", [{ start: 3, end: 3, text: "C" }])).toBeNull();
      expect(() => composing!()).toThrow("External editor update became stale");
      view
        .content()
        .dispatchEvent(
          new CompositionEvent("compositionend", { bubbles: true, composed: true, data: "" }),
        );
      const resumed = view.editor.prepareExternalEdits("XAB", [{ start: 3, end: 3, text: "C" }]);
      expect(resumed).not.toBeNull();
      resumed!();
      expect(view.editor.getText()).toBe("XABC");
    } finally {
      view.detach();
    }
  });

  it("refuses a prepared commit when the history mode changed after preparing it", async () => {
    const view = await attach("AB", { externalHistory: true });
    try {
      const prepared = view.editor.prepareExternalEdits("AB", [{ start: 2, end: 2, text: "C" }]);
      view.editor.setOptions({ externalHistory: false });
      expect(() => prepared!()).toThrow("External editor update became stale");
      insert(view.editor, 0, 2, "D");
      expect(view.editor.canUndo).toBe(true);
      view.editor.undo();
      expect(view.editor.getText()).toBe("AB");
    } finally {
      view.detach();
    }
  });

  it("leaves a retained keyed document recording for the next default editor", async () => {
    const key = uniqueKey();
    const external = await attach("A", { externalHistory: true }, key);
    insert(external.editor, 0, 1, "B");
    expect(external.editor.canUndo).toBe(false);
    external.detach();
    expect(EditStateManager.get("file", key)?.document.canUndo).toBe(false);

    const native = await attach("A", {}, key);
    try {
      expect(native.editor.getText()).toBe("AB");
      insert(native.editor, 0, 0, "X");
      expect(native.editor.canUndo).toBe(true);
      native.editor.undo();
      expect(native.editor.getText()).toBe("AB");
      native.editor.redo();
      expect(native.editor.getText()).toBe("XAB");
    } finally {
      native.detach();
    }
  });

  it("hides another editor's native undo, and keeps it while the text is unchanged", async () => {
    const key = uniqueKey();
    const native = await attach("A", {}, key);
    insert(native.editor, 0, 1, "B");
    native.detach();

    const external = await attach("A", { externalHistory: true }, key);
    expect(external.editor.getText()).toBe("AB");
    expect(external.editor.canUndo).toBe(false);
    external.editor.undo();
    expect(external.editor.getText()).toBe("AB");
    external.detach();

    const resumed = await attach("A", {}, key);
    try {
      expect(resumed.editor.canUndo).toBe(true);
      resumed.editor.undo();
      expect(resumed.editor.getText()).toBe("A");
    } finally {
      resumed.detach();
    }
  });

  it("drops another editor's native entries once its own change makes them stale", async () => {
    const key = uniqueKey();
    const native = await attach("A", {}, key);
    insert(native.editor, 0, 1, "B");
    native.detach();

    const external = await attach("A", { externalHistory: true }, key);
    const prepared = external.editor.prepareExternalEdits("AB", [{ start: 1, end: 2, text: "C" }]);
    expect(prepared).not.toBeNull();
    prepared!();
    expect(external.editor.getText()).toBe("AC");
    external.detach();

    const resumed = await attach("A", {}, key);
    try {
      expect(resumed.editor.getText()).toBe("AC");
      expect(resumed.editor.canUndo).toBe(false);
      resumed.editor.undo();
      expect(resumed.editor.getText()).toBe("AC");
    } finally {
      resumed.detach();
    }
  });
});
