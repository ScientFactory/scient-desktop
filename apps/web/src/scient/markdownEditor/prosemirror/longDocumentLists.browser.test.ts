import "../../../index.css";
import "../scient-markdown-editor.css";

import { mSource } from "gt-react";
import { TextSelection } from "prosemirror-state";
import { describe, expect, it, vi } from "vite-plus/test";

import { act } from "../../../../test/render";
import { ScientMarkdownEditorView } from "./view";

/** Lists whose first or last item starts or ends with a block that has margins of its own. */
const LISTS = [
  "- tight a\n- tight b",
  "- loose a\n\n- loose b",
  "- n1\n  - n2\n    - n3",
  "9. nine\n10. ten\n11. eleven",
  "- [ ] task a\n- [x] task b",
  "- ```js\n  code()\n  ```",
  "- > quoted in item",
  "- text\n\n  > quoted last",
  "- # heading in item",
  "- | a | b |\n  | - | - |\n  | 1 | 2 |",
  "- $$\n  x^2\n  $$",
  "- item with $a+b$ math",
  "- last has nested\n  - inner",
  "- ![image](x.png)",
];

function longDocument(): string {
  const blocks: string[] = [];
  for (let index = 0; index < 220; index += 1)
    blocks.push(index % 2 === 0 ? `Paragraph ${index}.` : LISTS[((index - 1) / 2) % LISTS.length]!);
  return `${blocks.join("\n\n")}\n`;
}

function mount(stack: AsyncDisposableStack) {
  const controller = new ScientMarkdownEditorView({
    messages: () => mSource,
    source: longDocument(),
    revision: "r0",
    ariaLabel: "Document",
    mode: "write",
    onUserSourceChange: vi.fn(),
  });
  stack.defer(() => controller.destroy());
  const scroller = document.createElement("div");
  scroller.style.cssText = "height:400px;width:600px;overflow-y:auto;";
  const host = document.createElement("div");
  scroller.append(host);
  document.body.append(scroller);
  stack.defer(() => scroller.remove());
  const view = controller.mount(host);
  expect(view.dom.classList.contains("is-scient-long-document")).toBe(true);
  return { scroller, view };
}

/** Each laid-out box in the top-level lists, relative to the editor. */
function listBoxes(root: HTMLElement): string[] {
  const origin = root.getBoundingClientRect();
  const boxes: string[] = [];
  for (const list of root.querySelectorAll(":scope > :is(ul, ol)"))
    for (const element of [list, ...list.querySelectorAll("*")]) {
      const style = getComputedStyle(element);
      // Hidden parts (an unopened field) and fixed live regions have no place in the flow.
      if (style.display === "none" || style.position === "fixed") continue;
      const box = element.getBoundingClientRect();
      boxes.push(
        [box.top - origin.top, box.left - origin.left, box.height, box.width]
          .map((value) => value.toFixed(2))
          .join(","),
      );
    }
  return boxes;
}

describe("lists in long documents", () => {
  it("lay out the same whether the browser contains them or not", async () => {
    await using stack = new AsyncDisposableStack();
    const { view } = mount(stack);
    // Every list rendered: first as shown where the writer works, then contained as
    // `content-visibility: auto` contains a rendered block.
    const style = document.createElement("style");
    style.textContent = `
      .shown > * { content-visibility: visible !important; }
      .shown.contained > :is(ul, ol) { contain: layout style paint; }
    `;
    document.head.append(style);
    stack.defer(() => style.remove());
    view.dom.classList.add("shown");
    const visible = listBoxes(view.dom);
    view.dom.classList.add("contained");
    expect(listBoxes(view.dom)).toEqual(visible);
  });

  it("keep the list the caret is in rendered, and its text selectable while skipped", async () => {
    await using stack = new AsyncDisposableStack();
    const { scroller, view } = mount(stack);
    const lists = view.dom.querySelectorAll<HTMLElement>(":scope > :is(ul, ol)");
    const last = lists[lists.length - 1]!;
    expect(getComputedStyle(last).contentVisibility).toBe("auto");
    // Skipped far below, its text is still in the document's selection and copy.
    const range = document.createRange();
    range.selectNodeContents(view.dom);
    expect(range.toString()).toContain("last has nested");
    // The caret's list is pinned and fully rendered, wherever it is scrolled.
    const end = view.state.doc.content.size;
    let inLast = -1;
    view.state.doc.forEach((node, offset) => {
      if (node.type.name === "bullet_list" || node.type.name === "ordered_list")
        inLast = offset + 3;
    });
    expect(inLast).toBeGreaterThan(0);
    expect(inLast).toBeLessThan(end);
    await act(() =>
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, inLast))),
    );
    scroller.scrollTop = 0;
    expect(getComputedStyle(last).contentVisibility).toBe("visible");
  });
});
