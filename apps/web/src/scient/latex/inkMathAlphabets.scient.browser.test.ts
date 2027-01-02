import { expect, it } from "vite-plus/test";
import { userEvent } from "vitest/browser";
import { createScientexSession } from "@scientfactory/scientex";
import { mountInk } from "@scientfactory/ink";
import { createMathRenderer } from "./scientTeX/mathRenderer";
import "./scient-latex.css";
import "katex/dist/katex-swap.min.css";

const raw = String.raw;

function render(preamble: string, formula: string) {
  const session = createScientexSession(
    `\\documentclass{article}\n${preamble}\n\\begin{document}\n\\[${formula}\\]\n\\end{document}`,
  );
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
    renderMath: createMathRenderer(),
  });
  return {
    host,
    source: session.source,
    input: host.querySelector("textarea")!,
    /** Each printed character with its weight, slant and bundled face. */
    letters: () =>
      Array.from(host.querySelectorAll("mi,mn,mo"), (atom) => {
        const style = getComputedStyle(atom);
        const face = /KaTeX_(\w+)/u.exec(style.fontFamily)?.[1] ?? "";
        const weight = Number(style.fontWeight) >= 700 ? "bold " : "";
        return `${atom.textContent} ${weight}${style.fontStyle} ${face}`;
      }),
    [Symbol.dispose]() {
      view.unmount();
      host.remove();
    },
  };
}

const unicodeMath = raw`\usepackage{unicode-math}`;
it("edits the selected digit in a double-struck run and restores the exact source", async () => {
  using f = render(unicodeMath, raw`\symbb{k1a}+\symbbit{d}z`);
  const original = f.source();
  await document.fonts.ready;
  const digit = f.host.querySelector("mn")!;
  expect(digit.parentElement!.textContent).toBe("𝕜𝟙𝕒");
  expect(f.host.textContent).toContain("ⅆ");
  const rect = digit.getBoundingClientRect();
  await userEvent.click(digit, { position: { x: rect.width * 0.2, y: rect.height / 2 } });
  expect(f.input.selectionStart).toBe(1);
  await userEvent.keyboard("{Shift>}{ArrowRight}{/Shift}");
  expect(f.input.selectionEnd).toBe(2);
  const mark = f.host.querySelector("[data-ink-selection]")!.getBoundingClientRect();
  expect(Math.abs(mark.left - rect.left)).toBeLessThan(2);
  expect(Math.abs(mark.right - rect.right)).toBeLessThan(2);
  await userEvent.keyboard("2");
  expect(f.source()).toBe(original.replace("k1a", "k2a"));
  expect(f.host.textContent).toContain("𝕜𝟚𝕒");
  await userEvent.keyboard("{Control>}z{/Control}");
  expect(f.source()).toBe(original);
});

it.each([
  // The digit and the sign print as they would outside the alphabet.
  [
    raw`\symbfit{x1+\alpha\Gamma}`,
    [
      "x bold italic Math",
      "1 normal Main",
      "+ normal Main",
      "α bold italic Math",
      "Γ bold italic Math",
    ],
  ],
  [raw`\symbf{x1\alpha}`, ["x bold normal Main", "1 bold normal Main", "α bold italic Math"]],
  [raw`\symsfit{ab}c`, ["a italic SansSerif", "b italic SansSerif", "c italic Math"]],
  // An inner alphabet replaces the letters it has. Scripts stay inside the outer one.
  [
    raw`\symbfit{x_y\symbb{R}}z`,
    ["x bold italic Math", "y bold italic Math", "R normal AMS", "z italic Math"],
  ],
  [raw`\bm{\symsfit{T}}`, ["T bold italic SansSerif"]],
])("prints %s in the faces of its alphabet", async (formula, expected) => {
  using f = render(unicodeMath + raw`\usepackage{bm}`, formula);
  await document.fonts.ready;
  expect(f.letters()).toEqual(expected);
});

it("keeps the bold digits of an ISO alphabet upright", () => {
  using f = render(raw`\usepackage[bold-style=ISO]{unicode-math}`, raw`\symbf{x0}`);
  expect(f.letters()).toEqual(["x bold italic Math", "0 bold normal Main"]);
});

it("leaves an upright digit light inside a bold alphabet", () => {
  using f = render(unicodeMath, raw`\symbf{x\symup{y1}}`);
  expect(f.letters()).toEqual(["x bold normal Main", "y normal Main", "1 normal Main"]);
});

it("draws a name declared by \\bmdefine in bold", () => {
  using f = render(raw`\usepackage{bm}\bmdefine\Bx{ x}\bmdefine\BD{\Delta}`, raw`\Bx\BD`);
  expect(f.letters()).toEqual(["x bold italic Math", "Δ bold normal Main"]);
});
