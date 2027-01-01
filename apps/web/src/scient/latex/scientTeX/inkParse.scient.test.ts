import { expect, it } from "vite-plus/test";
import { parseLine } from "@scientfactory/scientex/compiler/inkParse";
import type { InkNode } from "./view";

function row(...items: InkNode[]): InkNode {
  return { kind: "row", items };
}

function run(text: string, from: number, math = true): InkNode {
  return { kind: "run", text, math, from, to: from + text.length };
}

function boundary(at: number): InkNode {
  return { kind: "run", math: true, text: "", from: at, to: at, cellBoundary: true };
}

function symbol(text: string, from: number, to: number): InkNode {
  return { kind: "symbol", text, from, to };
}

it("maps each control word to one glyph with its original UTF-16 source span", () => {
  expect(parseLine("😀 $\\alpha\\leq β\\ne\\Omega$")).toEqual(
    row(
      run("😀 ", 0, false),
      row(
        symbol("α", 4, 10),
        symbol("≤", 10, 14),
        run(" β", 14),
        symbol("≠", 16, 19),
        symbol("Ω", 19, 25),
      ),
    ),
  );
});

it("distinguishes source spellings and preserves symbol slots in nested groups", () => {
  expect(parseLine("$\\frac{\\phi}{\\varphi}$")).toEqual(
    row(
      row(
        boundary(1),
        { kind: "frac", top: symbol("ϕ", 7, 11), bottom: symbol("φ", 13, 20) },
        boundary(21),
      ),
    ),
  );
  expect(parseLine("$\\le\\leq\\ge\\geq$")).toEqual(
    row(row(symbol("≤", 1, 4), symbol("≤", 4, 8), symbol("≥", 8, 11), symbol("≥", 11, 15))),
  );
});

it("uses ordinary script slots for sums and integrals, including unbraced symbols", () => {
  expect(parseLine("$\\sum_{i=1}^{\\pi}\\int_0^\\infty$")).toEqual(
    row(
      row(
        { kind: "script", base: symbol("∑", 1, 5), sub: run("i=1", 7), sup: symbol("π", 13, 16) },
        { kind: "script", base: symbol("∫", 17, 21), sub: run("0", 22), sup: symbol("∞", 24, 30) },
      ),
    ),
  );
});

it.each(["\\alpha", "$\\alphax$", "$\\inner$", "$\\constructor$", "$\\beta+\\unknown$"])(
  "does not partially expand prose or unsupported control words in %s",
  (source) => {
    expect(parseLine(source)).toEqual(row(run(source, 0, false)));
  },
);

it("keeps paragraph-relative UTF-16 offsets through nested slots and repeated glyphs", () => {
  const source = "😀 $\\frac{\\sqrt{x^{2}}}{\\frac{x}{2}}$ end";
  expect(parseLine(source)).toEqual(
    row(
      run("😀 ", 0, false),
      row(
        boundary(4),
        {
          kind: "frac",
          top: {
            kind: "root",
            body: { kind: "script", base: run("x", 16), sup: run("2", 19) },
          },
          bottom: { kind: "frac", top: run("x", 30), bottom: run("2", 33) },
        },
        boundary(36),
      ),
      run(" end", 37, false),
    ),
  );
});

it("binds both orders to one base and takes only one unbraced Unicode scalar", () => {
  expect(parseLine("$a+𝑥_i^2+y^𝟛_1z$")).toEqual(
    row(
      row(
        run("a+", 1),
        { kind: "script", base: run("𝑥", 3), sub: run("i", 6), sup: run("2", 8) },
        run("+", 9),
        { kind: "script", base: run("y", 10), sup: run("𝟛", 12), sub: run("1", 15) },
        run("z", 16),
      ),
    ),
  );
});

it("anchors empty runs at insertion offsets, including distinct empty slots", () => {
  expect(parseLine("")).toEqual(row(run("", 0, false)));
  expect(parseLine("$\\frac{}{}$")).toEqual(
    row(
      row(
        boundary(1),
        {
          kind: "frac",
          top: run("", 7),
          bottom: run("", 9),
        },
        boundary(10),
      ),
    ),
  );
  expect(parseLine("$\\sqrt{}^{}_{}$")).toEqual(
    row({
      kind: "script",
      base: { kind: "root", body: run("", 7) },
      sup: run("", 10),
      sub: run("", 13),
    }),
  );
});

it("retains exact text, escaped dollars and adjacent inline math", () => {
  expect(parseLine("\\$5 $α ≤ β-1$$𝛾$!")).toEqual(
    row(run("\\$5 ", 0, false), run("α ≤ β-1", 5), run("𝛾", 14), run("!", 17, false)),
  );
  expect(parseLine("\\\\$x$")).toEqual(row(run("\\\\", 0, false), run("x", 3)));
});

it("keeps both fraction spellings and nested slots in original UTF-16 coordinates", () => {
  const source = "😀 \\(\\dfrac{𝑥}{\\tfrac{2}{2}}\\)$3$!";
  expect(parseLine(source)).toEqual(
    row(
      run("😀 ", 0, false),
      row(
        boundary(5),
        {
          kind: "frac",
          displayStyle: true,
          top: run("𝑥", source.indexOf("𝑥")),
          bottom: {
            kind: "frac",
            compact: true,
            top: run("2", source.indexOf("2")),
            bottom: run("2", source.lastIndexOf("2")),
          },
        },
        boundary(source.indexOf("\\)")),
      ),
      run("3", source.indexOf("3")),
      run("!", source.length - 1, false),
    ),
  );
});

it("handles escape parity and recovers after an unsupported delimited expression", () => {
  const prefix = "\\\\(literal\\\\) \\(\\unknown{2}\\) $$\\(3\\)$$ ";
  expect(parseLine(prefix + "\\(4\\)\\(5\\)")).toEqual(
    row(run(prefix, 0, false), run("4", prefix.length + 2), run("5", prefix.length + 7)),
  );
});

it.each(["equation", "equation*"])(
  "maps a complete single-line %s without stripping its source",
  (env) => {
    const prefix = "  \\begin{" + env + "}";
    const source = prefix + "\\partial\\times\\tfrac{1}{2}\\end{" + env + "}\r";
    const p = prefix.length;
    expect(parseLine(source)).toEqual(
      row(
        row(
          symbol("∂", p, p + 8),
          symbol("×", p + 8, p + 14),
          boundary(p + 14),
          {
            kind: "frac",
            compact: true,
            top: run("1", p + 21),
            bottom: run("2", p + 24),
          },
          boundary(p + 26),
        ),
      ),
    );
  },
);

it.each([
  "$\\dfracx{1}{2}$",
  "$\\tfrac{1}$",
  "$\\timespan$",
  "\\(x$y$\\)",
  "\\(x\\(y\\)\\)",
  "\\(x\n2\\)",
  "\\(x\\label{n}\\)",
  "\\(x",
  "\\begin{equation}x\\end{equation*}",
  "\\begin{equation}x\\label{n}\\end{equation}",
  "\\begin{equation*}x\\tag{2}\\end{equation*}",
  "\\begin{equation}\r\nx\r\n\r\ny\r\n\\end{equation}",
  "\\begin{equation*}\nx\\label{n}\n\\end{equation*}",
  "\\begin{equation}x\\end{equation} more",
])("retains unsupported delimiters and control syntax literally in %s", (source) => {
  expect(parseLine(source)).toEqual(row(run(source, 0, false)));
});

it.each([
  "$\\fraction{x}{2}$",
  "$\\frac{x}$",
  "$\\frac{x}{y$",
  "$\\sqrt{x}}$",
  "$x^$",
  "$x_1_2$",
  "$^2$",
  "$x^{a+\\unknown}$",
  "$x%comment$",
  "$a\\$b$",
  "$$x$$",
  "unclosed $x",
])("preserves the entire literal source for %s", (source) => {
  expect(parseLine(source)).toEqual(row(run(source, 0, false)));
});

it("parses indexed roots with exact UTF-16 source spans", () => {
  expect(parseLine("$\\sqrt[3]{x}$")).toEqual(
    row({ kind: "root", index: run("3", 7), body: run("x", 10) }),
  );
});

it("bounds recursion and recovers at the next independent inline formula", () => {
  const prefix = "$" + "\\sqrt{".repeat(10000) + "x" + "}".repeat(10000) + "$ then ";
  expect(parseLine(prefix + "$z$")).toEqual(
    row(run(prefix, 0, false), run("z", prefix.length + 1)),
  );
});

it.each(["matrix", "pmatrix", "bmatrix", "aligned"])(
  "preserves exact cell positions in an inline %s, including empty slots",
  (env) => {
    const prefix = "😀 $\\begin{" + env + "}";
    const start = prefix.length;
    const source = prefix + "&𝑥\\\\2&\\\\\\end{" + env + "}$!";
    expect(parseLine(source)).toEqual(
      row(
        run("😀 ", 0, false),
        {
          kind: "grid",
          env:
            env === "pmatrix"
              ? "round"
              : env === "bmatrix"
                ? "square"
                : env === "aligned"
                  ? "aligned"
                  : "plain",
          rows: [
            [run("", start), run("𝑥", start + 1)],
            [run("2", start + 5), run("", start + 7)],
          ],
        },
        run("!", source.length - 1, false),
      ),
    );
  },
);

it.each(["equation", "equation*"])("keeps multiline %s offsets in the physical source", (env) => {
  const source = "  \\begin{" + env + "}\r\n  \\frac{1}{23}\n\\end{" + env + "}\r";
  expect(parseLine(source)).toEqual(
    row(
      row(
        boundary(source.indexOf("\\frac")),
        {
          kind: "frac",
          top: run("1", source.indexOf("1")),
          bottom: run("23", source.indexOf("23")),
        },
        boundary(source.indexOf("\n\\end")),
      ),
    ),
  );
});

it.each(["align", "align*"])("parses standalone %s across mixed line endings", (env) => {
  const source = "  \\begin{" + env + "}\r\n  x&=1\\\\\n  y&=\\beta\r\n\\end{" + env + "}\t";
  const x = source.indexOf("x&");
  const y = source.indexOf("y&");
  expect(parseLine(source)).toEqual(
    row({
      kind: "grid",
      env: "aligned",
      rows: [
        [run("x", x), run("=1", x + 2)],
        [run("y", y), row(run("=", y + 2), symbol("β", y + 3, y + 8))],
      ],
    }),
  );
});

it("keeps grid separators local to their environment inside a bracket display", () => {
  const source =
    "\\[\n\\begin{aligned}u&\\begin{matrix}p&q\\\\r&s\\end{matrix}\\\\v&\\frac{1}{2}\\end{aligned}\n\\]";
  const at = (ch: string) => run(ch, source.indexOf(ch, source.indexOf("u&")));
  const inner = {
    kind: "grid",
    env: "plain",
    rows: [
      [at("p"), at("q")],
      [run("r", source.indexOf("r&s")), at("s")],
    ],
  } as const;
  expect(parseLine(source)).toEqual({
    kind: "row",
    items: [
      {
        kind: "grid",
        env: "aligned",
        rows: [
          [at("u"), inner],
          [at("v"), { kind: "frac", top: at("1"), bottom: at("2") }],
        ],
      },
    ],
  });
});

it("keeps a full-line bracket display in original paragraph coordinates", () => {
  expect(parseLine(" \t\\[\r\n𝑥^2\n\\] ")).toEqual(
    row({ kind: "script", base: run("𝑥", 6), sup: run("2", 9) }),
  );
});

it.each([
  "$\\begin{matrix}x&y\\end{pmatrix}$",
  "\\begin{align*}x&=y\\end{align}",
  "\\begin{align}x&=y\\end{align} suffix",
  "\\[\\begin{aligned}[t]x&=1\\end{aligned}\\]",
  "$\\begin{matrix}1\\\\[2pt]2\\end{matrix}$",
  "$\\begin{matrix}x&\\custom\\end{matrix}$",
  "$\\begin{matrix}\\frac{a&b}{2}\\end{matrix}$",
  "\\[\\begin{array}{cc}a&b\\end{array}\\]",
  "\\[x&y\\]",
  "\\[x",
])("falls back as a whole for unsupported or malformed grids and displays in %s", (source) => {
  expect(parseLine(source)).toEqual(row(run(source, 0, false)));
});

it("bounds grid nesting without splitting malformed environments into cells", () => {
  const source = "$" + "\\begin{matrix}".repeat(1000) + "x" + "\\end{matrix}".repeat(1000) + "$";
  expect(parseLine(source)).toEqual(row(run(source, 0, false)));
});
