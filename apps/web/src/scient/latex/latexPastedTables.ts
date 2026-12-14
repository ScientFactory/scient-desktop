import type { JSONContent } from "@tiptap/core";
import {
  DOMParser as ProseMirrorDOMParser,
  Fragment,
  Slice,
  type Node as ProseMirrorNode,
  type Schema,
} from "@tiptap/pm/model";
import { latexPastedLinksHtml, latexPastedSliceWithSpaces } from "./latexClipboard";
import { LATEX_PASTED_BLOCK, latexPastedLink } from "./latexPastedLinks";
import {
  escapeText,
  latexVisualTableSource,
  projectLatexVisualDocument,
} from "./latexVisualDocument";

/** Text with its links, as a paragraph holds it. */
type Inline = readonly JSONContent[];

/** A pasted table by logical position: each cell, and the caption, as LaTeX and as text. */
interface PastedTable {
  readonly cells: readonly (readonly string[])[];
  readonly text: readonly (readonly Inline[])[];
  readonly caption: string;
}

/** Stands for pasted table `n` while the HTML around it is read. */
const MARKER = "";

/**
 * Pasted HTML tables, or else a spreadsheet's text, each written exactly where a table can go
 * (`tablePlace`, a list's items), with the text around them. Null with no table; "refused" when
 * a table would lose its grid or links, or the text has two readings.
 */
export function latexPastedTableSlice(
  html: string,
  plain: string,
  schema: Schema,
  parser: ProseMirrorDOMParser | undefined,
  tablePlace: boolean,
): Slice | "refused" | null {
  const tables: PastedTable[] = [];
  let content = Fragment.empty;
  const page = html.trim() ? new DOMParser().parseFromString(html, "text/html") : null;
  if (page) {
    if (!unwrapLayoutTables(page)) return "refused";
    for (const table of page.querySelectorAll("table")) {
      if (table.parentElement?.closest("table")) continue;
      const marker = page.createElement("p");
      marker.textContent = MARKER + tables.length;
      tables.push(pastedTable(table));
      table.replaceWith(marker);
    }
    if (tables.length) {
      const read = new DOMParser().parseFromString(
        latexPastedLinksHtml(page.body.innerHTML),
        "text/html",
      );
      content = (parser ?? ProseMirrorDOMParser.fromSchema(schema)).parseSlice(read.body).content;
    }
  }
  const read = tables.length > 0;
  if (!read) {
    const table = tabSeparated(plain);
    if (!table || table === "refused") return table;
    const linked = page ? withLinks(table, page.body) : table;
    if (linked === "refused") return linked;
    tables.push(linked);
    content = Fragment.from(schema.nodes.paragraph!.create(null, schema.text(MARKER + 0)));
  }
  let refused = false;
  const place = (fragment: Fragment, holds: boolean): Fragment => {
    const nodes: ProseMirrorNode[] = [];
    fragment.forEach((node) => {
      const table = /^(\d+)$/u.exec(node.type.name === "paragraph" ? node.textContent : "");
      if (!table) {
        const inner = holds && ["bulletList", "orderedList", "listItem"].includes(node.type.name);
        nodes.push(node.isLeaf ? node : node.copy(place(node.content, inner)));
        return;
      }
      // Where a table cannot stand, or would not read back as pasted, nothing is written.
      const written = holds ? tableNode(tables[Number(table[1])]!, schema) : null;
      if (written) nodes.push(written);
      else refused = true;
    });
    return Fragment.fromArray(nodes);
  };
  const slice = Slice.maxOpen(place(content, tablePlace));
  if (refused) return "refused";
  // Parsing HTML drops the spaces where the text around a table joins the destination.
  return read && /\S/u.test(plain)
    ? latexPastedSliceWithSpaces(slice, /^[\t ]*/u.exec(plain)![0], /[\t ]*$/u.exec(plain)![0])
    : slice;
}

/**
 * A table that only wraps another table is layout: its one cell takes its place. False when a
 * table holds another one beside other cells, where the inner grid cannot be kept.
 */
function unwrapLayoutTables(page: Document): boolean {
  for (;;) {
    const outer = [...page.querySelectorAll("table")].find(
      (table) => table.querySelector("table") && !table.parentElement?.closest("table"),
    );
    if (!outer) return true;
    const cell = outer.rows.length === 1 ? outer.rows[0]!.cells : null;
    if (!cell || cell.length !== 1 || outer.caption) return false;
    outer.replaceWith(...cell[0]!.childNodes);
  }
}

/** The table its pasted source reads as, when that is exactly the pasted rows and caption. */
function tableNode(table: PastedTable, schema: Schema): ProseMirrorNode | null {
  const caption = table.caption ? `\\caption{${table.caption}}` : "";
  const source = latexVisualTableSource(
    table.cells.length,
    table.cells[0]!.length,
    "grid",
    table.cells,
  ).replace("\\centering", (centering) => (caption ? `${centering}\n${caption}` : centering));
  const [node, ...rest] = projectLatexVisualDocument(source).content.content ?? [];
  if (
    !node ||
    rest.length ||
    node.attrs?.kind !== "table" ||
    JSON.stringify(node.attrs.rows) !== JSON.stringify(table.cells) ||
    (node.attrs.caption ?? "") !== table.caption
  )
    return null;
  return schema.nodeFromJSON({ ...node, attrs: { ...node.attrs, sourceId: null } });
}

/** An HTML table on its logical grid: a spanning cell's value in its first position. */
function pastedTable(table: HTMLTableElement): PastedTable {
  const cells: string[][] = [];
  const text: Inline[][] = [];
  const rows = [...table.rows];
  rows.forEach((row, rowIndex) => {
    let column = 0;
    for (const cell of row.cells) {
      while (cells[rowIndex]?.[column] !== undefined) column += 1;
      const value = cellValue(cell);
      // A span, even of 0 ("to the end"), stops at the end of its head, body or foot.
      const group = row.parentElement instanceof HTMLTableSectionElement ? row.parentElement : null;
      const left = group ? group.rows.length - row.sectionRowIndex : rows.length - rowIndex;
      const down = Math.min(cell.rowSpan || left, left);
      const across = Math.min(Math.max(cell.colSpan, 1), 100);
      for (let row = rowIndex; row < rowIndex + down; row += 1)
        for (let at = column; at < column + across; at += 1) {
          const first = row === rowIndex && at === column;
          (cells[row] ??= [])[at] = first ? value.source : "";
          (text[row] ??= [])[at] = first ? value.text : [];
        }
      column += across;
    }
  });
  const columns = Math.max(1, ...cells.map((row) => row.length));
  const full = <Cell>(grid: Cell[][], empty: Cell) =>
    Array.from({ length: Math.max(grid.length, 1) }, (_, row) =>
      Array.from({ length: columns }, (_, column) => grid[row]?.[column] ?? empty),
    );
  const caption = table.caption ? cellValue(table.caption) : { source: "", text: [] };
  return {
    cells: full(cells, ""),
    text: full(text, []),
    caption: caption.source,
  };
}

/**
 * A cell's text, its paragraphs and lines a space apart and an image by its alt text; a link
 * stays a link, read as ordinary pasted links are.
 */
function cellValue(cell: Element): { source: string; text: Inline } {
  let source = "";
  const text: JSONContent[] = [];
  const add = (value: string) => {
    source += escapeText(value);
    text.push({ type: "text", text: value });
  };
  const visit = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) return add(node.textContent ?? "");
    if (!(node instanceof Element)) return;
    if (node.tagName === "IMG") return add(node.getAttribute("alt") ?? "");
    const block = LATEX_PASTED_BLOCK.test(node.tagName);
    if (block) add(" ");
    const link = latexPastedLink(node);
    if (link?.node) {
      add(link.lead);
      source += String(link.node.attrs!.raw);
      text.push(link.node);
      add(link.trail);
    } else if (link && !link.shown) add(`${link.lead}${link.label}${link.trail}`);
    else node.childNodes.forEach(visit);
    if (block) add(" ");
  };
  cell.childNodes.forEach(visit);
  return { source: tidy(source), text: tidyInline(text) };
}

/** Text runs joined, their spaces collapsed and the ends trimmed, links kept. */
function tidyInline(nodes: readonly JSONContent[]): Inline {
  const joined: JSONContent[] = [];
  for (const node of nodes) {
    const last = joined.at(-1);
    if (node.type === "text" && last?.type === "text")
      joined[joined.length - 1] = { ...last, text: `${last.text}${node.text}` };
    else joined.push(node);
  }
  return joined
    .map((node, at) => {
      if (node.type !== "text") return node;
      let text = node.text!.replace(/\s+/gu, " ");
      if (at === 0) text = text.trimStart();
      if (at === joined.length - 1) text = text.trimEnd();
      return { ...node, text };
    })
    .filter((node) => node.type !== "text" || node.text);
}

const tidy = (value: string) => value.replace(/\s+/gu, " ").trim();

/**
 * Plain text as a spreadsheet writes it: cells a tab apart, rows a line apart, quoted cells with
 * doubled quotes, the same number of cells in each row and a tab after text somewhere. Null for
 * other text; "refused" for a grid only with its quotes read as text, or a quoted cell left open.
 */
function tabSeparated(plain: string): PastedTable | "refused" | null {
  const value = plain.replace(/\r\n?/gu, "\n").replace(/\n$/u, "");
  const grid = (rows: readonly (readonly string[])[] | null) =>
    !!rows &&
    rows.every((row) => row.length >= 2 && row.length === rows[0]!.length) &&
    rows.some((row) => row.slice(0, -1).some((cell) => cell.trim()));
  const rows = spreadsheetCells(value, true);
  if (!grid(rows))
    return grid(spreadsheetCells(value, false)) || (!rows && /\S\t/u.test(value))
      ? "refused"
      : null;
  // A cell's lines are a space apart, as in a pasted HTML cell.
  const text = rows!.map((row) => row.map((cell) => tidy(cell)));
  return {
    cells: text.map((row) => row.map((cell) => escapeText(cell))),
    text: text.map((row) => row.map((cell) => (cell ? [{ type: "text", text: cell }] : []))),
    caption: "",
  };
}

/**
 * The spreadsheet text's grid with the links its HTML copy gives the cells, read as ordinary
 * pasted links are. "refused" when that copy does not read as the same grid.
 */
function withLinks(table: PastedTable, body: HTMLElement): PastedTable | "refused" {
  const links: JSONContent[] = [];
  // What each link shows, as the sheet's text has it: nothing for a link without words.
  const labels: string[] = [];
  let value = "";
  const visit = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) value += node.textContent ?? "";
    if (!(node instanceof Element)) return;
    if (node.tagName === "BR") value += "\n";
    const link = latexPastedLink(node);
    // A link Visual keeps, or one without words, is its name and address, or its name alone.
    if (link && (link.node || !link.shown)) {
      value += `${link.lead}${String.fromCharCode(0xe100 + links.length)}${link.trail}`;
      links.push(link.node ?? { type: "text", text: link.label });
      labels.push(link.shown);
    } else node.childNodes.forEach(visit);
    if (LATEX_PASTED_BLOCK.test(node.tagName) && !value.endsWith("\n")) value += "\n";
  };
  body.childNodes.forEach(visit);
  if (!links.length) return table;
  if (links.length > 256) return "refused";
  const rows = spreadsheetCells(value.replace(/\r\n?/gu, "\n").replace(/^\n+|\n+$/gu, ""), true);
  const shown = (cell: string) =>
    tidy(cell.replace(/[\ue100-\ue1ff]/gu, (at) => labels[at.charCodeAt(0) - 0xe100]!));
  const plainText = (cell: Inline) => cell.map((node) => node.text ?? "").join("");
  if (
    rows?.length !== table.text.length ||
    rows.some(
      (row, at) =>
        row.length !== table.text[at]!.length ||
        row.some((cell, column) => shown(cell) !== plainText(table.text[at]![column]!)),
    )
  )
    return "refused";
  const cells = rows.map((row) =>
    row.map((cell) => {
      const parts = cell.split(/([\ue100-\ue1ff])/u);
      const text = parts.map((part, at) =>
        at % 2 ? links[part.charCodeAt(0) - 0xe100]! : { type: "text", text: part },
      );
      const linked = (part: string) => links[part.charCodeAt(0) - 0xe100]!;
      const source = parts
        .map((part, at) =>
          at % 2
            ? (linked(part).attrs?.raw ?? escapeText(String(linked(part).text)))
            : escapeText(part),
        )
        .join("");
      return { source: tidy(source), text: tidyInline(text) };
    }),
  );
  return {
    cells: cells.map((row) => row.map((cell) => cell.source)),
    text: cells.map((row) => row.map((cell) => cell.text)),
    caption: "",
  };
}

/** The rows of tab-separated text; with `quoted`, a cell may be quoted. Null for an unclosed quote. */
function spreadsheetCells(value: string, quoted: boolean): string[][] | null {
  const rows: string[][] = [];
  let row: string[] = [];
  for (let at = 0; ;) {
    let cell = "";
    if (quoted && value[at] === '"') {
      for (at += 1; ; at += 2) {
        const close = value.indexOf('"', at);
        if (close < 0) return null;
        cell += value.slice(at, close);
        at = close;
        if (value[close + 1] !== '"') break;
        cell += '"';
      }
      at += 1;
      if (at < value.length && !"\t\n".includes(value[at]!)) return null;
    } else {
      const from = at;
      while (at < value.length && value[at] !== "\t" && value[at] !== "\n") at += 1;
      cell = value.slice(from, at);
    }
    row.push(cell);
    if (value[at] === "\t") {
      at += 1;
      continue;
    }
    rows.push(row);
    if (at >= value.length) return rows;
    row = [];
    at += 1;
  }
}
