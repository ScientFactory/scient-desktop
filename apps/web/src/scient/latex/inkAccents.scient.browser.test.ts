import { expect, it } from "vite-plus/test";
import { userEvent } from "vitest/browser";
import { createScientexSession } from "@scientfactory/scientex";
import { mountInk } from "@scientfactory/ink";
import "./scient-latex.css";
import "katex/dist/katex-swap.min.css";

function render(body: string) {
  const initial =
    "\\documentclass{article}\n\\begin{document}\n\\[" + body + "\\]\n\\end{document}";
  const session = createScientexSession(initial);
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
    initial,
    source: session.source,
    view,
    [Symbol.dispose]() {
      view.unmount();
      host.remove();
    },
  };
}

it.each(["hat", "tilde"])("keeps the editable exit under a %s on the baseline", async (command) => {
  using f = render("\\" + command + "{\\mathbf s}_i");
  await document.fonts.ready;
  const over = f.host.querySelector("msub > mover")!;
  const body = over.firstElementChild!;
  const mark = over.lastElementChild!;
  const glyph = body.querySelector("mi")!;
  const exit = body.querySelector("[data-ink-boundary][data-ink-field]")!;
  expect(glyph.textContent).toBe("s");
  expect(glyph.getBoundingClientRect().height).toBeGreaterThan(0);
  expect(exit.getBoundingClientRect().height).toBe(0);
  expect(exit.getBoundingClientRect().width).toBe(0);
  expect(mark.getAttribute("stretchy")).toBe("false");
  expect(getComputedStyle(mark).fontFamily).toContain("KaTeX_Main");
  await userEvent.keyboard("{End}{ArrowRight}x");
  expect(f.source()).toBe(f.initial.replace("\\mathbf s}", "\\mathbf sx}"));
  expect(f.view.history(false)).toBe(true);
  expect(f.source()).toBe(f.initial);
});

it("retains extensible accents for multi-letter and compound expressions", () => {
  using f = render("\\widehat{AB}+\\widetilde{\\frac{a}{b}}");
  const marks = f.host.querySelectorAll('mover[accent="true"] > mo');
  expect(marks).toHaveLength(2);
  for (const mark of marks) expect(mark.getAttribute("stretchy")).not.toBe("false");
  expect(f.source()).toBe(f.initial);
});

it("keeps ordinary infinity and script arrows tight in a limit", () => {
  using f = render("\\limsup_{n\\to\\infty}a_n>-\\infty");
  const symbols = [...f.host.querySelectorAll("mo")].filter(
    (op) => op.textContent === "∞" || op.textContent === "→",
  );
  expect(symbols).toHaveLength(3);
  for (const atom of symbols) {
    expect(atom.getAttribute("lspace")).toBe("0");
    expect(atom.getAttribute("rspace")).toBe("0");
  }
});

it("spaces signs by neighboring atoms across script and field boundaries", () => {
  using f = render("\\hat{\\mathbf s}_i+G\\mathbf u_i+K_p,f(-k),x> -\\infty,a_{i+1}");
  const signs = [...f.host.querySelectorAll("mo")].filter(
    (op) => op.textContent === "+" || op.textContent === "−",
  );
  expect(signs.map((op) => op.getAttribute("form"))).toEqual([
    "infix",
    "infix",
    "prefix",
    "prefix",
    "infix",
  ]);
  for (const side of ["lspace", "rspace"]) {
    expect(signs.map((op) => op.getAttribute(side))).toEqual([
      "0.22222em",
      "0.22222em",
      "0",
      "0",
      "0",
    ]);
  }
  expect(f.source()).toBe(f.initial);
});

it("preserves spaces on both sides of text in a formula", async () => {
  using f = render("a\\text{ or }b");
  await document.fonts.ready;
  const word = [...f.host.querySelectorAll("mtext")].find((node) => node.textContent === " or ")!;
  const range = document.createRange();
  range.setStart(word.firstChild!, 1);
  range.setEnd(word.firstChild!, 3);
  const inner = range.getBoundingClientRect();
  const outer = word.getBoundingClientRect();
  expect(inner.left - outer.left).toBeGreaterThan(1);
  expect(outer.right - inner.right).toBeGreaterThan(1);
  expect(f.source()).toBe(f.initial);
});
