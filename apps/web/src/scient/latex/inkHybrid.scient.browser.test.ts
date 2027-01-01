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
