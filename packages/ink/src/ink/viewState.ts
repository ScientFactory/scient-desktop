import type {
  InkAction,
  InkDocument,
  InkPoint,
  InkSelection,
  InkStyle,
} from "@scientfactory/scientex/display";
import { countWords, type documentStats, type InkOutlineEntry } from "./documentStats";

export interface InkViewState {
  readonly active: InkPoint | null;
  readonly selectionStart: number;
  readonly selectionEnd: number;
  readonly multiBlock: boolean;
  /** Structural selections can have identical text and different source boundaries. */
  readonly selectionRange?: InkSelection;
  readonly selectedText: string;
  readonly selectedWords: number | null;
  readonly totalWords: number;
  readonly math: boolean;
  readonly paragraph: boolean;
  readonly listing: boolean;
  readonly listingInfo: { readonly framed: boolean; readonly numbered: boolean } | null;
  readonly figure: boolean;
  readonly figureWidth: number | null;
  readonly blockKind:
    | "slide"
    | "algorithm"
    | "colorBox"
    | "description"
    | "examList"
    | "protected"
    | null;
  readonly title: boolean;
  readonly heading: {
    readonly level: number;
    readonly number: string;
    readonly numbered: boolean;
  } | null;
  readonly list: "ordered" | "bullet" | null;
  readonly statement: { readonly label: string; readonly environment?: string } | null;
  readonly alignment: "left" | "center" | "right" | null;
  readonly callout: "quote" | "quotation" | "verse" | "callout" | "note" | null;
  readonly table: {
    readonly row: number;
    readonly column: number;
    readonly rowCount: number;
    readonly columnCount: number;
    readonly alignment: "left" | "center" | "right";
  } | null;
  readonly styles: readonly InkStyle[];
  readonly actions: readonly InkAction[];
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly pageCount: number;
  readonly outline: readonly InkOutlineEntry[];
  readonly state: "clean" | "composing" | "unconverted";
}

interface ViewSnapshot {
  paper: InkDocument;
  input: HTMLTextAreaElement;
  active: InkPoint | undefined;
  selection: InkSelection | undefined;
  isReadOnly: boolean;
  composing: boolean;
  refused: boolean;
  stats: ReturnType<typeof documentStats>;
  totalPages: number;
}

export function readViewState({
  paper,
  input,
  active,
  selection,
  isReadOnly,
  composing,
  refused,
  stats,
  totalPages,
}: ViewSnapshot): InkViewState {
  const block = active ? paper.block(active.block) : null;
  const field = active && block ? block.fields[active.field] : null;
  const selStart = active ? input.selectionStart : 0;
  const selEnd = active ? input.selectionEnd : 0;
  const selText = selection
    ? input.value
    : field && selStart !== selEnd
      ? field.text.slice(selStart, selEnd)
      : "";
  const cell = field?.cell;
  let tableInfo: InkViewState["table"] = null;
  if (block?.table && cell) {
    const cellInfo = block.table.cells[cell.row]?.find((c) => c.column === cell.column);
    const colCount = block.table.cells.reduce(
      (max, row) =>
        Math.max(
          max,
          row.reduce((sum, c) => sum + c.colSpan, 0),
        ),
      0,
    );
    tableInfo = {
      row: cell.row,
      column: cell.column,
      rowCount: block.table.cells.length,
      columnCount: colCount,
      alignment: cellInfo?.alignment ?? "left",
    };
  }
  const actList =
    !isReadOnly && active && !refused && !composing && !selection && paper.actions
      ? paper.actions({ ...active, caret: selStart })
      : [];
  return {
    active: active ? { ...active, caret: selStart } : null,
    selectionStart: selStart,
    selectionEnd: selEnd,
    multiBlock: Boolean(selection),
    ...(selection
      ? {
          selectionRange: {
            from: { ...selection.from },
            to: { ...selection.to },
            ...(selection.cells ? { cells: { ...selection.cells } } : {}),
            ...(selection.unit !== undefined ? { unit: selection.unit } : {}),
          },
        }
      : {}),
    selectedText: selText,
    selectedWords: selText ? countWords(selText) : null,
    totalWords: stats.totalWords,
    math: Boolean(field?.math),
    paragraph: Boolean(
      block?.paragraph ||
      (block &&
        !block.heading &&
        !block.list &&
        !block.table &&
        !block.figure &&
        !block.listing &&
        !block.statement &&
        !block.title &&
        !block.display),
    ),
    listing: Boolean(block?.listing),
    listingInfo: block?.listing
      ? { framed: block.listing.framed, numbered: block.listing.first !== undefined }
      : null,
    figure: Boolean(block?.figure || block?.figureLayout),
    figureWidth: block?.figureWidth ?? null,
    blockKind: block?.slide
      ? "slide"
      : block?.algorithm
        ? "algorithm"
        : block?.colorBox
          ? "colorBox"
          : block?.description
            ? "description"
            : block?.examList
              ? "examList"
              : block?.protectedBlock
                ? "protected"
                : null,
    title: Boolean(block?.title),
    heading: block?.heading
      ? {
          level: block.heading.level,
          number: block.heading.number,
          numbered: block.heading.numbered ?? true,
        }
      : null,
    list: block?.list ?? null,
    statement: block?.statement
      ? {
          label: block.statement.label,
          ...(block.statement.environment ? { environment: block.statement.environment } : {}),
        }
      : null,
    alignment: block?.alignment ?? null,
    callout: block?.callout?.kind ?? null,
    table: tableInfo,
    styles: field?.styles ?? [],
    actions: actList,
    canUndo: !isReadOnly && Boolean(paper.canUndo),
    canRedo: !isReadOnly && Boolean(paper.canRedo),
    pageCount: totalPages,
    outline: stats.outline,
    state: composing ? "composing" : refused ? "unconverted" : "clean",
  };
}
