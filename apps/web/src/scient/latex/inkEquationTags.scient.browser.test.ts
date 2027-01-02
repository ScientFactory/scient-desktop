import { expect, it, vi } from "vite-plus/test";
import { semanticRow } from "@scientfactory/ink/ink/semantic";
import { createInkSession } from "./scientTeX/inkDocument";
import { rangeFixture } from "./scientTeXRangeFixture";
import "./scient-latex.css";
import "katex/dist/katex-swap.min.css";

const longTag = "Assumption of bounded second moments";
const tall = String.raw`\frac{\begin{pmatrix}1\\2\\3\\4\end{pmatrix}}{y}`;

async function equation(body: string, width: number, { zoom = 1 } = {}) {
  const f = rangeFixture(body, "\\usepackage{amsmath}\r\n");
  const { paper } = createInkSession(f.doc, f.read().editorSnapshot, {
    read: f.read,
    write: f.write,
    reveal: () => {},
  });
  const block = paper.block(0);
  const host = document.createElement("div");
  host.style.zoom = String(zoom);
  host.append(semanticRow(block, width, "Protected"));
  document.body.append(host);
  await document.fonts.load("21px KaTeX_Main");
  await document.fonts.load("italic 21px KaTeX_Math");
  await document.fonts.ready;
  const display = host.querySelector<HTMLElement>("[data-ink-equation]")!;
  const scroller = display.querySelector<HTMLElement>("[data-ink-scrollable]")!;
  return {
    display,
    scroller,
    tags: [...display.children].filter((child) => child !== scroller) as HTMLElement[],
    rows: [...display.querySelectorAll("[data-ink-aligned] > mtr")],
    [Symbol.dispose]: () => host.remove(),
  };
}

/** Each tag is visible beside the formula, and clear of the tag below it. */
function expectClearTags({ display, scroller, tags }: Awaited<ReturnType<typeof equation>>) {
  const frame = display.getBoundingClientRect();
  const formula = scroller.getBoundingClientRect();
  let bottom = frame.top;
  for (const tag of tags) {
    const box = tag.getBoundingClientRect();
    expect(box.left).toBeGreaterThanOrEqual(formula.right - 1);
    expect(box.right).toBeCloseTo(frame.right, 0);
    expect(box.top).toBeGreaterThanOrEqual(bottom - 0.5);
    expect(box.bottom).toBeLessThanOrEqual(frame.bottom + 0.5);
    bottom = box.bottom;
  }
}

/** The first letter of each row has no descender, so its ink ends on the baseline. */
function expectSharedBaselines({ tags, rows }: Awaited<ReturnType<typeof equation>>) {
  expect(tags).toHaveLength(rows.length);
  for (const [i, tag] of tags.entries()) {
    const strut = document.createElement("span");
    strut.style.display = "inline-block";
    tag.prepend(strut);
    const baseline = strut.getBoundingClientRect().bottom;
    strut.remove();
    const letter = rows[i]!.querySelector("mi")!.getBoundingClientRect();
    expect(Math.abs(baseline - letter.bottom)).toBeLessThan(1);
  }
}

it.each([320, 700])("keeps every tag beside one long row on a %ipx line", async (width) => {
  using f = await equation(
    String.raw`\begin{align}a&=b\\c&=${"a+b+".repeat(30)}z\\e&=f\end{align}`,
    width,
  );
  expect(f.tags.map((tag) => tag.textContent)).toEqual(["(1)", "(2)", "(3)"]);
  expectClearTags(f);
  expectSharedBaselines(f);
  const before = f.tags.map((tag) => tag.getBoundingClientRect().left);
  const last = f.rows[1]!.querySelector("mtd:last-child mi:last-of-type")!;
  expect(last.getBoundingClientRect().left).toBeGreaterThan(
    f.display.getBoundingClientRect().right,
  );
  f.scroller.scrollLeft = f.scroller.scrollWidth;
  expect(f.tags.map((tag) => tag.getBoundingClientRect().left)).toEqual(before);
  expect(last.getBoundingClientRect().right).toBeLessThanOrEqual(
    f.scroller.getBoundingClientRect().right + 1,
  );
});

it.each([1, 1.5])("gives tall, ragged and wrapped rows one baseline at zoom %f", async (zoom) => {
  using f = await equation(
    String.raw`\begin{align}a&=b&c&=d\tag{${longTag}}\\x&=${tall}\tag{${longTag}}\\` +
      String.raw`e&=\begin{pmatrix}1\\2\\3\end{pmatrix}\\u&=v\end{align}`,
    480,
    { zoom },
  );
  expect(f.tags[1]!.clientHeight).toBeGreaterThan(f.tags[3]!.clientHeight);
  expectClearTags(f);
  expectSharedBaselines(f);
});

it.each(["align", "equation"])("shows the formula beside a long %s tag", async (env) => {
  using f = await equation(
    String.raw`\begin{${env}}a=b+c\tag{${longTag.repeat(2)}}\end{${env}}`,
    320,
  );
  expectClearTags(f);
  const formula = f.scroller.getBoundingClientRect();
  const terms = [...f.scroller.querySelectorAll("mi")].map((mi) => mi.getBoundingClientRect());
  expect(terms).toHaveLength(3);
  expect(terms[0]!.left).toBeGreaterThanOrEqual(formula.left - 1);
  expect(terms[2]!.right).toBeLessThanOrEqual(formula.right + 1);
});

it("keeps a Hebrew tag on the right of a formula that has no Latin letters", async () => {
  using f = await equation(String.raw`\begin{align}1&=1\tag{הנחה 3}\\2&=2\end{align}`, 320);
  expect(f.tags.map((tag) => tag.textContent)).toEqual(["(הנחה 3)", "(1)"]);
  expectClearTags(f);
  // The number reads after the Hebrew word, to its left.
  const text = f.tags[0]!.firstChild!;
  const [word, number] = [1, 6].map((at) => {
    const range = document.createRange();
    range.setStart(text, at);
    range.setEnd(text, at + 1);
    return range.getBoundingClientRect();
  });
  expect(number!.right).toBeLessThan(word!.left);
});

it("keeps the tags in the table where an engine cannot lay out MathML as a grid", async () => {
  using _supports = vi.spyOn(CSS, "supports").mockReturnValue(false);
  using f = await equation(String.raw`\begin{align}a&=b\\x&=${tall}\end{align}`, 480);
  expect(f.tags).toEqual([]);
  const labels = f.rows.map((row) => row.querySelector("[data-ink-equation]")!);
  expect(labels.map((label) => label.textContent)).toEqual(["(1)", "(2)"]);
  for (const label of labels) {
    expect(
      f.display.getBoundingClientRect().right - label.getBoundingClientRect().right,
    ).toBeLessThan(4);
  }
});
