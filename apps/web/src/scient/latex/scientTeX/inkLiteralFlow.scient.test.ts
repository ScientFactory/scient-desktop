import { createScientexSession } from "@scientfactory/scientex";
import { expect, it } from "vite-plus/test";

function example(body: string, setup = "") {
  const source = [
    "\\documentclass{article}",
    "\\usepackage{amsmath}",
    setup,
    "\\begin{document}",
    body,
    "\\end{document}",
  ].join("\n");
  const session = createScientexSession(source);
  const { paper } = session;
  const block = paper.block(0);
  expect(block.protectedBlock).toBeUndefined();
  expect(session.source()).toBe(source);
  function edit(before: string, after: string) {
    const field = block.fields.findIndex((item) => item.text === before);
    expect(field).toBeGreaterThanOrEqual(0);
    expect(paper.replace(paper.revision, { block: 0, field, caret: after.length }, after)).toBe(
      true,
    );
    expect(session.source()).toBe(source.replace(body, () => body.replace(before, () => after)));
    expect(paper.history(false)).toBe(true);
    expect(session.source()).toBe(source);
  }
  return { block, edit };
}

it("keeps verbatim delimiters, TeX syntax and dotless accents separate from adjacent prose", () => {
  const { block, edit } = example('A na\\"{\\i}ve \\verb|$%#\\bad{a}| example.');
  const tree = JSON.stringify(block.tree);
  expect(tree).toContain("ï");
  expect(tree).toContain("code");
  expect(tree).toContain("$%#");
  expect(block.fields.some((field) => field.math)).toBe(false);
  edit(" example.", " sample.");
});

it("keeps a display in a list and ignores a literal item command", () => {
  const { block, edit } = example(
    "\\begin{itemize}\n\\item Example \\verb|\\item| here.\n$$x=3$$\n\\item Second.\n\\end{itemize}",
  );
  expect(block.list).toBe("bullet");
  expect(block.tree).toMatchObject({ kind: "row", items: [expect.anything(), expect.anything()] });
  edit("x=3", "x=4");
});

it("maps math inside text back to the inner delimiters", () => {
  const { edit } = example("$$x\\text{ if $z\\not=1$ otherwise}$$");
  edit("z", "w");
});

it("honors explicit display tags without editing them", () => {
  const { block, edit } = example("$$% original formula\nh(x)\\eqno{(*)}% \\eqno(9)\n$$");
  expect(block.equationNumber).toBe("(*)");
  edit("h(x)", "g(x)");
});

it("keeps a forward reference in display math read-only while editing its neighbor", () => {
  const { block, edit } = example(
    "\\begin{align*}f(x)&=\\eqref{result}\\end{align*}\n\n" +
      "\\begin{equation}y=1\\label{result}\\end{equation}",
  );
  expect(JSON.stringify(block.tree)).toContain('"(1)"');
  expect(block.fields.map((field) => field.text)).not.toContain("(1)");
  edit("f(x)", "g(x)");
});

it("addresses the original cells of a column-vector macro", () => {
  const { block, edit } = example(
    "$$\\column{1\\\\2\\\\3}$$",
    "\\newcommand{\\column}[1]{\\left[\\begin{matrix} #1 \\end{matrix} \\right]}",
  );
  expect(JSON.stringify(block.tree)).toContain("square");
  edit("2", "7");
});

it("keeps tabular cells inside display delimiters", () => {
  const { block } = example("\\[\\begin{tabular}{|c|c|}1 & 2 \\\\ 3 & 4\\end{tabular}\\]");
  expect(block.table).toBeDefined();
  expect(block.fields.map((field) => field.text.trim())).toEqual(["1", "2", "3", "4"]);
});

it("draws repeated parameters once per occurrence without synthetic writable fields", () => {
  const { block, edit } = example(
    "Before $\\choosepair{a}{b}$ after.",
    "\\newcommand{\\choosepair}[2]{\\binom{#1^2 + #2^2}{#1+#2}}",
  );
  expect(JSON.stringify(block.tree)).toContain('"binom":true');
  expect(JSON.stringify(block.tree)).not.toContain('"chip":true');
  expect(block.fields.some((field) => field.text === "a" || field.text === "b")).toBe(false);
  edit("Before ", "New ");
});
