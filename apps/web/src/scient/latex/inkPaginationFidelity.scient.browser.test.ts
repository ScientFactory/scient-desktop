import { expect, it } from "vite-plus/test";
import { userEvent } from "vitest/browser";
import { createScientexSession } from "@scientfactory/scientex";
import { mountInk } from "@scientfactory/ink";
import { createLayout } from "@scientfactory/ink/ink/layout";
import "./scient-latex.css";

const metrics = {
  paperWidth: 440,
  paperHeight: 240,
  marginLeft: 36,
  marginRight: 36,
  marginTop: 30,
  marginBottom: 30,
  gap: 24,
  fontSize: 16,
};

function embedded(body: string, declarations = "") {
  const initial =
    "\\documentclass{article}\n\\usepackage{amsthm}\n" +
    declarations +
    "\\begin{document}\n" +
    body +
    "\n\\end{document}";
  const session = createScientexSession(initial);
  const host = document.createElement("div");
  host.style.cssText = "position:relative;width:440px;height:1400px;overflow:auto";
  document.body.append(host);
  const view = mountInk(host, session.paper, {
    scrollContainer: host,
    pageMetrics: metrics,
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
    ...session,
    host,
    initial,
    view,
    row(index: number) {
      return host.querySelector<HTMLElement>('[data-block="' + index + '"]')!;
    },
    [Symbol.dispose]() {
      view.unmount();
      host.remove();
    },
  };
}

// The heading box reserves only the before-skip. Check the actual text
// fragments on the shared line, not the boxes of the two source blocks.
function lines(element: Element) {
  const range = document.createRange();
  range.selectNodeContents(element);
  return [...range.getClientRects()].filter((rect) => rect.width > 0);
}

function sharedLine(heading: HTMLElement, body: HTMLElement) {
  const title = lines(heading.querySelector("[data-ink-field]")!)[0]!;
  const text = lines(body.querySelector("[data-ink-field]")!);
  const first = text[0]!;
  expect(heading.dataset.page).toBe(body.dataset.page);
  expect(Math.abs(title.bottom - first.bottom)).toBeLessThanOrEqual(1);
  expect(first.left - title.right).toBeGreaterThan(metrics.fontSize / 2);
  expect(first.left - title.right).toBeLessThan(metrics.fontSize * 1.5);
  return text;
}

it.each(["paragraph", "subparagraph"])(
  "reflows the first line of a %s after a heading edit and undo",
  async (command) => {
    using f = embedded(
      "\\" +
        command +
        "{Model.}\nThe observations are independent. " +
        "The remaining observations are collected at the next step.\n\nAfter.",
    );
    function check() {
      const text = sharedLine(f.row(0), f.row(1));
      // Chromium can return a separate rectangle for a trailing space.
      const continuation = text.find((rect) => rect.top > text[0]!.bottom);
      expect(continuation?.left).toBeCloseTo(f.row(1).getBoundingClientRect().left, 0);
      expect(f.row(2).getBoundingClientRect().top).toBeGreaterThanOrEqual(text.at(-1)!.bottom);
      return text[0]!.left;
    }
    const before = check();
    await userEvent.keyboard("{Home}W");
    expect(f.source()).toBe(f.initial.replace("Model.", "WModel."));
    expect(check()).toBeGreaterThan(before);
    expect(f.view.history(false)).toBe(true);
    expect(f.source()).toBe(f.initial);
    expect(check()).toBeCloseTo(before, 1);
  },
);

it("falls back to separate rows when the heading leaves no space for the first word", () => {
  using f = embedded(
    "\\paragraph{The state estimate at the beginning of each observation interval.}\n" +
      "No observations have arrived yet.",
  );
  const heading = f.row(0);
  expect(heading.hasAttribute("data-ink-run-in")).toBe(false);
  const bottom = lines(heading.querySelector("[data-ink-field]")!).at(-1)!.bottom;
  expect(f.row(1).getBoundingClientRect().top).toBeGreaterThanOrEqual(bottom);
  expect(f.source()).toBe(f.initial);
});

it("moves the run-in title and its paragraph together to the next sheet", () => {
  using f = embedded(
    "Preface.\n\n".repeat(6) +
      "\\paragraph{Result.}\nWe recover the bound using the remaining independent observations.",
  );
  expect(f.view.pageCount()).toBe(2);
  expect(f.row(5).dataset.page).toBe("1");
  expect(f.row(6).dataset.page).toBe("2");
  const [first] = sharedLine(f.row(6), f.row(7));
  const top = first!.top - f.host.getBoundingClientRect().top;
  const contentStart = metrics.paperHeight + metrics.gap + metrics.marginTop;
  expect(top).toBeGreaterThanOrEqual(contentStart - 1);
  expect(top).toBeLessThan(contentStart + metrics.fontSize);
  expect(f.source()).toBe(f.initial);
});

it("paginates a single editable proof at paragraph breaks without overlapping the next row", async () => {
  const paragraphs = Array.from({ length: 18 }, (_, i) => "Step " + i + " gives the estimate.");
  using f = embedded("\\begin{proof}\n" + paragraphs.join("\n\n") + "\n\\end{proof}\n\nAfter.");
  function check() {
    expect(f.paper.length).toBe(2);
    const proof = f.row(0);
    const fields = [...proof.querySelectorAll("[data-ink-field]")];
    expect(fields).toHaveLength(paragraphs.length);
    expect(proof.querySelectorAll("[data-ink-paragraph-gap]")).toHaveLength(paragraphs.length - 1);
    const sheets = f.host.querySelectorAll<HTMLElement>(".scient-latex-page-sheet");
    expect(sheets.length).toBeGreaterThan(2);
    for (const sheet of sheets) expect(sheet.offsetHeight).toBe(metrics.paperHeight);
    const origin = f.host.getBoundingClientRect().top;
    let end = origin;
    const pages = new Set<number>();
    for (const field of fields) {
      const text = lines(field);
      const first = text[0]!;
      expect(first.top).toBeGreaterThanOrEqual(end);
      end = text.at(-1)!.bottom;
      const stride = metrics.paperHeight + metrics.gap;
      const page = Math.floor((first.top - origin) / stride);
      pages.add(page);
      const top = origin + page * stride;
      expect(first.top - top).toBeGreaterThanOrEqual(metrics.marginTop - 1);
      expect(end - top).toBeLessThanOrEqual(metrics.paperHeight - metrics.marginBottom + 1);
    }
    expect(pages.size).toBeGreaterThan(2);
    expect(f.row(1).getBoundingClientRect().top).toBeGreaterThanOrEqual(end);
  }
  check();
  await userEvent.keyboard("{Home}X");
  expect(f.source()).toBe(f.initial.replace("Step 0", "XStep 0"));
  check();
  expect(f.view.history(false)).toBe(true);
  expect(f.source()).toBe(f.initial);
  check();
});

it("applies the same paragraph geometry to plain and rich text", () => {
  using f = embedded(
    "\\section{Model}\nFirst.\n\nSecond paragraph with enough words to wrap once in this narrow column.\n\n" +
      "Third \\emph{paragraph}.\n\n\\noindent Fourth.",
    "\\setlength{\\parindent}{2em}\n\\setlength{\\parskip}{5pt}\n",
  );
  const spacing = f.paper.paragraphLayout!;
  expect(spacing(1)?.indent).toBe(0);
  expect(spacing(2)?.indent).toBe(2);
  expect(spacing(2)?.gap).toBeCloseTo(0.5, 10);
  expect(spacing(3)?.indent).toBe(2);
  expect(parseFloat(getComputedStyle(f.row(3)).textIndent)).toBe(32);
  expect(spacing(4)?.indent).toBe(0);
  const row = f.row(2);
  const text = lines(row.querySelector("[data-ink-field]")!);
  const left = row.getBoundingClientRect().left;
  expect(text[0]!.left - left).toBeCloseTo(32, 0);
  expect(text.find((line) => line.top > text[0]!.top)!.left - left).toBeCloseTo(0, 0);
  // The skip ends the painted row and the estimate for an unpainted one.
  expect(parseFloat(getComputedStyle(row).paddingBlockEnd)).toBe(8);
  const layout = createLayout(document.createElement("canvas").getContext("2d")!);
  const height = (gap: number) =>
    layout.measureHeight(f.paper.block(2).tree!, 180, 16, false, { indent: 2, gap });
  expect(height(spacing(2)!.gap) - height(0)).toBe(8);
  expect(f.source()).toBe(f.initial);
});

it("collapses a soft line after display math while retaining the actual proof paragraph break", () => {
  using f = embedded(
    "\\begin{proof}\r\nBefore\r\n\\[a=b\\]\r\nAfter the display.\r\n  \r\nNext.\r\n\\end{proof}",
  );
  const proof = f.row(0);
  const after = [...proof.querySelectorAll("[data-ink-field]")].find((field) =>
    field.textContent?.startsWith("After"),
  )!;
  expect(lines(after)[0]!.left).toBeCloseTo(proof.getBoundingClientRect().left, 0);
  expect(proof.querySelectorAll("[data-ink-paragraph-gap]")).toHaveLength(1);
  expect(f.source()).toBe(f.initial);
});

it("drops only the trailing display skip when an equation fits at the bottom of a page", () => {
  using f = embedded("Before.\n\n".repeat(5) + "\\begin{equation}x=1\\end{equation}\n\nAfter.");
  f.view.syncLayout({ ...metrics, paperHeight: 500 });
  const block = f.row(5);
  const tag = () => f.row(5).querySelector<HTMLElement>("[data-ink-equation]")!;
  const skip = Math.round(parseFloat(getComputedStyle(block).paddingBlockEnd));
  expect(skip).toBeGreaterThan(0);
  const fit = block.offsetTop + block.offsetHeight - skip + metrics.marginBottom;
  f.view.syncLayout({ ...metrics, paperHeight: fit });
  expect(f.row(5).dataset.page).toBe("1");
  expect(f.row(6).dataset.page).toBe("2");
  const bottom = tag().getBoundingClientRect().bottom - f.host.getBoundingClientRect().top;
  expect(bottom).toBeLessThanOrEqual(fit - metrics.marginBottom + 1);
  f.view.syncLayout({ ...metrics, paperHeight: fit - 2 });
  expect(f.row(5).dataset.page).toBe("2");
  expect(f.source()).toBe(f.initial);
});

it("continues a long list between complete items without changing the source", () => {
  using f = embedded(
    "Introduction.\n\n\\begin{enumerate}\n" +
      Array.from({ length: 14 }, (_, index) => "\\item Observation " + index + ".").join("\n") +
      "\n\\end{enumerate}",
  );
  const items = f.host.querySelectorAll<HTMLElement>("[data-ink-list] > ol > li");
  expect(items).toHaveLength(14);
  const frame = f.host.getBoundingClientRect();
  const stride = metrics.paperHeight + metrics.gap;
  const sheets = new Set<number>();
  for (const item of items) {
    const rect = item.getBoundingClientRect();
    const sheet = Math.floor((rect.top - frame.top) / stride);
    const top = frame.top + sheet * stride;
    expect(rect.top - top).toBeGreaterThanOrEqual(metrics.marginTop - 1);
    expect(rect.bottom - top).toBeLessThanOrEqual(metrics.paperHeight - metrics.marginBottom + 1);
    sheets.add(sheet);
  }
  expect(sheets.has(0)).toBe(true);
  expect(sheets.size).toBeGreaterThan(1);
  expect(f.source()).toBe(f.initial);
});

it("spends only spare heading space to fit a final line and restores it on reflow", () => {
  using f = embedded(
    "Start.\n\n\\paragraph{Weights.} First.\n\n\\paragraph{Timing.} Next.\n\nLast.",
  );
  f.view.syncLayout({ ...metrics, paperHeight: 500 });
  const end = f.row(5);
  const h = end.offsetTop + end.offsetHeight + metrics.marginBottom;
  const natural = end.offsetTop;
  f.view.syncLayout({ ...metrics, paperHeight: h - 4 });
  expect(f.row(5).dataset.page).toBe("1");
  expect(f.row(5).offsetTop).toBeLessThan(natural);
  sharedLine(f.row(1), f.row(2));
  sharedLine(f.row(3), f.row(4));
  f.view.syncLayout({ ...metrics, paperHeight: h - 17 });
  expect(f.row(5).dataset.page).toBe("2");
  f.view.syncLayout({ ...metrics, paperHeight: 500 });
  expect(f.row(5).offsetTop).toBe(natural);
  expect(f.source()).toBe(f.initial);
});

it("keeps a definition heading beside its first numbered item", () => {
  using f = embedded(
    "\\begin{definition}\n\\begin{enumerate}\n\\item First.\n\\item Second.\n\\end{enumerate}\n\\end{definition}",
    "\\newtheorem{definition}{Definition}\n",
  );
  const definition = f.row(0);
  const label = definition.querySelector("strong")!;
  const items = definition.querySelectorAll("ol > li");
  expect(items).toHaveLength(2);
  const title = label.getBoundingClientRect();
  const first = lines(items[0]!)[0]!;
  expect(Math.abs(title.top - first.top)).toBeLessThan(4);
  expect(first.left).toBeGreaterThan(title.right);
  expect(lines(items[1]!)[0]!.left).toBeLessThan(first.left);
  expect(f.source()).toBe(f.initial);
});

it("leaves an omitted column blank after a multicolumn heading", () => {
  using f = embedded(
    "\\begin{tabular}{lll}\n\\toprule\n\\multicolumn{2}{c}{Part}\\\\\n\\cmidrule(r){1-2}\nName & Description & Size\\\\\n\\bottomrule\n\\end{tabular}",
    "\\usepackage{booktabs}\n",
  );
  const blank = f.host.querySelector("[data-ink-omitted]");
  expect(blank?.textContent).toBe("");
  expect(blank?.querySelector("button,[data-ink-field]")).toBeNull();
  expect(f.source()).toBe(f.initial);
});

it("edits a generated heading argument without overwriting the template", async () => {
  using f = embedded(
    "\\entry{A}{prose}\n\nAfter.",
    "\\newcommand{\\entry}[2]{\\paragraph{Topic #1.}A #2 example.}\n",
  );
  function check() {
    const heading = lines(f.row(0));
    const body = lines(f.row(1))[0]!;
    expect(f.row(0).querySelectorAll("[data-ink-field]")).toHaveLength(1);
    expect(heading.at(-1)!.right).toBeLessThan(body.left);
    return body.left;
  }
  const before = check();
  await userEvent.keyboard("{Home}Wide");
  expect(f.source()).toBe(f.initial.replace("{A}", "{WideA}"));
  expect(check()).toBeGreaterThan(before);
  expect(f.view.history(false)).toBe(true);
  expect(f.source()).toBe(f.initial);
  expect(check()).toBeCloseTo(before, 1);
  expect(f.paper.canUndo).toBe(false);
  expect(f.view.history(true)).toBe(true);
  expect(f.source()).toBe(f.initial.replace("{A}", "{WideA}"));
  expect(check()).toBeGreaterThan(before);
});

it("keeps figure numbering separate from the editable caption and its undo history", () => {
  using f = embedded(
    "\\begin{figure}\\includegraphics{plot}\\caption{Map}\\label{fig:a}\\end{figure}\n\nSee Figure~\\ref{fig:a}.",
    "\\usepackage{graphicx}\n",
  );
  expect(f.row(0).textContent).toContain("Figure 1: Map");
  expect(f.paper.block(0).fields.map((field) => field.text)).toEqual(["Map"]);
  expect(f.paper.replace(f.paper.revision, { block: 0, field: 0, caret: 4 }, "Plot")).toBe(true);
  expect(f.source()).toBe(f.initial.replace("{Map}", "{Plot}"));
  expect(f.paper.history(false)).toBe(true);
  expect(f.source()).toBe(f.initial);
});

it("keeps continued proof displays and following text inside their sheets after reflow", () => {
  const steps = Array.from(
    { length: 7 },
    (_, i) => "We apply the estimate.\\[x_" + i + "=a+b\\]This gives the next bound.",
  );
  using f = embedded("\\begin{proof}\n" + steps.join("\n\n") + "\n\\end{proof}\n\nAfter.");
  function positions() {
    const origin = f.host.getBoundingClientRect().top;
    const displays = [...f.row(0).querySelectorAll("[data-ink-display] math")];
    expect(displays).toHaveLength(7);
    const boxes = [...f.row(0).querySelectorAll("[data-ink-display] math, [data-ink-field]")]
      .filter((el) => el.localName === "math" || !el.closest("math"))
      .map((el) => el.getBoundingClientRect());
    for (const box of boxes) {
      const y = (box.top - origin) % (metrics.paperHeight + metrics.gap);
      expect(y).toBeGreaterThanOrEqual(metrics.marginTop - 2);
      expect(y + box.height).toBeLessThanOrEqual(metrics.paperHeight - metrics.marginBottom + 2);
    }
    return displays.map((el) => el.getBoundingClientRect().top - origin);
  }
  const before = positions();
  expect(before.at(-1)! - before[0]!).toBeGreaterThan(metrics.paperHeight);
  f.view.syncLayout({ ...metrics, paperHeight: 900 });
  f.view.syncLayout(metrics);
  expect(positions()).toEqual(before);
  expect(f.source()).toBe(f.initial);
});
