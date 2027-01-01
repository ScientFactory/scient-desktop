import {
  CannotMove,
  isDeleted,
  type LineChange,
  movedBox,
  movedLine,
  seenFrom,
  shiftFormula,
  staysWhole,
} from "./lines.ts";
import type { NewContent } from "./moveCells.ts";
import { deletes, movedFilter, movedSort, rewrittenPart } from "./moveObjects.ts";
import type { MoveFormula } from "./moveRules.ts";
import { boxName, type CellBox, type CellPoint, parseBox } from "./refs.ts";
import { remade, rewritten } from "./rewrite.ts";
import { child, children, encodeXml, rootElement, textOf, type XmlElement } from "./xml.ts";

export interface NewCell {
  readonly at: CellPoint;
  readonly content: NewContent;
}

export interface MovedTable {
  readonly text: string;
  /** Headings of new columns, and the formulas a table fills into new rows. */
  readonly cells: readonly NewCell[];
}

/** The names of the columns that go, as a formula spells them, with their table. */
export interface LostColumns {
  readonly table: string;
  readonly columns: ReadonlySet<string>;
}

interface TableShape {
  readonly root: XmlElement;
  readonly box: CellBox;
  readonly body: CellBox;
  readonly columns: readonly XmlElement[];
}

export function shapeOf(source: string): TableShape {
  const root = rootElement(source);
  const { attributes } = root;
  const box = parseBox(attributes.get("ref") ?? "");
  if (!box) throw new CannotMove("unknown", "table");
  const list = child(source, root, "tableColumns");
  const head = Number(attributes.get("headerRowCount") ?? 1);
  const totals = Number(attributes.get("totalsRowCount") ?? 0);
  return {
    root,
    box,
    body: { ...box, top: box.top + head, bottom: box.bottom - totals },
    columns: list ? [...children(source, list.contentStart, list.contentEnd)] : [],
  };
}

export function lostColumns(source: string, change: LineChange): LostColumns | undefined {
  const { root, box, columns } = shapeOf(source);
  if (change.axis === "row" || !deletes(change, box)) return undefined;
  const lost = columns.filter((_, index) => isDeleted(change, box.left + index));
  return {
    table: (root.attributes.get("displayName") ?? "").toLowerCase(),
    columns: new Set(lost.map((one) => spelled(one.attributes.get("name") ?? ""))),
  };
}

const spelled = (name: string) =>
  name
    .replace(/_x([\da-f]{4})_/gi, (_, code: string) => String.fromCharCode(parseInt(code, 16)))
    .replace(/['#[\]@]/g, "'$&")
    .toLowerCase();

/** Inside its table, a formula can leave out the name. */
const tablePart =
  /([\p{L}_\\][\p{L}\p{N}_.\\]*)?(\[(?:[^[\]']|'.|\[(?:[^[\]']|'.)*\])*\])|"(?:[^"]|"")*"/gu;

/** Whether the formula names a column that goes. */
export function usesLost(formula: string, lost: readonly LostColumns[]): boolean {
  if (lost.length === 0 || !formula.includes("[")) return false;
  for (const [, table = "", part = ""] of formula.matchAll(tablePart))
    for (const one of lost)
      if (table === "" || one.table === table.toLowerCase())
        for (const name of one.columns)
          if (part.toLowerCase().replace("[@", "[").includes(`[${name}]`)) return true;
  return false;
}

/** A table on the changed sheet. */
export function movedTable(
  source: string,
  change: LineChange,
  move: MoveFormula,
  own: { readonly sheet: string; readonly own: true },
): MovedTable {
  const { root, box, body, columns } = shapeOf(source);
  const row = change.axis === "row";
  if (deletes(change, box)) {
    const next = movedBox(change, body);
    // Excel keeps an empty row when all of them go, and a table is nothing without its headings.
    if (
      !next ||
      (row && next.bottom - next.top !== body.bottom - body.top - goneFrom(change, body))
    )
      throw new CannotMove("tableRows");
    if (row && goneFrom(change, box) !== goneFrom(change, body)) throw new CannotMove("tableRows");
  }
  const to = movedBox(change, box);
  if (!to) throw new CannotMove("tableRows");
  const grows = change.kind === "insert" && !staysWhole(change, box);
  const fresh: NewCell[] = [];
  const names = new Set(columns.map((one) => spelled(one.attributes.get("name") ?? "")));
  let id = Math.max(0, ...columns.map((one) => Number(one.attributes.get("id"))));
  const heading = (col: number) => {
    let number = 1;
    while (names.has(`column${number}`)) number++;
    const name = `Column${number}`;
    names.add(name.toLowerCase());
    if (body.top > box.top)
      fresh.push({ at: { row: to.top, col }, content: { kind: "text", text: name } });
    return name;
  };
  /** The first data row, whose formula a calculated column keeps for all of them. */
  const top = to.top + body.top - box.top;
  const definition = (formula: string) => {
    let first: string | undefined;
    for (let line = body.top; line <= body.bottom; line++) {
      if (isDeleted(change, line)) continue;
      const at = movedLine(change, line);
      const before = shiftFormula(formula, { rows: line - body.top, columns: 0 });
      const after = move(before, own);
      const text = shiftFormula(after, { rows: top - at, columns: 0 });
      const [was, is] = [seenFrom(before, line, "row"), seenFrom(after, at, "row")];
      if (was.offsets.join() === is.offsets.join()) return { text, certain: true };
      first ??= text;
    }
    // It takes cells that are elsewhere now from every row, so what a new one should say is not certain.
    return { text: first ?? formula, certain: false };
  };
  const list = child(source, root, "tableColumns");
  const text = rewrittenPart(source, (one) => {
    if (one.name === "autoFilter") {
      const filter = parseBox(one.attributes.get("ref") ?? "");
      const until = to.bottom - (box.bottom - body.bottom);
      return movedFilter(source, one, change, filter && { ...to, bottom: until });
    }
    if (one.name === "sortState") return movedSort(source, one, change);
    if (one.name === "calculatedColumnFormula" && row)
      return remade(source, one, {}, encodeXml(definition(textOf(source, one)).text));
    if (one.name === "totalsRowFormula" || one.name === "calculatedColumnFormula")
      return remade(source, one, {}, encodeXml(move(textOf(source, one), own)));
    if (one.start === list?.start && !row && to.right - to.left !== box.right - box.left) {
      const tag =
        /^<([^\s/>]+)/.exec(source.slice(columns[0]?.start, one.end))?.[1] ?? "tableColumn";
      const next: string[] = [];
      for (const [index, column] of columns.entries()) {
        const col = box.left + index;
        if (grows && col === change.at)
          for (let step = 0; step < change.count; step++)
            next.push(`<${tag} id="${++id}" name="${heading(col + step)}"/>`);
        if (!isDeleted(change, col))
          next.push(
            rewritten(source, column, (inside) =>
              inside.name === "calculatedColumnFormula" || inside.name === "totalsRowFormula"
                ? remade(source, inside, {}, encodeXml(move(textOf(source, inside), own)))
                : undefined,
            ),
          );
      }
      return remade(source, one, { count: String(next.length) }, next.join(""));
    }
    return undefined;
  });
  if (grows && row)
    for (const [index, column] of columns.entries()) {
      const calculated = child(source, column, "calculatedColumnFormula");
      if (!calculated) continue;
      const { text: formula, certain } = definition(textOf(source, calculated));
      if (!certain) continue;
      for (let line = change.at; line < change.at + change.count; line++)
        fresh.push({
          at: { row: line, col: box.left + index },
          content: {
            kind: "formula",
            text: shiftFormula(formula, { rows: line - top, columns: 0 }),
          },
        });
    }
  return {
    text: text.slice(0, root.start) + remade(text, rootElement(text), { ref: boxName(to) }),
    cells: fresh,
  };
}

/** How many lines of the box go. */
function goneFrom({ kind, axis, at, count }: LineChange, box: CellBox): number {
  if (kind === "insert") return 0;
  const [first, last] = axis === "row" ? [box.top, box.bottom] : [box.left, box.right];
  return Math.max(0, Math.min(last, at + count - 1) - Math.max(first, at) + 1);
}
