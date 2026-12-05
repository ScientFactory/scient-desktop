import { TextSelection } from "prosemirror-state";
import { expect, it, vi } from "vite-plus/test";

import { orderedListMarkerOverhang } from "../../../../test/listMarkers";
import { act } from "../../../../test/render";
import "../../../index.css";
import "../scient-markdown-editor.css";

import { runScientMarkdownDocumentFont } from "./commands";
import { ScientMarkdownEditorView } from "./view";

async function mountEditor(source: string) {
  const editor = new ScientMarkdownEditorView({
    source,
    revision: "r0",
    mode: "write",
    ariaLabel: "Numbered lists",
    onUserSourceChange: vi.fn(),
  });
  const host = document.createElement("div");
  host.style.width = "480px";
  document.body.append(host);
  await act(() => editor.mount(host));
  // The plugin measures the editor's font in a microtask, and again once fonts finish loading.
  await act(() => document.fonts.ready);
  return {
    editor,
    view: editor.view!,
    lists: () => [...host.querySelectorAll("ol")],
    [Symbol.asyncDispose]: async () => {
      await act(() => editor.destroy());
      host.remove();
    },
  };
}

it("keeps markers fitting as a list is moved, grows and has its neighbour edited", async () => {
  const items = Array.from({ length: 9 }, (_, index) => `${index + 1}. Item`).join("\n");
  await using fixture = await mountEditor(`99. Late\n100. Later\n\nEnd\n\n${items}\n\nAfter\n`);
  const { editor, view } = fixture;
  // Moving a block deletes and reinserts the same list node.
  await act(() => {
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 3)));
  });
  await act(() => editor.executeBlock("move-down"));
  // The end of the short list's last paragraph: inside the item's, its list's and its own closings.
  const shortListEnd = () =>
    view.state.doc.child(0).nodeSize +
    view.state.doc.child(1).nodeSize +
    view.state.doc.child(2).nodeSize;
  await act(() => {
    view.dispatch(
      view.state.tr.setSelection(TextSelection.create(view.state.doc, shortListEnd() - 3)),
    );
  });
  await act(() => view.dispatch(view.state.tr.split(view.state.selection.from, 2)));
  await act(() => view.dispatch(view.state.tr.insertText("Tenth")));
  // The paragraph after a list touches it.
  await act(() => view.dispatch(view.state.tr.insertText("Edited ", shortListEnd() + 1)));

  const [late, grown] = fixture.lists();
  expect(late!.start).toBe(99);
  expect(late!.previousElementSibling?.textContent).toBe("End");
  expect(grown!.children).toHaveLength(10);
  expect(grown!.nextElementSibling?.textContent).toBe("Edited After");
  for (const list of fixture.lists())
    expect(orderedListMarkerOverhang(list)).toBeLessThanOrEqual(0);
});

it("fits nested letter and Roman markers and keeps a task checkbox at the list's edge", async () => {
  await using fixture = await mountEditor(
    "1. Outer\n\n   27. Middle\n\n       38. Deep\n       39. Deep\n\nAfter\n\n10. [ ] Ten\n11. [x] Eleven\n",
  );
  const lists = fixture.lists();
  expect(lists.map((list) => getComputedStyle(list).listStyleType)).toEqual([
    "decimal",
    "lower-alpha",
    "lower-roman",
    "decimal",
  ]);
  for (const list of lists) expect(orderedListMarkerOverhang(list)).toBeLessThanOrEqual(0);

  const tasks = lists[3]!;
  const checkbox = tasks.querySelector("input[type='checkbox']")!;
  expect(checkbox.getBoundingClientRect().left).toBeCloseTo(tasks.getBoundingClientRect().left, 0);
});

it("fits markers in a monospace document font, single digits included", async () => {
  await using fixture = await mountEditor(
    "---\nmainfont: Courier New\n---\n\n1. One\n2. Two\n\n   1. Middle\n\n      1. i\n      2. ii\n      3. iii\n\nAfter\n\n9. Nine\n10. Ten\n",
  );
  const lists = fixture.lists();
  expect(getComputedStyle(lists[0]!).fontFamily).toContain("Courier New");
  expect(lists.map((list) => getComputedStyle(list).listStyleType)).toEqual([
    "decimal",
    "lower-alpha",
    "lower-roman",
    "decimal",
  ]);
  // Markers fit exactly: allow one layout unit of rounding.
  for (const list of lists) expect(orderedListMarkerOverhang(list)).toBeLessThanOrEqual(1 / 64);
});

it("measures again when the document font changes", async () => {
  await using fixture = await mountEditor("1. One\n2. Two\n");
  const { view } = fixture;
  const [list] = fixture.lists();
  expect(orderedListMarkerOverhang(list!)).toBeLessThanOrEqual(0);

  await act(() =>
    runScientMarkdownDocumentFont(
      { fontFamily: "Courier New", fontSize: null },
      view.state,
      view.dispatch,
    ),
  );
  expect(getComputedStyle(list!).fontFamily).toContain("Courier New");
  // Markers fit exactly: allow one layout unit of rounding.
  expect(orderedListMarkerOverhang(list!)).toBeLessThanOrEqual(1 / 64);
});
