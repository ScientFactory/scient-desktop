import { createScientexSession } from "@scientfactory/scientex";
import { expect, it } from "vite-plus/test";

const drawing = "\\begin{tikzpicture}\\draw (0,0)--(1,1);\\end{tikzpicture}";
const fraction = "\\frac{a}{b}";

function slide(...parts: string[]) {
  const source = [
    "\\documentclass{beamer}",
    "\\usepackage{beamertexpower}",
    "\\begin{document}",
    "\\begin{frame}{Demo}",
    parts.join("\r\n\r\n"),
    "\\end{frame}",
    "\\end{document}",
  ].join("\r\n");
  const edit = createScientexSession(source);
  const { paper } = edit;
  function point(text: string, caret = 0) {
    const field = paper.block(0).fields.findIndex((f) => f.text === text);
    expect(field).toBeGreaterThanOrEqual(0);
    return { block: 0, field, caret };
  }
  function verify(expected: string) {
    expect(edit.source()).toBe(expected);
    expect(paper.block(0).fields).toEqual(createScientexSession(expected).paper.block(0).fields);
    expect(paper.history(false)).toBe(true);
    expect(edit.source()).toBe(source);
    expect(paper.history(true)).toBe(true);
    expect(edit.source()).toBe(expected);
  }
  return { source, edit, paper, point, verify };
}

it.each(["$x+" + fraction + "$", "\\(x+" + fraction + "\\)", "\\[x+" + fraction + "\\]"])(
  "copies and replaces an explicit fraction inside %s between protected drawings",
  (formula) => {
    const { source, paper, point, verify } = slide(drawing, formula, drawing);
    const { from, to, unit } = paper.selectionSteps!(point("a"))[1]!;
    expect(paper.clipboard!(0, from, to, unit)?.markup).toBe("$" + fraction + "$");
    expect(paper.paste!(0, from, to, { plain: "α", markup: "$\\alpha$" }, unit)).toBe(true);
    verify(source.replace(fraction, "\\alpha"));
  },
);

it("pastes a dragged formula into a second formula without nesting delimiters", () => {
  const formula = "$x+\\alpha+y$";
  const { source, paper, point, verify } = slide(
    "Given " + formula + ".",
    drawing,
    "Solve \\(" + fraction + "\\).",
  );
  const copied = paper.clipboard!(0, point("x+"), point("+y", 2))!;
  expect(copied.markup).toBe(formula);
  const from = point("a");
  const to = point("b", 1);
  expect(paper.paste!(0, from, to, copied)).toBe(true);
  expect(paper.paste!(0, from, to, copied)).toBe(false);
  verify(source.replace(fraction, "x+\\alpha+y"));
});

it("cuts a whole inline formula beside artwork and a comment without losing either", () => {
  const formula = "\\(" + fraction + "\\)";
  const { source, paper, point, verify } = slide(
    drawing,
    "% private",
    "Before " + formula + " after.",
  );
  const { from, to, unit } = paper.selectionSteps!(point("a")).at(-1)!;
  expect(paper.clipboard!(0, from, to, unit)?.markup).toBe(formula);
  expect(paper.replaceSelection!(0, from, to, "", unit)).toBe(true);
  verify(source.replace(formula, ""));
});

it("does not expose a hidden alternate through the single-field copy fallback", () => {
  const { source, edit, paper, point } = slide("Show $\\switch{secret}{visible}$ here.");
  const from = point("visible");
  const to = point("visible", 7);
  const copied = paper.clipboard!(0, from, to)!;
  expect(copied.plain).toBe("visible");
  expect(copied.markup).toBeUndefined();
  expect(copied.html).not.toContain("secret");
  const { unit } = paper.selectionSteps!(from).at(-1)!;
  expect(paper.clipboard!(0, from, to, unit)?.markup).toBeUndefined();
  expect(paper.replaceSelection!(0, from, to, "", unit)).toBe(false);
  expect(edit.source()).toBe(source);
});

it("refuses to paste a newly opaque command into a selected formula", () => {
  const { source, edit, paper, point } = slide(drawing, "Given $" + fraction + "$.");
  const { from, to, unit } = paper.selectionSteps!(point("a"))[1]!;
  expect(paper.paste!(0, from, to, { plain: "x", markup: "$\\unknownWrapper{x}$" }, unit)).toBe(
    false,
  );
  expect(edit.source()).toBe(source);
  expect(paper.revision).toBe(0);
});

it("keeps overlay item boundaries out of a partial slide selection", () => {
  const { source, edit, paper, point } = slide(
    "\\begin{itemize}\n\\item<1-> First\n\\item<2-> Second\n\\end{itemize}",
  );
  const from = point("First", 2);
  const to = point("Second", 3);
  expect(paper.clipboard!(0, from, to)?.markup).toBeUndefined();
  expect(paper.paste!(0, from, to, { plain: "x", markup: "$x$" })).toBe(false);
  expect(paper.replaceSelection!(0, from, to, "")).toBe(false);
  expect(edit.source()).toBe(source);
});
