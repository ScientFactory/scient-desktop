import type { JSONContent } from "@tiptap/core";
import {
  DOMParser as ProseMirrorDOMParser,
  Fragment,
  Slice,
  type Node as ProseMirrorNode,
  type Schema,
} from "@tiptap/pm/model";
import { latexPastedLinksHtml, latexPastedSliceWithSpaces } from "./latexClipboard";
import { latexHrefNode } from "./latexInsertion";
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
  readonly captionText: Inline;
}

/** Stands for pasted table `n` while the HTML around it is read. */
const MARKER = "";

/**
 * Pasted HTML tables, or else a spreadsheet's text, each at its place: a table where one can go
 * (`tablePlace`, a list's items) and is written exactly, otherwise its caption and rows as lines,
 * cells a tab apart. Null with no table; "ambiguous" for text with two readings.
 */
export function latexPastedTableSlice(
  html: string,
  plain: string,
  schema: Schema,
  parser: ProseMirrorDOMParser | undefined,
  tablePlace: boolean,
): Slice | "ambiguous" | null {
  const tables: PastedTable[] = [];
  let content = Fragment.empty;
  if (html.trim()) {
    const page = new DOMParser().parseFromString(html, "text/html");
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
    if (!table || table === "ambiguous") return table;
    tables.push(table);
    content = Fragment.from(schema.nodes.paragraph!.create(null, schema.text(MARKER + 0)));
  }
  const place = (fragment: Fragment, holds: boolean): Fragment => {
    const nodes: ProseMirrorNode[] = [];
    fragment.forEach((node) => {
      const table = /^(\d+)$/u.exec(node.type.name === "paragraph" ? node.textContent : "");
      if (!table) {
        const inner = holds && ["bulletList", "orderedList", "listItem"].includes(node.type.name);
        nodes.push(node.isLeaf ? node : node.copy(place(node.content, inner)));
        return;
      }
      const pasted = tables[Number(table[1])]!;
      const written = holds ? tableNode(pasted, schema) : null;
      if (written) nodes.push(written);
      else
        for (const line of [pasted.captionText, ...pasted.text.map(tabbed)]) {
          const content = [...line];
          // Tabs after the last text would not be read back.
          while (content.at(-1)?.text?.trim() === "") content.pop();
          if (content.length) nodes.push(schema.nodeFromJSON({ type: "paragraph", content }));
        }
    });
    return Fragment.fromArray(nodes);
  };
  const slice = Slice.maxOpen(place(content, tablePlace));
  // Parsing HTML drops the spaces where the text around a table joins the destination.
  return read && /\S/u.test(plain)
    ? latexPastedSliceWithSpaces(slice, /^[\t ]*/u.exec(plain)![0], /[\t ]*$/u.exec(plain)![0])
    : slice;
}

/** A row's cells a tab apart. */
const tabbed = (row: readonly Inline[]): Inline =>
  row.flatMap((cell, at) => [...(at ? [{ type: "text", text: "\t" }] : []), ...cell]);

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
    captionText: caption.text,
  };
}

const BLOCK =
  /^(?:ADDRESS|ARTICLE|BLOCKQUOTE|BR|DD|DIV|DL|DT|H[1-6]|HR|LI|OL|P|PRE|SECTION|TABLE|TD|TH|TR|UL)$/u;

/**
 * A cell's text, its paragraphs and lines a space apart; a web or mail link stays a link, its
 * label read the same way and the spaces at its ends outside it.
 */
function cellValue(cell: Element): { source: string; text: Inline } {
  const read = (nodes: NodeListOf<ChildNode>) => {
    let source = "";
    const text: JSONContent[] = [];
    const add = (value: string) => {
      source += escapeText(value);
      text.push({ type: "text", text: value });
    };
    const visit = (node: Node) => {
      if (node.nodeType === Node.TEXT_NODE) return add(node.textContent ?? "");
      if (!(node instanceof Element)) return;
      const block = BLOCK.test(node.tagName);
      if (block) add(" ");
      const href = node.tagName === "A" ? node.getAttribute("href") : null;
      const inner = href && /^(?:https?|ftp|mailto):/iu.test(href) ? read(node.childNodes) : null;
      const words = inner?.text.map((part) => part.text ?? "").join("") ?? "";
      if (href && tidy(words)) {
        const link = latexHrefNode(href, escapeText(tidy(words)));
        add(/^\s*/u.exec(words)![0]);
        source += String(link.attrs!.raw);
        text.push(link);
        add(/\s*$/u.exec(words)![0]);
      } else node.childNodes.forEach(visit);
      if (block) add(" ");
    };
    nodes.forEach(visit);
    return { source, text };
  };
  const { source, text } = read(cell.childNodes);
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
 * Plain text as a spreadsheet writes it: cells a tab apart, rows a line apart, and a cell holding
 * a tab, a line break or a quote in quotes, its quotes doubled. A grid has the same number of
 * cells in every row and a tab after text somewhere: tabs only before the text are indentation.
 * Null for other text; "ambiguous" when the text is a grid only if its quotes are read as text.
 */
function tabSeparated(plain: string): PastedTable | "ambiguous" | null {
  const value = plain.replace(/\r\n?/gu, "\n").replace(/\n$/u, "");
  const grid = (rows: readonly (readonly string[])[] | null) =>
    !!rows &&
    rows.every((row) => row.length >= 2 && row.length === rows[0]!.length) &&
    rows.some((row) => row.slice(0, -1).some((cell) => cell.trim()));
  const rows = spreadsheetCells(value, true);
  if (!grid(rows)) return grid(spreadsheetCells(value, false)) ? "ambiguous" : null;
  // A cell's lines are a space apart, as in a pasted HTML cell.
  const text = rows!.map((row) => row.map((cell) => tidy(cell)));
  return {
    cells: text.map((row) => row.map((cell) => escapeText(cell))),
    text: text.map((row) => row.map((cell) => (cell ? [{ type: "text", text: cell }] : []))),
    caption: "",
    captionText: [],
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
