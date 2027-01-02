import { mountInk } from "@scientfactory/ink";
import { semanticRow } from "@scientfactory/ink/ink/semantic";
import { createScientexSession } from "@scientfactory/scientex";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../../test/render";
import { LocalArtworkContext } from "../ArtworkTools";
import { DrawingCanvas, type PaintDrawing } from "../LatexTikzView";
import "../scient-latex.css";

it("keeps the custom Beamer title components in template order", () => {
  const s = createScientexSession(
    [
      "\\documentclass{beamer}",
      "\\author{Sam}\\title{Research}\\subtitle{Details}",
      "\\setbeamertemplate{title page}{\\usebeamertemplate{author}\\usebeamertemplate{title}\\usebeamertemplate{subtitle}}",
      "\\begin{document}",
      "\\frame{\\titlepage}",
      "\\end{document}",
    ].join("\n"),
  );
  const frame = Array.from({ length: s.paper.length }, (_, i) => s.paper.block(i)).find(
    (b) => b.slide,
  )!;
  expect(semanticRow(frame, 624, "Protected", 16).textContent).toMatch(/Sam.*Research.*Details/u);
});

it("draws a chapter as the largest heading", () => {
  const { paper } = createScientexSession(
    "\\documentclass{book}\n\\begin{document}\n\\chapter{One}\n\n\\section{Two}\n\\end{document}\n",
  );
  const [chapter, section] = [0, 1].map((index) =>
    semanticRow(paper.block(index), 624, "Protected", 16),
  );
  document.body.append(chapter!, section!);
  try {
    expect(chapter!.getAttribute("aria-level")).toBe("1");
    const size = (row: HTMLElement) => parseFloat(getComputedStyle(row).fontSize);
    expect(size(chapter!)).toBeGreaterThan(size(section!));
  } finally {
    chapter!.remove();
    section!.remove();
  }
});

it("only paints a drawing on request, using its portal width, and cancels on unmount", async () => {
  const target = document.createElement("div");
  target.dataset.inkArtwork = "panel";
  target.style.width = "384px";
  const outlet = document.createElement("div");
  document.body.append(target, outlet);
  const cancel = vi.fn();
  const paint = vi.fn<PaintDrawing>(({ setStatus }) => {
    setStatus(null);
    return cancel;
  });
  try {
    await using screen = await render(
      <LocalArtworkContext.Provider value={null}>
        <DrawingCanvas paint={paint} />
      </LocalArtworkContext.Provider>,
      { container: target, router: false },
    );
    expect(outlet.querySelector("button")).toBeNull();
    await screen.rerender(
      <LocalArtworkContext.Provider value={{ target, outlet }}>
        <DrawingCanvas paint={paint} />
      </LocalArtworkContext.Provider>,
    );
    await expect.poll(() => outlet.querySelector("button")).toBeTruthy();
    expect(paint).not.toHaveBeenCalled();
    outlet.querySelector("button")!.click();
    await expect.poll(() => outlet.textContent).toContain("filesystem");
    expect(paint).not.toHaveBeenCalled();
    outlet.querySelectorAll("button")[1]!.click();
    await expect.poll(() => screen.container.querySelector("canvas")?.hidden).toBe(false);
    expect(paint).toHaveBeenCalledTimes(1);
    expect(paint.mock.calls[0]![0].widthInches).toBeCloseTo(4);
  } finally {
    target.remove();
    outlet.remove();
  }
  expect(cancel).toHaveBeenCalledTimes(1);
});

function openPaper(body: string) {
  const session = createScientexSession(
    "\\documentclass{article}\n\\begin{document}\n" + body + "\n\\end{document}",
  );
  const host = document.createElement("div");
  host.style.cssText = "position:relative;height:520px;width:740px;overflow:auto";
  document.body.append(host);
  const view = mountInk(host, session.paper, {
    scrollContainer: host,
    toolbar: false,
    hold: () => true,
    editing() {},
    writing: "Text",
    formula: "Formula",
    protectedContent: "Protected",
    refused: "Refused",
    unstored: "Unstored",
    pageMetrics: {
      paperWidth: 740,
      paperHeight: 900,
      marginLeft: 60,
      marginRight: 60,
      marginTop: 54,
      marginBottom: 54,
      gap: 24,
      fontSize: 16,
    },
    artworks: () => {},
  });
  return {
    view,
    host,
    session,
    paper: session.paper,
    [Symbol.dispose]() {
      view.unmount();
      host.remove();
    },
  };
}

it("reflows around late panel content and retains the same portal during caption edits", async () => {
  using f = openPaper(
    [
      "\\begin{figure}[htbp]",
      "\\begin{subfigure}[b]{.48\\linewidth}",
      "\\begin{tikzpicture}\\draw (0,0)--(1,0);\\end{tikzpicture}",
      "\\caption{Panel A.}\\label{fig:a}",
      "\\end{subfigure}",
      "\\caption{Combined.}\\end{figure}",
      "",
      "Next paragraph.",
    ].join("\n"),
  );
  const slot = f.host.querySelector<HTMLElement>("[data-ink-artwork]")!;
  const next = f.host.querySelector<HTMLElement>('[data-block="1"]')!;
  const top = next.offsetTop;
  const sketch = document.createElement("div");
  sketch.style.height = "245px";
  slot.append(sketch);
  await expect.poll(() => next.offsetTop).toBeGreaterThan(top + 100);
  const field = f.paper.block(0).fields.findIndex((field) => field.text === "Panel A.");
  expect(field).toBeGreaterThanOrEqual(0);
  expect(f.paper.replace(0, { block: 0, field, caret: 8 }, "Panel B.")).toBe(true);
  expect(f.host.querySelector("[data-ink-artwork]")).toBe(slot);
  expect(sketch.isConnected).toBe(true);
});

it("resumes native row measurement when a hidden paper returns at the same width", async () => {
  using f = openPaper(
    Array.from({ length: 132 }, (_, i) => "\\section{Heading " + i + "}").join("\n\n"),
  );
  f.host.style.display = "none";
  await new Promise<void>((done) => {
    const observer = new ResizeObserver(([entry]) => {
      if (entry?.contentRect.height === 0) {
        observer.disconnect();
        done();
      }
    });
    observer.observe(f.host);
  });
  f.host.style.display = "block";
  await expect
    .poll(() => {
      f.view.goToBlock(123);
      return f.host.querySelector('[data-block="123"]')?.textContent;
    })
    .toContain("Heading 123");
  expect(f.view.pageCount()).toBeGreaterThan(2);
});

it("updates the contents and heading on edit and undo without rereading the whole paper", () => {
  using f = openPaper(
    [
      "\\tableofcontents",
      "\\section{Start}",
      ...Array.from({ length: 200 }, (_, i) => "Paragraph " + i),
    ].join("\n\n"),
  );
  const read = vi.spyOn(f.paper, "block");
  try {
    expect(f.paper.replace(0, { block: 1, field: 0, caret: 6 }, "Edited")).toBe(true);
    expect(read.mock.calls.length).toBeLessThan(f.paper.length);
    expect(JSON.stringify(f.paper.block(0))).toContain("Edited");
    expect(f.paper.history(false)).toBe(true);
    expect(JSON.stringify(f.paper.block(0))).toContain("Start");
    expect(f.paper.history(true)).toBe(true);
    expect(JSON.stringify(f.paper.block(0))).toContain("Edited");
  } finally {
    read.mockRestore();
  }
});
