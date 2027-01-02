import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vitest/browser";
import { createScientexSession } from "@scientfactory/scientex";
import { mountInk } from "@scientfactory/ink";
import "./scient-latex.css";

function author(body: string, declarations = "", onUnavailable?: () => void) {
  const source =
    "\\documentclass{article}\n" +
    declarations +
    "\\begin{document}\n" +
    body +
    "\n\\end{document}";
  const session = createScientexSession(source);
  const host = document.createElement("div");
  host.style.cssText = "height:540px;width:720px";
  document.body.append(host);
  const view = mountInk(host, session.paper, {
    ...(onUnavailable ? { onUnavailable } : {}),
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
    input: host.querySelector("textarea")!,
    view,
    paper: session.paper,
    source: session.source,
    initial: source,
    [Symbol.dispose]() {
      view.unmount();
      host.remove();
    },
  };
}

function transfer(input: HTMLTextAreaElement, type = "copy", clipboardData = new DataTransfer()) {
  input.dispatchEvent(new ClipboardEvent(type, { clipboardData, cancelable: true, bubbles: true }));
  return clipboardData;
}
function copy(input: HTMLTextAreaElement) {
  return transfer(input).getData("application/x-scientex");
}
function click(el: Element, altKey = false) {
  const r = el.getBoundingClientRect();
  for (const type of ["pointerdown", "pointerup"])
    el.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        clientX: r.left + r.width / 2,
        clientY: r.top + r.height / 2,
        altKey,
      }),
    );
}
const expand = "{Control>}a{/Control}";
const shrink = "{Alt>}{Shift>}{ArrowDown}{/Shift}{/Alt}";
it.each([
  ["Let", "\\frac{x}{y}", "x", "{Delete}", " c"],
  ["Let", "\\frac{x}{y}", "x", "z", " zc"],
  ["שלום", "{xy}", "xy", "{Delete}", " c"],
  ["שלום", "{xy}", "xy", "q", " qc"],
  ["Let", "\\sqrt{x}", "x", "+", "+c"],
])(
  "keeps the preceding math command separate when replacing %s %s with %s (%s)",
  async (start, atom, field, keys, tail) => {
    using f = author(`${start} $a\\alpha${atom}c$ end.`);
    const node = [...f.host.querySelectorAll("math [data-ink-field]")].find(
      (el) => el.textContent === field,
    )!;
    click(node);
    await userEvent.keyboard(expand + expand);
    expect(copy(f.input)).toBe("$" + atom + "$");
    await userEvent.keyboard(keys);
    const expected = f.initial.replace(atom + "c", tail);
    expect(f.source()).toBe(expected);
    expect(f.view.history(false)).toBe(true);
    expect(f.source()).toBe(f.initial);
    expect(f.view.history(true)).toBe(true);
    expect(f.source()).toBe(expected);
  },
);
it("highlights and copies the operator as well as its script with Shift+Arrow", async () => {
  using f = author("Let $a\\alpha_{ij}+c$ end.");
  await userEvent.keyboard("{ArrowRight>6/}{Shift>}{ArrowRight}{/Shift}");
  expect(f.input.value).toBe("αij");
  expect(copy(f.input)).toBe("$\\alpha_{ij}$");
  const mark = f.host.querySelector("[data-ink-selection]")!.getBoundingClientRect();
  const nodes = [
    ...f.host.querySelectorAll("math [data-ink-symbol], math [data-ink-field]"),
  ].filter((node) => node.textContent === "α" || node.textContent === "ij");
  expect(nodes).toHaveLength(2);
  for (const node of nodes) {
    const box = node.getBoundingClientRect();
    expect(mark.left).toBeLessThanOrEqual(box.left + 1);
    expect(mark.right).toBeGreaterThanOrEqual(box.right - 1);
  }
  await userEvent.keyboard("z");
  expect(f.source()).toBe(f.initial.replace("\\alpha_{ij}", "z"));
  expect(f.view.history(false)).toBe(true);
  expect(f.source()).toBe(f.initial);
});
it("climbs from a numerator through fraction and inline math, then restores each smaller selection", async () => {
  using f = author("Before $\\frac{12}{34}+x$ after\n\nTail");
  await userEvent.keyboard("{ArrowRight>9/}");
  const caret = f.input.selectionStart;
  for (const expected of [
    "$12$",
    "$\\frac{12}{34}$",
    "$\\frac{12}{34}+x$",
    "Before $\\frac{12}{34}+x$ after\n\nTail",
  ]) {
    await userEvent.keyboard(expand);
    expect(copy(f.input)).toBe(expected);
  }
  for (const expected of ["$\\frac{12}{34}+x$", "$\\frac{12}{34}$", "$12$"]) {
    await userEvent.keyboard(shrink);
    expect(copy(f.input)).toBe(expected);
  }
  await userEvent.keyboard(shrink);
  expect(f.input.selectionStart).toBe(caret);
  expect(f.input.selectionEnd).toBe(caret);
  expect(f.source()).toBe(f.initial);
});
it("distinguishes a radical from its one-letter argument for cut and undo", async () => {
  using f = author("Before $\\sqrt{x}+1$ after");
  await userEvent.keyboard("{ArrowRight>8/}");
  await userEvent.keyboard(expand);
  expect(copy(f.input)).toBe("$x$");
  await userEvent.keyboard("{Alt>}{Shift>}{ArrowUp}{/Shift}{/Alt}");
  const data = transfer(f.input, "cut");
  expect(data.getData("application/x-scientex")).toBe("$\\sqrt{x}$");
  expect(f.source()).toBe(f.initial.replace("\\sqrt{x}", ""));
  expect(f.paper.history(false)).toBe(true);
  expect(f.source()).toBe(f.initial);
});
it("selects the complete table on Alt-click and cuts it independently of the adjacent paragraphs", () => {
  const body =
    "\\begin{table}\\caption{Samples}\\begin{tabular}{ll}A&B\\\\C&$x$\\end{tabular}\\end{table}";
  using f = author("Before\n\n" + body + "\n\nAfter");
  click(f.host.querySelector("td")!, true);
  expect(copy(f.input)).toBe(body);
  const data = transfer(f.input, "cut");
  expect(data.getData("application/x-scientex")).toBe(body);
  expect(f.source()).not.toContain("tabular");
  expect(f.source()).toContain("After");
  expect(f.paper.history(false)).toBe(true);
  expect(f.source()).toBe(f.initial);
});
it("retains inline delimiters when pasting over an explicitly selected formula", async () => {
  using f = author("Before $x$ after");
  await userEvent.keyboard("{ArrowRight>8/}");
  await userEvent.keyboard(expand + expand);
  const data = new DataTransfer();
  data.setData("application/x-scientex", "$y$");
  data.setData("text/plain", "y");
  transfer(f.input, "paste", data);
  expect(f.source()).toBe(f.initial.replace("$x$", "$y$"));
});
it("retains list markers without copying hidden comments, and refuses a destructive cut", () => {
  const list = "\\begin{enumerate}\n% hidden\n\\item First\n\\item Second\n\\end{enumerate}";
  using f = author(list);
  const fields = f.paper.block(0).fields;
  const first = { block: 0, field: 0, caret: 0 },
    last = { block: 0, field: fields.length - 1, caret: fields.at(-1)!.text.length };
  const payload = f.paper.clipboard!(0, first, last)!;
  expect(payload.markup).toContain("\\begin{enumerate}");
  expect(payload.markup).not.toContain("hidden");
  expect(f.paper.replaceSelection!(0, first, last, "", "block")).toBe(false);
  expect(f.source()).toBe(f.initial);
});

it("expands from a table cell to its grid, captioned table and surrounding document", async () => {
  const grid = "\\begin{tabular}{ll}A&B\\\\C&D\\end{tabular}";
  const table = "\\begin{table}\\caption{Samples}" + grid + "\\end{table}";
  using f = author("Before\n\n" + table + "\n\nAfter");
  click(f.host.querySelector("td")!);
  for (const expected of ["A", grid, table, "Before\n\n" + table + "\n\nAfter"]) {
    await userEvent.keyboard(expand);
    expect(copy(f.input)).toBe(expected);
  }
  await userEvent.keyboard(expand + shrink);
  expect(copy(f.input)).toBe(table);
});
it("copies only the owned column from a raw float and retains the formula", () => {
  const body =
    "\\begin{table}\\bfseries\\begin{tabular}{ll}A&B\\\\$x^2$&D\\end{tabular}\\end{table}";
  using f = author(body);
  const fields = f.paper.block(0).fields;
  const end = fields.findLastIndex((x) => x.cell?.column === 0);
  const data = f.paper.clipboard!(
    0,
    { block: 0, field: 0, caret: 0 },
    { block: 0, field: end, caret: fields[end]!.text.length },
  );
  expect(data?.tableMarkup).toContain("$x^2$");
  expect(data?.tableMarkup).not.toContain("D");
  expect(data?.tableMarkup).not.toContain("bfseries");
});
it("keeps the matrix separate from its parent display when expanding from a cell", async () => {
  const matrix = "\\begin{pmatrix}a&b\\\\c&d\\end{pmatrix}";
  using f = author("\\[" + matrix + "\\]");
  await userEvent.keyboard("{Home}");
  for (const expected of ["$a$", "$" + matrix + "$", "\\[" + matrix + "\\]"]) {
    await userEvent.keyboard(expand);
    expect(copy(f.input)).toBe(expected);
  }
});

it("double-clicks a composite matrix cell and triple-clicks the whole grid", () => {
  const matrix = "\\begin{pmatrix}a+\\frac{12}{34}&b\\\\c&d\\end{pmatrix}";
  using f = author("\\[" + matrix + "\\]");
  const el = f.host.querySelector("mfrac")!.firstElementChild!;
  const r = el.getBoundingClientRect();
  expect(r.width).toBeGreaterThan(0);
  const fire = (type: string, detail: number) =>
    el.dispatchEvent(
      new MouseEvent(type, {
        detail,
        bubbles: true,
        cancelable: true,
        clientX: r.left + r.width / 2,
        clientY: r.top + r.height / 2,
      }),
    );
  click(el);
  fire("dblclick", 2);
  expect(copy(f.input)).toBe("$a+\\frac{12}{34}$");
  fire("click", 3);
  expect(copy(f.input)).toBe("$" + matrix + "$");
  expect(f.source()).toBe(f.initial);
});

it("keeps an empty inline slot after cutting only the variable", async () => {
  using f = author("Before $x$ after");
  await userEvent.keyboard("{ArrowRight>8/}" + expand);
  expect(transfer(f.input, "cut").getData("application/x-scientex")).toBe("$x$");
  expect(f.source()).toBe(f.initial.replace("$x$", () => "${}$"));
  expect(f.paper.history(false)).toBe(true);
  expect(f.source()).toBe(f.initial);
});

const lockedGrid = "\\begin{tabular}{ll}A&B\\\\\\unknown{private}&C\\end{tabular}";
const lockedTable = "\\begin{table}\\caption{Samples}" + lockedGrid + "\\end{table}";

it("copies a table with a locked cell between editors without exposing its source or allowing cut", async () => {
  using f = author(lockedTable);
  click(f.host.querySelector("td")!, true);
  const data = transfer(f.input);
  expect(data.getData("text/html")).toContain("data-scientex-copy");
  expect(data.getData("application/x-scientex")).toBe("");
  for (const type of data.types) expect(data.getData(type)).not.toContain("private");
  expect(transfer(f.input, "cut").types).toHaveLength(0);
  expect(f.source()).toBe(f.initial);

  using g = author("Here");
  await userEvent.keyboard(expand);
  transfer(g.input, "paste", data);
  expect(g.source()).toBe(g.initial.replace("Here", lockedTable));
  expect(g.paper.block(0).table?.cells[1]?.[0]?.locked).toBe(true);
  expect(g.paper.history(false)).toBe(true);
  expect(g.source()).toBe(g.initial);
});

it("keeps a locked grid separate from its caption and does not reuse its source for a partial selection", () => {
  using f = author(lockedTable);
  const a = { block: 0, field: 1, caret: 0 },
    b = { block: 0, field: 3, caret: 1 };
  const grid = f.paper.clipboard!(0, a, b)!;
  expect(grid.localOnly).toBe(true);
  expect(JSON.stringify(grid)).not.toContain("private");
  using g = author("Here");
  const start = { ...a, field: 0 },
    end = { ...start, caret: 4 };
  expect(g.paper.paste!(0, start, end, { ...grid })).toBe(false);
  expect(g.paper.paste!(0, start, end, grid)).toBe(true);
  expect(g.source()).toBe(g.initial.replace("Here", lockedGrid));
  const column = f.paper.clipboard!(0, { ...a, field: 2 }, b)!;
  expect(column.tableMarkup).toContain("B");
  expect(column.tableMarkup).not.toContain("private");
  expect(column.plain).toBe("B\nC");
});

it("preserves opaque commands in a complete proof, omits comments and refuses partial or foreign transfers", () => {
  const proof = "\\begin{proof}Given \\Foo and $x$% hidden\n then $y$.\\end{proof}";
  using f = author(proof);
  const fields = f.paper.block(0).fields;
  const a = { block: 0, field: 0, caret: 0 },
    b = { block: 0, field: fields.length - 1, caret: fields.at(-1)!.text.length };
  const data = f.paper.clipboard!(0, a, b)!;
  expect(data.localOnly).toBe(true);
  expect(JSON.stringify(data)).not.toMatch(/Foo|hidden/);
  expect(f.paper.clipboard!(0, { ...a, caret: 1 }, b)?.localOnly).toBeUndefined();
  using g = author("Here");
  expect(g.paper.paste!(0, a, { ...a, caret: 4 }, data)).toBe(true);
  expect(g.source()).toBe(g.initial.replace("Here", proof.replace(" hidden", "")));
  expect(g.paper.history(false)).toBe(true);
  expect(g.source()).toBe(g.initial);
});

it("does not revive a private object from mismatched text or an obsolete clipboard token", () => {
  using f = author(lockedTable);
  click(f.host.querySelector("td")!, true);
  const data = transfer(f.input);
  const plain = data.getData("text/plain");
  using g = author("Here");
  function tryPaste() {
    const e = new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true });
    g.input.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(false);
    expect(g.source()).toBe(g.initial);
  }
  data.setData("text/plain", "different");
  tryPaste();
  data.setData("text/plain", plain);
  click(f.host.querySelector("td")!, true);
  transfer(f.input);
  g.view.focus();
  tryPaste();
});

it("replaces a complete literal in a two-column template without dropping its layout", () => {
  const source = "\\documentclass[twocolumn]{article}\n\\begin{document}\nHere\n\\end{document}";
  const s = createScientexSession(source);
  const a = { block: 0, field: 0, caret: 0 },
    b = { ...a, caret: 4 };
  const data = { plain: "A\tB", markup: "\\begin{tabular}{ll}A&B\\end{tabular}" };
  expect(s.paper.block(0).columns?.count).toBe(2);
  expect(s.paper.paste!(0, { ...a, caret: 1 }, b, data)).toBe(false);
  expect(s.source()).toBe(source);
  expect(s.paper.paste!(0, a, b, data)).toBe(true);
  expect(s.source()).toBe(source.replace("Here", data.markup));
  const reopened = createScientexSession(s.source());
  expect(s.paper.block(0).columns?.count).toBe(2);
  expect(s.paper.block(0).fields).toEqual(reopened.paper.block(0).fields);
  expect(s.paper.history(false)).toBe(true);
  expect(s.source()).toBe(source);
});

it("keeps a pasted abstract editable around a custom command inside a column wrapper", () => {
  const abstract = "\\begin{abstract}Given \\Foo and $x$ then $y$.\\end{abstract}";
  using original = author(abstract);
  const fields = original.paper.block(0).fields;
  const a = { block: 0, field: 0, caret: 0 };
  const data = original.paper.clipboard!(
    0,
    a,
    { ...a, field: fields.length - 1, caret: fields.at(-1)!.text.length },
    "block",
  )!;
  expect(data.localOnly).toBe(true);
  const source = "\\documentclass[twocolumn]{article}\n\\begin{document}\nHere\n\\end{document}";
  const s = createScientexSession(source);
  expect(s.paper.paste!(0, a, { ...a, caret: 4 }, data)).toBe(true);
  expect(s.source()).toBe(source.replace("Here", abstract));
  const reopened = createScientexSession(s.source());
  expect(s.paper.block(0).fields.map((x) => x.text)).toEqual(fields.map((x) => x.text));
  expect(s.paper.block(0).fields).toEqual(reopened.paper.block(0).fields);
  expect(s.paper.replace(s.paper.revision, { ...a, caret: 5 }, "Take ")).toBe(true);
  expect(s.source()).toBe(source.replace("Here", abstract.replace("Given ", "Take ")));
  expect(s.paper.history(false)).toBe(true);
  expect(s.paper.history(false)).toBe(true);
  expect(s.source()).toBe(source);
});

it("keeps adjacent tables distinct, including short rows, without copying the material between them", () => {
  const left = "\\begin{tabular}{lcr}\\hline A&B&C\\\\D\\\\\\hline\\end{tabular}";
  const right = "\\begin{tabular}{ll}E&F\\\\G&H\\end{tabular}";
  using f = author("\\begin{figure}" + left + "\\hfill Outside " + right + "\\end{figure}");
  expect(f.host.querySelector("table")?.textContent).toContain("Outside");
  const fields = f.paper.block(0).fields;
  expect(fields.map((x) => x.text)).toEqual(["A", "B", "C", "D", "E", "F", "G", "H"]);
  const a = { block: 0, field: 0, caret: 0 },
    b = { block: 0, field: 7, caret: 1 };
  const data = f.paper.clipboard!(0, a, b)!;
  expect(data.tableMarkup).toBe(left + "\n\n" + right);
  expect(data.plain).not.toContain("Outside");
  using g = author("Here");
  expect(g.paper.paste!(0, a, { ...a, caret: 4 }, data)).toBe(true);
  expect(g.paper.length).toBe(2);
  expect(g.paper.block(0).table).toBeDefined();
  expect(g.paper.block(1).table).toBeDefined();
  expect(g.paper.history(false)).toBe(true);
  expect(g.source()).toBe(g.initial);
});

it("keeps notes and their source boundaries separate from a grid and its caption", () => {
  const grid = "\\begin{tabular}{cc}Alpha&Beta\\end{tabular}";
  for (const notes of [
    "\\begin{minipage}{.8\\textwidth}\\footnotesize\\textit{Estimate}: $k$ is positive.\\end{minipage}",
    "\\begin{tablenotes}[flushleft]\\footnotesize\\item[a]\\textit{Estimate}: $k$ is positive.\\item[b] Second.\\end{tablenotes}",
  ]) {
    using f = author(
      "\\begin{table}\\begin{threeparttable}\\caption[Short]{Averages}\\setlength\\tabcolsep{3pt}" +
        grid +
        notes +
        "\\end{threeparttable}\\end{table}",
    );
    const view = f.paper.block(0);
    const point = (text: string) => ({
      block: 0,
      field: view.fields.findIndex((field) => field.text === text),
      caret: 0,
    });
    expect(f.host.querySelector("[data-ink-table-caption]")?.textContent).toContain("Averages");
    expect(f.host.querySelector("[data-ink-table-note]")?.textContent).toContain("Estimate");
    expect(f.host.querySelector("[data-ink-table-note] math")).toBeTruthy();
    if (notes.includes("\\item")) expect(f.host.textContent).toContain("Second.");
    const start = point("Alpha"),
      end = { ...point("Beta"), caret: 4 };
    expect(f.paper.clipboard!(0, start, end)?.tableMarkup).toBe(grid);
    expect(f.paper.replaceSelection!(0, start, point("Estimate"), "x")).toBe(false);
    expect(f.paper.replace(0, { ...point("Estimate"), caret: 7 }, "Results")).toBe(true);
    expect(f.source()).toBe(f.initial.replace("Estimate", "Results"));
    expect(f.paper.history(false)).toBe(true);
    expect(f.source()).toBe(f.initial);
  }
});

it("copies just a locked image grid on Alt-click without adding an editable field", () => {
  const grid = "\\begin{tabular}{c}\\includegraphics{private}\\end{tabular}";
  using f = author("\\begin{figure}" + grid + "\\caption{Model overview}\\end{figure}");
  expect(f.paper.block(0).fields.some((field) => field.cell)).toBe(false);
  click(f.host.querySelector("td")!, true);
  const data = transfer(f.input);
  expect(data.getData("text/html")).toContain("data-scientex-copy");
  for (const type of data.types) expect(data.getData(type)).not.toMatch(/private|overview/);
  expect(transfer(f.input, "cut").types).toHaveLength(0);
  expect(f.source()).toBe(f.initial);
  using g = author("Here");
  g.input.setSelectionRange(0, 4);
  transfer(g.input, "paste", data);
  expect(g.source()).toBe(g.initial.replace("Here", grid));
});

it("keeps the original statement source editable without inventing a counter in the destination", () => {
  const a = { block: 0, field: 0, caret: 0 };
  for (const name of ["theorem", "thm", "proposition", "notation", "lemma"]) {
    const body = "\\begin{" + name + "}[Title]Given $x$, use $y$.\\end{" + name + "}";
    using f = author(body, "\\newtheorem{" + name + "}{Custom title}\n");
    const fields = f.paper.block(0).fields;
    const data = f.paper.clipboard!(
      0,
      a,
      { ...a, field: fields.length - 1, caret: fields.at(-1)!.text.length },
      "block",
    )!;
    using g = author("Here");
    expect(g.paper.paste!(0, a, { ...a, caret: 4 }, data)).toBe(true);
    expect(g.source()).toBe(g.initial.replace("Here", body));
    const reopened = createScientexSession(g.source());
    expect(reopened.paper.block(0).statement?.environment).toBe(name);
    expect(reopened.paper.block(0).statement?.label).not.toMatch(/\d/u);
    const field = reopened.paper.block(0).fields.findIndex((x) => x.text === "x");
    expect(reopened.paper.replace(0, { ...a, field, caret: 1 }, "z")).toBe(true);
    expect(reopened.source()).toBe(g.source().replace("$x$", "$z$"));
    expect(g.paper.history(false)).toBe(true);
    expect(g.source()).toBe(g.initial);
    using h = author("Here", "\\newtheorem{" + name + "}{Local title}\n");
    expect(h.paper.paste!(0, a, { ...a, caret: 4 }, data)).toBe(true);
    expect(h.paper.block(0).statement?.label).toContain("Local title");
  }
  using unknown = author("\\begin{unrecognized}Hidden\\end{unrecognized}");
  expect(unknown.paper.block(0).statement).toBeUndefined();
});

it("retains custom math in a complete imported paragraph without allowing a partial splice", () => {
  const body = "Let $x\\in\\R^k$ be a vector.";
  using f = author(body, "\\newcommand{\\R}{\\mathbb{R}}\n");
  const fields = f.paper.block(0).fields;
  const a = { block: 0, field: 0, caret: 0 };
  const data = f.paper.clipboard!(0, a, {
    ...a,
    field: fields.length - 1,
    caret: fields.at(-1)!.text.length,
  })!;
  expect(data.markup).toBe(body);
  using g = author("Here");
  expect(g.paper.paste!(0, { ...a, caret: 1 }, { ...a, caret: 3 }, data)).toBe(false);
  expect(g.source()).toBe(g.initial);
  expect(g.paper.paste!(0, a, { ...a, caret: 4 }, data)).toBe(true);
  expect(g.source()).toBe(g.initial.replace("Here", body));
  expect(g.paper.block(0).fields).toEqual(createScientexSession(g.source()).paper.block(0).fields);
  expect(g.paper.history(false)).toBe(true);
  expect(g.source()).toBe(g.initial);
});

it("reports a refused deletion and retains the selection across protected content", async () => {
  let refusals = 0;
  using f = author(
    "Before.\n\n\\begin{unrecognized}Opaque\\end{unrecognized}\n\nAfter.",
    "",
    () => refusals++,
  );
  await userEvent.keyboard(expand);
  const selection = f.view.readSelection().selectionRange;
  expect(selection?.to.block).toBe(2);
  await userEvent.keyboard("{Backspace}");
  expect(refusals).toBe(1);
  expect(f.source()).toBe(f.initial);
  expect(f.view.readSelection().selectionRange).toEqual(selection);
  expect(f.view.apply("bold")).toBe(false);
  expect(refusals).toBe(2);
});

const paragraphs = ["Alpha one", "Beta two", "Gamma three", "Delta four", "Omega five"];

it("reads a held Shift selection once, when the key is released", async () => {
  using f = author(paragraphs.join("\n\n"));
  const read = vi.spyOn(f.paper, "selection");
  const seen: string[] = [];
  const unsubscribe = f.view.subscribe(() => seen.push(f.view.snapshot().selectedText));
  await userEvent.keyboard("{ArrowRight>2/}");
  seen.length = 0;
  await userEvent.keyboard("{Shift>}{ArrowDown>3/}{ArrowRight>2/}");
  expect(read).not.toHaveBeenCalled();
  expect(seen).toEqual([]);
  // The paper still shows how far the selection reaches.
  const marks = f.host.querySelectorAll("[data-ink-selection]");
  expect(marks.length).toBe(4);
  const head = f.host.querySelector('[data-block="3"]')!.getBoundingClientRect();
  expect([...marks].at(-1)!.getBoundingClientRect().top).toBeGreaterThanOrEqual(head.top - 1);
  await userEvent.keyboard("{/Shift}");
  expect(read).toHaveBeenCalledTimes(1);
  expect(f.input.value).toMatch(/^pha one\n\nBeta two\n\nGamma three\n\nDel/u);
  expect([f.input.selectionStart, f.input.selectionEnd]).toEqual([0, f.input.value.length]);
  expect(seen).toEqual([f.input.value]);
  unsubscribe();
  await userEvent.keyboard("{Backspace}");
  expect(f.view.history(false)).toBe(true);
  expect(f.source()).toBe(f.initial);
});

it.each([
  ["copies", "copy"],
  ["cuts", "cut"],
  ["types over", "type"],
  ["reports", "read"],
])("%s the whole range while Shift is still held", async (_, action) => {
  using f = author(paragraphs.join("\n\n"));
  const text = "pha one\n\nBeta two\n\nGa";
  await userEvent.keyboard("{ArrowRight>2/}{Shift>}{ArrowDown>2/}");
  if (action === "copy" || action === "cut")
    expect(transfer(f.input, action).getData("text/plain")).toBe(text);
  else if (action === "type") await userEvent.keyboard("X");
  else expect(f.view.readSelection().selectedText).toBe(text);
  await userEvent.keyboard("{/Shift}");
  const inserted = { cut: "", type: "X" }[action];
  if (inserted === undefined) {
    expect(f.input.value).toBe(text);
    expect(f.source()).toBe(f.initial);
    return;
  }
  expect(f.source()).toBe(f.initial.replace(text, inserted));
  expect(f.view.history(false)).toBe(true);
  expect(f.source()).toBe(f.initial);
});

it("extends across unpainted pages, then replaces and restores the exact range", async () => {
  const rows = Array.from(
    { length: 160 },
    (_, i) => "Paragraph " + i + " \u05e9\u05dc\u05d5\u05dd",
  );
  using f = author(rows.join("\n\n"));
  const edge = navigator.platform.startsWith("Mac")
    ? "{Meta>}{ArrowDown}{/Meta}"
    : "{Control>}{End}{/Control}";
  await userEvent.keyboard("{ArrowRight>4/}{Shift>}" + edge + "{ArrowUp}{/Shift}");
  expect(f.host.querySelector('[data-block="0"]')).toBeNull();
  expect(f.host.querySelector('[data-block="158"] [data-ink-field]')).toBeTruthy();
  expect(f.input.value).toContain("graph 0 \u05e9\u05dc\u05d5\u05dd\n\nParagraph 1 ");
  const { from, to } = f.view.readSelection().selectionRange!;
  expect([from.block, from.caret, to.block]).toEqual([0, 4, 158]);
  await userEvent.keyboard("Z");
  expect(f.paper.length).toBe(2);
  expect(f.view.history(false)).toBe(true);
  expect(f.source()).toBe(f.initial);
});

it("keeps one horizontal direction while a Hebrew selection crosses English and a formula", async () => {
  const hebrew = "\u05e9\u05dc\u05d5\u05dd";
  using f = author(["One", "\\[x+1\\]", hebrew, "\\[y+2\\]", "Two"].join("\n\n"));
  async function reach(key: string) {
    f.view.goToBlock(2);
    await userEvent.keyboard("{ArrowLeft>2/}{Shift>}{" + key + ">14/}{/Shift}");
    const { from, to } = f.view.readSelection().selectionRange!;
    return [from.block, to.block];
  }
  // Left moves forward in Hebrew, whatever the moving end passes over.
  expect(await reach("ArrowLeft")).toEqual([2, 4]);
  await userEvent.keyboard("{ArrowLeft}");
  expect(f.view.readSelection().active?.block).toBe(4);
  expect(await reach("ArrowRight")).toEqual([0, 2]);
  await userEvent.keyboard("{ArrowRight}");
  expect(f.view.readSelection().active?.block).toBe(0);
  expect(f.source()).toBe(f.initial);
});
