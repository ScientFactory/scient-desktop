import { expect, it, vi } from "vite-plus/test";
import { mountInk } from "@scientfactory/ink";
import { createInkSession } from "./scientTeX/inkDocument";
import { mathBaseline } from "./inkBaseline.testkit";
import { rangeFixture } from "./scientTeXRangeFixture";
import "./scient-latex.css";
import "katex/dist/katex-swap.min.css";

const raw = String.raw;

// A 10pt page, as the editor lays it out. Zoom scales the whole sheet.
const pageMetrics = {
  paperWidth: 816,
  paperHeight: 1056,
  marginTop: 48,
  marginBottom: 48,
  marginLeft: 48,
  marginRight: 48,
  gap: 24,
  fontSize: (10 * 96) / 72.27,
};

async function formula(body: string, preamble = "") {
  const f = rangeFixture(`\\[${body}\\]`, preamble);
  const session = createInkSession(f.doc, f.read().editorSnapshot, {
    read: f.read,
    write: f.write,
    reveal: () => {},
  });
  const host = document.createElement("div");
  host.style.cssText =
    "height:400px;width:840px;--scient-latex-font-family:'Latin Modern Roman',serif";
  document.body.append(host);
  const view = mountInk(host, session.paper, {
    pageMetrics,
    writing: "Text",
    formula: "Formula",
    protectedContent: "Protected",
    refused: "Refused",
    unstored: "Unstored",
    editing: () => {},
    hold: () => true,
  });
  // Load the faces this formula uses before measuring it.
  const math = await vi.waitFor(() => {
    const found = host.querySelector("math");
    if (!found) throw new Error("No formula is drawn yet");
    return found;
  });
  await Promise.all([...document.fonts].map((face) => face.load().catch(() => undefined)));
  const em = parseFloat(getComputedStyle(math).fontSize);
  const atoms = [...math.querySelectorAll("mi,mn,mo,mtext")];
  const atom = (text: string) => {
    const found = atoms.find((item) => item.textContent === text);
    if (!found) throw new Error(`No ${text} in ${math.textContent}`);
    return found;
  };
  const rect = (text: string) => atom(text).getBoundingClientRect();
  return {
    host,
    math,
    em,
    rect,
    baseline: (text: string) => mathBaseline(atom(text)),
    /** From the left edge of one atom to the left edge of another, in em. */
    across: (from: string, to: string) => (rect(to).left - rect(from).left) / em,
    size: (text: string) =>
      parseFloat(getComputedStyle(atoms.find((item) => item.textContent === text)!).fontSize) / em,
    [Symbol.dispose]() {
      view.unmount();
      host.remove();
      expect(f.writes).toEqual([]);
    },
  };
}

const lsim = raw`\def\lsim{\mathrel{\rlap{\lower4pt\hbox{\hskip1pt$\sim$}}\raise1pt\hbox{$<$}}}`;

// The distances are those of the same formulas compiled by pdfTeX with Latin Modern at 10pt.
it.each([
  [
    raw`\newcommand{\deeq}{\mathbin{\hbox{$=$ \lower 1.7pt\rlap{\hskip -8.5pt .}}}}`,
    raw`A\deeq B`,
    [
      ["A", "=", 0.972],
      ["A", ".", 1.233],
      ["A", "B", 2.306],
    ],
  ],
  [
    lsim,
    raw`x\lsim y`,
    [
      ["x", "<", 0.849],
      ["x", "∼", 0.949],
      ["x", "y", 1.905],
    ],
  ],
  [
    raw`\def\gsim{{~\raise.15em\hbox{$>$}\kern-.85em \lower.35em\hbox{$\sim$}~}}`,
    raw`x\gsim y`,
    [
      ["x", ">", 0.905],
      ["x", "∼", 0.833],
      ["x", "y", 1.944],
    ],
  ],
  ["", raw`x\hbox to 0pt{\hss o\hss}y`, [["x", "y", 0.571]]],
  // A box has no space of its own, and a relation made of one has it once.
  ["", raw`x\hbox{$ \sim $}y`, [["x", "y", 1.349]]],
  ["", raw`x\mathrel{\hbox{$\sim$}}y`, [["x", "y", 1.905]]],
  ["", raw`x\stackrel{a}{\hbox{$\sim$}}y`, [["x", "y", 1.905]]],
  ["", raw`a\mathbin{\hbox{$+$}}b`, [["a", "b", 1.751]]],
  ["", raw`x\mathrel{\raisebox{.1ex}{:}=}y`, [["x", "y", 2.461]]],
  [lsim, raw`x\mathrel{\lsim}y`, [["x", "y", 1.905]]],
] as const)("sets %s in %s at TeX's distances", async (preamble, body, distances) => {
  using f = await formula(body, preamble);
  for (const [from, to, distance] of distances)
    expect(Math.abs(f.across(from, to) - distance), `${from} to ${to}`).toBeLessThan(0.02);
});

it("moves a box by its own lengths and keeps it inside the display", async () => {
  using plain = await formula(raw`x\hbox{$q$}`);
  using up = await formula(raw`x\raise.5em\hbox{$q$}`);
  using down = await formula(raw`x\lower 10pt\hbox{$q$}`);
  const drop = (f: typeof plain) => (f.rect("q").bottom - f.rect("x").bottom) / f.em;
  expect(drop(plain) - drop(up)).toBeCloseTo(0.5, 1);
  // Ten TeX points are 13.28 CSS pixels at any text size.
  expect((drop(down) - drop(plain)) * down.em).toBeCloseTo((10 * 96) / 72.27, 0);
  for (const f of [up, down]) {
    const bounds = f.math.getBoundingClientRect();
    expect(f.rect("q").top).toBeGreaterThanOrEqual(bounds.top - 1);
    expect(f.rect("q").bottom).toBeLessThanOrEqual(bounds.bottom + 1);
  }
});

it("places a box whose contents have a style of their own", async () => {
  using raised = await formula(raw`x\raise 1em\hbox{\bf k}z`);
  expect((raised.baseline("x") - raised.baseline("k")) / raised.em).toBeCloseTo(1, 1);
  using over = await formula(raw`x\rlap{$\mathbf{k}$}z`);
  expect(over.across("k", "z")).toBeCloseTo(0, 1);
});

it("centres a wide limit without widening its operator", async () => {
  using narrow = await formula(raw`\sum_{\mathclap{n}}x`);
  using wide = await formula(raw`\sum_{\mathclap{aaaaaaaaaaaaaaan}}x`);
  expect(wide.across("∑", "x")).toBeCloseTo(narrow.across("∑", "x"), 1);
  const limit = wide.math.querySelector("mpadded")!.firstElementChild!.getBoundingClientRect();
  const sum = wide.rect("∑");
  expect(Math.abs((limit.left + limit.right) / 2 - (sum.left + sum.right) / 2)).toBeLessThan(2);
});

it("keeps boxes and text em at the text size in a script, without relation space", async () => {
  using f = await formula(raw`x_{a\hskip 2em b}+y_{k\lsim n}`, lsim);
  expect(f.size("a")).toBeLessThan(0.8);
  expect(f.across("a", "b")).toBeGreaterThan(2.2);
  expect(f.across("a", "b")).toBeLessThan(2.7);
  expect(f.size("<")).toBeGreaterThan(0.95);
  const gap = f.rect("<").left - f.rect("k").right;
  expect(gap / f.em).toBeLessThan(0.1);
});

it("reads a sign after a placed relation as unary", async () => {
  using f = await formula(raw`x\lsim -5`, lsim);
  const sign = [...f.math.querySelectorAll("mo")].find((item) => item.textContent === "\u2212")!;
  expect(sign.getAttribute("form")).toBe("prefix");
});

it("sets a raised slash fraction without the width of a larger slash", async () => {
  const half = raw`{\raise0.7ex\hbox{$1$} \!\mathord{\left/ {\vphantom {1 2}}\right.\kern-\nulldelimiterspace} \!\lower0.7ex\hbox{$2$}}`;
  using f = await formula(raw`x^{${half}}y`);
  // pdfTeX: 0.625 em from the numerator to the denominator.
  expect(Math.abs(f.across("1", "2") - 0.625)).toBeLessThan(0.06);
  expect(f.rect("1").bottom).toBeLessThan(f.rect("2").bottom);
});
