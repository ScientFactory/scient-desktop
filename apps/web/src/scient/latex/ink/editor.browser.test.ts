import { expect, it, vi } from "vite-plus/test";
import { createInkEditor } from "./editor";
import { createLayout } from "./layout";

it("uses the same geometry for pagination and drawn rows", () => {
  const { layout, measureHeight } = createLayout(
    document.createElement("canvas").getContext("2d")!,
  );
  for (const text of [
    "",
    "wrapped words ".repeat(14),
    "e\u0301 + \u03c0",
    "$\\frac{1}{\\sqrt{x_2}}$ and $x^3$",
    "\\begin{align}\r\nx&=1\\\\\ny&=\\frac{1}{2}\n\\end{align}",
  ]) {
    for (const limit of [100, 700]) {
      expect(measureHeight(text, limit)).toBe(layout(text, limit).height);
    }
  }
});

it("edits a multiline equation without changing the following row or its line endings", () => {
  const source = "\\begin{equation*}\r\n  \\frac{1}{23}\n\\end{equation*}\r\nAfter.";
  const { editor, right, key, dispose } = setup(source);
  try {
    const after = editor.paragraph(1);
    const index = editor
      .paragraph(0)
      .stops.findIndex((stop) => stop.offset === source.indexOf("23") + 2);
    expect(index).toBeGreaterThan(0);
    right(index);
    key("7");
    expect(editor.source()).toBe(source.replace("23", "237"));
    expect(editor.paragraph(1)).toBe(after);
    editor.undo();
    expect(editor.source()).toBe(source);
  } finally {
    dispose();
  }
});

it("keeps unsupported equation bodies on their physical lines", () => {
  const source = "\\begin{equation}\nx\\label{n}\n\\end{equation}";
  const { editor, dispose } = setup(source);
  try {
    expect(
      editor
        .paragraph(1)
        .glyphs.map((g) => g.text)
        .join(""),
    ).toBe("x\\label{n}");
    expect(editor.source()).toBe(source);
  } finally {
    dispose();
  }
});

function setup(source: string) {
  const host = document.createElement("div");
  document.body.append(host);
  host.tabIndex = 0;
  host.focus();
  const editor = createInkEditor(host, source, 780);
  function key(key: string, shiftKey = false) {
    host.dispatchEvent(new KeyboardEvent("keydown", { key, shiftKey, cancelable: true }));
  }
  function right(count: number) {
    for (let i = 0; i < count; i++) key("ArrowRight");
  }
  return {
    host,
    editor,
    key,
    right,
    dispose() {
      editor.destroy();
      host.remove();
    },
  };
}

it("keeps an existing focus and edits the second denominator without rebuilding the next paragraph", () => {
  const source = String.raw`$\frac{x}{23}$ and $\frac{x}{23}$
unchanged`;
  const { host, editor, key, right, dispose } = setup(source);
  try {
    expect(host.querySelector("span")?.hidden).toBe(false);
    const other = editor.paragraph(1);
    const end = source.lastIndexOf("23") + 2;
    const index = editor.paragraph(0).stops.findIndex((s) => s.offset === end);
    expect(index).toBeGreaterThan(0);
    right(index);
    key("ArrowUp");
    expect(editor.current().offset).toBe(source.lastIndexOf("x") + 1);
    key("ArrowDown");
    expect(editor.current().offset).toBe(end);
    key("7");
    expect(editor.source()).toBe(source.slice(0, end) + "7" + source.slice(end));
    expect(editor.paragraph(1)).toBe(other);
    editor.undo();
    expect(editor.source()).toBe(source);
    editor.redo();
    key("ArrowLeft", true);
    expect(editor.selectedText()).toBe("7");
    key("Backspace");
    expect(editor.source()).toBe(source);
  } finally {
    dispose();
  }
});

it("expands an unbraced exponent and undoes back to the original notation", () => {
  const { editor, key, right, dispose } = setup("$x^2$");
  try {
    right(4);
    key("7");
    expect(editor.source()).toBe("$x^{27}$");
    editor.undo();
    key("Backspace");
    expect(editor.source()).toBe("$x^{}$");
    editor.undo();
    expect(editor.source()).toBe("$x^2$");
  } finally {
    dispose();
  }
});

it("supports empty slots and multiline history", () => {
  const { editor, key, dispose } = setup("");
  try {
    editor.insert("frac");
    key("x");
    key("ArrowDown");
    key("3");
    expect(editor.source()).toBe("$\\frac{x}{3}$");
    key("ArrowRight");
    key("Enter");
    key("A");
    expect(editor.source()).toBe("$\\frac{x}{3}$\nA");
    editor.undo();
    editor.undo();
    expect(editor.source()).toBe("$\\frac{x}{3}$");
  } finally {
    dispose();
  }
});

it("treats a named symbol as a single editable glyph and preserves source syntax", () => {
  const { editor, key, right, dispose } = setup("$\\alpha+\\beta$");
  try {
    expect(
      editor
        .paragraph(0)
        .glyphs.map((g) => g.text)
        .join(""),
    ).toBe("α+β");
    right(2);
    expect(editor.current().offset).toBe(7);
    key("x");
    expect(editor.source()).toBe("$\\alpha x+\\beta$");
    editor.undo();
    key("Backspace");
    expect(editor.source()).toBe("$+\\beta$");
    editor.undo();
    expect(editor.source()).toBe("$\\alpha+\\beta$");
  } finally {
    dispose();
  }
});

it("moves between matching matrix columns and edits an aligned row across physical newlines", () => {
  const source =
    "$\\begin{pmatrix}a&b\\\\c&d\\end{pmatrix}$\n\\begin{align}\nx&=1\\\\\ny&=2\n\\end{align}";
  const { editor, key, right, dispose } = setup(source);
  try {
    const matrix = editor.paragraph(0);
    expect(matrix.strokes).toHaveLength(2);
    right(matrix.stops.findIndex((s) => s.offset === source.indexOf("&b") + 2));
    key("ArrowDown");
    expect(editor.current().offset).toBe(source.indexOf("&d") + 2);
    key("7");
    expect(editor.source()).toBe(source.replace("&d", "&d7"));
    editor.undo();
    const align = editor.paragraph(1);
    const equals = align.glyphs.filter((g) => g.text === "=");
    expect(equals).toHaveLength(2);
    expect(equals[0]!.x).toBe(equals[1]!.x);
    expect(equals[0]!.y).toBeLessThan(equals[1]!.y);
    const target = source.indexOf("=2") - source.indexOf("\\begin{align}") + 2;
    for (
      let n = 0;
      n < 60 && (editor.current().line !== 1 || editor.current().offset !== target);
      n++
    )
      key("ArrowRight");
    key("7");
    expect(editor.source()).toBe(source.replace("=2", "=27"));
    editor.undo();
    expect(editor.source()).toBe(source);
  } finally {
    dispose();
  }
});
it("lays out upper and lower limits with operators and editable glyphs", () => {
  const { editor, dispose } = setup("\\[\\sum_{i=1}^{n}x_i+\\int_{0}^{1}y\\]");
  try {
    const { glyphs } = editor.paragraph(0);
    const get = (c: string) => glyphs.find((g) => g.text === c)!;
    expect(get("n").y).toBeLessThan(get("∑").y);
    expect(get("i").y).toBeGreaterThan(get("∑").y);
    expect(get("0").x).toBeGreaterThan(get("∫").x);
  } finally {
    dispose();
  }
});

it("keeps the 300th page reachable, releases old bitmaps and retains selection on a return trip", async () => {
  const viewport = document.createElement("div"),
    host = document.createElement("div");
  viewport.style.cssText = "height:360px;width:800px;overflow:auto";
  viewport.append(host);
  document.body.append(viewport);
  const source = Array.from({ length: 300 }, (_, i) => "Row " + i + " $\\frac{x}{23}$").join(
    "\n\\newpage\n",
  );
  const editor = createInkEditor(host, source, 720, undefined, { viewport, pageHeight: 920 });
  const canvases = host.getElementsByTagName("canvas");
  const first = canvases[0]!;
  const active = () => Array.from(canvases).filter((c) => c.width > 0);
  try {
    expect(editor.pageCount()).toBe(300);
    expect(active().length).toBeLessThan(10);
    expect(canvases[0]!.width).toBeGreaterThan(0);
    const go = (where: number) => {
      viewport.scrollTop = where;
      viewport.dispatchEvent(new Event("scroll"));
    };
    go(viewport.scrollHeight - 920);
    expect(first.width).toBe(0);
    expect(first.isConnected).toBe(false);
    expect(canvases.length).toBeLessThan(10);
    expect(canvases[canvases.length - 1]!.dataset.page).toBe("300");
    expect(canvases[canvases.length - 1]!.width).toBeGreaterThan(0);
    expect(active().length).toBeLessThan(10);
    go(0);
    host.focus();
    const key = (key: string) => host.dispatchEvent(new KeyboardEvent("keydown", { key }));
    key("o");
    expect(editor.source()).toBe("o" + source);
    editor.undo();
    expect(editor.source()).toBe(source);
    key("Enter");
    expect(editor.pageCount()).toBe(300);
    editor.undo();
    expect(editor.source()).toBe(source);
    expect(canvases[0]!.width).toBeGreaterThan(0);
  } finally {
    editor.destroy();
    viewport.remove();
  }
});

it("keeps pixels, history and selection intact after a rejected source edit or undo", () => {
  const host = document.createElement("div");
  document.body.append(host);
  let accept = false;
  const calls: unknown[] = [];
  const editor = createInkEditor(host, "abc\nxyz", 700, undefined, undefined, (...args) => {
    calls.push(args);
    return accept;
  });
  const key = (key: string) => host.dispatchEvent(new KeyboardEvent("keydown", { key }));
  try {
    key("ArrowRight");
    const plan = editor.paragraph(0);
    key("Backspace");
    expect(editor.source()).toBe("abc\nxyz");
    expect(editor.current().offset).toBe(1);
    expect(editor.paragraph(0)).toBe(plan);
    accept = true;
    key("7");
    expect(editor.source()).toBe("a7bc\nxyz");
    accept = false;
    editor.undo();
    expect(editor.source()).toBe("a7bc\nxyz");
    accept = true;
    editor.undo();
    expect(editor.source()).toBe("abc\nxyz");
    editor.redo();
    expect(editor.source()).toBe("a7bc\nxyz");
    expect(calls.at(-1)).toEqual([0, "abc", "a7bc"]);
  } finally {
    editor.destroy();
    host.remove();
  }
});

it("clears a reused page bitmap when undo restores the same paragraph height", () => {
  const viewport = document.createElement("div");
  const host = document.createElement("div");
  viewport.append(host);
  document.body.append(viewport);
  const editor = createInkEditor(host, "Text.", 720, undefined, { viewport, pageHeight: 920 });
  try {
    const first = host.querySelector("canvas")!;
    const initial = first.toDataURL();
    const bounds = vi.spyOn(viewport, "getBoundingClientRect");
    try {
      host.dispatchEvent(new KeyboardEvent("keydown", { key: "7" }));
      expect(bounds).not.toHaveBeenCalled();
    } finally {
      bounds.mockRestore();
    }
    expect(first.toDataURL()).not.toBe(initial);
    editor.undo();
    expect(host.querySelector("canvas")).toBe(first);
    expect(first.toDataURL() === initial).toBe(true);
  } finally {
    editor.destroy();
    viewport.remove();
  }
});

it.each([String.raw`\(x+1\)`, String.raw`\begin{equation*}x+1\end{equation*}`])(
  "retains both outer caret stops for %s",
  (source) => {
    const view = setup(source);
    try {
      const { stops } = view.editor.paragraph(0);
      expect(stops[0]).toMatchObject({ offset: 0, math: false });
      expect(stops.at(-1)).toMatchObject({ offset: source.length, math: false });
    } finally {
      view.dispose();
    }
  },
);
