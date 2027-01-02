import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vitest/browser";
import { createScientexSession } from "@scientfactory/scientex";
import { mountInk } from "@scientfactory/ink";
import "../scient-latex.css";

function mount(title: string) {
  const source = [
    "\\documentclass{article}",
    `\\title{${title}}\\author{One}\\date{May}`,
    "\\begin{document}",
    "\\maketitle",
    "Body text.",
    "\\end{document}",
  ].join("\n\n");
  const doc = createScientexSession(source);
  const reveal = vi.fn();
  const host = document.createElement("div");
  host.style.cssText = "height:560px;width:720px";
  document.body.append(host);
  const view = mountInk(
    host,
    {
      ...doc.paper,
      reveal,
      block: doc.paper.block,
      get length() {
        return doc.paper.length;
      },
      get revision() {
        return doc.paper.revision;
      },
    },
    {
      writing: "Text",
      formula: "Formula",
      protectedContent: "Protected",
      refused: "Refused",
      unstored: "Unstored",
      editing: () => {},
      hold: () => true,
      toolbar: false,
    },
  );
  const line = (i: number) => host.querySelector<HTMLElement>(`[data-ink-title-line="${i}"]`)!;
  return {
    source,
    doc,
    host,
    view,
    reveal,
    line,
    remove() {
      view.unmount();
      host.remove();
    },
  };
}

it("types in the printed title with the mouse and keyboard, and leaves the other lines alone", async () => {
  const { source, doc, host, view, reveal, line, remove } = mount("A \\emph{new} result");
  try {
    const look = () => {
      const { fontSize, textAlign, whiteSpace } = getComputedStyle(line(0));
      return { fontSize, textAlign, whiteSpace, height: line(0).offsetHeight };
    };
    const before = look();
    expect(line(0).getAttribute("role")).toBe("heading");
    expect(line(0).textContent).toBe("A new result");
    const word = line(0).querySelector("em")!;
    await userEvent.click(word);
    await userEvent.keyboard("{End}");
    expect(view.readSelection().active).toMatchObject({ field: 2, caret: " result".length });
    // End goes to the end of the printed line. Click just inside the
    // emphasized word to extend it without changing the following text.
    const { width, height } = word.getBoundingClientRect();
    await userEvent.click(word, { position: { x: width - 1, y: height / 2 } });
    await userEvent.keyboard(" today");
    expect(doc.source()).toBe(source.replace("{new}", "{new today}"));
    expect(line(0).textContent).toBe("A new today result");
    expect(look()).toEqual(before);
    await userEvent.keyboard("{Backspace}{Backspace}{Enter}");
    expect(doc.source()).toBe(source.replace("{new}", "{new tod}"));
    expect(reveal).not.toHaveBeenCalled();

    await userEvent.click(line(1));
    expect(reveal).toHaveBeenCalledOnce();
    while (view.history(false));
    expect(doc.source()).toBe(source);
    expect(host.textContent).not.toContain("Unstored");
  } finally {
    remove();
  }
});

it("offers a place to type when the title is empty", async () => {
  const { source, doc, line, remove } = mount("");
  try {
    expect(line(0).textContent).toContain("Untitled");
    expect(line(0).offsetHeight).toBeGreaterThan(15);
    await userEvent.click(line(0));
    await userEvent.keyboard("New");
    expect(doc.source()).toBe(source.replace("\\title{}", "\\title{New}"));
    expect(line(0).textContent).toBe("New");
  } finally {
    remove();
  }
});

it("selects all of the body without the title", async () => {
  const { source, doc, host, view, remove } = mount("A result");
  try {
    view.goToBlock(1);
    view.focus();
    const input = host.querySelector<HTMLElement>("[data-ink-writing]")!;
    for (let i = 0; i < 3; i++)
      input.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "a",
          code: "KeyA",
          ...(/Mac/u.test(navigator.platform) ? { metaKey: true } : { ctrlKey: true }),
          bubbles: true,
          cancelable: true,
        }),
      );
    await userEvent.keyboard("x");
    expect(doc.source()).toContain("\\title{A result}");
    expect(doc.source()).not.toBe(source);
  } finally {
    remove();
  }
});
