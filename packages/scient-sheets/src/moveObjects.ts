import { CannotMove, isDeleted, type LineChange, movedBox, movedLine, spanOf } from "./lines.ts";
import { movedPoint } from "./moveCells.ts";
import {
  boxName,
  type CellBox,
  type CellPoint,
  cellName,
  lastCol,
  lastRow,
  parseBox,
  parseCell,
} from "./refs.ts";
import { remade, rewritten, type Visit } from "./rewrite.ts";
import { child, children, rootElement, textOf, type XmlElement } from "./xml.ts";

/** A part with other elements in it, and the rest as it is written. */
export function rewrittenPart(source: string, visit: Visit): string {
  const root = rootElement(source);
  return source.slice(0, root.start) + rewritten(source, root, visit) + source.slice(root.end);
}

/** A line that is deleted leaves its place to the next one. */
function place(change: LineChange, line: number): number {
  const end = change.axis === "row" ? lastRow : lastCol;
  return Math.min(end, isDeleted(change, line) ? change.at : movedLine(change, line));
}

/** The cells a picture or chart lies over. */
export function movedAnchor(source: string, element: XmlElement, change: LineChange): string {
  const how = element.attributes.get("editAs") ?? "twoCell";
  if (element.name === "twoCellAnchor" && how === "absolute")
    return source.slice(element.start, element.end);
  const read = (name: string) => {
    const end = child(source, element, name);
    const line = end && child(source, end, change.axis === "row" ? "row" : "col");
    const off = end && child(source, end, change.axis === "row" ? "rowOff" : "colOff");
    return line && off ? { end, line, off, at: Number(textOf(source, line)) } : undefined;
  };
  const from = read("from");
  if (!from) throw new CannotMove("unknown", element.name);
  const to = read("to");
  if (to && how === "twoCell" && isDeleted(change, from.at) && isDeleted(change, to.at))
    throw new CannotMove("picture");
  const first = place(change, from.at);
  const moved = (one: typeof from, line: number) => {
    let text = "";
    let at = one.end.contentStart;
    for (const part of children(source, one.end.contentStart, one.end.contentEnd)) {
      text += source.slice(at, part.start);
      if (part.start === one.line.start) text += remade(source, part, {}, String(line));
      else if (part.start === one.off.start && how !== "oneCell" && isDeleted(change, one.at))
        text += remade(source, part, {}, "0");
      else text += source.slice(part.start, part.end);
      at = part.end;
    }
    return remade(source, one.end, {}, text + source.slice(at, one.end.contentEnd));
  };
  let content = source.slice(element.contentStart, from.end.start) + moved(from, first);
  let at = from.end.end;
  if (to) {
    content += source.slice(at, to.end.start);
    // One that keeps its size covers as many lines as before.
    content += moved(to, how === "oneCell" ? to.at + first - from.at : place(change, to.at));
    at = to.end.end;
  }
  return remade(source, element, {}, content + source.slice(at, element.contentEnd));
}

/** The boxes notes are shown in. This part is written by Office alone, and older than XML's rules for it. */
export function movedNotes(
  source: string,
  goes: (cell: CellPoint) => CellPoint | undefined,
): string {
  return rewrittenPart(source, (shape) => {
    if (shape.name !== "shape") return undefined;
    const data = child(source, shape, "ClientData");
    const type = data?.attributes.get("ObjectType");
    if (!data || type === "Pict") return undefined;
    if (type !== "Note") throw new CannotMove("controls", type);
    const number = (name: string) => {
      const one = child(source, data, name);
      return Number(one ? textOf(source, one) : 0);
    };
    const before = { row: number("Row"), col: number("Column") };
    const to = goes(before);
    if (!to) return "";
    const by = { row: to.row - before.row, col: to.col - before.col };
    return rewritten(source, shape, (one) => {
      if (one.name === "Row") return remade(source, one, {}, String(to.row));
      if (one.name === "Column") return remade(source, one, {}, String(to.col));
      if (one.name !== "Anchor") return undefined;
      const places = textOf(source, one).split(",").map(Number);
      if (places.length !== 8 || places.some(Number.isNaN)) return undefined;
      const next = places.map((value, index) =>
        index % 2 === 1 ? value : Math.max(0, value + (index % 4 === 0 ? by.col : by.row)),
      );
      return remade(source, one, {}, next.join(", "));
    });
  });
}

/** An element about one place, by the name of the attribute that says which. */
export function movedPlace(
  source: string,
  element: XmlElement,
  change: LineChange,
  name = "ref",
): string {
  const text = element.attributes.get(name) ?? "";
  const cell = text.includes(":") ? undefined : parseCell(text);
  const box = parseBox(text);
  if (!box) throw new CannotMove("unknown", `${element.name} ${text}`);
  const to = cell ? movedPoint(change, cell) : undefined;
  const next = cell ? (to ? cellName(to) : undefined) : boxed(movedBox(change, box));
  return next === undefined ? "" : remade(source, element, { [name]: next });
}

const boxed = (box: CellBox | undefined) => box && boxName(box);

/** A filter and the order it was sorted in. `cells` is where the filter goes, if it stays. */
export function movedFilter(
  source: string,
  element: XmlElement,
  change: LineChange,
  cells: CellBox | undefined,
): string {
  const box = parseBox(element.attributes.get("ref") ?? "");
  if (!box) throw new CannotMove("unknown", "autoFilter");
  const columns = [...children(source, element.contentStart, element.contentEnd)];
  const active = columns.some(
    (one) => one.name === "filterColumn" && one.contentStart !== one.contentEnd,
  );
  if (!cells) {
    if (active) throw new CannotMove("filter");
    return "";
  }
  const content = columns.map((one) => {
    if (one.name === "sortState") return movedSort(source, one, change);
    if (one.name !== "filterColumn" || change.axis === "row")
      return source.slice(one.start, one.end);
    const col = box.left + Number(one.attributes.get("colId"));
    if (!isDeleted(change, col))
      return remade(source, one, { colId: String(movedLine(change, col) - cells.left) });
    if (one.contentStart !== one.contentEnd) throw new CannotMove("filter");
    return "";
  });
  return remade(source, element, { ref: boxName(cells) }, content.join(""));
}

export function movedSort(source: string, element: XmlElement, change: LineChange): string {
  const ref = parseBox(element.attributes.get("ref") ?? "");
  const cells = ref && movedBox(change, ref);
  if (!cells) return "";
  const conditions = [...children(source, element.contentStart, element.contentEnd)]
    .map((one) =>
      one.name === "sortCondition"
        ? movedPlace(source, one, change)
        : source.slice(one.start, one.end),
    )
    .join("");
  return conditions === "" ? "" : remade(source, element, { ref: boxName(cells) }, conditions);
}

/** The frozen lines, which grow and shrink as any other lines do. */
export function movedPane(
  source: string,
  view: XmlElement,
  pane: XmlElement,
  change: LineChange,
): string {
  if (!/^frozen/.test(pane.attributes.get("state") ?? ""))
    return source.slice(pane.start, pane.end);
  const row = change.axis === "row";
  const name = row ? "ySplit" : "xSplit";
  const size = Number(pane.attributes.get(name) ?? 0);
  if (size === 0) return source.slice(pane.start, pane.end);
  const line = (cell: string | undefined) => {
    const { row: down = 0, col = 0 } = parseCell(cell ?? "") ?? {};
    return row ? down : col;
  };
  const first = line(view.attributes.get("topLeftCell"));
  // The first line that is not frozen.
  const edge = first + size;
  const to =
    change.kind === "insert" && change.at >= edge ? edge : Math.max(first + 1, place(change, edge));
  const shown = parseCell(pane.attributes.get("topLeftCell") ?? "");
  const scrolled = line(pane.attributes.get("topLeftCell"));
  const next = scrolled === edge ? to : Math.max(to, place(change, scrolled));
  return remade(source, pane, {
    [name]: String(to - first),
    ...(shown ? { topLeftCell: cellName({ ...shown, [row ? "row" : "col"]: next }) } : {}),
  });
}

/** Where a page ends: after this many lines. */
export function movedBreak(
  source: string,
  element: XmlElement,
  change: LineChange,
  seen: Set<number>,
): string {
  const line = place(change, Number(element.attributes.get("id")));
  if (line === 0 || seen.has(line)) return "";
  seen.add(line);
  return remade(source, element, { id: String(line) });
}

/** Whether the change deletes some of these lines. */
export const deletes = (change: LineChange, box: CellBox): boolean => {
  const [first, last] = spanOf(change.axis, box);
  return change.kind === "remove" && first < change.at + change.count && last >= change.at;
};
