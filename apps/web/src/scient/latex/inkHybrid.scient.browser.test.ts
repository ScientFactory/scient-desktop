import { expect, it } from "vite-plus/test";
import { userEvent } from "vitest/browser";
import { createScientexSession } from "@scientfactory/scientex";
import { mountInk } from "@scientfactory/ink";
import { createMathRenderer } from "./scientTeX/mathRenderer";
import "./scient-latex.css";

function documentFor(body: string) {
  return createScientexSession(
    "\\documentclass{article}\n\\newcommand{\\V}[1]{\\mathrm{Var}(#1)}\n\\begin{document}\n" +
      body +
      "\n\\end{document}",
  );
}
function mounted(body: string) {
  const doc = documentFor(body);
  const host = document.createElement("div");
  host.style.cssText = "height:560px;width:720px";
  document.body.append(host);
  const view = mountInk(host, doc.paper, {
    browserProse: true,
    renderMath: createMathRenderer(),
    writing: "Text",
    formula: "Formula",
    protectedContent: "Protected",
    refused: "Refused",
    unstored: "Unstored",
    editing: () => {},
    hold: () => true,
    toolbar: false,
  });
  view.goToBlock(0);
  view.focus();
  const input = host.querySelector<HTMLTextAreaElement>("[data-ink-writing]")!;
  return {
    host,
    view,
    input,
    doc,
    [Symbol.dispose]() {
      view.unmount();
      host.remove();
    },
  };
}
it("wraps unspaced text and keeps a single live input across edits", async () => {
  using f = mounted("汉字测试".repeat(100));
  expect(f.input.wrap).toBe("soft");
  expect(f.input.scrollWidth).toBeLessThanOrEqual(f.input.clientWidth + 1);
  expect(f.input.offsetHeight).toBeGreaterThan(60);
  await userEvent.keyboard("abc");
  expect(f.doc.source()).toContain("abc汉字");
  expect(document.activeElement).toBe(f.input);
  expect(f.view.history(false)).toBe(true);
  expect(f.doc.source()).not.toContain("abc");
});
it("maps the live caret after insertion and parks an ambiguous replacement", async () => {
  using f = mounted("Alpha one.\n\nBravo.");
  await userEvent.keyboard("{ArrowRight}");
  const next = documentFor("Inserted.\n\nAlpha one.\n\nBravo.");
  f.view.replaceDocument(next.paper);
  await userEvent.keyboard("Z");
  expect(next.source()).toContain("Inserted.\n\nAZlpha one.");
  const ambiguous = documentFor("AZlpha one.\n\nAZlpha one.");
  f.view.replaceDocument(ambiguous.paper);
  expect(document.activeElement).not.toBe(f.input);
});
it("preserves generated operators while editing only the argument", () => {
  using f = mounted("Measure $\\V{x}$ here.");
  const formula = f.host.querySelector('[data-block="0"]')!;
  expect(formula.textContent).toContain("Var(x)");
  expect(formula.querySelector("[data-mathlive]")?.textContent).toBe("Var");
  const field = f.doc.paper.block(0).fields.findIndex((x) => x.text === "x");
  expect(f.doc.paper.replace(0, { block: 0, field, caret: 1 }, "y")).toBe(true);
  expect(f.doc.source()).toContain("Measure $\\V{y}$ here.");
});
it("leaves an unknown expression unresolved and clones cached MathML per field", () => {
  const render = createMathRenderer();
  expect(render("\\Unresolved{x}")).toBeNull();
  const formula = render("x+1")!;
  expect(formula.textContent).toBe("x+1");
  formula.dataset.inkField = "2";
  expect(render("x+1")!.dataset.inkField).toBeUndefined();
});

it("extends by one wrapped line rather than selecting the rest of the paragraph", async () => {
  using f = mounted("Some long sentence with several words. ".repeat(15) + "\n\nNext.");
  await userEvent.keyboard("{Shift>}{ArrowDown}{/Shift}");
  expect(f.input.selectionEnd).toBeGreaterThan(0);
  expect(f.input.selectionEnd).toBeLessThan(200);
});

it("retains vertical movement and the focused field in mixed paragraphs", async () => {
  const text = "Multiple lines of scientific text. ".repeat(15) + "with $x$ here.";
  using f = mounted(text);
  f.input.setSelectionRange(150, 150);
  await userEvent.keyboard("{ArrowDown}");
  expect(f.input.selectionStart).toBeGreaterThan(150);
  expect(f.input.selectionStart).toBeLessThan(310);
  const caret = f.input.selectionStart;
  f.view.replaceDocument(documentFor("New.\n\n" + text).paper);
  expect(document.activeElement).toBe(f.input);
  expect(f.input.selectionStart).toBe(caret);
});

it("shows wrapped composition without prematurely changing source", () => {
  using f = mounted("Text.");
  const start = f.doc.source();
  f.input.dispatchEvent(new CompositionEvent("compositionstart"));
  f.input.value = "汉字测试".repeat(50);
  f.input.dispatchEvent(new InputEvent("input", { isComposing: true }));
  expect(f.doc.source()).toBe(start);
  expect(f.input.clientHeight).toBeGreaterThanOrEqual(f.input.scrollHeight - 1);
  f.input.dispatchEvent(new CompositionEvent("compositionend"));
  expect(f.doc.source()).toContain("汉字测试");
});

it("undoes a burst next to a formula as one edit", async () => {
  using f = mounted("First $x$ last.");
  const original = f.doc.source();
  await userEvent.keyboard("abc");
  expect(f.doc.source()).toContain("abcFirst");
  expect(f.view.history(false)).toBe(true);
  expect(f.doc.source()).toBe(original);
});

it("keeps Home and End inside a single field beside math", async () => {
  using f = mounted("First $x$ last.");
  await userEvent.keyboard("{End}");
  expect(f.input.selectionStart).toBe("First ".length);
  await userEvent.keyboard("{Shift>}{Home}{/Shift}");
  expect(f.input.selectionDirection).toBe("backward");
  expect(f.input.selectionStart).toBe(0);
  expect(f.input.selectionEnd).toBe("First ".length);
  await userEvent.keyboard("New ");
  expect(f.doc.source()).toContain("New $x$ last.");
});

it("uses the visible line boundary in a wrapped native paragraph", async () => {
  using f = mounted("Multiple lines of scientific prose. ".repeat(20));
  await userEvent.keyboard("{End}");
  expect(f.input.selectionStart).toBeGreaterThan(10);
  expect(f.input.selectionStart).toBeLessThan(150);
  await userEvent.keyboard("{Home}");
  expect(f.input.selectionStart).toBe(0);
});

it("retains only the focused mixed row outside the viewport and releases it on blur", () => {
  using f = mounted("First $x$ here.\n\n" + "Body paragraph.\n\n".repeat(500));
  const scroll = f.host.querySelector<HTMLElement>("[data-scient-ink]")!;
  const first = f.host.querySelector('[data-block="0"]')!;
  scroll.scrollTop = scroll.scrollHeight;
  scroll.dispatchEvent(new Event("scroll"));
  expect(first.isConnected).toBe(true);
  expect(f.host.querySelectorAll("[data-block]").length).toBeLessThan(100);
  f.input.blur();
  scroll.dispatchEvent(new Event("scroll"));
  expect(first.isConnected).toBe(false);
});
