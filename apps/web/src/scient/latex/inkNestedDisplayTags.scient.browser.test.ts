import { expect, it } from "vite-plus/test";
import { semanticRow } from "@scientfactory/ink/ink/semantic";
import { createInkSession } from "./scientTeX/inkDocument";
import { rangeFixture } from "./scientTeXRangeFixture";
import "./scient-latex.css";
import "katex/dist/katex-swap.min.css";

const raw = String.raw;

async function page(body: string, width: number, dir = "ltr") {
  const f = rangeFixture(body, "\\usepackage{amsmath}\r\n\\newtheorem{theorem}{Theorem}\r\n");
  const { paper } = createInkSession(f.doc, f.read().editorSnapshot, {
    read: f.read,
    write: f.write,
    reveal: () => {},
  });
  const host = document.createElement("div");
  host.dir = dir;
  host.style.cssText = `width:${width}px;font:18px KaTeX_Main`;
  host.append(semanticRow(paper.block(0), width, "Protected"));
  document.body.append(host);
  await document.fonts.load("21px KaTeX_Main");
  await document.fonts.load("italic 21px KaTeX_Math");
  await document.fonts.ready;
  const displays = [...host.querySelectorAll<HTMLElement>("[data-ink-equation]")].filter(
    (el) => !el.parentElement!.closest("[data-ink-equation]"),
  );
  return {
    host,
    displays: displays.map((frame) => {
      const scroller = frame.querySelector<HTMLElement>("[data-ink-scrollable]")!;
      return {
        frame,
        scroller,
        tags: [...frame.children].filter((child) => child !== scroller) as HTMLElement[],
        rows: [...frame.querySelectorAll("[data-ink-aligned] > mtr")],
      };
    }),
    [Symbol.dispose]: () => host.remove(),
  };
}

it("keeps the numbers next to an unreadable equation without pretending to draw its rows", async () => {
  using f = await page(raw`\begin{align}\missing{a}&=b\\ c&=d\tag{T}\end{align}`, 320, "rtl");
  const object = f.host.querySelector<HTMLElement>('[data-ink-object="protected"]')!;
  expect(object).toBeTruthy();
  expect(object.querySelector("bdi")?.textContent).toBe("(1), (T)");
  expect(object.querySelectorAll("button")).toHaveLength(2);
  expect(object.scrollWidth).toBeLessThanOrEqual(object.clientWidth + 1);
});

const body = raw`Let
\begin{equation}a=b\label{a}\end{equation}
and
\begin{align}c&=\begin{pmatrix}1\\2\\3\end{pmatrix}\\u&=v\notag\\d&=e\tag{A}\end{align}
and
\begin{subequations}\begin{gather}r\\s\end{gather}\end{subequations}
but
\begin{equation}x\label{x}\nonumber\end{equation}
hold.`;

it.each([
  ["theorem", raw`\begin{theorem}${body}\end{theorem}`],
  ["proof", raw`\begin{proof}${body}\end{proof}`],
  ["itemize", raw`\begin{itemize}\item ${body}\end{itemize}`],
  ["enumerate", raw`\begin{proof}\begin{enumerate}\item ${body}\end{enumerate}\end{proof}`],
])("sets the tags of a %s beside their rows", async (_name, source) => {
  for (const [width, dir] of [
    [620, "ltr"],
    [300, "ltr"],
    [620, "rtl"],
  ] as const) {
    using f = await page(source, width, dir);
    expect(f.displays.map(({ tags }) => tags.map((tag) => tag.textContent))).toEqual([
      ["(1)"],
      ["(2)", "(A)"],
      ["(3a)", "(3b)"],
    ]);
    const right = f.displays[0]!.frame.getBoundingClientRect().right;
    for (const { frame, scroller, tags, rows } of f.displays) {
      const formula = scroller.getBoundingClientRect();
      const numbered = rows.length
        ? rows.filter((_, i) => rows.length === tags.length || i !== 1)
        : [scroller];
      for (const [i, tag] of tags.entries()) {
        const box = tag.getBoundingClientRect();
        // Statements are set in italic. Their equation numbers are not.
        expect(getComputedStyle(tag).fontStyle).toBe("normal");
        expect(box.right).toBeCloseTo(right, 0);
        expect(box.right).toBeCloseTo(frame.getBoundingClientRect().right, 0);
        expect(box.left).toBeGreaterThanOrEqual(formula.right - 1);
        // No first letter here has a descender, so its ink ends on the baseline.
        const strut = document.createElement("span");
        strut.style.display = "inline-block";
        tag.prepend(strut);
        const baseline = strut.getBoundingClientRect().bottom;
        strut.remove();
        const letter = numbered[i]!.querySelector("mi")!.getBoundingClientRect();
        expect(Math.abs(baseline - letter.bottom)).toBeLessThan(1);
      }
    }
    // The suppressed number leaves no space for a tag.
    const last = [...f.host.querySelectorAll("[data-ink-display]")].at(-1)!;
    expect(last.textContent).toBe("x");
  }
});

it("keeps nested tags in view while a long row scrolls", async () => {
  using f = await page(
    raw`\begin{proof}By \begin{align}a&=${"b+c+".repeat(30)}z\\d&=e\end{align} done.\end{proof}`,
    400,
  );
  const [display] = f.displays;
  const { scroller, tags } = display!;
  expect(tags.map((tag) => tag.textContent)).toEqual(["(1)", "(2)"]);
  expect(scroller.scrollWidth).toBeGreaterThan(scroller.clientWidth);
  const before = tags.map((tag) => tag.getBoundingClientRect().right);
  scroller.scrollLeft = scroller.scrollWidth;
  expect(tags.map((tag) => tag.getBoundingClientRect().right)).toEqual(before);
  expect(before[0]).toBeLessThanOrEqual(f.host.getBoundingClientRect().right + 1);
});
