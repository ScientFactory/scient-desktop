import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vitest/browser";
import "./scient-latex.css";
import "katex/dist/katex-swap.min.css";
import { createScientexSession } from "@scientfactory/scientex";
import { mountInk } from "@scientfactory/ink";
import { highlightListing } from "./scientTeX/inkListing";
import { createInkSession } from "./scientTeX/inkDocument";
import { whenInkClean } from "./scientTeX/useInkDocument";
import { rangeFixture } from "./scientTeXRangeFixture";

function mounted(text: string, reads?: Set<number>) {
  const host = document.createElement("div");
  host.style.cssText = "height:540px;width:720px";
  document.body.append(host);
  const f = rangeFixture(text);
  const opened: number[] = [];
  const session = createInkSession(f.doc, f.read().editorSnapshot, {
    read: f.read,
    write: f.write,
    reveal: (offset) => opened.push(offset),
  });
  if (reads) {
    const block = session.paper.block;
    session.paper.block = (i) => {
      reads.add(i);
      return block(i);
    };
  }
  const hold = vi.fn((_text: string | null) => true);
  const view = mountInk(host, session.paper, {
    highlightListing,
    writing: "Text",
    formula: "Formula",
    protectedContent: "Protected",
    refused: "Refused",
    unstored: "Unstored",
    labels: {
      bold: "Bold",
      italic: "Italic",
      underline: "Underline",
      alignLeft: "Left",
      alignRight: "Right",
      alignCenter: "Center",
      power: "Power",
      subscript: "Subscript",
      fraction: "Fraction",
      root: "Root",
      split: "Split",
      joinPrevious: "Join",
      joinNext: "Join next",
      addRow: "Add row",
      deleteRow: "Delete row",
      addColumn: "Add column",
      deleteColumn: "Delete column",
      mergeRight: "Merge",
      unmerge: "Unmerge",
      failed: "Failed",
      row: "Row",
      column: "Column",
      numerator: "Numerator",
      denominator: "Denominator",
    },
    editing: () => {},
    hold,
  });
  const input = host.querySelector("textarea")!;
  const action = (name: string) =>
    host.querySelector<HTMLButtonElement>('[data-ink-action="' + name + '"]')!.click();
  return {
    host,
    input,
    action,
    hold,
    opened,
    view,
    paper: session.paper,
    history: session.paper.history,
    source: () => session.current().source,
    initial: f.initial,
    selected: () => input.value.slice(input.selectionStart, input.selectionEnd),
    rows: () =>
      [...host.querySelectorAll<HTMLElement>("[data-block]")]
        .sort((a, b) => Number(a.dataset.block) - Number(b.dataset.block))
        .map((row) => row.textContent),
    [Symbol.dispose]() {
      view.unmount();
      host.remove();
    },
  };
}

it("keeps the row during typing and undoes a paragraph split, join and formula insertion", async () => {
  using f = mounted("AlphaBeta\r\n\r\nLast");
  const first = f.host.querySelector('[data-block="0"]');
  expect(first?.textContent).toBe("AlphaBeta");
  f.input.focus();
  await userEvent.keyboard("z");
  expect(f.host.querySelector('[data-block="0"]')).toBe(first);
  await userEvent.keyboard("{Control>}z{/Control}");
  f.input.setSelectionRange(5, 5);
  await userEvent.keyboard("{Enter}");
  expect(f.input.value).toBe("Beta");
  expect(f.source()).toBe(f.initial.replace("AlphaBeta", "Alpha\r\n\r\nBeta"));
  await userEvent.keyboard("{Backspace}");
  expect(f.source()).toBe(f.initial);
  expect(f.input.selectionStart).toBe(5);
  f.input.setSelectionRange(5, 9);
  f.action("fraction");
  expect(f.input.getAttribute("aria-label")).toContain("Denominator");
  await userEvent.keyboard("2");
  expect(f.source()).toBe(f.initial.replace("Beta", "$\\frac{Beta}{2}$"));
  await userEvent.keyboard("{Control>}zzzz{/Control}");
  expect(f.source()).toBe(f.initial);
  expect(f.rows()).toEqual(["AlphaBeta", "Last"]);
});

it("uses native bidirectional layout and accessible cell and fraction addresses", async () => {
  const hebrew = "\u05e9\u05dc\u05d5\u05dd";
  using f = mounted(
    hebrew +
      " ABC $\\frac{1}{2}$\r\n\r\n\\begin{tabular}{lll}\\multicolumn{2}{c}{Wide}&\\makecell{one\\\\two}\\\\A&B&$\\frac{3}{4}$\\\\\\end{tabular}",
  );
  const para = f.host.querySelector<HTMLElement>('[data-block="0"]')!;
  expect(getComputedStyle(para).direction).toBe("rtl");
  expect(para.querySelector("mfrac")).toBeTruthy();
  f.input.focus();
  expect(f.input.value).toBe(hebrew + " ABC ");
  await userEvent.keyboard("q");
  expect(f.source()).toBe(f.initial.replace(hebrew, "q" + hebrew));
  await userEvent.keyboard("{Control>}z{/Control}");
  const table = f.host.querySelector("table")!;
  expect(table.querySelector("[colspan='2']")?.textContent).toBe("Wide");
  const cell =
    table.querySelector("mfrac")!.lastElementChild!.querySelector("[data-ink-field]") ??
    table.querySelector("mfrac")!.lastElementChild!;
  const r = cell.getBoundingClientRect();
  cell.dispatchEvent(
    new PointerEvent("pointerdown", {
      bubbles: true,
      clientX: r.left + 1,
      clientY: r.top + r.height / 2,
    }),
  );
  expect(f.input.value).toBe("4");
  expect(f.input.getAttribute("aria-label")).toBe("Formula, Denominator, Row 2, Column 3");
  await userEvent.keyboard("{End}7");
  expect(f.source()).toBe(f.initial.replace("{4}", "{47}"));
  f.host.querySelector<HTMLButtonElement>("table button")!.click();
  expect(f.opened).toHaveLength(1);
});
it("edits a newly inserted table row through the keyboard and restores the original on undo", async () => {
  using f = mounted("\\begin{tabular}{ll}A&B\\\\C&D\\\\\\end{tabular}");
  f.input.focus();
  await userEvent.keyboard("{Alt>}{F10}{/Alt}");
  expect(document.activeElement?.hasAttribute("data-ink-action")).toBe(true);
  f.action("addRow");
  expect(f.host.querySelectorAll("tr")).toHaveLength(3);
  await userEvent.keyboard("Q");
  expect(f.source()).toContain("Q");
  await userEvent.keyboard("{Control>}zz{/Control}");
  expect(f.source()).toBe(f.initial);
});

it.each([10, 300, 3000])(
  "only requests the active display block during a single-line edit in %i paragraphs",
  (count) => {
    const reads = new Set<number>();
    using f = mounted(
      Array.from({ length: count }, (_, i) => "Body " + i + ".").join("\r\n\r\n"),
      reads,
    );
    f.input.focus();
    reads.clear();
    f.input.setRangeText("Q", 0, 0, "end");
    f.input.dispatchEvent(new InputEvent("input", { inputType: "insertText", data: "Q" }));
    expect(Array.from(reads)).toEqual([0]);
    expect(f.source()).toBe(f.initial.replace("Body 0", "QBody 0"));
  },
);

it("shows the current text on a returning page after typing and undo", async () => {
  using f = mounted(
    Array.from({ length: 32 }, (_, i) => "Line " + i + ".").join("\r\n\r\n\\newpage\r\n\r\n"),
  );
  const scroll = f.host.querySelector<HTMLElement>("[data-scient-ink]")!;
  function jump(top: number) {
    scroll.scrollTop = top;
    scroll.dispatchEvent(new Event("scroll"));
  }
  const row = () => f.host.querySelector('[data-block="0"]');
  f.input.focus();
  await userEvent.keyboard("x");
  f.input.blur();
  expect(row()?.textContent).toBe("xLine 0.");
  jump(29 * 1080);
  expect(row()).toBeNull();
  jump(0);
  expect(row()?.textContent).toBe("xLine 0.");
  jump(29 * 1080);
  expect(f.history(false)).toBe(true);
  jump(0);
  expect(row()?.textContent).toBe("Line 0.");
});

it("extends a selection across paragraphs and replaces it through the native clipboard input", async () => {
  using f = mounted("Alpha\r\n\r\nBeta\r\n\r\nGamma");
  f.input.focus();
  f.input.setSelectionRange(2, 2);
  await userEvent.keyboard("{Shift>}{ArrowDown}{/Shift}");
  expect(f.input.value.slice(f.input.selectionStart, f.input.selectionEnd)).toBe("pha\n\nBe");
  f.input.setRangeText("One\n\nTwo", 0, f.input.value.length, "end");
  f.input.dispatchEvent(new InputEvent("input", { inputType: "insertFromPaste" }));
  expect(f.source()).toBe(f.initial.replace("Alpha\r\n\r\nBeta", "AlOne\r\n\r\nTwota"));
  expect(f.input.value).toBe("Twota");
  expect(f.input.selectionStart).toBe(3);
  expect(f.host.querySelector('[data-block="0"]')?.textContent).toBe("AlOne");
  await userEvent.keyboard("{Control>}z{/Control}");
  expect(f.source()).toBe(f.initial);
  await userEvent.keyboard("{Control>}a{/Control}");
  expect(f.input.value).toBe("Alpha\n\nBeta\n\nGamma");
  await userEvent.keyboard("X");
  expect(f.source()).toBe(f.initial.replace("Alpha\r\n\r\nBeta\r\n\r\nGamma", "X"));
  await userEvent.keyboard("{Control>}z{/Control}");
  expect(f.source()).toBe(f.initial);
  expect(f.rows()).toEqual(["Alpha", "Beta", "Gamma"]);
});
it("renders semantic headings, list items, references and inline emphasis", () => {
  using f = mounted(
    "\\section{Title}\\label{sec:a}\r\n\r\nSee \\ref{sec:a} and \\textbf{bold}.\r\n\r\n\\begin{itemize}\r\n\\item A\r\n\\item B\r\n\\end{itemize}",
  );
  expect(f.host.querySelector('[role="heading"]')?.textContent).toContain("Title");
  expect(f.host.querySelector('[data-block="1"]')?.textContent).toBe("See 1 and bold.");
  expect(f.host.querySelector("strong")?.textContent).toBe("bold");
  expect(f.host.querySelectorAll("ul li")).toHaveLength(2);
});

it("places the caret before the old suffix when pasting lines into one paragraph", async () => {
  using f = mounted("Alpha");
  f.input.focus();
  f.input.setRangeText("One\nTwo", 2, 3, "end");
  f.input.dispatchEvent(new InputEvent("input", { inputType: "insertFromPaste" }));
  expect(f.source()).toBe(f.initial.replace("Alpha", "AlOne\r\n\r\nTwoha"));
  expect(f.input.value).toBe("Twoha");
  expect(f.input.selectionStart).toBe(3);
  await userEvent.keyboard("X");
  expect(f.source()).toBe(f.initial.replace("Alpha", "AlOne\r\n\r\nTwoXha"));
});
it("highlights native bidirectional selections across paragraphs and clears highlights on collapse", async () => {
  using f = mounted("\u05d0\u05d1\u05d2\u05d3\r\n\r\n\u05d0\u05d1\u05d4");
  f.input.focus();
  f.input.setSelectionRange(2, 2);
  await userEvent.keyboard("{Shift>}{ArrowDown}{/Shift}");
  expect(f.input.value).toBe("\u05d2\u05d3\n\n\u05d0\u05d1");
  const highlights = () => f.host.querySelectorAll("[data-ink-selection]");
  expect(highlights().length).toBeGreaterThanOrEqual(2);
  await userEvent.keyboard("{ArrowLeft}");
  expect(highlights()).toHaveLength(0);
  expect(f.source()).toBe(f.initial);
});

it("distinguishes identical fractions by keyboard and accessible name", async () => {
  using f = mounted("Twin $\\frac{1}{2}$ and $\\frac{1}{2}$.");
  f.input.focus();
  await userEvent.keyboard("{Tab}{Tab}");
  expect(f.input.getAttribute("aria-label")).toBe("Formula, Denominator 1 / 2");
  await userEvent.keyboard("{Tab}{Tab}{Tab}");
  expect(f.input.getAttribute("aria-label")).toBe("Formula, Denominator 2 / 2");
  await userEvent.keyboard("{Alt>}{F10}{/Alt}{Escape}{End}7");
  expect(f.source()).toBe(f.initial.replace("{2}$.", "{27}$."));
});

it("keeps the active RTL paragraph visible across measurement batches and reflow", async () => {
  const rows = Array.from({ length: 130 }, (_, i) => "\u05e9\u05dc\u05d5\u05dd " + i + ".");
  using f = mounted(rows.join("\r\n\r\n"));
  f.input.focus();
  for (let i = 0; i < 65; i++) {
    f.input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }),
    );
  }
  expect(f.input.value).toBe(rows[65]);
  const currentRow = () => f.host.querySelector<HTMLElement>('[data-block="65"]')!;
  const width = currentRow().offsetWidth;
  f.host.style.width = "440px";
  await vi.waitFor(() => expect(currentRow().offsetWidth).toBeLessThan(width));
  const row = currentRow();
  expect(row.textContent).toContain(rows[65]);
  const viewport = f.host.getBoundingClientRect();
  expect(row.getBoundingClientRect().bottom).toBeGreaterThan(viewport.top);
  expect(row.getBoundingClientRect().top).toBeLessThan(viewport.bottom);
  expect(f.host.querySelectorAll("[data-block]").length).toBeLessThan(64);
  await userEvent.keyboard("q");
  expect(f.source()).toBe(f.initial.replace(rows[65]!, "q" + rows[65]!));
  await userEvent.keyboard("{Control>}z{/Control}");
  expect(f.source()).toBe(f.initial);
});

it("edits a nested formula in an abstract and preserves the surrounding styles", async () => {
  using f = mounted("\\begin{abstract}See \\emph{part $\\frac{x}{2}$}.\\end{abstract}");
  const el = f.host.querySelector<HTMLElement>('[data-block="0"]')!;
  expect(el.querySelector("strong")?.textContent).toBe("Abstract ");
  expect(el.querySelector("em mfrac")?.textContent).toBe("x2");
  f.input.focus();
  await userEvent.keyboard("{Tab}{Tab}{Tab}");
  expect(f.input.value).toBe("2");
  await userEvent.keyboard("{End}7");
  expect(f.source()).toBe(f.initial.replace("{2}", "{27}"));
  expect(f.host.querySelector("em mfrac")?.textContent).toBe("x27");
  await userEvent.keyboard("{Control>}z{/Control}");
  expect(f.source()).toBe(f.initial);
});

it("draws cases with a fraction, row gap and upright condition using only the display tree", async () => {
  using f = mounted("\\[\\begin{cases}\\dfrac14&x\\ge1\\\\[3pt]0&\\text{otherwise}\\end{cases}\\]");
  const rows = f.host.querySelectorAll("math mtable mtr");
  expect(rows).toHaveLength(2);
  expect(rows[0]!.querySelector("mfrac")?.textContent).toBe("14");
  expect(rows[0]!.querySelector("mtd")!.style.paddingBottom).toBe("3pt");
  expect(rows[1]!.querySelector("mtext")?.textContent).toBe("otherwise");
  f.input.focus();
  await userEvent.keyboard("{Tab}{Home}{Shift>}{End}{/Shift}5");
  expect(f.source()).toBe(f.initial.replace("14", "15"));
});

it("replaces across fields once, skips unchanged matches and keeps counts through undo", () => {
  using f = mounted("FOO foo Foo\r\n\r\nfoo FOO");
  expect(f.view.snapshot().totalWords).toBe(5);
  expect(f.view.find("foo").total).toBe(5);
  expect(f.view.replaceFind("foo", true)).toBe(true);
  expect(f.source()).toBe(f.initial.replace(/foo/giu, "foo"));
  expect(f.paper.revision).toBe(1);
  expect(f.view.history(false)).toBe(true);
  expect(f.source()).toBe(f.initial);
  expect(f.view.history(true)).toBe(true);
  expect(f.paper.replace(f.paper.revision, { block: 0, field: 0, caret: 3 }, "one")).toBe(true);
  expect(f.view.snapshot().totalWords).toBe(3);
  expect(f.view.searchState().total).toBe(2);
  expect(f.view.history(false)).toBe(true);
  expect(f.view.snapshot().totalWords).toBe(5);
  expect(f.view.searchState().total).toBe(5);
});
it("removes the replaced empty row even when focus advances past the break", () => {
  using f = mounted("Alpha\r\n\r\nBeta");
  expect(f.paper.transform!(0, { block: 0, field: 0, caret: 5 }, 5, "split")).toBe(true);
  expect(f.host.querySelector('[data-block="1"]')).toBeTruthy();
  expect(f.paper.transform!(1, { block: 1, field: 0, caret: 0 }, 0, "pageBreak")).toBe(true);
  expect(f.input.value).toBe("Beta");
  expect(f.host.querySelector('[data-block="1"]')).toBeNull();
  expect(f.view.pageCount()).toBe(2);
  expect(f.view.history(false)).toBe(true);
  expect(f.view.pageCount()).toBe(1);
  expect(f.host.querySelector('[data-block="1"]')).toBeTruthy();
});
it("parks unfinished math and IME input on unmount without editing the file", async () => {
  using math = mounted("$x+$");
  math.input.focus();
  await userEvent.keyboard("{End}\\alp");
  math.view.unmount();
  expect(math.hold).toHaveBeenCalledWith("x+\\alp");
  expect(math.source()).toBe(math.initial);

  using prose = mounted("Hello");
  prose.input.focus();
  prose.input.dispatchEvent(new CompositionEvent("compositionstart"));
  prose.input.value = "Hello input";
  prose.input.dispatchEvent(new Event("input"));
  prose.view.unmount();
  expect(prose.hold).toHaveBeenCalledWith("Hello input");
  expect(prose.source()).toBe(prose.initial);
});

it("waits for composition and refused input to settle and drops cancelled refreshes", async () => {
  using f = mounted("Hello");
  f.input.focus();
  f.input.dispatchEvent(new CompositionEvent("compositionstart"));
  f.input.value = "Hello &";
  f.input.dispatchEvent(new Event("input"));
  const refresh = vi.fn();
  const stale = vi.fn();
  whenInkClean(f.view, stale)?.();
  whenInkClean(f.view, refresh);
  expect(refresh).not.toHaveBeenCalled();
  f.input.dispatchEvent(new CompositionEvent("compositionend"));
  expect(f.view.state()).toBe("unconverted");
  expect(refresh).not.toHaveBeenCalled();
  expect(f.input.value).toBe("Hello &");
  await userEvent.keyboard("{Escape}");
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(stale).not.toHaveBeenCalled();
  expect(f.source()).toBe(f.initial);
});

it("keeps a large replacement within one history slot and restricts typing searches to the edited block", () => {
  const reads = new Set<number>();
  using f = mounted(Array<string>(520).fill("word").join("\r\n\r\n"), reads);
  expect(f.view.find("word").total).toBe(520);
  reads.clear();
  expect(f.paper.replace(0, { block: 0, field: 0, caret: 3 }, "new")).toBe(true);
  expect(reads.has(519)).toBe(false);
  expect(f.view.searchState().total).toBe(519);
  expect(f.view.replaceFind("done", true)).toBe(true);
  expect(f.view.searchState().total).toBe(0);
  expect(f.view.history(false)).toBe(true);
  expect(f.view.searchState().total).toBe(519);
  expect(f.view.history(false)).toBe(true);
  expect(f.source()).toBe(f.initial);
});

it("keeps each formula on its own row and the page bounded on a long scroll past prose", () => {
  using f = mounted(
    Array.from({ length: 360 }, (_, j) =>
      j % 3 === 0 ? "\\[x_{" + j + "}\\]" : "Paragraph " + j,
    ).join("\r\n\r\n"),
  );
  const visited = new Set<number>();
  for (let block = 0; block < 360; block += 9) {
    f.view.goToBlock(block);
    const rows = [...f.host.querySelectorAll<HTMLElement>("[data-block]")];
    expect(rows.length).toBeLessThan(60);
    expect(f.host.querySelectorAll("math")).toHaveLength(
      rows.filter((row) => Number(row.dataset.block) % 3 === 0).length,
    );
    for (const row of rows) {
      const j = Number(row.dataset.block);
      expect(row.textContent).toBe(j % 3 ? "Paragraph " + j : "x" + j);
      visited.add(j);
    }
  }
  expect(visited.size).toBe(360);
});

it.each(["\\[\\sum\\]", "\\begin{equation}\\sum\\end{equation}"])(
  "opens Source only from an uneditable display in %s",
  async (display) => {
    using f = mounted(display + "\r\n\r\n\\[\\alpha+x\\]");
    const row = (i: number) => f.host.querySelector<HTMLElement>('[data-block="' + i + '"]')!;
    expect(f.paper.block(0).fields).toHaveLength(0);
    await userEvent.click(row(0));
    expect(f.opened).toEqual([f.initial.indexOf(display)]);
    await userEvent.click(row(1).querySelector("math")!, { position: { x: 2, y: 8 } });
    expect(f.opened).toHaveLength(1);
    expect(f.input.value).toBe("+x");
  },
);

it("scrolls a wide plain display to the caret without widening the page", async () => {
  using f = mounted(
    "\\[" + Array.from({ length: 90 }, (_, j) => "x_{" + j + "}").join("+") + "\\]",
  );
  const row = f.host.querySelector<HTMLElement>('[data-block="0"]')!;
  const page = f.host.querySelector<HTMLElement>("[data-scient-ink]")!;
  const width = page.scrollWidth;
  const last = f.paper.block(0).fields.length - 1;
  f.view.goToBlock(0);
  await userEvent.click(row, { position: { x: 4, y: row.offsetHeight / 2 } });
  await userEvent.keyboard("{Tab>" + last + "/}");
  expect(f.input.value).toBe("89");
  expect(row.scrollLeft).toBeGreaterThan(0);
  const caret = f.input.getBoundingClientRect().left;
  const box = row.getBoundingClientRect();
  expect(caret).toBeGreaterThanOrEqual(box.left);
  expect(caret).toBeLessThanOrEqual(box.right + 1);
  expect(page.scrollWidth).toBe(width);
});

it.each(["\\begin{equation}\r\nx+\r\n\\end{equation}", "$x+$", "$\\frac{x+}{2}$"])(
  "previews a typed symbol, commits once and continues in the math slot in %s",
  async (body) => {
    using f = mounted(body);
    f.input.focus();
    expect(f.input.value).toBe("x+");
    await userEvent.keyboard("{End}\\alpha");
    expect(f.host.textContent).toContain("\u03b1");
    expect(f.source()).toBe(f.initial);
    expect(f.view.state()).toBe("unconverted");
    await userEvent.keyboard(" ");
    expect(f.view.state()).toBe("clean");
    expect(f.source()).toBe(f.initial.replace("x+", "x+\\alpha "));
    expect(f.paper.revision).toBe(1);
    expect(f.input.selectionStart).toBe(1);
    await userEvent.keyboard("y");
    expect(f.source()).toBe(f.initial.replace("x+", "x+\\alpha y"));
    expect(f.view.history(false)).toBe(true);
    expect(f.view.history(false)).toBe(true);
    expect(f.source()).toBe(f.initial);
    expect(f.view.history(true)).toBe(true);
    expect(f.source()).toBe(f.initial.replace("x+", "x+\\alpha "));
  },
);
it("cancels an unfinished symbol, preserves unknown commands, and delimits adjacent letters", async () => {
  using f = mounted("$xy$");
  f.input.focus();
  f.input.setSelectionRange(1, 1);
  await userEvent.keyboard("\\al{Escape}");
  expect(f.source()).toBe(f.initial);
  expect(f.view.state()).toBe("clean");
  f.input.setSelectionRange(1, 1);
  await userEvent.keyboard("\\badname ");
  expect(f.view.state()).toBe("unconverted");
  expect(f.input.value).toBe("x\\badname y");
  await userEvent.keyboard("{Escape}");
  f.input.setSelectionRange(1, 1);
  await userEvent.keyboard("\\beta{Enter}");
  expect(f.source()).toBe(f.initial.replace("xy", "x\\beta y"));
});

it("extends from prose into adjacent styled and math fields without skipping to the next paragraph", async () => {
  using f = mounted("Before \\textbf{bold} and $xy$.\r\n\r\nNext");
  f.input.focus();
  await userEvent.keyboard("{ArrowRight>7/}{Shift>}{ArrowRight}{ArrowRight}{/Shift}");
  expect(f.selected()).toBe("bo");
  await userEvent.keyboard("{Shift>}{ArrowLeft}{ArrowLeft}{/Shift}");
  expect(f.input.selectionStart).toBe(f.input.selectionEnd);
  await userEvent.keyboard("{ArrowRight>4/}{Shift>}{ArrowRight}{/Shift}");
  expect(f.selected()).toBe(" ");
  await userEvent.keyboard("{ArrowRight>5/}{Shift>}{ArrowRight}{/Shift}");
  // From the text a formula is one object. Within it each symbol counts.
  expect(f.selected()).toBe("xy");
  await userEvent.keyboard("{Shift>}{ArrowLeft}{/Shift}{ArrowRight}{Shift>}{ArrowRight}{/Shift}");
  expect(f.selected()).toBe("x");
  expect(f.source()).toBe(f.initial);
});

it("erases a committed math symbol in one keystroke and restores the same caret on undo", async () => {
  using f = mounted("$x+y$");
  f.input.focus();
  f.input.setSelectionRange(2, 2);
  await userEvent.keyboard("\\alpha ");
  expect(f.source()).toBe(f.initial.replace("x+y", "x+\\alpha y"));
  await userEvent.keyboard("{Backspace}");
  expect(f.source()).toBe(f.initial);
  expect(f.input.selectionStart).toBe(2);
  await userEvent.keyboard("{Control>}z{/Control}");
  expect(f.input.value).toBe(" y");
  expect(f.input.selectionStart).toBe(1);
  await userEvent.keyboard("{ArrowLeft}{ArrowLeft}{Delete}");
  expect(f.source()).toBe(f.initial);
});

it.each([
  ["-", "itemize"],
  ["1.", "enumerate"],
  [">", "quote"],
  ["#", "section"],
  ["##", "subsection"],
  ["###", "subsubsection"],
])(
  "converts the typed %s prefix and restores the literal prefix on Backspace",
  async (prefix, command) => {
    using f = mounted("Body");
    f.input.focus();
    await userEvent.keyboard(prefix + " ");
    expect(f.source()).toContain(command);
    expect(f.input.value).toBe("Body");
    await userEvent.keyboard("{Backspace}");
    expect(f.source()).toBe(f.initial.replace("Body", prefix.replaceAll("#", "\\#") + " Body"));
  },
);
it("types literal punctuation into prose and continues writing without changing the source syntax", async () => {
  using f = mounted("Cost");
  f.input.focus();
  await userEvent.keyboard("{End} 20% & $2");
  expect(f.source()).toBe(f.initial.replace("Cost", "Cost 20\\% \\& \\$2"));
  await userEvent.keyboard("{Backspace}{Backspace}");
  expect(f.source()).toBe(f.initial.replace("Cost", "Cost 20\\% \\& "));
});

it.each([
  ["-", "\\item Result"],
  ["1.", "\\item Result"],
  [">", "Result"],
  ["#", "\\section{Result}"],
])("continues writing in an empty block after %s and space", async (prefix, expected) => {
  using f = mounted("Intro");
  f.input.focus();
  await userEvent.keyboard("{End}{Enter}" + prefix + " Result");
  expect(f.source()).toContain(expected);
  expect(f.input.value).toBe("Result");
});

it("continues, joins, exits and undoes a keyboard-created list without consuming its neighbors", async () => {
  using f = mounted("Intro\r\n\r\nTail");
  f.input.focus();
  await userEvent.keyboard("{End}{Enter}- One{Enter}Two");
  const both = f.source();
  expect(both).toContain("\\item One\r\n\\item Two\r\n");
  await userEvent.keyboard("{Home}{Backspace}");
  expect(f.source()).toContain("\\item OneTwo\r\n");
  await userEvent.keyboard("{Control>}z{/Control}");
  expect(f.source()).toBe(both);
  await userEvent.keyboard("{End}{Enter}{Enter}Body");
  expect(f.source()).toContain("\\item Two\r\n\\end{itemize}\r\n\r\nBody\r\n\r\nTail");
});

it("shows formatted list labels and preserves the start and label when editing", async () => {
  using f = mounted(
    "\\begin{enumerate}[label=\\textbf{A\\arabic*},start=4]\r\n\\item First\r\n\\item Second\r\n\\end{enumerate}",
  );
  const entries = f.host.querySelectorAll("ol li");
  expect(entries[0]?.textContent).toContain("A4");
  expect(entries[1]?.textContent).toContain("A5");
  f.input.focus();
  await userEvent.keyboard("{Tab}{End}!");
  expect(f.source()).toBe(f.initial.replace("Second", "Second!"));
});

it("can start and finish a new list after a paragraph ending in escaped punctuation", async () => {
  using f = mounted("Intro\r\n\r\nTail");
  f.input.focus();
  await userEvent.keyboard("{End} 20% & $2");
  await userEvent.keyboard("{Enter}");
  expect(f.input.value).toBe("");
  await userEvent.keyboard("- One{Enter}Two{Enter}{Enter}Body");
  expect(f.source()).toBe(
    f.initial.replace(
      "Intro",
      "Intro 20\\% \\& \\$2\r\n\r\n\\begin{itemize}\r\n\\item One\r\n\\item Two\r\n\\end{itemize}\r\n\r\nBody",
    ),
  );
});

it("completes symbols in compact fractions and navigates the displayed matrix", async () => {
  using f = mounted(
    "\\begin{equation}\\label{eq:a}\r\nP=\\begin{pmatrix}\\tfrac12&0\\\\[2pt]3&\\tfrac14\\end{pmatrix}\r\n\\end{equation}",
  );
  f.input.focus();
  await userEvent.keyboard("{Tab}");
  expect(f.input.value).toBe("1");
  expect(f.host.querySelector("[data-ink-math-box]")).toBeTruthy();
  await userEvent.keyboard("{End}\\eps");
  expect(f.host.querySelector("[role=option]")?.textContent).toContain("\\epsilon");
  await userEvent.keyboard("{Tab}");
  expect(f.source()).toBe(f.initial.replace("\\tfrac12", "\\tfrac{1\\epsilon }2"));
  expect(f.view.state()).toBe("clean");
  const grid = f.host.querySelector("mtable")!;
  expect(grid.querySelectorAll("mtr")).toHaveLength(2);
  const cells = grid.querySelectorAll("mtd");
  expect(
    cells[1]!.getBoundingClientRect().left - cells[0]!.getBoundingClientRect().right,
  ).toBeGreaterThanOrEqual(0);
  await userEvent.keyboard("{ArrowDown}");
  expect(f.input.value).toBe("2");
  await userEvent.keyboard("{ArrowDown}");
  expect(f.input.value).toBe("3");
  await userEvent.keyboard("{Control>}z{/Control}");
  expect(f.source()).toBe(f.initial);
});
it("keeps a command in the subscript when Tab accepts a prefix", async () => {
  using f = mounted("$x_t$");
  f.input.focus();
  await userEvent.keyboard("{Tab}{End}\\eps{Tab}");
  expect(f.source()).toBe(f.initial.replace("x_t", "x_{t\\epsilon }"));
});
it("links to an equation without claiming the Visual page is the printed page", async () => {
  using f = mounted(
    "\\begin{equation}\\label{eq:a}x=1\\end{equation}\r\n\r\n" +
      "Text.\r\n\r\n".repeat(50) +
      "See \\eqref{eq:a}, page \\pageref{eq:a}.",
  );
  f.view.setScrollTop?.(99999);
  const refs = () => [...f.host.querySelectorAll<HTMLElement>("[data-ink-destination]")];
  expect(refs().map((link) => link.textContent)).toEqual(["(1)", "[eq:a]"]);
  const before = f.view.scrollTop();
  for (const index of [0, 1]) {
    refs()[index]!.click();
    expect(f.view.scrollTop()).toBeLessThan(before);
    await userEvent.keyboard("{Alt>}{ArrowLeft}{/Alt}");
    expect(f.view.scrollTop()).toBeCloseTo(before, 0);
  }
  expect(f.source()).toBe(f.initial);
});

it("follows a forward link before any field has focus and returns by keyboard", async () => {
  using f = mounted(
    "See \\eqref{eq:last}.\r\n\r\n" +
      "Text.\r\n\r\n".repeat(55) +
      "\\begin{equation}\\label{eq:last}y=2\\end{equation}",
  );
  const link = f.host.querySelector<HTMLElement>("[data-ink-destination]")!;
  link.focus();
  await userEvent.keyboard("{Enter}");
  expect(f.view.scrollTop()).toBeGreaterThan(500);
  await userEvent.keyboard("{Alt>}{ArrowLeft}{/Alt}");
  expect(f.view.scrollTop()).toBe(0);
  expect(f.source()).toBe(f.initial);
});

it("keeps guides separate from real rules in plain, booktabs and ruled tables", () => {
  using f = mounted(
    "\\begin{tabular}{ll}A&B\\\\C&D\\\\\\end{tabular}\n\n\\begin{tabular}{ll}\\toprule A&B\\\\\\midrule C&D\\\\\\bottomrule\\end{tabular}\n\n\\begin{tabular}{|l|l|}\\hline A&B\\\\\\hline C&D\\\\\\hline\\end{tabular}",
  );
  const [plain, book, grid] = Array.from(
    f.host.querySelectorAll("table"),
    (table) => table.rows[0]!.cells[0]!,
  );
  expect(plain!.style.borderTopWidth).toBe("0px");
  expect(plain!.dataset.inkGuides).toContain("left");
  expect(getComputedStyle(plain!).backgroundImage).toContain("repeating-linear-gradient");
  expect(book!.style.borderTopStyle).toBe("solid");
  expect(book!.style.borderLeftWidth).toBe("0px");
  expect(grid!.style.borderLeftStyle).toBe("solid");
  expect(grid!.dataset.inkGuides).toBeUndefined();
});
it.each(["", "$"])(
  "completes a symbol from a table cell after '%s' and undoes the edit",
  async (prefix) => {
    using f = mounted("\\begin{tabular}{ll}A&B\\\\C&D\\\\\\end{tabular}");
    f.input.focus();
    await userEvent.keyboard("{End}" + prefix + "\\eps");
    expect(f.host.querySelector("[role=option]")?.textContent).toContain("\\epsilon");
    await userEvent.keyboard("{Tab}");
    expect(f.source()).toBe(
      f.initial.replace("A&", () => (prefix ? "A${\\epsilon }$&" : "A$\\epsilon $&")),
    );
    expect(f.view.state()).toBe("clean");
    expect(f.host.querySelector("[data-ink-math-box].scient-latex-scope-outline")).toBeTruthy();
    await userEvent.keyboard(prefix ? "{Control>}zz{/Control}" : "{Control>}z{/Control}");
    expect(f.source()).toBe(f.initial);
  },
);
it("extends through unmounted paragraphs, copies rich content, pastes and undoes", async () => {
  const parts = Array.from({ length: 180 }, (_, idx) =>
    idx === 80 ? "A \\textbf{bold} word." : "Line " + idx + ".",
  );
  using f = mounted(parts.join("\r\n\r\n"));
  f.input.focus();
  f.input.setSelectionRange(2, 2);
  await userEvent.keyboard("{Control>}{Shift>}{End}{/Shift}{/Control}");
  const data = new DataTransfer();
  f.input.dispatchEvent(new ClipboardEvent("copy", { clipboardData: data, cancelable: true }));
  expect(data.getData("text/plain")).toContain("A bold word.");
  expect(data.getData("text/plain")).toMatch(/Line 179\.$/u);
  expect(data.getData("application/x-scientex")).toBe(parts.join("\r\n\r\n").slice(2));
  using g = mounted("Tail");
  g.input.focus();
  g.input.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, cancelable: true }));
  expect(g.source()).toContain("A \\textbf{bold} word.");
  expect(g.source()).toContain("Line 179.");
  expect(g.source()).toContain("Tail");
  expect(g.history(false)).toBe(true);
  expect(g.source()).toBe(g.initial);
});

it("extends a captured selection while the pointer stays below the editor and stops on release", async () => {
  using f = mounted(Array.from({ length: 250 }, (_, idx) => "Line " + idx + ".").join("\r\n\r\n"));
  const scroll = f.host.querySelector<HTMLElement>("[data-scient-ink]")!;
  const row = f.host.querySelector<HTMLElement>('[data-block="0"]')!;
  const layer = row.parentElement!;
  const rect = row.getBoundingClientRect();
  row.dispatchEvent(
    new PointerEvent("pointerdown", {
      bubbles: true,
      buttons: 1,
      clientX: rect.left + 1,
      clientY: rect.top + 6,
    }),
  );
  layer.dispatchEvent(
    new PointerEvent("pointermove", {
      bubbles: true,
      buttons: 1,
      clientX: rect.left + 70,
      clientY: scroll.getBoundingClientRect().bottom + 10,
    }),
  );
  const top = scroll.scrollTop;
  await vi.waitFor(() => expect(scroll.scrollTop).toBeGreaterThan(top));
  layer.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
  const stopped = scroll.scrollTop;
  layer.dispatchEvent(
    new PointerEvent("pointermove", {
      bubbles: true,
      buttons: 1,
      clientY: scroll.getBoundingClientRect().bottom + 10,
    }),
  );
  expect(scroll.scrollTop).toBe(stopped);
  expect(f.input.value).toContain("Line 1.\n\nLine 2.");
});
it("respects partial column rules, spacing and edge trimming", () => {
  using f = mounted(
    "\\begin{table}\\setlength{\\tabcolsep}{3pt}\\begin{tabular}{@{}l|r@{}}A&B\\\\C&D\\\\\\hline\\end{tabular}\\end{table}",
  );
  const first = f.host.querySelector("table")!.rows[0]!.cells[0]!;
  const last = f.host.querySelector("table")!.rows[1]!.cells[1]!;
  expect(first.style.borderRightStyle).toBe("solid");
  expect(first.style.borderTopWidth).toBe("0px");
  expect(first.style.paddingLeft).toBe("0px");
  expect(last.style.paddingRight).toBe("0px");
  expect(last.style.borderBottomStyle).toBe("solid");
  expect(parseFloat(getComputedStyle(first).paddingRight)).toBeCloseTo(4, 0);
});

it("edits a symbol-only formula by clicking its own cell and leaves the next cell alone", async () => {
  using f = mounted("\\begin{tabular}{ll}$\\alpha$&B\\\\C&D\\\\\\end{tabular}");
  const cell = f.host.querySelector("table")!.rows[0]!.cells[0]!;
  await userEvent.click(cell);
  await userEvent.keyboard("x");
  expect(f.source()).toBe(f.initial.replace("\\alpha", "\\alpha{x}"));
  expect(f.view.state()).toBe("clean");
  expect(f.history(false)).toBe(true);
  expect(f.source()).toBe(f.initial);
});
it("round trips a selection containing a table and a fraction through cut and paste", async () => {
  const body =
    "First.\r\n\r\n\\begin{tabular}{ll}A&B\\\\C&$\\frac{2}{3}$\\\\\\end{tabular}\r\n\r\nLast.";
  using f = mounted(body);
  f.input.focus();
  await userEvent.keyboard("{Control>}a{/Control}");
  const data = new DataTransfer();
  f.input.dispatchEvent(new ClipboardEvent("cut", { clipboardData: data, cancelable: true }));
  expect(data.getData("application/x-scientex")).toBe(body);
  expect(f.source()).not.toContain("tabular");
  expect(f.history(false)).toBe(true);
  expect(f.source()).toBe(f.initial);
  using g = mounted("Tail");
  g.input.focus();
  g.input.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, cancelable: true }));
  expect(g.source()).toBe(g.initial.replace("Tail", () => body + "\r\n\r\nTail"));
  expect(g.host.querySelector("table mfrac")).toBeTruthy();
  expect(g.history(false)).toBe(true);
  expect(g.source()).toBe(g.initial);
});

it("types a delimited formula then continues in the same table cell", async () => {
  using f = mounted("\\begin{tabular}{ll}A&B\\\\C&D\\\\\\end{tabular}");
  f.input.focus();
  await userEvent.keyboard("{End}$x$y");
  expect(f.source()).toBe(f.initial.replace("A&", () => "A${x}$y&"));
  expect(f.view.state()).toBe("clean");
});

it("lets a caption use the paper width independently of a narrow table", () => {
  using f = mounted(
    "\\begin{table}\\caption{Exact probabilities and the remaining imbalance.}\\begin{tabular}{ll}A&B\\\\C&D\\\\\\end{tabular}\\end{table}",
  );
  const table = f.host.querySelector("table")!;
  const caption = f.host.querySelector<HTMLElement>("[data-ink-table-caption]")!;
  expect(caption.textContent).toBe("Table 1: Exact probabilities and the remaining imbalance.");
  expect(table.getAttribute("aria-labelledby")).toBe(caption.id);
  expect(caption.offsetWidth).toBeGreaterThan(table.offsetWidth);
  expect(caption.getBoundingClientRect().bottom).toBeLessThanOrEqual(
    table.getBoundingClientRect().top,
  );
});
it("keeps separated footnote text editable and undoable", async () => {
  using f = mounted("A claim.\\footnote{Details here.} Next sentence.");
  const field = f.host.querySelector<HTMLElement>("aside [data-ink-footnote] [data-ink-field]")!;
  expect(f.host.querySelector("sup")?.textContent).toBe("1");
  await userEvent.click(field);
  expect(f.input.value).toBe("Details here.");
  f.input.setSelectionRange(0, 7);
  await userEvent.keyboard("More");
  expect(f.source()).toBe(f.initial.replace("Details", "More"));
  expect(f.history(false)).toBe(true);
  expect(f.source()).toBe(f.initial);
});
it("maps a click after math operators to the original editable cell field", async () => {
  using f = mounted("\\begin{tabular}{ll}$x=12+5$&B\\\\C&D\\\\\\end{tabular}");
  const field = f.host.querySelector("td mrow[data-ink-field]")!;
  expect(field.querySelector("mo")?.textContent).toBe("=");
  const last = field.lastElementChild!;
  expect(last.textContent).toBe("5");
  await userEvent.click(last);
  expect(f.input.selectionStart).toBeGreaterThanOrEqual(5);
  f.input.setSelectionRange(2, 4);
  await userEvent.keyboard("7");
  expect(f.source()).toBe(f.initial.replace("12", "7"));
  expect(f.history(false)).toBe(true);
  expect(f.source()).toBe(f.initial);
});

it("prints the reference number beside a labeled equation inside a narrow column", async () => {
  using f = mounted(
    "\\begin{multicols}{2}\nA\n\\begin{equation}\\label{example}x=12\\end{equation}\n\\columnbreak\nSee \\eqref{example}.\n\\end{multicols}",
  );
  const number = Array.from(f.host.querySelectorAll("span")).find((e) => e.textContent === "(1)");
  const formula = f.host.querySelector("math")!;
  expect(number).toBeDefined();
  expect(number!.getBoundingClientRect().left).toBeGreaterThanOrEqual(
    formula.getBoundingClientRect().right,
  );
  await userEvent.click(formula.querySelector("mn")!);
  expect(f.input.value).toBe("x=12");
  await userEvent.keyboard("{End}3");
  expect(f.source()).toBe(f.initial.replace("12", "123"));
  expect(f.history(false)).toBe(true);
  expect(f.source()).toBe(f.initial);
});

function selectionPointer(target: Element, type: string, edge = 0.5) {
  const r = target.getBoundingClientRect();
  target.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      buttons: type === "pointerup" ? 0 : 1,
      clientX: r.left + edge * r.width,
      clientY: r.top + r.height / 2,
    }),
  );
}
function copiedRange(input: HTMLTextAreaElement) {
  const clipboardData = new DataTransfer();
  input.dispatchEvent(new ClipboardEvent("copy", { clipboardData, cancelable: true }));
  return clipboardData;
}
it("selects a rectangular column from nested math and reverses back into its starting cell", () => {
  using f = mounted(
    "\\begin{tabular}{lll}A&$\\frac{12}{34}$&C\\\\D&EE&F\\\\G&HH&I\\\\\\end{tabular}",
  );
  const cells = f.host.querySelectorAll("td");
  const numerator = cells[1]!.querySelector("mfrac")!.firstElementChild!;
  selectionPointer(numerator, "pointerdown");
  selectionPointer(cells[7]!, "pointermove");
  expect(f.host.querySelectorAll("[data-ink-selection]")).toHaveLength(3);
  expect(copiedRange(f.input).getData("text/plain")).toBe("$\\frac{12}{34}$\nEE\nHH");
  selectionPointer(cells[0]!, "pointermove");
  expect(f.host.querySelectorAll("[data-ink-selection]")).toHaveLength(2);
  expect(copiedRange(f.input).getData("text/plain")).toBe("A\t$\\frac{12}{34}$");
  selectionPointer(numerator, "pointermove", 0.95);
  selectionPointer(numerator, "pointerup", 0.95);
  expect(f.input.value).toBe("12");
  expect(f.source()).toBe(f.initial);
});
it("takes the entire inline formula from either side when dragging across prose", () => {
  using f = mounted("Before $\\frac{12}{34}+x$ after \\textbf{end}.");
  const first = f.host.querySelector('[data-ink-field="0"]')!;
  const den = f.host.querySelector("mfrac")!.lastElementChild!;
  for (const [a, b] of [
    [first, den],
    [den, first],
  ] as const) {
    selectionPointer(a, "pointerdown", a === first ? 0 : 0.5);
    selectionPointer(b, "pointermove", b === first ? 0 : 0.5);
    selectionPointer(b, "pointerup");
    expect(copiedRange(f.input).getData("application/x-scientex")).toBe(
      "Before $\\frac{12}{34}+x$",
    );
    expect(f.source()).toBe(f.initial);
  }
});
it("places editable notes at the bottom of their own page without losing them on scroll", async () => {
  using f = mounted(
    "First.\\footnote{First note.}\r\n\r\nNext.\\footnote{Second note.}\r\n\r\n\\clearpage\r\n\r\nLast.\\footnote{Third note.}",
  );
  const scroller = f.host.querySelector<HTMLElement>("[data-scient-ink]")!;
  const first = f.host.querySelector<HTMLElement>("[data-ink-notes]")!;
  expect(first.getBoundingClientRect().top).toBeGreaterThan(
    f.host.getBoundingClientRect().top + 350,
  );
  scroller.scrollTop =
    first.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 80;
  scroller.dispatchEvent(new Event("scroll"));
  const notes = f.host.querySelectorAll<HTMLElement>("[data-ink-notes]");
  expect(notes[0]!.textContent).toContain("First note.");
  expect(notes[1]!.getBoundingClientRect().top).toBeGreaterThanOrEqual(
    notes[0]!.getBoundingClientRect().bottom - 1,
  );
  await userEvent.click(notes[0]!.querySelector("[data-ink-field]")!);
  expect(f.input.value).toBe("First note.");
});

it("pastes and clears a rectangle as one edit without consuming other columns", async () => {
  using f = mounted("\\begin{tabular}{lll}A&$\\frac{12}{34}$&C\\\\D&EE&F\\\\\\end{tabular}");
  function column(index: number) {
    const cells = f.host.querySelectorAll("td");
    selectionPointer(cells[index]!, "pointerdown");
    selectionPointer(cells[index + 3]!, "pointermove");
    selectionPointer(cells[index + 3]!, "pointerup");
  }
  column(1);
  const data = copiedRange(f.input);
  expect(data.getData("application/x-scientex")).toContain("\\frac{12}{34}");
  column(2);
  f.input.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, cancelable: true }));
  expect(f.source()).toBe(f.initial.replace("&C", "&$\\frac{12}{34}$").replace("&F", "&EE"));
  expect(f.history(false)).toBe(true);
  expect(f.source()).toBe(f.initial);
  column(2);
  await userEvent.keyboard("{Delete}");
  expect(f.source()).toBe(f.initial.replace("&C", "&").replace("&F", "&"));
  expect(f.history(false)).toBe(true);
  expect(f.source()).toBe(f.initial);
});
it("includes the complete matrix when extending from its inner fraction into the surrounding equation", () => {
  using f = mounted(
    "\\begin{equation}x=\\begin{pmatrix}\\frac{12}{34}&5\\\\6&7\\end{pmatrix}+z\\end{equation}",
  );
  const start = f.host.querySelector("mfrac")!.lastElementChild!;
  const end = Array.from(f.host.querySelectorAll("[data-ink-field]")).find(
    (e) => e.textContent === "+z",
  )!;
  selectionPointer(start, "pointerdown");
  selectionPointer(end, "pointermove", 0.99);
  selectionPointer(end, "pointerup");
  expect(copiedRange(f.input).getData("application/x-scientex")).toBe(
    "\\begin{pmatrix}\\frac{12}{34}&5\\\\6&7\\end{pmatrix}+z",
  );
  const marks = f.host.querySelectorAll("[data-ink-selection]");
  expect(marks).toHaveLength(1);
  const matrix = f.host.querySelector("mtable")!.parentElement!.getBoundingClientRect();
  expect(marks[0]!.getBoundingClientRect().left).toBeLessThanOrEqual(matrix.left + 1);
  expect(f.source()).toBe(f.initial);
});

it("takes only the preceding math term on slash and keeps plain text literal", async () => {
  using f = mounted("$a+(x+1)$");
  f.input.focus();
  await userEvent.keyboard("{End}/");
  expect(f.source()).toBe(f.initial.replace("(x+1)", "\\frac{(x+1)}{}"));
  expect(f.input.getAttribute("aria-label")).toContain("Denominator");
  await userEvent.keyboard("2");
  expect(f.source()).toContain("\\frac{(x+1)}{2}");
  await userEvent.keyboard("{Control>}zz{/Control}");
  expect(f.source()).toBe(f.initial);
  using g = mounted("A");
  g.input.focus();
  await userEvent.keyboard("{End}/B");
  expect(g.source()).toContain("A/B");
});
it("wraps only the selected math inside a table cell and navigates the fraction", async () => {
  using f = mounted("\\begin{tabular}{ll}$x+12$ & B\\\\C&D\\\\\\end{tabular}");
  f.input.focus();
  f.input.setSelectionRange(2, 4);
  await userEvent.keyboard("/3");
  expect(f.source()).toBe(f.initial.replace("x+12", "x+\\frac{12}{3}"));
  const formula = f.host.querySelector("td mfrac")!.closest("math")!;
  expect(parseFloat(getComputedStyle(formula).paddingBottom)).toBeGreaterThan(0);
  expect(formula.getBoundingClientRect().bottom).toBeLessThanOrEqual(
    f.host.querySelector("table")!.rows[1]!.getBoundingClientRect().top + 1,
  );
  await userEvent.keyboard("{ArrowUp}");
  expect(f.input.value).toBe("12");
  await userEvent.keyboard("{Control>}zz{/Control}");
  expect(f.source()).toBe(f.initial);
});
it("inserts structures inside a compact denominator without stealing its sibling", async () => {
  using f = mounted(
    "\\begin{equation}P=\\begin{pmatrix}\\tfrac12&3\\\\4&5\\end{pmatrix}\\end{equation}",
  );
  f.input.focus();
  await userEvent.keyboard("{Tab}{Tab}{End}/7");
  expect(f.source()).toBe(f.initial.replace("\\tfrac12", "\\tfrac1{\\frac{2}{7}}"));
  expect(f.view.state()).toBe("clean");
  await userEvent.keyboard("{Control>}zz{/Control}");
  expect(f.source()).toBe(f.initial);
});
it.each([
  ["\\fr", "\\frac{2}{}"],
  ["\\sq", "\\sqrt{2}"],
])("completes %s as editable math in a text cell", async (prefix, expected) => {
  using f = mounted("\\begin{tabular}{ll}A & B\\\\C&D\\\\\\end{tabular}");
  f.input.focus();
  await userEvent.keyboard("{End}" + prefix + "{Tab}2");
  expect(f.source()).toBe(f.initial.replace("A &", () => "A$" + expected + "$ &"));
  expect(f.view.state()).toBe("clean");
});
it.each(["^", "_"])("enters a %s slot within a math cell without opening recovery", async (key) => {
  using f = mounted("\\begin{tabular}{ll}$x$ & B\\\\C&D\\\\\\end{tabular}");
  f.input.focus();
  await userEvent.keyboard("{End}" + key + "2");
  expect(f.source()).toBe(f.initial.replace("$x$", () => "$x" + key + "{2}$"));
  expect(f.view.state()).toBe("clean");
});
it("keeps the same empty guide on focus and follows the first letter in an aligned row", async () => {
  using f = mounted("\\begin{equation}\\begin{aligned}D_t&=1\\\\&=2\\end{aligned}\\end{equation}");
  f.input.focus();
  const empty = f.host.querySelector(".ink-empty-slot")!;
  const before = empty.getBoundingClientRect();
  await userEvent.click(empty);
  const guide = () => f.host.querySelector("[data-ink-math-box]")!.getBoundingClientRect();
  for (const side of ["top", "left", "width", "height"] as const)
    expect(Math.abs(guide()[side] - before[side])).toBeLessThan(0.5);
  await userEvent.keyboard("H");
  expect(f.source()).toBe(f.initial.replace("&=2", "H&=2"));
  expect(Math.abs(guide().width - before.width)).toBeLessThan(2);
  await userEvent.keyboard("H");
  expect(guide().width).toBeGreaterThan(before.width);
  await userEvent.keyboard("{Backspace}{Backspace}");
  expect(f.source()).toBe(f.initial);
  expect(guide().width).toBeCloseTo(before.width, 1);
});

it.each(["$$", "\\(\\)"])(
  "reopens a cleared table formula %s without changing its source",
  async (empty) => {
    using f = mounted("\\begin{tabular}{ll}" + empty + "&B\\\\C&D\\\\\\end{tabular}");
    const cell = f.host.querySelector("td")!;
    expect(cell.querySelector(".ink-empty-slot")).toBeTruthy();
    await userEvent.click(cell);
    expect(f.source()).toBe(f.initial);
    await userEvent.keyboard("H");
    expect(f.source()).toBe(
      f.initial.replace(
        empty,
        () => empty.slice(0, empty.length / 2) + "H" + empty.slice(empty.length / 2),
      ),
    );
    await userEvent.keyboard("{Backspace}{Backspace}");
    expect(f.source()).toBe(f.initial.replace(empty, ""));
    expect(f.view.state()).toBe("clean");
    await userEvent.keyboard("{Control>}zzz{/Control}");
    expect(f.source()).toBe(f.initial);
  },
);

it.each(["mathbb", "text", "sqrt", "frac"])(
  "removes an empty %s and stays in the same cell",
  async (name) => {
    using f = mounted("\\begin{tabular}{cc}$x$&$y$\\\\C&D\\\\\\end{tabular}");
    f.input.focus();
    await userEvent.keyboard("{End}\\" + name + "{Tab}R{Backspace}");
    const body = f.source();
    expect(body).toContain("\\" + name + "{}");
    await userEvent.keyboard("{Backspace}");
    expect(f.source()).toBe(f.initial);
    expect(f.input.value).toBe("x");
    await userEvent.keyboard("{Control>}z{/Control}");
    expect(f.source()).toBe(body);
  },
);
it("clears the last character of math and plain cells and keeps both editable", async () => {
  using f = mounted("\\begin{tabular}{ll}$1$ & B \\\\C&D\\\\\\end{tabular}");
  f.input.focus();
  await userEvent.keyboard("{End}{Backspace}");
  expect(f.view.state()).toBe("clean");
  expect(f.input.value).toBe("");
  await userEvent.keyboard("x");
  expect(f.source()).toContain("${x}$");
  await userEvent.click(f.host.querySelector("table")!.rows[0]!.cells[1]!);
  await userEvent.keyboard("{End}{Backspace}");
  expect(f.input.value).toBe("");
  await userEvent.keyboard("y");
  expect(f.view.state()).toBe("clean");
  expect(f.input.value).toBe("y");
  await userEvent.keyboard("{Control>}zzzz{/Control}");
  expect(f.source()).toBe(f.initial);
});
it.each(["\\tfrac12", "\\frac{1}{2}"])(
  "edits both gutters of a matrix cell containing %s",
  async (fraction) => {
    using f = mounted(
      "\\begin{equation}\\begin{pmatrix}a&" + fraction + "\\\\b&c\\end{pmatrix}\\end{equation}",
    );
    f.host.style.transformOrigin = "top left";
    f.host.style.transform = "scale(1.25)";
    const beside = (right: boolean) => {
      const atom = f.host.querySelector("mfrac")!;
      const rect = atom.getBoundingClientRect();
      const td = atom.closest("mtd")!.getBoundingClientRect();
      const x = right ? (rect.right + td.right) / 2 : (td.left + rect.left) / 2;
      const offset = (x - rect.left) / rect.width;
      selectionPointer(atom, "pointerdown", offset);
      selectionPointer(atom, "pointerup", offset);
      expect(f.input.value).toBe("");
      const guide = f.host.querySelector("[data-ink-math-box]")!.getBoundingClientRect();
      expect(guide.top).toBeGreaterThanOrEqual(td.top - 1);
      expect(guide.bottom).toBeLessThanOrEqual(td.bottom + 1);
      // Revealing the caret may scroll the outer window horizontally.
      const visibleAtom = atom.getBoundingClientRect();
      expect(guide.left).toBeLessThan(visibleAtom.left);
      expect(guide.right).toBeGreaterThan(visibleAtom.right);
    };
    beside(false);
    await userEvent.keyboard("3");
    expect(f.source()).toBe(f.initial.replace(fraction, "3" + fraction));
    beside(true);
    await userEvent.keyboard("3");
    expect(f.source()).toBe(f.initial.replace(fraction, "3" + fraction + "3"));
    expect(f.host.querySelector("mfrac")!.textContent).toBe("12");
    await userEvent.keyboard("{Backspace}{ArrowLeft}");
    expect(f.input.value).toBe("2");
    await userEvent.keyboard("{Control>}zzz{/Control}");
    expect(f.source()).toBe(f.initial);
  },
);
it("uses a single outer stop between fractions while Tab visits arguments", async () => {
  const pair = "\\frac{1}{2}\\frac{3}{4}";
  using f = mounted("\\begin{equation}\\begin{bmatrix}" + pair + "&5\\end{bmatrix}\\end{equation}");
  f.input.focus();
  expect(f.input.value).toBe("1");
  await userEvent.keyboard("{ArrowLeft}3");
  expect(f.source()).toBe(f.initial.replace(pair, "3" + pair));
  await userEvent.keyboard("{Tab}{Tab}{End}{ArrowRight}");
  expect(f.input.value).toBe("");
  await userEvent.keyboard("+");
  expect(f.source()).toBe(f.initial.replace(pair, "3\\frac{1}{2}+\\frac{3}{4}"));
  await userEvent.keyboard("{Backspace}{ArrowRight}");
  expect(f.input.value).toBe("3");
  await userEvent.keyboard("{Tab}{Tab}");
  expect(f.input.value).toBe("5");
  expect(f.view.state()).toBe("clean");
});
it("keeps argument corners clear of the preceding comma in a cases row", async () => {
  using f = mounted(
    "\\begin{equation}\\begin{cases}(1,0,0),\\mathcal{A}&t=0\\\\x&t>0\\end{cases}\\end{equation}",
  );
  const arg = f.host.querySelector("[data-ink-argument]")!;
  await userEvent.click(arg);
  const rect = arg.getBoundingClientRect();
  const previous = arg.previousElementSibling!.getBoundingClientRect();
  const box = f.host.querySelector("[data-ink-math-box]")!.getBoundingClientRect();
  expect(box.left).toBeGreaterThanOrEqual(previous.right - 1);
  expect(box.left).toBeLessThan(rect.left);
  expect(box.right).toBeGreaterThan(rect.right);
  expect(box.top).toBeLessThan(rect.top);
  expect(box.bottom).toBeGreaterThan(rect.bottom);
});
it("measures gray corners from the active argument at document zoom", async () => {
  using f = mounted(
    "\\begin{equation}\\begin{pmatrix}\\tfrac12&3000\\\\4&5\\end{pmatrix}\\end{equation}",
  );
  f.host.style.transformOrigin = "top left";
  f.host.style.transform = "scale(1.25)";
  f.input.focus();
  await userEvent.keyboard("{Tab}");
  const den = f.host.querySelector("mfrac")!.lastElementChild!;
  const range = document.createRange();
  range.selectNodeContents(den.firstChild!);
  const r = range.getBoundingClientRect();
  const box = f.host.querySelector("[data-ink-math-box]")!.getBoundingClientRect();
  const pad = Math.min(7 * 1.25, Math.max(3.5 * 1.25, r.height * 0.2625));
  expect(box.left).toBeCloseTo(r.left - pad, 1);
  expect(box.bottom).toBeCloseTo(r.bottom + r.height * 0.12, 1);
  expect(box.right).toBeCloseTo(r.right + pad, 1);
});
it("keeps refused input by the caret and allows returning to the page without moving it", async () => {
  using f = mounted("$x$ and more");
  f.input.focus();
  const block = f.host.querySelector("[data-block]")!;
  const before = block.getBoundingClientRect().top;
  await userEvent.keyboard("{End}\\unknownname ");
  const alert = f.host.querySelector<HTMLElement>("[role=alert]")!;
  expect(alert.hidden).toBe(false);
  expect(alert.offsetWidth).toBeLessThan(f.host.clientWidth);
  expect(f.input.value).toContain("\\unknownname");
  expect(block.getBoundingClientRect().top).toBe(before);
  await userEvent.click(block);
  expect(f.view.state()).toBe("clean");
  expect(f.source()).toBe(f.initial);
  expect(alert.hidden).toBe(true);
});

it.each(["Enter", "Escape"])("exits all the math arguments with %s", async (key) => {
  using f = mounted("Before $\\frac{a}{b}$ after.");
  f.input.focus();
  await userEvent.keyboard("{Tab}{" + key + "}");
  expect(f.input.value).toBe(" after.");
  expect(f.source()).toBe(f.initial);
  expect(f.view.state()).toBe("clean");
});
it("keeps the next command by its symbol when the separator has no painted width", async () => {
  using f = mounted("\\begin{tabular}{ll}$x$ & B\\\\C&D\\\\\\end{tabular}");
  f.input.focus();
  await userEvent.keyboard("{End}\\eps");
  const choice = f.host.querySelector<HTMLElement>("[role=option]")!;
  expect(f.input.getAttribute("aria-activedescendant")).toBe(choice.id);
  await userEvent.click(choice);
  expect(f.view.state()).toBe("clean");
  expect(f.input.hasAttribute("aria-activedescendant")).toBe(false);
  const cell = f.host.querySelector("td")!.getBoundingClientRect();
  const caret = f.input.getBoundingClientRect();
  expect(caret.top).toBeGreaterThanOrEqual(cell.top - 1);
  expect(caret.left).toBeGreaterThan(cell.left);
  await userEvent.keyboard("/2");
  expect(f.source()).toContain("x\\frac{\\epsilon }{2}");
});

it("attaches a script to a completed symbol inside the original table cell", async () => {
  using f = mounted("\\begin{tabular}{ll}$x$ & B\\\\C&D\\\\\\end{tabular}");
  f.input.focus();
  await userEvent.keyboard("{End}\\eps{Tab}_2");
  expect(f.source()).toBe(f.initial.replace("x$", () => "x\\epsilon_{2}$"));
  expect(f.view.state()).toBe("clean");
});

it("keeps a command editable across a keyboard layout change in a table", async () => {
  using f = mounted("\\begin{tabular}{lll}A&B&C\\\\D&E&$x$\\\\\\end{tabular}");
  const cell = f.host.querySelector("table")!.rows[1]!.cells[2]!;
  await userEvent.click(cell);
  await userEvent.keyboard("{Home}\\");
  for (const letter of "\u05e8\u05e9") {
    f.input.setRangeText(letter, f.input.selectionStart, f.input.selectionEnd, "end");
    f.input.dispatchEvent(new InputEvent("input", { data: letter, inputType: "insertText" }));
  }
  expect(f.host.querySelector("[data-ink-preview]")?.textContent).toBe("\\\u05e8\u05e9");
  expect(f.host.querySelector<HTMLElement>("[role=alert]")!.hidden).toBe(true);
  expect(f.source()).toBe(f.initial);
  await userEvent.keyboard("{Backspace}{Backspace}eps{Tab}");
  expect(f.source()).toBe(f.initial.replace("$x$", () => "$\\epsilon x$"));
  await userEvent.keyboard("{Control>}z{/Control}");
  expect(f.source()).toBe(f.initial);
  await userEvent.keyboard("\\ep");
  await userEvent.click(f.host.querySelector("table")!.rows[0]!.cells[0]!);
  expect(f.input.value).toBe("A");
  expect(f.view.state()).toBe("clean");
  expect(f.source()).toBe(f.initial);
});

it("sizes the cases brace from both rows and keeps display fractions full-sized", () => {
  using f = mounted(
    String.raw`\[\begin{cases}0& t=0\\[3pt]\left(\dfrac14,\dfrac12\right),&t>0\end{cases}\]`,
  );
  const grid = f.host.querySelector("mtable")!;
  const brace = grid.previousElementSibling!;
  expect(brace.textContent).toBe("{");
  expect(brace.getBoundingClientRect().height).toBeGreaterThanOrEqual(
    grid.getBoundingClientRect().height * 0.9,
  );
  const fraction = grid.querySelector("mfrac")!;
  expect(getComputedStyle(fraction).mathStyle).toBe("normal");
  const pair = fraction.parentElement!;
  expect(pair.firstElementChild?.localName).toBe("mo");
  expect(pair.lastElementChild?.textContent).toBe(")");
  expect(pair.firstElementChild!.getBoundingClientRect().height).toBeGreaterThanOrEqual(
    fraction.getBoundingClientRect().height * 0.9,
  );
  expect(f.source()).toBe(f.initial);
});

it("stacks display limits inside aligned equations without stretching nearby absolute values", () => {
  using f = mounted(
    String.raw`\begin{equation}\begin{aligned}D_t&=\frac12\sum_{i=1}^3 |x_i|\\&=0\end{aligned}\end{equation}`,
  );
  const limits = f.host.querySelector("munderover")!;
  const [sum, lower, upper] = Array.from(limits.children, (e) => e.getBoundingClientRect());
  expect(upper!.bottom).toBeLessThanOrEqual(sum!.top + 1);
  expect(lower!.top).toBeGreaterThanOrEqual(sum!.bottom - 1);
  expect(f.host.querySelector("mfrac")!.closest("math")).toBe(limits.closest("math"));
  expect(f.source()).toBe(f.initial);
});

it("restores authored listing colors without splitting editable lines", async () => {
  using f =
    mounted(String.raw`\begin{lstlisting}[language={Python},basicstyle=\ttfamily\small,keywordstyle=\color{red}\bfseries]
from fractions import Fraction
\end{lstlisting}`);
  const field = f.host.querySelector("[data-ink-field]")!;
  await expect.poll(() => field.firstElementChild?.textContent).toBe("from");
  expect(getComputedStyle(field.firstElementChild!).color).toBe("rgb(255, 0, 0)");
  expect(field.textContent).toBe("from fractions import Fraction");
  await userEvent.click(field.lastElementChild!);
  await userEvent.keyboard("{End}2");
  expect(f.source()).toBe(f.initial.replace("import Fraction", "import Fraction2"));
  await userEvent.keyboard("{Control>}z{/Control}");
  expect(f.source()).toBe(f.initial);
});

it("splits an indented numbered list, rejoins it and leaves the final blank item", async () => {
  using f = mounted(
    "\\begin{enumerate}[start=4]\r\n  \\item OneTwo\r\n  \\item Last\r\n\\end{enumerate}\r\n\r\nTail",
  );
  f.input.focus();
  f.input.setSelectionRange(3, 3);
  await userEvent.keyboard("{Enter}");
  expect(f.source()).toBe(f.initial.replace("OneTwo", "One\r\n  \\item Two"));
  expect(f.input.value).toBe("Two");
  expect(f.input.selectionStart).toBe(0);
  await userEvent.keyboard("{Backspace}");
  expect(f.source()).toBe(f.initial);
  await userEvent.keyboard("{Tab}{End}{Enter}New{Enter}{Enter}Body");
  expect(f.source()).toBe(
    f.initial.replace("Last", "Last\r\n  \\item New").replace("Tail", "Body\r\n\r\nTail"),
  );
});
it("continues an inner list after math and lifts its last blank to the outer level", async () => {
  using f = mounted(
    "\\begin{enumerate}\r\n\\item Outer\r\n  \\begin{itemize}\r\n  \\item Inner $x$ end\r\n  \\end{itemize}\r\n\\item Tail\r\n\\end{enumerate}",
  );
  f.input.focus();
  await userEvent.keyboard("{Tab}{Tab}{Tab}{End}{Enter}More");
  const inner = f.initial.replace("$x$ end", "$x$ end\r\n  \\item More");
  expect(f.source()).toBe(inner);
  await userEvent.keyboard("{Enter}{Enter}Lifted");
  expect(f.source()).toBe(inner.replace("\\item Tail", "\\item Lifted\r\n\\item Tail"));
  await userEvent.keyboard("{Control>}z{/Control}");
  expect(f.source()).toContain("\\item Tail");
});
function pasteData(input: HTMLTextAreaElement, clipboardData: DataTransfer) {
  input.dispatchEvent(new ClipboardEvent("paste", { clipboardData, cancelable: true }));
}
it("copies inline fractions into ordinary prose, an item and a table cell without flattening them", async () => {
  using f = mounted("See $\\frac{12}{34}$ now.");
  f.input.focus();
  await userEvent.keyboard("{Control>}a{/Control}");
  const data = copiedRange(f.input);
  expect(data.getData("application/x-scientex")).toBe("See $\\frac{12}{34}$ now.");
  for (const body of [
    "Here",
    "\\begin{itemize}\r\n  \\item Here\r\n\\end{itemize}",
    "\\begin{tabular}{ll}Here&B\\\\C&D\\\\\\end{tabular}",
  ]) {
    using g = mounted(body);
    g.input.focus();
    g.input.setSelectionRange(2, 2);
    pasteData(g.input, data);
    expect(g.source()).toBe(g.initial.replace("Here", "HeSee $\\frac{12}{34}$ now.re"));
    expect(g.host.querySelector("mfrac")).toBeTruthy();
    expect(g.history(false)).toBe(true);
    expect(g.source()).toBe(g.initial);
  }
});
it("pastes a copied table at a single destination cell or between paragraphs", async () => {
  using f = mounted("\\begin{tabular}{ll}A&$\\frac{12}{34}$\\\\C&D\\\\\\end{tabular}");
  const cells = f.host.querySelectorAll("td");
  selectionPointer(cells[0]!, "pointerdown");
  selectionPointer(cells[3]!, "pointermove");
  selectionPointer(cells[3]!, "pointerup");
  const data = copiedRange(f.input);
  using g = mounted("\\begin{tabular}{lll}1&2&3\\\\4&5&6\\\\\\end{tabular}");
  g.input.focus();
  await userEvent.keyboard("{Tab}");
  pasteData(g.input, data);
  expect(g.source()).toBe(g.initial.replace("2&3", "A&$\\frac{12}{34}$").replace("5&6", "C&D"));
  expect(g.history(false)).toBe(true);
  expect(g.source()).toBe(g.initial);
  using h = mounted("BeforeAfter");
  h.input.focus();
  h.input.setSelectionRange(6, 6);
  pasteData(h.input, data);
  expect(h.host.querySelector("table mfrac")).toBeTruthy();
  expect(h.source()).toContain("Before\r\n\r\n\\begin{tabular}");
  expect(h.history(false)).toBe(true);
  expect(h.source()).toBe(h.initial);
});

it("places the caret on the next word when splitting before a space", async () => {
  using f = mounted("\\begin{itemize}\r\n  \\item One two\r\n\\end{itemize}");
  f.input.focus();
  f.input.setSelectionRange(3, 3);
  await userEvent.keyboard("{Enter}");
  expect(f.input.value).toBe("two");
  expect(f.input.selectionStart).toBe(0);
  expect(f.host.querySelectorAll("li")).toHaveLength(2);
  expect(f.history(false)).toBe(true);
  expect(f.source()).toBe(f.initial);
});
it.each([
  "\\[\\frac{12}{34}\\]",
  "\\begin{enumerate}\r\n  \\item First\r\n  \\item Second\r\n\\end{enumerate}",
])("preserves complete structural selections when copying %s", async (body) => {
  using f = mounted(body);
  f.input.focus();
  await userEvent.keyboard("{Control>}a{/Control}");
  const data = copiedRange(f.input);
  expect(data.getData("application/x-scientex")).toBe(body);
  using g = mounted("Tail");
  g.input.focus();
  pasteData(g.input, data);
  expect(g.source()).toBe(g.initial.replace("Tail", () => body + "\r\n\r\nTail"));
  expect(g.history(false)).toBe(true);
  expect(g.source()).toBe(g.initial);
});
it("keeps a fraction editable when pasted into an existing display", () => {
  using f = mounted("\\[x+y\\]");
  f.input.focus();
  f.input.setSelectionRange(2, 2);
  const data = new DataTransfer();
  data.setData("application/x-scientex", "$\\frac{2}{3}$");
  data.setData("text/plain", "23");
  pasteData(f.input, data);
  expect(f.source()).toBe(f.initial.replace("x+y", "x+\\frac{2}{3}y"));
  expect(f.history(false)).toBe(true);
  expect(f.source()).toBe(f.initial);
});
it("does not flatten a copied rectangle into a cell where it cannot fit", async () => {
  using f = mounted("\\begin{tabular}{ll}A&B\\\\C&D\\\\\\end{tabular}");
  const cells = f.host.querySelectorAll("td");
  selectionPointer(cells[0]!, "pointerdown");
  selectionPointer(cells[3]!, "pointermove");
  selectionPointer(cells[3]!, "pointerup");
  const data = copiedRange(f.input);
  await userEvent.click(cells[3]!);
  const event = new ClipboardEvent("paste", { clipboardData: data, cancelable: true });
  f.input.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
  expect(f.source()).toBe(f.initial);
});

it("keeps a heading with its paragraph and an author note on the title sheet", () => {
  const session = createScientexSession(
    "\\documentclass{article}\n\\title{Paper}\\author{Name\\thanks{Contact}}\\date{}\n\\begin{document}\n\\maketitle\n\n\\section{Start}\n\n" +
      "Body ".repeat(35).trim() +
      "\n\\end{document}",
  );
  const host = document.createElement("div");
  host.style.cssText = "width:440px;height:900px";
  document.body.append(host);
  const view = mountInk(host, session.paper, {
    pageMetrics: {
      paperWidth: 440,
      paperHeight: 300,
      marginTop: 20,
      marginBottom: 20,
      marginLeft: 30,
      marginRight: 30,
      gap: 24,
      fontSize: 16,
    },
    writing: "Text",
    formula: "Formula",
    protectedContent: "Protected",
    refused: "Refused",
    unstored: "Unstored",
    editing: () => {},
    hold: () => true,
    toolbar: false,
  });
  try {
    const note = host.querySelector<HTMLElement>("[data-ink-notes]")!;
    expect(note.textContent).toContain("Contact");
    expect(note.getBoundingClientRect().bottom - host.getBoundingClientRect().top).toBeCloseTo(
      280,
      0,
    );
    const heading = host.querySelector<HTMLElement>('[data-block="1"]')!.getBoundingClientRect();
    expect(heading.top - host.getBoundingClientRect().top).toBeGreaterThan(300);
    const body = host.querySelector<HTMLElement>('[data-block="2"]')!.getBoundingClientRect();
    expect(body.top - heading.bottom).toBeLessThan(2);
  } finally {
    view.unmount();
    host.remove();
  }
});

it("completes gamma beside lambda without turning the command gap into an empty argument", async () => {
  using f = mounted("\\begin{tabular}{cc}$\\lambda$&B\\\\C&D\\\\\\end{tabular}");
  f.input.focus();
  await userEvent.keyboard("\\gam");
  const cell = f.host.querySelector("td")!;
  expect(cell.querySelector(".ink-empty-slot")).toBeNull();
  const choice = f.host.querySelector<HTMLElement>("[role=option]")!;
  expect(choice.textContent).toContain("\\gamma");
  await userEvent.click(choice);
  // The caret between adjacent commands is a zero-width DOM stop.
  expect(f.host.querySelector("td")?.textContent?.replaceAll("\u200b", "")).toContain("λγ");
  expect(f.source()).toContain("$\\lambda\\gamma $");
  expect(f.view.state()).toBe("clean");
});

it.each(["mathbb", "mathbf", "mathcal", "mathit", "mathrm", "text", "operatorname"])(
  "enters, leaves and revisits a %s argument in a table",
  async (command) => {
    using f = mounted("\\begin{tabular}{cc}$x$&B\\\\C&D\\\\\\end{tabular}");
    f.input.focus();
    await userEvent.keyboard("{End}\\" + command + "{Tab}R{ArrowRight}+x");
    expect(f.source()).toContain("$x\\" + command + "{R}+x$");
    await userEvent.keyboard("{ArrowLeft}{ArrowLeft}{ArrowLeft}S");
    expect(f.source()).toContain("$x\\" + command + "{RS}+x$");
    expect(f.view.state()).toBe("clean");
  },
);

it.each([
  "See $x^2+\\gamma$ and $\\frac{1}{2}$.",
  "\\begin{tabular}{|r|c|}\\hline A&$x^2$\\\\B&$\\lambda$\\\\\\hline\\end{tabular}",
])(
  "preserves math and original table formatting when the custom clipboard type is lost",
  async (body) => {
    using f = mounted(body);
    f.input.focus();
    if (body.startsWith("\\begin")) {
      const cells = f.host.querySelectorAll("td");
      selectionPointer(cells[0]!, "pointerdown");
      selectionPointer(cells[3]!, "pointermove");
      selectionPointer(cells[3]!, "pointerup");
    } else await userEvent.keyboard("{Control>}a{/Control}");
    const data = copiedRange(f.input);
    expect(data.getData("application/x-scientex")).toBe(body);
    data.clearData("application/x-scientex");
    using g = mounted("After");
    g.input.focus();
    pasteData(g.input, data);
    expect(g.source()).toContain(body);
    expect(g.history(false)).toBe(true);
    expect(g.source()).toBe(g.initial);
  },
);

it("erases adjacent math commands from the last table column and undoes every edit", async () => {
  const formula = "$\\lambda\\gamma \\lambda $";
  using f = mounted("\\begin{tabular}{ll}A&" + formula + "\\\\C&D\\\\\\end{tabular}");
  f.input.focus();
  await userEvent.keyboard("{Tab}{Tab}{Tab}{End}");
  for (const body of ["$\\lambda\\gamma $", "$\\lambda$", "${}$", ""]) {
    await userEvent.keyboard("{Backspace}");
    expect(f.view.state()).toBe("clean");
    expect(f.source()).toBe(f.initial.replace(formula, () => body));
  }
  await userEvent.keyboard("word");
  expect(f.source()).toBe(f.initial.replace(formula, "word"));
  for (let i = 0; i < 9 && f.source() !== f.initial; i++) expect(f.history(false)).toBe(true);
  expect(f.source()).toBe(f.initial);
});

it("deletes forward at the invisible stop between consecutive commands", async () => {
  using f = mounted("\\begin{tabular}{cc}$\\lambda\\gamma$&B\\\\C&D\\\\\\end{tabular}");
  f.input.focus();
  await userEvent.keyboard("{Delete}");
  expect(f.source()).toBe(f.initial.replace("\\gamma", ""));
  expect(f.view.state()).toBe("clean");
  expect(f.history(false)).toBe(true);
  expect(f.source()).toBe(f.initial);
});

it("keeps an underbrace annotation editable and aligns the equation tag with the formula", () => {
  using f = mounted(
    "\\begin{equation}\\underbrace{(1,0,0)P^2}_{\\text{two transitions}}=\\left(\\frac38,\\frac12,\\frac18\\right).\\end{equation}",
  );
  const formula = f.host.querySelector("math")!;
  const label = Array.from(formula.querySelectorAll("[data-ink-field]")).find(
    (e) => e.textContent === "two transitions",
  );
  expect(label).toBeTruthy();
  expect(formula.querySelector("svg[viewBox]")).toBeTruthy();
  const relation = Array.from(formula.querySelectorAll("mo"))
    .find((e) => e.textContent === "=")!
    .getBoundingClientRect();
  const number = formula.parentElement!.nextElementSibling!.getBoundingClientRect();
  expect(
    Math.abs(relation.top + relation.height / 2 - number.top - number.height / 2),
  ).toBeLessThan(4);
  expect(f.source()).toBe(f.initial);
});

it("keeps a wide numbered display scrollable without printing a scrollbar or moving its tag", () => {
  using f = mounted("\\begin{equation}" + "x+".repeat(100) + "y\\end{equation}");
  const m = f.host.querySelector("math")!;
  const viewport = m.parentElement!;
  const tag = viewport.nextElementSibling!;
  const before = tag.getBoundingClientRect();
  expect(viewport.scrollWidth).toBeGreaterThan(viewport.clientWidth);
  expect(getComputedStyle(viewport).scrollbarWidth).toBe("none");
  expect(viewport.offsetHeight).toBe(viewport.clientHeight);
  expect(m.getBoundingClientRect().left).toBeGreaterThanOrEqual(
    viewport.getBoundingClientRect().left - 1,
  );
  viewport.scrollLeft = viewport.scrollWidth;
  expect(viewport.scrollLeft).toBeGreaterThan(0);
  expect(m.getBoundingClientRect().right).toBeLessThanOrEqual(
    viewport.getBoundingClientRect().right + 1,
  );
  expect(tag.getBoundingClientRect().left).toBe(before.left);
  expect(f.source()).toBe(f.initial);
});

it("stacks named display operators, renders substack rows, and stretches only paired fences", () => {
  using f = mounted(
    "\\begin{equation}\\liminf_{n\\to\\infty}\\mathcal J_n(p)=\\sum_{\\substack{i=1\\\\j=2}}\\left[\\frac1n\\right]\\end{equation}",
  );
  const m = f.host.querySelector("math")!;
  const limits = m.querySelector("munder")!;
  expect(limits.firstElementChild!.textContent).toBe("lim inf");
  expect(limits.lastElementChild!.getBoundingClientRect().top).toBeGreaterThanOrEqual(
    limits.firstElementChild!.getBoundingClientRect().bottom - 1,
  );
  expect(m.querySelectorAll("mtable mtr")).toHaveLength(2);
  const ops = Array.from(m.querySelectorAll("mo"));
  expect(ops.find((e) => e.textContent === "(")?.getAttribute("stretchy")).toBe("false");
  expect(ops.find((e) => e.textContent === "[")?.getAttribute("stretchy")).toBe("true");
  expect(f.source()).toBe(f.initial);
});

it("continues a long editable proof across full sheets without splitting its displays", () => {
  const steps = Array.from(
    { length: 10 },
    (_, j) =>
      "Step " +
      j +
      ".\n\\begin{equation}x_{" +
      j +
      "}=\\frac1n\\label{eq:t" +
      j +
      "}\\end{equation}\n",
  ).join("");
  const source =
    "\\documentclass{article}\n\\usepackage{amsthm}\n\\begin{document}\n\\begin{proof}\n" +
    steps +
    "Done.\n\\end{proof}\n\nAfter.\n\\end{document}";
  const session = createScientexSession(source);
  const host = document.createElement("div");
  host.style.cssText = "width:520px;position:relative;height:1400px;overflow:auto";
  document.body.append(host);
  const view = mountInk(host, session.paper, {
    scrollContainer: host,
    pageMetrics: {
      paperWidth: 520,
      paperHeight: 300,
      marginTop: 30,
      marginBottom: 30,
      marginLeft: 36,
      marginRight: 36,
      gap: 24,
      fontSize: 16,
    },
    writing: "Text",
    formula: "Formula",
    protectedContent: "Protected",
    refused: "Refused",
    unstored: "Unstored",
    editing: () => {},
    hold: () => true,
    toolbar: false,
  });
  try {
    const sheets = host.querySelectorAll<HTMLElement>(".scient-latex-page-sheet");
    expect(sheets.length).toBeGreaterThan(1);
    for (const sheet of sheets) expect(sheet.style.height).toBe("300px");
    const formulas = host.querySelectorAll("[data-ink-display] math");
    expect(formulas).toHaveLength(10);
    for (const m of formulas) {
      const box = m.getBoundingClientRect();
      const y = (box.top - host.getBoundingClientRect().top) % 324;
      expect(y).toBeGreaterThanOrEqual(29);
      expect(y + box.height).toBeLessThanOrEqual(271);
    }
    expect(host.querySelector("[data-ink-proof]")?.textContent).toContain("(10)");
    const block = session.paper.block(0);
    const field = block.fields.findIndex((item) => item.text.includes("Done."));
    expect(session.paper.replace(0, { block: 0, field, caret: 4 }, "Finished.")).toBe(true);
    expect(host.querySelector("[data-ink-proof]")?.textContent).toContain("Finished.");
    expect(host.querySelectorAll("[data-ink-display] math")).toHaveLength(10);
  } finally {
    view.unmount();
    host.remove();
  }
});
