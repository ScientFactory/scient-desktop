import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vitest/browser";
import { createScientexSession } from "@scientfactory/scientex";
import { mountInk } from "@scientfactory/ink";
import "./scient-latex.css";

function author(body: string, declarations = "") {
  const source =
    "\\documentclass{article}\n" +
    declarations +
    "\\begin{document}\n" +
    body +
    "\n\\end{document}";
  const session = createScientexSession(source);
  const host = document.createElement("div");
  host.style.cssText = "height:540px;width:720px";
  document.body.append(host);
  const view = mountInk(host, session.paper, {
    writing: "Text",
    formula: "Formula",
    protectedContent: "Protected",
    refused: "Refused",
    unstored: "Unstored",
    editing: () => {},
    hold: () => true,
    toolbar: false,
  });
  view.focus();
  return {
    host,
    input: host.querySelector("textarea")!,
    view,
    paper: session.paper,
    source: session.source,
    initial: source,
    [Symbol.dispose]() {
      view.unmount();
      host.remove();
    },
  };
}

function selected(input: HTMLTextAreaElement) {
  return input.value.slice(input.selectionStart, input.selectionEnd);
}
function mouse(field: Element, offset: number, type: string, detail = 0, shiftKey = false) {
  const range = document.createRange();
  range.setStart(field.firstChild!, offset);
  range.collapse(true);
  const rect = range.getBoundingClientRect();
  const EventType = type.startsWith("pointer") ? PointerEvent : MouseEvent;
  field.dispatchEvent(
    new EventType(type, {
      bubbles: true,
      cancelable: true,
      pointerType: "mouse",
      shiftKey,
      buttons: type === "pointerup" ? 0 : 1,
      clientX: rect.left,
      clientY: rect.top + rect.height / 2,
      detail,
    }),
  );
}

it("uses the new column after extending a selection with Shift-click", async () => {
  const line = "Alpha beta gamma delta";
  using f = author(Array(4).fill(line).join("\n\n"));
  await userEvent.keyboard("{ArrowRight>2/}{ArrowDown}");
  const field = f.host.querySelector('[data-block="2"] [data-ink-field="0"]')!;
  mouse(field, 18, "pointerdown", 1, true);
  mouse(field, 18, "pointerup", 1, true);
  expect(f.view.readSelection().selectedText).toBe(line.slice(2) + "\n\n" + line.slice(0, 18));
  await userEvent.keyboard("{Shift>}{ArrowDown}{/Shift}");
  expect(f.view.readSelection().selectedText).toBe(
    [line.slice(2), line, line.slice(0, 18)].join("\n\n"),
  );
});

it.each([true, false])(
  "materializes a multi-row drag once on release (backward %s)",
  (backward) => {
    using f = author("\\textbf{Start}\n\nMiddle $x$.\n\n\\textbf{Finish}");
    const field = (i: number) =>
      f.host.querySelector('[data-block="' + i + '"] [data-ink-field="0"]')!;
    const a = field(backward ? 2 : 0),
      b = field(backward ? 0 : 2);
    const selection = vi.spyOn(f.paper, "selection");
    try {
      mouse(a, 2, "pointerdown");
      mouse(b, 1, "pointermove");
      mouse(b, 3, "pointermove");
      expect(selection).not.toHaveBeenCalled();
      mouse(b, 3, "pointerup");
      expect(selection).toHaveBeenCalledTimes(1);
      expect(selected(f.input)).toContain("Middle");
      expect(f.input.selectionDirection).toBe(backward ? "backward" : "forward");
    } finally {
      selection.mockRestore();
    }
  },
);

it("includes the fixed base when a drag ends at the first character of its script", async () => {
  using f = author("Let $a\\alpha_i+c$ end.");
  const a = f.host.querySelector('math [data-ink-field="1"]')!;
  const i = f.host.querySelector('math [data-ink-field="2"]')!;
  mouse(a, 1, "pointerdown");
  mouse(i, 0, "pointermove");
  mouse(i, 0, "pointerup");
  expect(selected(f.input)).toBe("αi");
  await userEvent.keyboard("{Delete}");
  expect(f.source()).toBe(f.initial.replace("\\alpha_i", ""));
  expect(f.view.history(false)).toBe(true);
  expect(f.source()).toBe(f.initial);
});

it("extends the second press in whole words and reverses around the initial word", () => {
  using f = author("First middle last \\textbf{word}");
  const field = f.host.querySelector('[data-ink-field="0"]')!;
  mouse(field, 8, "pointerdown");
  mouse(field, 8, "pointerup");
  const caret = f.input.getBoundingClientRect();
  expect(document.elementFromPoint(caret.left + 1, caret.top + caret.height / 2)).not.toBe(f.input);
  mouse(field, 8, "pointerdown");
  mouse(field, 8, "mousedown", 2);
  mouse(field, 15, "pointermove");
  expect(selected(f.input)).toBe("middle last");
  mouse(field, 2, "pointermove");
  expect(selected(f.input)).toBe("First middle");
  expect(f.input.selectionDirection).toBe("backward");
  mouse(field, 8, "pointermove");
  expect(selected(f.input)).toBe("middle");
  mouse(field, 8, "pointerup");
  mouse(field, 2, "pointerdown");
  mouse(field, 4, "pointermove");
  mouse(field, 4, "pointerup");
  expect(selected(f.input)).toBe("rs");
  expect(f.source()).toBe(f.initial);
});

it("keeps word selection when a double click lands at the trailing space", () => {
  using f = author("First middle last \\textbf{word}");
  const field = f.host.querySelector('[data-ink-field="0"]')!;
  mouse(field, 12, "dblclick", 2);
  expect(selected(f.input)).toBe("middle");
});

it("uses painted lines for vertical movement and reverses Shift selection within a paragraph", async () => {
  const body = "Steady pace along this line. ".repeat(18).trim();
  using f = author(body + "\n\nNext paragraph.");
  f.input.setSelectionRange(6, 6);
  await userEvent.keyboard("{Shift>}{ArrowDown}{/Shift}");
  expect(f.input.value).toBe(body);
  expect(f.input.selectionStart).toBe(6);
  expect(f.input.selectionEnd).toBeGreaterThan(20);
  expect(f.input.selectionEnd).toBeLessThan(body.length / 2);
  const second = f.input.selectionEnd;
  await userEvent.keyboard("{Shift>}{ArrowUp}{/Shift}");
  expect(f.input.selectionStart).toBe(6);
  expect(f.input.selectionEnd).toBe(6);
  await userEvent.keyboard("{ArrowDown}");
  expect(f.input.selectionStart).toBe(second);
  await userEvent.keyboard("{Shift>}{ArrowUp}{/Shift}");
  expect(f.input.selectionDirection).toBe("backward");
  expect(selected(f.input)).toBe(body.slice(6, second));
  expect(f.source()).toBe(f.initial);
});

it("returns to the original field when reversing a Shift selection at a formatting boundary", async () => {
  using f = author("Before \\textbf{bold} after");
  await userEvent.keyboard("{ArrowRight>7/}{Shift>}{ArrowRight}{ArrowLeft}{/Shift}");
  expect(f.input.value).toBe("Before ");
  expect(f.input.selectionStart).toBe("Before ".length);
  await userEvent.keyboard("x");
  expect(f.source()).toBe(f.initial.replace("Before ", "Before x"));
});
