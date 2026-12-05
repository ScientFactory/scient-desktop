import "../../../index.css";

import { render, act } from "../../../../test/render";
import { describe, expect, it } from "vite-plus/test";

import { ScientMarkdownDocument } from "../ScientMarkdownDocument";
import { ScientMarkdownEditorView } from "../prosemirror/view";

describe("inline math layout", () => {
  // Relations and operators are KaTeX break points; a subscript or root ends in its strut.
  it.each(["E=mc^2", "a+b", "x_2", "\\sqrt{x}"])(
    "keeps $%s on its sentence's line without scrolling",
    async (tex) => {
      const host = document.createElement("div");
      host.style.width = "700px";
      await using screen = await render(null, { container: host, router: false });
      const controller = new ScientMarkdownEditorView({
        source: `Energy and mass are related by $${tex}$ in this paragraph.\n`,
        revision: "r0",
        mode: "write",
        ariaLabel: "Document",
      });
      try {
        await act(
          async () =>
            await screen.rerender(<ScientMarkdownDocument controller={controller} mode="write" />),
        );
        const formula = await renderedFormula(host);
        await document.fonts.ready;

        const lineTops = new Set(
          Array.from(formula.querySelectorAll(".katex-base"), (group) =>
            Math.round(group.getBoundingClientRect().top),
          ),
        );
        expect(lineTops.size).toBe(1);
        const paragraph = host.querySelector("p")!;
        expect(paragraph.getBoundingClientRect().height).toBeLessThan(
          2 * parseFloat(getComputedStyle(paragraph).lineHeight),
        );
        expect(formula.scrollWidth).toBe(formula.clientWidth);
      } finally {
        controller.destroy();
      }
    },
  );
});

async function renderedFormula(host: HTMLElement): Promise<HTMLElement> {
  await expect
    .poll(() => host.querySelector("[data-markdown-math='inline'] .katex"), { timeout: 5000 })
    .not.toBeNull();
  return host.querySelector<HTMLElement>("[data-markdown-math='inline']")!;
}
