import { expect, it, vi } from "vite-plus/test";
import { mountInk } from "@scientfactory/ink";
import { createInkSession } from "./scientTeX/inkDocument";
import { rangeFixture } from "./scientTeXRangeFixture";
import "./scient-latex.css";
import "katex/dist/katex-swap.min.css";

function formula(body: string) {
  const f = rangeFixture(body);
  const session = createInkSession(f.doc, f.read().editorSnapshot, {
    read: f.read,
    write: f.write,
    reveal: () => {},
  });
  const host = document.createElement("div");
  host.style.cssText = "height:540px;width:840px";
  document.body.append(host);
  const view = mountInk(host, session.paper, {
    writing: "Text",
    formula: "Formula",
    protectedContent: "Protected",
    refused: "Refused",
    unstored: "Unstored",
    editing: () => {},
    hold: () => true,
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
  for (const op of f.host.querySelectorAll("mo")) {
    if (op.textContent === "∣" || op.textContent === "∥")
      expect(op.hasAttribute("lspace")).toBe(false);
  }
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
