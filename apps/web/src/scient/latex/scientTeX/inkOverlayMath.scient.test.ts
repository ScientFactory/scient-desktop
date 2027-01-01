import { createScientexSession } from "@scientfactory/scientex";
import { expect, it } from "vite-plus/test";

const power = "\\usepackage{beamertexpower}";

function slide(math: string, preamble = "") {
  const source = [
    "\\documentclass{beamer}",
    preamble,
    "\\begin{document}",
    "\\begin{frame}{Demo}",
    "\\[" + math + "\\]",
    "\\end{frame}",
    "\\end{document}",
  ].join("\n");
  const session = createScientexSession(source);
  const { paper } = session;
  const fields = paper
    .block(0)
    .fields.filter((f) => f.math)
    .map((f) => f.text);
  function replace(word: string) {
    const field = paper.block(0).fields.findIndex((f) => f.math && f.text.includes(word));
    expect(field).toBeGreaterThanOrEqual(0);
    const caret = paper.block(0).fields[field]!.text.indexOf(word);
    const from = { block: 0, field, caret };
    const to = { ...from, caret: caret + word.length };
    expect(paper.replaceSelection!(paper.revision, from, to, "edited")).toBe(true);
    const updated = source.replace(word, "edited");
    expect(session.source()).toBe(updated);
    expect(paper.block(0).fields).toEqual(createScientexSession(updated).paper.block(0).fields);
    expect(paper.history(false)).toBe(true);
    expect(session.source()).toBe(source);
  }
  return { fields, replace };
}

it.each(["\\only{term}<2->", "\\onslide+<3>{term}", "\\onslide*<4>{term}", "\\alert{term}<5>"])(
  "keeps specifications outside the editable body of %s",
  (command) => {
    const { fields, replace } = slide("\\frac{" + command + "}{base}");
    expect(fields.join("")).toBe("termbase");
    replace("term");
  },
);

it("protects hidden content without dropping visible siblings", () => {
  const { fields, replace } = slide(
    "start+\\only<article>{secret}+\\only{draft}<0>+\\phantom{ghost}+\\pause[2]finish",
  );
  expect(fields.join("")).toBe("start++++finish");
  replace("finish");
});

it.each([
  "\\alt{first}{second}<3>",
  "\\temporal<2>{first}{second}{third}",
  "\\invisible<1->{first}",
])("keeps ambiguous alternatives in %s out of the editable fields", (command) => {
  const { fields, replace } = slide("start+" + command + "+finish");
  expect(fields.join("")).toBe("start++finish");
  replace("finish");
});

it.each(["top", "lower", "last"])("keeps row gaps and nested step boundaries around %s", (word) => {
  const { fields, replace } = slide(
    [
      "\\begin{array}{cc}",
      "\\step{\\restep{top & right \\\\[2pt]}%",
      "\\step{lower & middle \\\\[1pt] \\hline}}",
      "\\step{bottom & last}",
      "\\end{array}",
    ].join("\n"),
    power,
  );
  expect(fields.join("")).not.toContain("hline");
  replace(word);
});

it("edits a revealed alignment without consuming the following row", () => {
  const { replace } = slide("\\begin{aligned}\\only<2->{a &= b \\\\} c &= next\\end{aligned}");
  replace("next");
});

it("keeps escaped and commented separators inside one stepped expression", () => {
  const { replace } = slide(
    "\\begin{array}{cc}\\step{left\\&right% } & \\\\\n}+tail & last\\end{array}",
    power,
  );
  replace("tail");
});

it.each(["\\substack{a\\\\b}", "\\begin{matrix}a&b\\end{matrix}"])(
  "keeps separators in %s local to their nested group",
  (body) => {
    const { replace } = slide(
      "\\begin{array}{cc}\\step{" + body + "}+tail & last\\end{array}",
      power,
    );
    replace("tail");
  },
);

it("does not expose arguments of a redefined overlay as built-in slide math", () => {
  const { fields } = slide("\\only<2>{private}", "\\renewcommand{\\only}[1]{}");
  expect(fields.join("")).not.toContain("private");
});
