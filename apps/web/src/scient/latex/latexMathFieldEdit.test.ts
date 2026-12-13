/**
 * The field publishes MathLive's spelling of the whole formula. Only the tokens the user changed
 * reach the source; MathLive's other spacing and brace choices never do.
 */
import { describe, expect, it } from "vite-plus/test";
import {
  mathFieldKeptAfter,
  mathFieldKeptFrom,
  mathFieldKeptInside,
  narrowMathFieldEdit,
} from "./latexMathFieldEdit";

const r = String.raw;

/** The authored formula after inputs, each [spelling before its range, after it, result]. */
function edit(
  authored: string,
  baseline: string,
  ...inputs: (readonly [string, string, string])[]
) {
  let state = mathFieldKeptFrom(baseline);
  for (const [head, rest, after] of inputs)
    state = mathFieldKeptAfter(state, { spelling: state.spelling, head, rest }, after);
  return narrowMathFieldEdit(authored, baseline, state.spelling, state.kept);
}

describe("mapping a field edit onto the authored formula", () => {
  it("changes one letter in an indented CRLF multline and nothing else", () => {
    // Baseline and edit as MathLive 0.108 serializes them (from the review's probe).
    expect(narrowMathFieldEdit("a + b \\\\\r\n\t + c", r`a+b\\ +c`, r`a+b\\ +d`)).toBe(
      "a + b \\\\\r\n\t + d",
    );
  });

  it("keeps a row the user did not touch, with its label projection", () => {
    expect(narrowMathFieldEdit("a + b \\\\\n+ c", r`a+b\\ +c`, r`a+b\\ +d`)).toBe(
      "a + b \\\\\n+ d",
    );
  });

  it("keeps the spacing of a $$ display", () => {
    expect(narrowMathFieldEdit("a + b + c", "a+b+c", "a+b+d")).toBe("a + b + d");
  });

  it("keeps the author's braces and shorthand away from the edit", () => {
    expect(
      narrowMathFieldEdit(r`x^{2} + \frac12 + c`, r`x^2+\frac{1}{2}+c`, r`x^2+\frac{1}{2}+d`),
    ).toBe(r`x^{2} + \frac12 + d`);
    expect(narrowMathFieldEdit(r`x^{2}+c`, "x^2+c", "x^3+c")).toBe(r`x^{3}+c`);
  });

  it("inserts and deletes at the edit only", () => {
    expect(narrowMathFieldEdit("a + b", "a+b", "a+bc")).toBe("a + bc");
    expect(narrowMathFieldEdit("a + b", "a+b", "a2+b")).toBe("a2 + b");
    // A deleted token takes the spaces after it, so either `+b` or `b+` gives the same source.
    expect(narrowMathFieldEdit("a + b + c", "a+b+c", "a+c")).toBe("a + c");
  });

  // Re-check B7: each changed run is mapped; a run whose place is ambiguous is refused.
  it("maps two edits published together each in its own place", () => {
    expect(narrowMathFieldEdit("a + b + c", "a+b+c", "d+b+e")).toBe("d + b + e");
    expect(narrowMathFieldEdit("a  +\tb + c", "a+b+c", "a+B+c")).toBe("a  +\tB + c");
  });

  it("refuses an edit whose place among repeated terms changes the source", () => {
    // Deleting the first `x+` keeps `x  + y`, the second `x+ y`: the field cannot tell which.
    expect(narrowMathFieldEdit("x+x  + y", "x+x+y", "x+y")).toBeNull();
  });

  it("still edits repeated terms one step at a time", () => {
    const deleted = narrowMathFieldEdit("a + b + c", "a+b+c", "a++c");
    expect(deleted).toBe("a + + c");
    expect(narrowMathFieldEdit(deleted!, "a++c", "a+c")).toBe("a + c");
    const typed = narrowMathFieldEdit("a + a", "a+a", "a+a+");
    expect(typed).toBe("a + a+");
    expect(narrowMathFieldEdit(typed!, "a+a+", "a+a+a")).toBe("a + a+a");
    expect(narrowMathFieldEdit("x x", "xx", "xxx")).toBeNull();
    expect(narrowMathFieldEdit("xx", "xx", "xxx")).toBe("xxx");
  });

  it("keeps a control word apart from the letter typed after it", () => {
    expect(narrowMathFieldEdit(r`\alpha+b`, r`\alpha+b`, r`\alpha cb`)).toBe(r`\alpha cb`);
    // Re-check B4: under XeTeX and LuaTeX any Unicode letter continues the word.
    expect(narrowMathFieldEdit(r`\alpha+א`, r`\alpha+א`, r`\alpha א`)).toBe(r`\alpha א`);
    expect(narrowMathFieldEdit(r`\alpha+é`, r`\alpha+é`, r`\alpha é`)).toBe(r`\alpha é`);
  });

  it("keeps a comment outside the edit and refuses an edit across one", () => {
    expect(narrowMathFieldEdit("a % note\n+ b", "a+b", "a-b")).toBe("a % note\n- b");
    expect(narrowMathFieldEdit("a % note\n b", "ab", "c")).toBeNull();
  });

  it("keeps the source when only insignificant spacing changed", () => {
    expect(narrowMathFieldEdit("a + b", "a+b", "a + b")).toBe("a + b");
    expect(narrowMathFieldEdit("a + b", "a+b", "a+b")).toBe("a + b");
  });

  // Re-check BD9, R4, R5: each input's own range places it, wherever the caret goes after.
  it("places each input where it was made among repeated terms", () => {
    expect(narrowMathFieldEdit("a + b", "a+b", "a+b+b")).toBeNull();
    expect(edit("a + b", "a+b", ["a+b", "", "a+b+"], ["a+b+", "", "a+b+b"])).toBe("a + b+b");
    expect(edit("a + a", "a+a", ["a+a", "", "a+a+"], ["a+a+", "", "a+a+a"])).toBe("a + a+a");
    // Typed after `a`; the caret then moving on changes nothing.
    expect(edit("a + b", "a+b", ["a", "+b", "a++b"], ["a+", "+b", "a+b+b"])).toBe("a+b + b");
    expect(edit("x+x  + y", "x+x+y", ["", "x+y", "x+y"])).toBe("x  + y");
    expect(edit("x+x  + y", "x+x+y", ["x+", "y", "x+y"])).toBe("x+y");
    // Two inputs before one publication change only their own tokens.
    expect(edit("a + b + c", "a+b+c", ["", "+b+c", "d+b+c"], ["d+b+", "", "d+b+e"])).toBe(
      "d + b + e",
    );
    expect(edit(r`x^{2} + b`, "x^2+b", ["", "^2+b", "d^2+b"], ["d^2+", "", "d^2+e"])).toBe(
      r`d^{2} + e`,
    );
    // A range that does not bear out leaves the edit unplaced: compared, and refused if ambiguous.
    expect(edit("a + b", "a+b", ["c", "", "a+b+b"])).toBeNull();
    expect(edit("a + b", "a+b", ["a+b", "", "a+b+"], ["a", "+b+", "a+b+b"])).toBeNull();
    expect(edit("a + b", "a+b", ["a+b", "", "a+b+"], ["a+b", "+", "a+b+b"])).toBeNull();
  });

  // Re-check R11: a range MathLive spells inside a script or fraction is compared instead.
  it.each([
    [r`x^{2}`, "x^2", ["x^2", "", "x^{23}"], r`x^{23}`],
    ["x_i", "x_i", ["x_i", "", "x_{i3}"], "x_{i3}"],
    [r`\frac{a}{b}`, r`\frac{a}{b}`, [r`\frac{a}{b}`, "", r`\frac{a}{b3}`], r`\frac{a}{b3}`],
    [r`x^{2} + y`, "x^2+y", ["x^2", "+y", "x^{23}+y"], r`x^{23} + y`],
  ] as const)("saves typing inside %s", (authored, baseline, input, saved) => {
    expect(edit(authored, baseline, input)).toBe(saved);
  });

  it("maps the body of an environment the field wraps", () => {
    const open = r`\begin{aligned}`;
    const close = r`\end{aligned}`;
    let state = mathFieldKeptFrom(`${open}a+a${close}`);
    state = mathFieldKeptAfter(
      state,
      { spelling: `${open}a+a${close}`, head: `${open}a`, rest: `+a${close}` },
      `${open}a+a+a${close}`,
    );
    const kept = mathFieldKeptInside(
      state.kept!,
      open,
      close,
      `${open}a+a${close}`,
      `${open}a+a+a${close}`,
    );
    expect(narrowMathFieldEdit("a + a", "a+a", "a+a+a", kept)).toBe("a+a + a");
  });

  // Re-check BD10: `x^2` reads as `x^{2}`, so the author's brace is matched, not crossed.
  it("writes beside or inside a script argument, braced or not", () => {
    expect(narrowMathFieldEdit("x^{2}", "x^2", "x^2+1")).toBe("x^{2}+1");
    expect(edit("x^{2}", "x^2", ["x^2", "", "x^2+"], ["x^2+", "", "x^2+1"])).toBe("x^{2}+1");
    expect(narrowMathFieldEdit("x^2", "x^2", "x^2+1")).toBe("x^2+1");
    expect(narrowMathFieldEdit("x^{2}", "x^2", "x^{23}")).toBe("x^{23}");
    expect(narrowMathFieldEdit("x^2 + c", "x^2+c", "x^{23}+c")).toBe("x^{23} + c");
    expect(narrowMathFieldEdit("x_i + c", "x_i+c", "x_{ij}+c")).toBe("x_{ij} + c");
    expect(narrowMathFieldEdit("x^2 + c", "x^2+c", "x^3+c")).toBe("x^3 + c");
    expect(narrowMathFieldEdit("x^2 + c", "x^2+c", "x^{}+c")).toBe("x^{} + c");
  });

  it("refuses an edit inside a construct MathLive spelled differently", () => {
    // `\frac12` has no authored brace to anchor the edited denominator to.
    expect(narrowMathFieldEdit(r`\frac12`, r`\frac{1}{2}`, r`\frac{1}{3}`)).toBeNull();
  });
});
