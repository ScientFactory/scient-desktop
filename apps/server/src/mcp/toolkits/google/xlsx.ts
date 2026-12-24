import { parseCell, parseRange, shiftFormula, type RangeAddress } from "./a1.ts";
import { OfficeFormatError, parseXml, readOfficeXml } from "./officeXml.ts";

export type CellValue = string | number | boolean | null;

export interface Cell {
  readonly value: CellValue;
  /** With its leading `=`. */
  readonly formula?: string;
  /** A number shown as a date or time. */
  readonly date?: boolean;
}

export interface Worksheet {
  readonly name: string;
  readonly hidden: boolean;
  /** Row number → column index → cell. Only cells with a value or a formula. */
  readonly cells: ReadonlyMap<number, ReadonlyMap<number, Cell>>;
  readonly hiddenRows: ReadonlySet<number>;
  readonly hiddenColumns: ReadonlySet<number>;
  readonly filter?: RangeAddress;
  /** Last row and column holding a value or formula; 0 and -1 when empty. */
  readonly lastRow: number;
  readonly lastColumn: number;
  /** Past every cell or column carrying content or formatting. */
  readonly styledBottom: number;
  readonly styledRight: number;
}

export interface Workbook {
  readonly sheets: ReadonlyArray<Worksheet>;
}

const BUILTIN_DATE_FORMATS = new Set([
  14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 30, 36, 45, 46, 47, 50, 57,
]);

const isDateFormat = (code: string) => {
  const bare = code.replace(/"[^"]*"|\[[^\]]*\]|\\./g, "");
  return bare.toLowerCase() !== "general" && /[dmyhs]/i.test(bare);
};

const truthy = (value: unknown) => value === "1" || value === "true";

function readSheet(
  xml: string,
  name: string,
  hidden: boolean,
  strings: ReadonlyArray<string>,
  dateStyles: ReadonlyArray<boolean>,
): Worksheet {
  const cells = new Map<number, Map<number, Cell>>();
  const hiddenRows = new Set<number>();
  const hiddenColumns = new Set<number>();
  const shared = new Map<string, { row: number; col: number; text: string }>();
  let filter: RangeAddress | undefined;
  let lastRow = 0;
  let lastColumn = -1;
  let styledBottom = 0;
  let styledRight = -1;
  let row = 0;
  let nextColumn = 0;
  let cell: {
    col: number;
    type: string;
    style: number;
    value: string;
    formula?: string;
    sharedId?: string;
    sharedMaster?: boolean;
  } | null = null;
  let capture: "v" | "f" | "t" | null = null;
  parseXml(xml, {
    open(tag, { attributes }) {
      if (tag === "row") {
        row = attributes.r === undefined ? row + 1 : Number(attributes.r);
        nextColumn = 0;
        if (truthy(attributes.hidden)) hiddenRows.add(row);
        if (attributes.s !== undefined && truthy(attributes.customFormat))
          styledBottom = Math.max(styledBottom, row);
      } else if (tag === "c") {
        const at = attributes.r === undefined ? undefined : parseCell(String(attributes.r));
        const col = at?.col ?? nextColumn;
        nextColumn = col + 1;
        cell = {
          col,
          type: String(attributes.t ?? "n"),
          style: Number(attributes.s ?? 0),
          value: "",
        };
        styledBottom = Math.max(styledBottom, row);
        styledRight = Math.max(styledRight, col);
      } else if (cell && (tag === "v" || tag === "t")) {
        capture = tag;
      } else if (cell && tag === "f") {
        capture = "f";
        cell.formula = "";
        if (attributes.t === "shared" && attributes.si !== undefined) {
          cell.sharedId = String(attributes.si);
          cell.sharedMaster = attributes.ref !== undefined;
        }
      } else if (tag === "col") {
        const min = Number(attributes.min) - 1;
        const max = Number(attributes.max) - 1;
        if (truthy(attributes.hidden))
          for (let col = min; col <= max; col++) hiddenColumns.add(col);
        if (attributes.style !== undefined) styledRight = Math.max(styledRight, max);
      } else if (tag === "autoFilter" && attributes.ref !== undefined) {
        filter = parseRange(String(attributes.ref));
      }
    },
    text(text) {
      if (!cell || capture === null) return;
      if (capture === "f") cell.formula += text;
      else cell.value += text;
    },
    close(tag) {
      if (tag === "v" || tag === "t" || tag === "f") {
        capture = null;
        return;
      }
      if (tag !== "c" || !cell) return;
      const current = cell;
      cell = null;
      let formula: string | undefined;
      if (current.sharedId !== undefined) {
        if (current.sharedMaster && current.formula) {
          shared.set(current.sharedId, { row, col: current.col, text: current.formula });
          formula = current.formula;
        } else {
          const master = shared.get(current.sharedId);
          if (master)
            formula = shiftFormula(master.text, row - master.row, current.col - master.col);
        }
      } else if (current.formula) formula = current.formula;
      const raw = current.value;
      let value: CellValue = null;
      let date = false;
      if (current.type === "s") value = strings[Number(raw)] ?? "";
      else if (current.type === "b") value = raw === "1";
      else if (current.type === "str" || current.type === "inlineStr" || current.type === "e")
        value = raw;
      else if (current.type === "d") value = raw;
      else if (raw !== "") {
        value = Number(raw);
        date = dateStyles[current.style] === true;
      }
      if (value === null && formula === undefined) return;
      if (value === "" && formula === undefined && current.type !== "s") return;
      let line = cells.get(row);
      if (!line) cells.set(row, (line = new Map()));
      line.set(current.col, {
        value,
        // Exports prefix newer functions for Excel; Sheets shows them bare.
        ...(formula === undefined
          ? {}
          : { formula: `=${formula.replaceAll(/_xl(?:fn|udf|ws)\./g, "")}` }),
        ...(date ? { date } : {}),
      });
      lastRow = Math.max(lastRow, row);
      lastColumn = Math.max(lastColumn, current.col);
    },
  });
  return {
    name,
    hidden,
    cells,
    hiddenRows,
    hiddenColumns,
    ...(filter ? { filter } : {}),
    lastRow,
    lastColumn,
    styledBottom: Math.max(styledBottom, lastRow),
    styledRight: Math.max(styledRight, lastColumn),
  };
}

/** Reads every tab of an XLSX export: values, formulas, hidden rows and columns, the filter. */
export async function readXlsx(bytes: Uint8Array): Promise<Workbook> {
  const entries = await readOfficeXml(bytes);
  const workbookXml = entries.get("xl/workbook.xml");
  if (!workbookXml) throw new OfficeFormatError({ message: "Not a valid workbook." });
  const declared: Array<{ name: string; relation: string; hidden: boolean }> = [];
  parseXml(workbookXml, {
    open(tag, { attributes }) {
      if (tag === "sheet")
        declared.push({
          name: String(attributes.name ?? `Sheet${declared.length + 1}`),
          relation: String(attributes["r:id"] ?? ""),
          hidden: attributes.state !== undefined && attributes.state !== "visible",
        });
    },
  });
  const targets = new Map<string, string>();
  const relations = entries.get("xl/_rels/workbook.xml.rels");
  if (relations)
    parseXml(relations, {
      open(tag, { attributes }) {
        if (tag !== "Relationship") return;
        const target = String(attributes.Target ?? "");
        targets.set(
          String(attributes.Id ?? ""),
          target.startsWith("/") ? target.slice(1) : `xl/${target}`,
        );
      },
    });

  const strings: string[] = [];
  const sharedStrings = entries.get("xl/sharedStrings.xml");
  if (sharedStrings) {
    let current = "";
    let inText = false;
    let phonetic = false;
    parseXml(sharedStrings, {
      open(tag) {
        if (tag === "si") current = "";
        else if (tag === "rPh") phonetic = true;
        else if (tag === "t") inText = !phonetic;
      },
      close(tag) {
        if (tag === "si") strings.push(current);
        else if (tag === "rPh") phonetic = false;
        else if (tag === "t") inText = false;
      },
      text(text) {
        if (inText) current += text;
      },
    });
  }

  const dateStyles: boolean[] = [];
  const styles = entries.get("xl/styles.xml");
  if (styles) {
    const formats = new Map<number, string>();
    let inCellFormats = false;
    parseXml(styles, {
      open(tag, { attributes }) {
        if (tag === "numFmt")
          formats.set(Number(attributes.numFmtId), String(attributes.formatCode ?? ""));
        else if (tag === "cellXfs") inCellFormats = true;
        else if (tag === "xf" && inCellFormats) {
          const id = Number(attributes.numFmtId ?? 0);
          const code = formats.get(id);
          dateStyles.push(code === undefined ? BUILTIN_DATE_FORMATS.has(id) : isDateFormat(code));
        }
      },
      close(tag) {
        if (tag === "cellXfs") inCellFormats = false;
      },
    });
  }

  return {
    sheets: declared.map((sheet) => {
      const xml = entries.get(targets.get(sheet.relation) ?? "");
      if (xml === undefined)
        throw new OfficeFormatError({ message: `Tab ${sheet.name} is missing.` });
      return readSheet(xml, sheet.name, sheet.hidden, strings, dateStyles);
    }),
  };
}

export const cellAt = (sheet: Worksheet, row: number, col: number): Cell | undefined =>
  sheet.cells.get(row)?.get(col);

/** Excel serials count days from 1899-12-30; Sheets exports dates the same way. */
export function serialToIso(serial: number): string {
  const seconds = Math.round(serial * 86_400);
  const days = Math.floor(seconds / 86_400) - 25_569; // days since 1970-01-01
  const clock = seconds - Math.floor(seconds / 86_400) * 86_400;
  // Civil date from a day count (Howard Hinnant's algorithm).
  const shifted = days + 719_468;
  const era = Math.floor(shifted / 146_097);
  const dayOfEra = shifted - era * 146_097;
  const yearOfEra = Math.floor(
    (dayOfEra -
      Math.floor(dayOfEra / 1460) +
      Math.floor(dayOfEra / 36_524) -
      Math.floor(dayOfEra / 146_096)) /
      365,
  );
  const dayOfYear =
    dayOfEra - (365 * yearOfEra + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100));
  const monthIndex = Math.floor((5 * dayOfYear + 2) / 153);
  const day = dayOfYear - Math.floor((153 * monthIndex + 2) / 5) + 1;
  const month = monthIndex < 10 ? monthIndex + 3 : monthIndex - 9;
  const year = yearOfEra + era * 400 + (month <= 2 ? 1 : 0);
  const pad = (value: number, width = 2) => String(value).padStart(width, "0");
  const time = `${pad(Math.floor(clock / 3600))}:${pad(Math.floor((clock % 3600) / 60))}:${pad(clock % 60)}`;
  const date = `${pad(year, 4)}-${pad(month)}-${pad(day)}`;
  if (serial >= 0 && serial < 1) return time;
  return clock === 0 ? date : `${date} ${time}`;
}
