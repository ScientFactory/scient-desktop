import {
  DOMParser as ProseMirrorDOMParser,
  Fragment,
  Slice,
  type Node as ProseMirrorNode,
  type Schema,
} from "@tiptap/pm/model";
import { latexResolvePastedLinks, latexPastedSliceWithSpaces } from "./latexClipboard";
import { LATEX_PASTED_BLOCK, latexPastedLink } from "./latexPastedLinks";
import {
  escapeText,
  latexVisualTableSource,
  projectLatexVisualDocument,
} from "./latexVisualDocument";

interface PastedTable {
  readonly cells: readonly (readonly string[])[];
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
  const page = html.trim() ? new DOMParser().parseFromString(html, "text/html") : null;
  if (page) {
    for (const table of page.querySelectorAll("table")) {
      // A single-cell layout wrapper can be unwrapped before its nested table.
      if (!page.contains(table)) continue;
      if (table.querySelector("table")) {
        const cells = table.rows.length === 1 ? table.rows[0]!.cells : null;
        if (!cells || cells.length !== 1 || table.caption) return "refused";
        table.replaceWith(...cells[0]!.childNodes);
        continue;
      }
      const marker = page.createElement("p");
      marker.textContent = MARKER + tables.length;
      tables.push(pastedTable(table));
      table.replaceWith(marker);
    }
  }
  if (!page || !tables.length) {
    const table = tabSeparated(plain, page?.body);
    if (!table || table === "refused") return table;
    const node = tablePlace && tableNode(table, schema);
    return node ? Slice.maxOpen(Fragment.from(node)) : "refused";
  }
  latexResolvePastedLinks(page);
  const { content } = (parser ?? ProseMirrorDOMParser.fromSchema(schema)).parseSlice(page.body);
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
  return /\S/u.test(plain)
    ? latexPastedSliceWithSpaces(slice, /^[\t ]*/u.exec(plain)![0], /[\t ]*$/u.exec(plain)![0])
    : slice;
}

/** The table its pasted source reads as, when that is exactly the pasted rows and caption. */
function tableNode({ cells, caption }: PastedTable, schema: Schema): ProseMirrorNode | null {
  const grid = latexVisualTableSource(cells.length, cells[0]!.length, "grid", cells);
  const source = caption
    ? grid.replace("\\centering", () => `\\centering\n\\caption{${caption}}`)
    : grid;
  const [node, ...rest] = projectLatexVisualDocument(source).content.content ?? [];
  if (
    !node ||
    rest.length ||
    node.attrs?.kind !== "table" ||
    JSON.stringify(node.attrs.rows) !== JSON.stringify(cells) ||
    (node.attrs.caption ?? "") !== caption
  )
    return null;
  return schema.nodeFromJSON({ ...node, attrs: { ...node.attrs, sourceId: null } });
}

/** An HTML table on its logical grid: a spanning cell's value in its first position. */
function pastedTable(table: HTMLTableElement): PastedTable {
  const cells: string[][] = [];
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
          (cells[row] ??= [])[at] = first ? value : "";
        }
      column += across;
    }
  });
  const columns = Math.max(1, ...cells.map((row) => row.length));
  return {
    cells: Array.from({ length: Math.max(cells.length, 1) }, (_, row) =>
      Array.from({ length: columns }, (_, column) => cells[row]?.[column] ?? ""),
    ),
    caption: table.caption ? cellValue(table.caption) : "",
  };
}

/**
 * A cell's text, its paragraphs and lines a space apart and an image by its alt text; a link
 * stays a link, read as ordinary pasted links are.
 */
function cellValue(cell: Element): string {
  let source = "";
  const add = (value: string) => {
    source += escapeText(value);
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
      add(link.trail);
    } else if (link && !link.shown) add(`${link.lead}${link.label}${link.trail}`);
    else node.childNodes.forEach(visit);
    if (block) add(" ");
  };
  cell.childNodes.forEach(visit);
  return tidy(source);
}

const tidy = (value: string) => value.replace(/\s+/gu, " ").trim();

/** A selected rectangle has no surrounding paragraphs to receive extra
 * cells. Keep wrappers, spans, comments and math out of this path. */
export function pastePlainCellRange(
  rows: readonly (readonly string[])[],
  firstRow: number,
  lastRow: number,
  firstColumn: number,
  lastColumn: number,
  plain: string,
  writable: (row: number, column: number) => boolean,
): string[][] | null {
  if (plain.length > 65536 || (firstRow === lastRow && firstColumn === lastColumn)) return null;
  const grid = spreadsheetCells(plain.replace(/\r\n?/gu, "\n").replace(/\n$/u, ""));
  if (!grid || grid.length !== lastRow - firstRow + 1) return null;
  const result = rows.map((row) => [...row]);
  for (const [r, row] of grid.entries()) {
    if (row.length !== lastColumn - firstColumn + 1) return null;
    for (const [c, text] of row.entries()) {
      const i = firstRow + r;
      const j = firstColumn + c;
      const previous = rows[i]?.[j];
      if (
        typeof previous !== "string" ||
        !writable(i, j) ||
        /[\\{}$%&#_^~\r\n]/u.test(previous) ||
        /[\u0000-\u001f]/u.test(text) ||
        tidy(text) !== text
      )
        return null;
      result[i]![j] = escapeText(text);
    }
  }
  return result;
}

/**
 * Plain text as a spreadsheet writes it: cells a tab apart, rows a line apart, quoted cells with
 * doubled quotes, the same number of cells in each row and a tab after text somewhere. Null for
 * other text; "refused" for a grid only with its quotes read as text, or a quoted cell left open.
 */
function tabSeparated(plain: string, body?: HTMLElement): PastedTable | "refused" | null {
  const value = plain.replace(/\r\n?/gu, "\n").replace(/\n$/u, "");
  const grid = (rows: readonly (readonly string[])[] | null) =>
    !!rows &&
    rows.every((row) => row.length >= 2 && row.length === rows[0]!.length) &&
    rows.some((row) => row.slice(0, -1).some((cell) => cell.trim()));
  const rows = spreadsheetCells(value);
  if (!grid(rows))
    return grid(value.split("\n").map((line) => line.split("\t"))) || (!rows && /\S\t/u.test(value))
      ? "refused"
      : null;
  // A cell's lines are a space apart, as in a pasted HTML cell.
  const text = rows!.map((row) => row.map(tidy));
  const cells = body ? withLinks(text, body) : null;
  if (cells === "refused") return cells;
  return { cells: cells ?? text.map((row) => row.map((cell) => escapeText(cell))), caption: "" };
}

/** Accept HTML links only if their displayed labels reproduce the plain spreadsheet. */
function withLinks(text: string[][], body: HTMLElement) {
  const links: { source: string; shown: string }[] = [];
  let value = "";
  const visit = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) value += node.textContent ?? "";
    if (!(node instanceof Element)) return;
    if (node.tagName === "BR") value += "\n";
    const link = latexPastedLink(node);
    // A link Visual keeps, or one without words, is its name and address, or its name alone.
    if (link && (link.node || !link.shown)) {
      value += `${link.lead}${String.fromCharCode(0xe100 + links.length)}${link.trail}`;
      const source = link.node ? String(link.node.attrs!.raw) : escapeText(link.label);
      links.push({ source, shown: link.shown });
    } else node.childNodes.forEach(visit);
    if (LATEX_PASTED_BLOCK.test(node.tagName) && !value.endsWith("\n")) value += "\n";
  };
  body.childNodes.forEach(visit);
  if (!links.length) return null;
  if (links.length > 256) return "refused";
  const rows = spreadsheetCells(value.replace(/\r\n?/gu, "\n").replace(/^\n+|\n+$/gu, ""));
  const shown = (cell: string) =>
    tidy(
      cell.replace(/[\ue100-\ue1ff]/gu, (at) => String(links[at.charCodeAt(0) - 0xe100]?.shown)),
    );
  if (!rows || rows.length !== text.length) return "refused";
  for (const [r, row] of rows.entries()) {
    if (row.length !== text[r]!.length) return "refused";
    for (const [c, cell] of row.entries()) {
      if (shown(cell) !== text[r]![c]) return "refused";
      row[c] = tidy(
        cell
          .split(/([\ue100-\ue1ff])/u)
          .map((part, i) => (i % 2 ? links[part.charCodeAt(0) - 0xe100]!.source : escapeText(part)))
          .join(""),
      );
    }
  }
  return rows;
}

/** Doubled quotes escape a quote. A closing quote must end the cell. */
function spreadsheetCells(value: string): string[][] | null {
  const rows: string[][] = [];
  let row: string[] = [];
  const field = /(?:"((?:[^"]|"")*)"|(?!")([^\t\n]*))(\t|\n|$)/uy;
  for (;;) {
    const match = field.exec(value);
    if (!match) return null;
    row.push(match[1]?.replaceAll('""', '"') ?? match[2]!);
    if (match[3] === "\t") continue;
    rows.push(row);
    if (!match[3]) return rows;
    row = [];
  }
}
