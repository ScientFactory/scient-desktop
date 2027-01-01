import katex from "katex";
import { describe, expect, it } from "vite-plus/test";
import { chatMarkdownClipboardPayload } from "@t3tools/shared/markdownClipboard";
import { registerScientClipboard } from "./scient/clipboard/scientClipboard";

registerScientClipboard();

function fixture(display = false) {
  const host = document.createElement("p");
  const math = document.createElement("span");
  math.className = display ? "scient-math-display" : "scient-math-inline";
  math.dataset.markdownCopy = display ? "$$\npH\n$$\n\n" : "$$pH$$";
  math.innerHTML = katex.renderToString("pH", { displayMode: display });
  host.append("Before ", math, " after");
  document.body.append(host);
  return { host, math, [Symbol.dispose]: () => host.remove() };
}

function copy(range: Range) {
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  const payload = chatMarkdownClipboardPayload(selection)!;
  const html = document.createElement("div");
  html.innerHTML = payload.html;
  return { payload, html };
}

describe("rendered math clipboard export", () => {
  it.each([false, true])("exports each formula once in both formats (display=%s)", (display) => {
    using formula = fixture(display);
    const { host, math } = formula;
    const original = host.innerHTML;
    const range = document.createRange();
    range.selectNode(host);
    const { payload, html } = copy(range);
    expect(payload.text.match(/pH/g)).toHaveLength(1);
    expect(html.textContent?.match(/pH/g)).toHaveLength(1);
    expect(html.textContent).toContain(math.dataset.markdownCopy);
    expect(html.querySelector("math, annotation, .katex")).toBeNull();
    expect(host.innerHTML).toBe(original);
    expect(math.querySelector("math")).not.toBeNull();
  });

  it("copies a partial visual formula as one complete source without mutating the selection", () => {
    using formula = fixture();
    const { math } = formula;
    const text = math.querySelector(".katex-html .mord")!.firstChild!;
    const range = document.createRange();
    range.setStart(text, 0);
    range.setEnd(text, 1);
    const { payload, html } = copy(range);
    expect(payload.text).toBe("$$pH$$");
    expect(html.textContent).toBe("$$pH$$");
    expect(range.startContainer).toBe(text);
    expect(range.endOffset).toBe(1);
  });

  it("preserves surrounding prose when a selection ends within math", () => {
    using formula = fixture();
    const { host, math } = formula;
    const range = document.createRange();
    range.setStart(host.firstChild!, 0);
    range.setEnd(math.querySelector(".katex-html .mord")!.firstChild!, 1);
    const { payload, html } = copy(range);
    expect(payload.text).toBe("Before $$pH$$");
    expect(html.textContent).toBe("Before $$pH$$");
  });

  it("exports source containing HTML characters as literal text", () => {
    using formula = fixture();
    const { host, math } = formula;
    const source = "$$x < y & \\text{<img src=x onerror=alert(1)>}$$";
    math.dataset.markdownCopy = source;
    const range = document.createRange();
    range.selectNode(host);
    const { payload, html } = copy(range);
    expect(payload.text).toContain(source);
    expect(html.textContent).toContain(source);
    expect(html.querySelector("img")).toBeNull();
  });
});
