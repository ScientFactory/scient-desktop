import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vitest/browser";
import { mountInk } from "@scientfactory/ink";
import { createInkSession } from "./scientTeX/inkDocument";
import { createMathRenderer } from "./scientTeX/mathRenderer";
import { rangeFixture } from "./scientTeXRangeFixture";
import "./scient-latex.css";
import "katex/dist/katex-swap.min.css";

function formula(body: string, font = "", declarations = "") {
  const f = rangeFixture(body, declarations);
  const session = createInkSession(f.doc, f.read().editorSnapshot, {
    read: f.read,
    write: f.write,
    reveal: () => {},
  });
  const host = document.createElement("div");
  host.style.cssText = "height:540px;width:840px";
  host.style.setProperty("--scient-latex-font-family", font);
  document.body.append(host);
  const view = mountInk(host, session.paper, {
    writing: "Text",
    formula: "Formula",
    protectedContent: "Protected",
    refused: "Refused",
    unstored: "Unstored",
    editing: () => {},
    hold: () => true,
    renderMath: createMathRenderer(),
  });
  return {
    host,
    paper: session.paper,
    [Symbol.dispose]() {
      view.unmount();
      host.remove();
      expect(f.writes).toEqual([]);
    },
  };
}

it("shortens underlines and sizes medium formulas in math", async () => {
  using f = formula(
    String.raw`\[\ushort{xy}+\ushortdw{z}+\mfrac{a}{b}\]`,
    "",
    String.raw`\usepackage{ushort,nccmath}`,
  );
  await vi.waitFor(() => expect(f.host.querySelector("mfrac")).toBeTruthy());
  const rules = [...f.host.querySelectorAll<MathMLElement>("munder > mrow")];
  expect(rules.map((r) => r.style.backgroundSize)).toEqual([
    "80% 0.04em",
    "calc(100% - 0.1em) 0.04em",
    "calc(100% - 0.1em) 0.04em",
  ]);
  const raised = f.host.querySelector("mpadded")!;
  expect(raised.getAttribute("voffset")).toBe("0.05em");
  const size = (el: Element) => parseFloat(getComputedStyle(el).fontSize);
  expect(size(raised.querySelector("mfrac")!) / size(raised)).toBeCloseTo(0.8);
});

async function visibleGrid(host: HTMLElement) {
  await document.fonts.ready;
  return vi.waitFor(() => {
    const cells = [...host.querySelectorAll("mtd")];
    expect(cells).toHaveLength(4);
    expect(cells[0]!.getBoundingClientRect().width).toBeGreaterThan(0);
    return cells;
  });
}

it("ends short operands at the alignment point and aligns unlike cells on their baseline", async () => {
  using f = formula(
    "\\begin{equation}\\begin{aligned}ABC&=x\\\\E&=E+\\frac{1}{2}\\end{aligned}\\end{equation}",
  );
  const cells = await visibleGrid(f.host);
  const content = cells.map((cell) => cell.firstElementChild!.getBoundingClientRect());
  expect(content[0]!.width).toBeGreaterThan(content[2]!.width);
  expect(Math.abs(content[0]!.right - content[2]!.right)).toBeLessThan(1);
  expect(Math.abs(content[1]!.left - content[3]!.left)).toBeLessThan(1);
  const [left, right] = cells
    .slice(2)
    .map((cell) => cell.querySelector("mi")!.getBoundingClientRect());
  expect(Math.abs(left!.top - right!.top)).toBeLessThan(1);
});

it("centres matrix entries of different widths without moving the editable cell", async () => {
  using f = formula("\\begin{equation}\\begin{pmatrix}111&2\\\\3&444\\end{pmatrix}\\end{equation}");
  const cells = await visibleGrid(f.host);
  const centers = cells.map((cell) => {
    const outer = cell.getBoundingClientRect();
    const inner = cell.querySelector("mn")!.getBoundingClientRect();
    expect(inner.width).toBeGreaterThan(0);
    expect(inner.left).toBeGreaterThan(outer.left);
    expect(inner.right).toBeLessThan(outer.right);
    return (inner.left + inner.right) / 2;
  });
  expect(Math.abs(centers[0]! - centers[2]!)).toBeLessThan(1);
  expect(Math.abs(centers[1]! - centers[3]!)).toBeLessThan(1);
});

it("spaces named operators against variables without adding relation gaps at parentheses", () => {
  using f = formula("\\[p=\\Pr(X)+\\gcd(a,b)+\\log x\\]");
  const operators = [...f.host.querySelectorAll("mo")].filter((n) =>
    /^(Pr|gcd|log)$/u.test(n.textContent ?? ""),
  );
  expect(operators.map((o) => o.getAttribute("lspace"))).toEqual(["0", "0", "0"]);
  expect(operators.map((o) => o.getAttribute("rspace"))).toEqual(["0", "0", "0.16667em"]);
});

it("keeps both bars of a squared norm independent of adjacent display limits", () => {
  using f = formula(
    "\\begin{equation}u_n:=\\sum_{i=1}^n\\mathbb E\\|\\mathbf u_i\\|^2.\\end{equation}",
  );
  const bars = [...f.host.querySelectorAll("mo")].filter((n) => n.textContent === "‖");
  const definition = [...f.host.querySelectorAll("mo")].find((n) => n.textContent === ":=");
  expect(definition?.closest("[data-ink-field]")?.textContent).toBe(":=");
  expect(definition?.firstChild?.textContent).toHaveLength(2);
  expect(bars).toHaveLength(2);
  const heights = bars.map((b) => b.getBoundingClientRect().height);
  expect(heights[0]).toBeGreaterThan(0);
  expect(Math.abs(heights[0]! - heights[1]!)).toBeLessThan(1);
  expect(heights[0]).toBeLessThan(
    f.host.querySelector("munderover")!.getBoundingClientRect().height,
  );
  expect(bars[1]!.closest("msup")?.lastElementChild?.textContent).toBe("2");
});

it("distinguishes ordinary, explicit-sized and automatic norm pairs from relations", () => {
  using f = formula(
    "\\[\\lVert x\\rVert+\\Bigl\\|x\\Bigr\\|+\\left\\Vert\\frac ab\\right\\Vert + x\\parallel y\\mid z\\]",
  );
  const bars = [...f.host.querySelectorAll("mo")].filter((n) => n.textContent === "‖");
  expect(bars.map((n) => n.getAttribute("stretchy"))).toEqual([
    "false",
    "false",
    "true",
    "true",
    "true",
    "true",
  ]);
  expect(bars[2]!.getAttribute("minsize")).toBe("1.8em");
  expect(bars[3]!.getAttribute("maxsize")).toBe("1.8em");
  expect(bars[2]!.getBoundingClientRect().height).toBeGreaterThan(
    bars[0]!.getBoundingClientRect().height,
  );
  expect(bars[4]!.getBoundingClientRect().height).toBeGreaterThan(
    bars[0]!.getBoundingClientRect().height,
  );
  // As relations they have the space of one on both sides. A bar around contents has none.
  const space = (text: string) =>
    [...f.host.querySelectorAll("mo")]
      .filter((n) => n.textContent === text)
      .map((n) => n.getAttribute("lspace") + " " + n.getAttribute("rspace"));
  expect([...space("∥"), ...space("∣")]).toEqual(["0.27778em 0.27778em", "0.27778em 0.27778em"]);
  expect(space("‖").slice(0, 1)).toEqual(["0 0"]);
});

const raw = String.raw;
it("preserves color scopes in editable math, including text and macro arguments", () => {
  using f = formula(
    raw`\[\textcolor{red}{x} + {\color{river}y + \textcolor[RGB]{24,32,48}{z} + a} + b + \highlight{c} + \text{\color{red}red\textcolor{blue}{word}}\]`,
    "",
    raw`\usepackage{xcolor}
\definecolor{river}{HTML}{006688}
\newcommand{\highlight}[1]{\textsf{\textcolor{river}{#1}}}`,
  );
  const math = f.host.querySelector("math")!;
  const color = (value: string) => {
    const token = [...math.querySelectorAll("mi, mtext")].find((e) => e.textContent === value);
    expect(token, value).toBeDefined();
    return getComputedStyle(token!).color;
  };
  expect(color("x")).toBe("rgb(255, 0, 0)");
  expect(color("z")).toBe("rgb(24, 32, 48)");
  for (const letter of ["y", "a", "c"]) expect(color(letter)).toBe("rgb(0, 102, 136)");
  expect(color("b")).toBe(getComputedStyle(math).color);
  expect(color("red")).toBe("rgb(255, 0, 0)");
  expect(color("word")).toBe("rgb(0, 0, 255)");
});

it("keeps text scripts upright and positions them in prose and in equations", () => {
  using f = formula(
    raw`Water H\textsubscript{2}O at $v\textsubscript{rel}+b\textsuperscript{max}$.`,
  );
  expect(f.host.querySelector("sub")?.textContent).toBe("2");
  const label = f.host.querySelector("msub mtext")!;
  const exponent = f.host.querySelector("msup mtext")!;
  expect(label.textContent).toBe("rel");
  expect(exponent.textContent).toBe("max");
  expect(label.getBoundingClientRect().top).toBeGreaterThan(exponent.getBoundingClientRect().top);
});
// From the left edge of one letter to the left edge of another, in em, in pdfTeX with Latin
// Modern at 10pt. The letters have no italic correction, which the bundled faces leave out.
const distances = [
  // Typed in one field, in neighbouring fields, and around groups.
  [raw`a+(b)+c`, "ac", 4.18],
  [raw`(a,b)=(c,d)`, "ad", 4.391],
  [raw`\hat{a}+b`, "ab", 1.751],
  [raw`a\times b`, "ab", 1.751],
  [raw`a\left(b\right)c`, "ac", 2.069],
  [raw`a\log b`, "ab", 2.152],
  // A sign without an operand on one side has no space there.
  [raw`a=\pm b`, "ab", 2.64],
  [raw`a\otimes -b`, "ab", 2.529],
  [raw`a=\overset{k}{+}b`, "ab", 2.64],
  // Relations share one space, and have none beside a fence.
  [raw`a=\stackrel{k}{=}b`, "ab", 2.64],
  [raw`a,\overset{k}{=}b`, "ab", 2.029],
  [raw`a(=)b`, "ab", 2.084],
  // The author chooses the class.
  [raw`a\mathrel{\overset{k}{b}}c`, "ac", 1.513],
  [raw`a{=}c`, "ac", 1.306],
  [raw`a\textcolor{red}{\to}b`, "ab", 1.529],
  [raw`a\mathrel{\xrightarrow{k}}b`, "ab", 2.084],
  [raw`a{\xrightarrow{k}}b`, "ab", 1.529],
  [raw`\begin{aligned}a&=b\\c&=d\end{aligned}`, "cd", 1.766],
] as const;

it("sets the atoms of inline and display formulas at TeX's distances", async () => {
  for (const [body, [from, to], distance] of distances)
    for (const shown of [`Let $${body}$ hold.`, `\\[${body}\\]`]) {
      using f = formula(shown, "'Latin Modern Roman',serif");
      await Promise.all([...document.fonts].map((face) => face.load().catch(() => undefined)));
      const math = f.host.querySelector("math")!;
      const atoms = [...math.querySelectorAll("mi")];
      const x = (text: string) =>
        atoms.find((atom) => atom.textContent === text)!.getBoundingClientRect().left;
      const across = (x(to!) - x(from!)) / parseFloat(getComputedStyle(math).fontSize);
      expect(Math.abs(across - distance), `${shown}: ${across}`).toBeLessThan(0.02);
    }
});

it("gives operators in a script no space, and a named one a thin space", () => {
  using f = formula(raw`$x^{a+b\le c,d}+y_{a\log b}$`);
  const space = (text: string) => {
    const op = [...f.host.querySelectorAll("mo")].find((n) => n.textContent === text)!;
    return [op.getAttribute("lspace"), op.getAttribute("rspace")];
  };
  for (const text of ["≤", ","]) expect(space(text)).toEqual(["0", "0"]);
  expect(space("log")).toEqual(["0.16667em", "0.16667em"]);
});

it("preserves display style locally within a cases cell and stacks a multi-line index", () => {
  using f = formula(
    "\\[\\begin{cases}0&x=0\\\\[3pt]\\displaystyle\\sum_{\\substack{i>0\\\\j>0}}\\frac1i&x>0\\end{cases}\\]",
  );
  const op = f.host.querySelector("munder")!;
  expect(op.querySelectorAll("mtr")).toHaveLength(2);
  expect(getComputedStyle(op).mathStyle).toBe("normal");
  expect(getComputedStyle(op.closest("mtd")!.nextElementSibling!).mathStyle).toBe("compact");
  expect(f.host.querySelector("[data-ink-chip]")).toBeNull();
});

it.each([raw`\[%\]`, raw`\begin{equation}%\end{equation}`])(
  "sets matrix and cases rows one text line apart in %s",
  (display) => {
    for (const env of ["pmatrix", "cases"]) {
      const grid = String.raw`\begin{${env}}a&b\\c&e\end{${env}}`;
      using f = formula(
        display.replace("%", () => grid),
        "'Latin Modern Roman',serif",
      );
      const [a, , c] = [...f.host.querySelectorAll("mi")];
      const em = parseFloat(getComputedStyle(a!).fontSize);
      const pitch = (c!.getBoundingClientRect().top - a!.getBoundingClientRect().top) / em;
      expect(pitch, env).toBeGreaterThan(1.15);
      expect(pitch, env).toBeLessThan(1.35);
    }
  },
);

it("keeps a right prime beside the sum while the index stays below in display math", () => {
  using f = formula(raw`\[\sideset{}{'}\sum_{n}\]`);
  const equation = f.host.querySelector("math")!;
  const sum = equation.querySelector("mo")!;
  expect(sum.textContent).toBe("∑");
  const prime = equation.querySelector("msup")?.lastElementChild;
  expect(prime?.textContent).toBe("′");
  const index = equation.querySelector("munder")?.lastElementChild;
  expect(index?.textContent).toBe("n");
  const box = sum.getBoundingClientRect();
  expect(prime!.getBoundingClientRect().left).toBeGreaterThan(box.left + box.width / 2);
  expect(index!.getBoundingClientRect().top).toBeGreaterThan(box.top + box.height / 2);
  expect(f.paper.block(0).fields.map((field) => field.text)).toEqual(["n"]);
});

it("keeps the four corners of a sideset distinct from its ordinary limits", async () => {
  using f = formula(raw`\[\sideset{_a^b}{_c^d}{\prod}_{i=1}^N\]`);
  await document.fonts.ready;
  const product = f.host.querySelector("mo")!;
  expect(product.textContent).toBe("∏");
  const center = product.getBoundingClientRect();
  const [a, b, c, d] = [..."abcd"].map((text) =>
    [...f.host.querySelectorAll("mi")].find((x) => x.textContent === text)!.getBoundingClientRect(),
  );
  expect(a!.right).toBeLessThanOrEqual(center.left + 1);
  expect(b!.right).toBeLessThanOrEqual(center.left + 1);
  expect(c!.left).toBeGreaterThanOrEqual(center.right - 1);
  expect(d!.left).toBeGreaterThanOrEqual(center.right - 1);
  expect(a!.top).toBeGreaterThan(b!.bottom);
  expect(c!.top).toBeGreaterThan(d!.bottom);
  expect(f.host.querySelector("munderover")?.lastElementChild?.textContent).toBe("N");
  const input = f.host.querySelector("textarea")!;
  for (const [lower, upper] of [
    ["a", "b"],
    ["c", "d"],
  ] as const) {
    await userEvent.click([...f.host.querySelectorAll("mi")].find((x) => x.textContent === lower)!);
    expect(input.value).toBe(lower);
    await userEvent.keyboard("{ArrowUp}");
    expect(input.value).toBe(upper);
    await userEvent.keyboard("{ArrowDown}");
    expect(input.value).toBe(lower);
  }
});

it("places explicit operator limits even when they differ from the surrounding style", () => {
  using f = formula("Inline $\\sum\\limits_{i=1}^n x_i$.\r\n\r\n\\[\\sum\\nolimits_{j=0}^k y_j\\]");
  expect(f.host.querySelector("munderover > mo")?.getAttribute("movablelimits")).toBe("false");
  expect(f.host.querySelector("msubsup > mo")?.textContent).toBe("∑");
});

it("applies sizes inside their source groups and preserves the following baseline", () => {
  using f = formula("\\[{\\scriptstyle x}{\\scriptscriptstyle y}z{\\textstyle\\frac12}\\]");
  const letters = [...f.host.querySelectorAll("mi")];
  const size = (s: string) =>
    parseFloat(getComputedStyle(letters.find((e) => e.textContent === s)!).fontSize);
  expect(size("x")).toBeLessThan(size("z"));
  expect(size("y")).toBeLessThan(size("x"));
  expect(getComputedStyle(f.host.querySelector("mfrac")!).mathStyle).toBe("compact");
});

it("renders positive and negative math glue without creating editable characters", () => {
  using f = formula("\\[x\\mkern9mu y\\!z\\hspace{1em}a\\]");
  const spaces = f.host.querySelectorAll("mspace");
  expect(spaces).toHaveLength(3);
  expect(spaces[0]!.getAttribute("width")).toBe("0.5em");
  expect(parseFloat(getComputedStyle(spaces[1]!).marginInlineStart)).toBeLessThan(0);
  expect(spaces[2]!.getAttribute("width")).toBe("1em");
  expect(f.paper.block(0).fields.map((field) => field.text.trim())).toEqual(["x", "y", "z", "a"]);
});

it("sizes a scripted explicit fence against the same axis as its opening partner", () => {
  using f = formula("\\[\\sum_{i=1}^n\\bigl\\|x_i\\bigr\\|^2 + \\Bigl(y\\Bigr)_j\\]");
  const fences = [...f.host.querySelectorAll("mo[minsize]")];
  expect(fences).toHaveLength(4);
  for (const index of [0, 2]) {
    const left = fences[index]!.getBoundingClientRect();
    const right = fences[index + 1]!.getBoundingClientRect();
    expect(Math.abs(left.height - right.height)).toBeLessThan(1);
    expect(Math.abs(left.top - right.top)).toBeLessThan(1);
  }
});
