import { expect, it } from "vite-plus/test";
import { userEvent } from "vitest/browser";
import { createScientexSession } from "@scientfactory/scientex";
import { mountInk } from "@scientfactory/ink";
import "./scient-latex.css";
import "katex/dist/katex-swap.min.css";

function render(body: string, inline = false) {
  const shown = inline ? "Let $" + body + "$ hold." : "\\[" + body + "\\]";
  const initial = "\\documentclass{article}\n\\begin{document}\n" + shown + "\n\\end{document}";
  const session = createScientexSession(initial);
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
  });
  view.focus();
  return {
    host,
    initial,
    source: session.source,
    view,
    [Symbol.dispose]() {
      view.unmount();
      host.remove();
    },
  };
}

it.each(["hat", "tilde"])("keeps the editable exit under a %s on the baseline", async (command) => {
  using f = render("\\" + command + "{\\mathbf s}_i");
  await document.fonts.ready;
  const over = f.host.querySelector("msub > mover")!;
  const body = over.firstElementChild!;
  const mark = over.lastElementChild!;
  const glyph = body.querySelector("mi")!;
  const exit = body.querySelector("[data-ink-boundary][data-ink-field]")!;
  expect(glyph.textContent).toBe("s");
  expect(glyph.getBoundingClientRect().height).toBeGreaterThan(0);
  expect(exit.getBoundingClientRect().height).toBe(0);
  expect(exit.getBoundingClientRect().width).toBe(0);
  expect(mark.getAttribute("stretchy")).toBe("false");
  expect(getComputedStyle(mark).fontFamily).toContain("KaTeX_Main");
  await userEvent.keyboard("{End}{ArrowRight}x");
  expect(f.source()).toBe(f.initial.replace("\\mathbf s}", "\\mathbf sx}"));
  expect(f.view.history(false)).toBe(true);
  expect(f.source()).toBe(f.initial);
});

it("retains extensible accents for multi-letter and compound expressions", () => {
  using f = render("\\widehat{AB}+\\widetilde{\\frac{a}{b}}");
  const marks = f.host.querySelectorAll('mover[accent="true"] > mo');
  expect(marks).toHaveLength(2);
  for (const mark of marks) expect(mark.getAttribute("stretchy")).not.toBe("false");
  expect(f.source()).toBe(f.initial);
});

it("keeps ordinary infinity and script arrows tight in a limit", () => {
  using f = render("\\limsup_{n\\to\\infty}a_n>-\\infty");
  const symbols = [...f.host.querySelectorAll("mo")].filter(
    (op) => op.textContent === "∞" || op.textContent === "→",
  );
  expect(symbols).toHaveLength(3);
  for (const atom of symbols) {
    expect(atom.getAttribute("lspace")).toBe("0");
    expect(atom.getAttribute("rspace")).toBe("0");
  }
});

it("spaces signs by neighboring atoms across script and field boundaries", () => {
  using f = render("\\hat{\\mathbf s}_i+G\\mathbf u_i+K_p,f(-k),x> -\\infty,a_{i+1}");
  const signs = [...f.host.querySelectorAll("mo")].filter(
    (op) => op.textContent === "+" || op.textContent === "−",
  );
  expect(signs.map((op) => op.getAttribute("form"))).toEqual([
    "infix",
    "infix",
    "prefix",
    "prefix",
    "infix",
  ]);
  for (const side of ["lspace", "rspace"]) {
    expect(signs.map((op) => op.getAttribute(side))).toEqual([
      "0.22222em",
      "0.22222em",
      "0",
      "0",
      "0",
    ]);
  }
  expect(f.source()).toBe(f.initial);
});

it("preserves spaces on both sides of text in a formula", async () => {
  using f = render("a\\text{ or }b");
  await document.fonts.ready;
  const word = [...f.host.querySelectorAll("mtext")].find((node) => node.textContent === " or ")!;
  const range = document.createRange();
  range.setStart(word.firstChild!, 1);
  range.setEnd(word.firstChild!, 3);
  const inner = range.getBoundingClientRect();
  const outer = word.getBoundingClientRect();
  expect(inner.left - outer.left).toBeGreaterThan(1);
  expect(outer.right - inner.right).toBeGreaterThan(1);
  expect(f.source()).toBe(f.initial);
});

/** The first atom that prints this text. */
function atom(f: { host: HTMLElement }, text: string) {
  const found = [...f.host.querySelectorAll("mi,mn,mo,mtext")].find((n) => n.textContent === text);
  if (!found) throw new Error(`No ${text} in ${f.host.textContent}`);
  return found;
}

// From the left edge of one letter to the left edge of the other, in pdfTeX at 10pt.
it.each([
  ["x\\stackrel{k}{=}z", "x", "z", 1.905],
  ["x\\stackrel{a}{b}z", "x", "z", 1.561],
  ["x\\overset{a}{+}z", "x", "z", 1.794],
  ["x\\overset{a}{b}z", "x", "z", 1.001],
  ["x+\\hat{y}", "x", "y", 1.794],
  ["\\mathbf{x}+\\underline{y}", "x", "y", 1.835],
  ["\\hat{i}j+\\vec{v}", "i", "j", 0.345],
])("sets %s on one line, as one formula", async (body, from, to, distance) => {
  for (const inline of [false, true]) {
    using f = render(body, inline);
    await Promise.all([...document.fonts].map((face) => face.load().catch(() => undefined)));
    const [math, ...others] = f.host.querySelectorAll("math");
    expect(others).toEqual([]);
    for (const part of f.host.querySelectorAll("mrow,mover,munder"))
      expect(math!.contains(part)).toBe(true);
    const em = parseFloat(getComputedStyle(math!).fontSize);
    const across =
      atom(f, to).getBoundingClientRect().left - atom(f, from).getBoundingClientRect().left;
    expect(Math.abs(across / em - distance)).toBeLessThan(0.03);
  }
});

it("leaves the space of a relation outside a label wider than its sign", async () => {
  using f = render("x\\stackrel{n\\to m}{=}z");
  await document.fonts.ready;
  const em = parseFloat(getComputedStyle(f.host.querySelector("math")!).fontSize);
  const edge = (text: string, side: "left" | "right") =>
    atom(f, text).getBoundingClientRect()[side] / em;
  expect(edge("n", "left") - edge("x", "right")).toBeCloseTo(0.278, 1);
  expect(edge("z", "left") - edge("m", "right")).toBeCloseTo(0.278, 1);
});

it("keeps a formula whole in a framed piece of text", () => {
  using f = render("x$ and \\fbox{word $x+\\hat{y}$} in $z", true);
  const frame = [...f.host.querySelectorAll("span")].find((n) => n.style.borderWidth === "1px")!;
  expect(frame.querySelectorAll("math")).toHaveLength(1);
  expect(frame.querySelector("math mover")).not.toBeNull();
  expect(frame.querySelector(":scope > mrow, :scope > mi")).toBeNull();
});

it("draws rules and lower accents where they belong, around visible contents", async () => {
  using f = render("\\overline{a+b}=\\underline{c+d}+\\underrightarrow{pq}");
  await document.fonts.ready;
  const [over] = f.host.querySelectorAll("mover");
  const [line, arrow] = f.host.querySelectorAll("munder");
  const spans = (part: Element, first: string, last: string) => {
    const box = part.firstElementChild!.getBoundingClientRect();
    expect(box.left).toBeLessThanOrEqual(atom(f, first).getBoundingClientRect().left + 0.5);
    expect(box.right).toBeGreaterThanOrEqual(atom(f, last).getBoundingClientRect().right - 0.5);
  };
  spans(over!, "a", "b");
  spans(line!, "c", "d");
  expect(parseFloat(getComputedStyle(over!.firstElementChild!).borderTopWidth)).toBeGreaterThan(0);
  expect(parseFloat(getComputedStyle(line!.firstElementChild!).borderBottomWidth)).toBeGreaterThan(
    0,
  );
  // Assistive technology reads the rule from its character.
  expect([over, line].map((part) => part!.lastElementChild!.textContent)).toEqual(["¯", "_"]);
  expect(arrow!.lastElementChild!.getBoundingClientRect().top).toBeGreaterThan(
    atom(f, "p").getBoundingClientRect().top,
  );
  // An HTML element inside a formula has no box.
  expect(f.host.querySelector("math :is(span,u)")).toBeNull();
});

it.each([
  ["xrightarrow", "→"],
  ["xleftarrow", "←"],
  ["xmapsto", "↦"],
  ["xLongrightarrow", "⇒"],
  ["xleftrightarrow", "↔"],
])(
  "centers both labels on the stretchable %s, including inside a paragraph",
  async (command, glyph) => {
    for (const inline of [false, true]) {
      using f = render("a\\" + command + "[lower]{longerlabel}z", inline);
      await document.fonts.ready;
      const stack = f.host.querySelector("math munderover")!;
      const [arrow, lower, upper] = [...stack.children].map((node) => node.getBoundingClientRect());
      expect(stack.children[1]!.textContent).toBe("lower");
      expect(stack.children[2]!.textContent).toBe("longerlabel");
      expect(upper!.top).toBeLessThan(arrow!.top);
      expect(lower!.bottom).toBeGreaterThan(arrow!.bottom);
      // Chromium returns the operator's unstretched glyph box even when
      // the MATH font paints a full-width arrow.
      expect(stack.querySelector(":scope > mo[stretchy=true]")?.textContent).toBe(glyph);
      for (const label of [upper!, lower!]) {
        expect(
          Math.abs(label.left + label.width / 2 - (arrow!.left + arrow!.width / 2)),
        ).toBeLessThan(1);
      }
    }
  },
);

it("moves across the arrow between labels without changing their source order", async () => {
  using f = render("a\\xrightarrow[b]{t}z");
  await document.fonts.ready;
  await userEvent.click(atom(f, "t"));
  const input = f.host.querySelector("textarea")!;
  expect(input.value).toBe("t");
  await userEvent.keyboard("{ArrowDown}");
  expect(input.value).toBe("b");
  await userEvent.keyboard("{End}1");
  expect(f.source()).toBe(f.initial.replace("[b]", "[b1]"));
  await userEvent.keyboard("{ArrowUp}");
  expect(input.value).toBe("t");
  await userEvent.keyboard("{End}2");
  expect(f.source()).toBe(f.initial.replace("[b]{t}", "[b1]{t2}"));
  expect(f.view.history(false)).toBe(true);
  expect(f.view.history(false)).toBe(true);
  expect(f.source()).toBe(f.initial);
});

it("types on the side of a stacked label that is clicked", async () => {
  for (const [side, typed] of [
    [0.2, "{7k}"],
    [0.8, "{k7}"],
  ] as const) {
    using f = render("x\\stackrel{k}{=}z");
    await document.fonts.ready;
    const target = atom(f, "k");
    const { width, height } = target.getBoundingClientRect();
    // The box of the base covers its label, so Playwright would wait for it to move.
    await userEvent.click(target, {
      position: { x: width * side, y: height / 2 },
      force: true,
    });
    await userEvent.keyboard("7");
    expect(f.source()).toBe(f.initial.replace("{k}", typed));
    expect(f.view.history(false)).toBe(true);
    expect(f.source()).toBe(f.initial);
  }
});
