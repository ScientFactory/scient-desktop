import * as Schema from "effect/Schema";
import { resolveEventKeys } from "@t3tools/shared/keybindingMatching";
import { observeResize } from "~/lib/observeResize";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { observePixelRatio, readPixelRatio } from "~/lib/pixelRatio";
import { useMessages, msg, useGT, plural, part } from "gt-react";
import {
  type ReactNode,
  use,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type RefObject,
} from "react"; // SCIENT-FORK
import { textDirection } from "~/textDirection";
import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import {
  cellAtPoint,
  normalizeRange,
  selectionKeyReducer,
  extendTo,
  safeExternalHyperlink,
  parseHyperlinkLocation,
  type Selection,
  type CellAddr,
  rangeRect, // SCIENT-FORK
  type CellRange, // SCIENT-FORK
} from "@betteroffice/xlsx/headless";
import { FileSurfaceLoading, FileSurfaceNotice } from "../fileSurfaceChrome";
import type { WorkbookView } from "../officePreviewProtocol";
import { createWorkerClient, SupersededError } from "./worker-rpc";
import type { SheetLayout, SheetMethods, SheetFrameRequest, SheetTab } from "./sheet-protocol";
import {
  coverMerges,
  contains,
  extendSelection,
  hiddenSpan,
  lastCell,
  selectCell,
  columnName,
} from "./sheet-cells";
import {
  paintCells,
  paintHeaders,
  paintSelection,
  shiftGrid,
  headerHeight,
  type Painted,
} from "./sheet-paint";
import { externalUrl } from "./links";
// SCIENT-FORK:START
import { isElementOfAnyWindow } from "~/lib/ownerWindow";
import { readingArrowKey } from "~/scient/bidi/readingArrowKey";
import { isMacPlatform } from "~/lib/utils";
import {
  OfficeFileContext,
  takeOfficeReveal,
  useOfficeCite,
  useOfficeReveal,
} from "~/scient/office/officeQuote";
import { CellQuoteActions, type CellQuotable } from "~/scient/office/cellQuote";
import { tableText } from "~/scient/dataTable/dataGridModel";
import { copyCells } from "~/scient/sheets/sheetClipboard";
import { SheetEditContext } from "~/scient/sheets/sheetEditContext";
import { sheetSaveKeys } from "~/scient/sheets/sheetSaveKeys";
import type { SheetDocument } from "~/scient/sheets/sheetDocument";
import { useSheetDocument } from "~/scient/sheets/useSheetDocument";
// SCIENT-FORK:END
import { bufferedViewport, cachedViewport, retainCachedViewport } from "./sheet-viewport";
import { isPressMove } from "~/lib/pressPointer";

const isSupersededError = Schema.is(SupersededError);

type Client = ReturnType<typeof createWorkerClient<SheetMethods>>;
type Opened = {
  engine: Client;
  tabs: readonly SheetTab[];
  layout: SheetLayout;
  editable?: boolean; // SCIENT-FORK
  target?: CellAddr | undefined;
  selection?: Selection | undefined;
  focusGrid?: boolean | undefined;
};
export default function Spreadsheet(props: {
  bytes: ArrayBuffer;
  original?: ArrayBuffer | undefined; // SCIENT-FORK: the file as it is, to edit it.
  limited?: ReactNode; // SCIENT-FORK: said unless the file is open for editing, and so whole.
  view: WorkbookView;
  onDetails: (text: string) => void;
  onError: (cause: unknown) => void;
}) {
  const m = useMessages();
  const readMessages = useEffectEvent(() => m);
  const { onError, bytes: source, onDetails, view } = props;
  const gt = useGT();
  const [preview, setPreview] = useState<{ opened: Opened; error?: string | undefined }>();
  const picking = useRef<AbortController | null>(null);
  const sheetView = useRef<HTMLDivElement>(null);
  const selectedRef = useRef<{ sheet: number; selection: Selection }>(undefined);
  // A sheet switch that stopped the worker reopens the workbook in a new one, on the sheet to show.
  const [restart, setRestart] = useState<{
    source: ArrayBuffer;
    sheet: number;
    target?: CellAddr | undefined;
    error?: string | undefined;
  }>();
  const resume = restart?.source === source ? restart : undefined;
  // SCIENT-FORK:START — Ask in chat about selected cells; a quote opened from the chat selects them.
  const quoting = useOfficeCite() !== null;
  const [quotable, setQuotable] = useState<CellQuotable | null>(null);
  const pending = useOfficeReveal(use(OfficeFileContext));
  const quotedCells = pending?.unit === "cells" ? pending : null;
  const host = use(SheetEditContext); // SCIENT-FORK
  const editing = useSheetDocument(props.original);
  // SCIENT-FORK:END
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Open the workbook worker and cancel workbook and sheet requests when the source changes or unmounts.
  useEffect(() => {
    const controller = new AbortController();
    const worker = new Worker(new URL("./spreadsheet.worker.ts", import.meta.url), {
      type: "module",
    });
    const engine = createWorkerClient<SheetMethods>(worker);
    const fail = (cause: unknown) => {
      if (!controller.signal.aborted) onError(cause);
    };
    worker.addEventListener("error", fail);
    worker.addEventListener("messageerror", fail);
    const bytes = source.slice(0);
    // SCIENT-FORK: a file open for editing opens with the edits kept for it.
    void (
      editing?.open(engine, { bytes, view }, controller.signal) ??
      engine.call("open", { bytes, view }, { transfer: [bytes], signal: controller.signal })
    )
      .then(async (value) => {
        if (!value) throw new Error(readMessages()(msg("This workbook has no visible sheets.")));
        let opened: Opened = { ...value, engine };
        let error = resume?.error;
        if (resume?.sheet === value.layout.info.activeSheet)
          opened = { ...opened, target: resume.target };
        else if (resume) {
          const layout = await engine
            .call("show", { sheet: resume.sheet }, { signal: controller.signal })
            .catch(() => undefined);
          if (controller.signal.aborted) return;
          if (layout) opened = { ...opened, layout, target: resume.target };
          else {
            error = readMessages()(msg("This sheet could not be opened."));
            // The new worker stopped too: reopen once more on its default sheet, which needs no switch.
            if (engine.failed()) {
              setRestart({ source, sheet: value.layout.info.activeSheet, error });
              return;
            }
          }
        }
        if (controller.signal.aborted) return;
        // A reopened workbook keeps the sheet still on screen where the reader has scrolled and selected it.
        const root = sheetView.current;
        const sheet = opened.layout.info.activeSheet;
        if (resume && !opened.target && root?.dataset.sheet === `${sheet}`)
          opened = {
            ...opened,
            selection:
              selectedRef.current?.sheet === sheet ? selectedRef.current.selection : undefined,
            layout: {
              ...opened.layout,
              info: {
                ...opened.layout.info,
                initialScrollX: root.scrollLeft,
                initialScrollY: root.scrollTop,
              },
            },
          };
        const focusGrid =
          opened.target !== undefined && root?.contains(root.ownerDocument.activeElement);
        setPreview({ opened: { ...opened, focusGrid }, error });
        onDetails(
          readMessages()(
            msg`${plural(
              { count: value.tabs.length },
              {
                one: part`${{ count: value.tabs.length }} sheet`,
                other: part`${{ count: value.tabs.length }} sheets`,
              },
            )}`,
          ),
        );
      })
      .catch(fail);
    return () => {
      controller.abort();
      picking.current?.abort();
      // SCIENT-FORK: the edits and the copy that were asked for until now are still carried out.
      const busy = editing?.busy();
      void editing?.close();
      if (busy) void busy.finally(() => engine.close());
      else engine.close();
    };
  }, [source, view, onDetails, onError, resume, editing]);
  // SCIENT-FORK:START — `selection` replaces the target's own cell, as a quote's range does. After a
  // click on its tab the keys go to the cells of a sheet that can be edited, as in Excel.
  const show = (
    sheet: number,
    target?: CellAddr,
    selection?: Selection,
    clicked?: HTMLElement | undefined,
  ) => {
    // SCIENT-FORK:END
    if (!preview) return;
    const { opened } = preview;
    picking.current?.abort();
    // The previous reply may have queued a state update that React has yet to commit.
    setPreview(preview);
    // A stopped worker is being replaced: the latest selection, the shown sheet too, is where it reopens.
    if (opened.engine.failed()) {
      setRestart({ source, sheet, target });
      return;
    }
    if (sheet === opened.layout.info.activeSheet) {
      // SCIENT-FORK: a quote on the sheet shown selects its cells there.
      if (selection) setPreview({ opened: { ...opened, target, selection } });
      if (clicked) sheetView.current?.focus({ preventScroll: true }); // SCIENT-FORK
      return;
    }
    const controller = new AbortController();
    picking.current = controller;
    void opened.engine
      .call("show", { sheet }, { signal: controller.signal })
      .then((layout) => {
        if (!controller.signal.aborted) {
          const root = sheetView.current;
          const focusGrid =
            target !== undefined && root?.contains(root.ownerDocument.activeElement);
          const tabFocused = clicked !== undefined && clicked === document.activeElement; // SCIENT-FORK
          editing?.turning(); // SCIENT-FORK
          setPreview({
            opened: { ...opened, layout, target, selection, focusGrid: focusGrid || tabFocused },
          }); // SCIENT-FORK
        }
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        const error = m(msg("This sheet could not be opened."));
        setPreview({ opened, error });
        if (opened.engine.failed())
          setRestart({ source, sheet: opened.layout.info.activeSheet, error });
      });
  };
  // SCIENT-FORK:START — a quote opened from the chat selects its cells, on its sheet.
  const selectQuoted = useEffectEvent((quoted: NonNullable<typeof quotedCells>) => {
    if (!preview) return;
    takeOfficeReveal(quoted);
    const { tabs } = preview.opened;
    const tab =
      tabs.find((item) => item.name === quoted.sheet) ??
      tabs.find((item) => item.name.toLowerCase() === quoted.sheet.toLowerCase());
    if (!tab) {
      setPreview({ ...preview, error: m(msg("The quoted sheet is no longer in this workbook.")) });
      return;
    }
    const { top, left, bottom, right } = quoted.range;
    // Focused at its top left, which the sheet scrolls to.
    show(
      tab.index,
      { row: top, col: left },
      { anchor: { row: bottom, col: right }, focus: { row: top, col: left } },
    );
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- takes a quote the chat asked this file's reader to show, once the workbook is open
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- The quote comes from the chat's reveal store, outside React, and waits for the workbook to open.
    if (quotedCells && preview) selectQuoted(quotedCells);
  }, [quotedCells, preview]);
  // SCIENT-FORK:END
  // SCIENT-FORK:START — an undo can change a sheet that is not shown.
  const showEdited = useEffectEvent((sheet: number, box: CellRange) => {
    const cell = { row: box.top, col: box.left };
    show(sheet, cell, { anchor: { row: box.bottom, col: box.right }, focus: cell });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- lets the open document, which lives outside React, show the sheet it changed
  useEffect(() => {
    editing?.onNavigate((sheet, box) => showEdited(sheet, box));
  }, [editing]);
  // SCIENT-FORK:END
  if (!preview) return <FileSurfaceLoading />;
  const { opened, error } = preview;
  return (
    // SCIENT-FORK: sheetSaveKeys.
    <div className="flex min-h-0 flex-1 flex-col" {...sheetSaveKeys(editing)}>
      {editing && host ? <host.Toolbar editing={editing} /> : null} {/* SCIENT-FORK */}
      {opened.editable ? null : props.limited} {/* SCIENT-FORK */}
      {error ? <FileSurfaceNotice>{error}</FileSurfaceNotice> : null}
      <SpreadsheetGrid
        key={opened.layout.info.activeSheet}
        scroller={sheetView}
        engine={opened.engine}
        layout={opened.layout}
        initialCell={opened.target}
        initialSelection={opened.selection}
        initialFocus={opened.focusGrid}
        selectedRef={selectedRef}
        onNavigate={(name, cell) => {
          const tab = opened.tabs.find((tab) => tab.name.toLowerCase() === name.toLowerCase());
          if (tab) show(tab.index, cell);
        }}
        onQuotable={quoting ? setQuotable : undefined} // SCIENT-FORK
        editing={editing} // SCIENT-FORK
      />
      {/* SCIENT-FORK: Ask in chat about the selected cells. */}
      <CellQuoteActions quotable={quotable} onDismiss={() => setQuotable(null)} />
      <div
        role="tablist"
        aria-label={gt`Sheets`}
        className="flex h-9 shrink-0 items-center gap-1 overflow-x-auto border-t border-border px-2"
        onKeyDown={(event) => {
          if (
            event.altKey ||
            event.ctrlKey ||
            event.metaKey ||
            event.shiftKey ||
            event.nativeEvent.isComposing
          )
            return;
          // Focus moves before the worker confirms the selected sheet.
          const buttons = event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]');
          const current = Array.from(buttons).findIndex((button) => button === event.target);
          // SCIENT-FORK:START — right to left, the next sheet sits on the left.
          const key = readingArrowKey(event.key, event.currentTarget);
          const next =
            key === "ArrowRight"
              ? (current + 1) % opened.tabs.length
              : key === "ArrowLeft"
                ? (current + opened.tabs.length - 1) % opened.tabs.length
                : key === "Home"
                  ? 0
                  : key === "End"
                    ? opened.tabs.length - 1
                    : -1;
          // SCIENT-FORK:END
          if (next < 0) return;
          event.preventDefault();
          const tab = opened.tabs[next];
          if (tab) show(tab.index);
          buttons[next]?.focus();
        }}
      >
        {opened.tabs.map((tab) => (
          <button
            key={tab.index}
            type="button"
            role="tab"
            aria-selected={tab.index === opened.layout.info.activeSheet}
            tabIndex={tab.index === opened.layout.info.activeSheet ? 0 : -1}
            // SCIENT-FORK: a click that comes from the keyboard has no count, and leaves the focus here.
            onClick={(event) => {
              const clicked = editing && event.detail > 0 ? event.currentTarget : undefined;
              show(tab.index, undefined, undefined, clicked);
            }}
            dir={textDirection(tab.name)}
            className="h-7 shrink-0 rounded-md px-2.5 text-xs text-muted-foreground hover:bg-accent aria-selected:bg-accent aria-selected:text-foreground forced-colors:aria-selected:outline-2 forced-colors:aria-selected:outline-solid forced-colors:aria-selected:-outline-offset-2 forced-colors:aria-selected:focus-visible:outline-4 forced-colors:aria-selected:focus-visible:-outline-offset-4"
          >
            {tab.name}
          </button>
        ))}
      </div>
    </div>
  );
}

function SpreadsheetGrid(props: {
  scroller: RefObject<HTMLDivElement | null>;
  engine: Client;
  layout: SheetLayout;
  initialCell: CellAddr | undefined;
  initialSelection: Selection | undefined;
  initialFocus: boolean | undefined;
  selectedRef: RefObject<{ sheet: number; selection: Selection } | undefined>;
  onNavigate: (sheet: string, cell: CellAddr) => void;
  // SCIENT-FORK: offers the selection to Ask in chat, and withdraws it with null.
  onQuotable?: ((quotable: CellQuotable | null) => void) | undefined;
  editing: SheetDocument | null; // SCIENT-FORK
}) {
  const m = useMessages();
  const readMessages = useEffectEvent(() => m);
  const {
    onNavigate,
    layout,
    engine,
    initialCell,
    initialSelection,
    initialFocus,
    selectedRef,
    scroller,
    editing, // SCIENT-FORK
  } = props;
  const host = use(SheetEditContext); // SCIENT-FORK
  const view = useOwnerWindow();
  const canvas = useRef<HTMLCanvasElement>(null);
  const spacer = useRef<HTMLDivElement>(null);
  const columnHeaderBand = useRef<HTMLDivElement>(null);
  const rowHeaderBand = useRef<HTMLDivElement>(null);
  const [notice, setNotice] = useState("");
  const [reader, setReader] = useState<{ row: number; col: number; text: string }[]>([]);
  const [active, setActive] = useState({ row: 0, col: 0 });
  const navigate = useRef(onNavigate);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep the installed native pointer listener calling the latest navigation handler without restarting the canvas engine.
  useEffect(() => {
    navigate.current = onNavigate;
  }, [onNavigate]);
  // SCIENT-FORK:START
  const quote = useRef(props.onQuotable);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep the canvas engine's listeners offering the selection to the latest quote handler without restarting it.
  useEffect(() => {
    quote.current = props.onQuotable;
  }, [props.onQuotable]);
  // SCIENT-FORK:END
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Own canvas painting, worker requests, resize observation, and native scroll, keyboard, and pointer listeners for this sheet.
  useEffect(() => {
    const root = scroller.current;
    const target = canvas.current;
    const space = spacer.current;
    const columns = columnHeaderBand.current;
    const rows = rowHeaderBand.current;
    if (!root || !target || !space || !columns || !rows) return;
    const context = target.getContext("2d");
    if (!context) return;
    const controller = new AbortController();
    let info = layout.info;
    let chartWidth = layout.chartWidth;
    let chartHeight = layout.chartHeight;
    // SCIENT-FORK:START
    let editedCell: CellRange | undefined;
    let latest = layout;
    let used = layout.used;
    let stale = false; // The cells changed since they were painted.
    // SCIENT-FORK:END
    const sheet = info.activeSheet;
    let frozen = { rows: info.frozenRows, cols: info.frozenCols }; // SCIENT-FORK: rows can be added to them
    const headers = { width: 44, height: headerHeight };
    let painted: Painted | undefined;
    let grid: ReturnType<typeof shiftGrid> | undefined;
    let raf = 0;
    let requested = "";
    let sent = 0;
    let received = 0;
    let drag = false;
    let resizing:
      | {
          axis: "row" | "column";
          pointerId: number;
          pointerType: string;
          index: number;
          start: number;
          edge: number;
          delta: number;
        }
      | undefined;
    let resizingPending = false;
    let header: "row" | "column" | "all" | undefined;
    let pressed: { row: number; col: number } | undefined;
    let end: { x: number; y: number } | undefined;
    let left = info.initialScrollX;
    let top = info.initialScrollY;
    let drawn = { x: left, y: top };
    let reachX = 0;
    let reachY = 0;
    let readController: AbortController | undefined;
    let revealController: AbortController | undefined;
    const painting = new Set<() => void>(); // SCIENT-FORK: told each time the cells are drawn
    const at = (cell: CellAddr) => selectCell(cell, latest.merges, latest.hidden);
    // SCIENT-FORK: a quote's cells (initialSelection) win over the cell they start at.
    let selection = initialSelection ?? at(initialCell ?? { row: 0, col: 0 });
    // SCIENT-FORK:START — a whole row or column stays that, whatever merged cells reach into it, as in Excel.
    const range = () => {
      const { row, col } = selection.focus;
      const { anchor } = selection;
      const whole =
        (anchor.col === lastCell.col && col === 0) || (anchor.row === lastCell.row && row === 0);
      const plain = normalizeRange(selection);
      return whole ? plain : coverMerges(plain, latest.merges);
    };
    // SCIENT-FORK:END
    // SCIENT-FORK:START — the grid holds whole rows and columns from their far end. The active cell is the first in view.
    const first = (spans: SheetLayout["hidden"]["rows"]) => (hiddenSpan(0, spans)?.end ?? -1) + 1;
    const origin = (): CellAddr => {
      const { anchor, focus } = selection;
      return {
        row:
          anchor.row === lastCell.row && focus.row === 0 ? first(latest.hidden.rows) : anchor.row,
        col:
          anchor.col === lastCell.col && focus.col === 0
            ? first(latest.hidden.columns)
            : anchor.col,
      };
    };
    // SCIENT-FORK:END
    const extend = (from: Selection, cell: CellAddr) => extendSelection(from, cell, latest.merges);
    const schedule = () => {
      if (raf || controller.signal.aborted) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        paint();
      });
    };
    const resizeArea = () => {
      // SCIENT-FORK:START — Keep the trailing viewport in CSS. A large expansion can
      // otherwise clamp scrollLeft before the resize observer sees the new width.
      const width = Math.max(info.contentWidth, chartWidth, reachX, left + root.clientWidth);
      space.style.width = `calc(${headers.width + width}px + 100%)`;
      space.style.maxWidth = end
        ? `${headers.width + end.x + (painted?.frame.frozen.width ?? 0)}px`
        : "";
      // SCIENT-FORK:END
      const height = Math.min(
        (end?.y ?? Infinity) + (painted?.frame.frozen.height ?? 0),
        Math.max(info.contentHeight, chartHeight, reachY, top + root.clientHeight) +
          root.clientHeight,
      );
      space.style.height = `${headers.height + height}px`;
    };
    const paint = () => {
      const ratio = readPixelRatio(view);
      const width = root.clientWidth;
      const height = root.clientHeight;
      const size = { width: width - headers.width, height: height - headers.height };
      if (size.width <= 0 || size.height <= 0) return;
      // SCIENT-FORK:START — Only follow an edit that was on screen before narrowing.
      // The selection can be far away if the user has scrolled to read other cells.
      if (
        editedCell &&
        grid &&
        width < target.clientWidth &&
        root.scrollLeft === drawn.x &&
        root.scrollTop === drawn.y &&
        editedCell.left >= frozen.cols
      ) {
        const cell = rangeRect(grid, editedCell);
        const pane = painted?.frame.frozen.width ?? 0;
        if (
          cell &&
          cell.x < target.clientWidth - headers.width &&
          cell.y < target.clientHeight - headers.height &&
          cell.y + cell.h > 0 &&
          cell.x > pane
        ) {
          // Leave the beginning of a cell wider than the available space in view.
          const by = Math.min(cell.x - pane, cell.x + cell.w + 1 - size.width);
          if (by > 0) root.scrollLeft += by;
        }
      }
      // SCIENT-FORK:END
      columns.style.width = `${size.width}px`;
      rows.style.height = `${size.height}px`;
      left = root.scrollLeft;
      top = root.scrollTop;
      resizeArea();
      const viewport = { x: left, y: top, ...size };
      // SCIENT-FORK:START — Clamp a scroll to the bitmap, but keep a stationary
      // origin when only the newly exposed strip needs a fresh frame. The worker
      // may still hold the original wide frame after a quick shrink and reversal.
      const frame = painted?.frame.viewport;
      const cached = frame ? cachedViewport(frame, viewport) : viewport;
      drawn = {
        x:
          frame && drawn.x === left && frame.x <= left && left < frame.x + frame.width
            ? left
            : cached.x,
        y:
          frame && drawn.y === top && frame.y <= top && top < frame.y + frame.height
            ? top
            : cached.y,
      };
      // SCIENT-FORK:END
      const input: SheetFrameRequest = {
        sheet,
        x: left,
        y: top,
        ...size,
        ratio,
        offset: { x: 0, y: 0 },
        wider: bufferedViewport(viewport),
      };
      const key = JSON.stringify(input);
      const needsFrame =
        !painted ||
        requested === "" ||
        stale || // SCIENT-FORK
        cached.x !== left || // SCIENT-FORK: request the missing strip even while holding the origin.
        cached.y !== top ||
        painted.request.width !== size.width ||
        painted.request.height !== size.height ||
        painted.request.ratio !== ratio;
      if (needsFrame && key !== requested) {
        requested = key;
        sent += 1;
        const order = sent;
        void engine
          .call("frame", input, { key: "frame", signal: controller.signal })
          .then((reply) => {
            if (order < received || controller.signal.aborted) {
              reply?.bitmap.close();
              return;
            }
            received = order;
            if (!reply) {
              editing?.drew(false); // SCIENT-FORK
              if (requested === key) requested = "";
              setNotice(
                readMessages()(
                  msg("These cells could not be drawn. Try scrolling to another area."),
                ),
              );
              return;
            }
            if (
              painted &&
              !stale && // SCIENT-FORK
              retainCachedViewport(painted.frame.viewport, reply.viewport, {
                x: root.scrollLeft,
                y: root.scrollTop,
                width: root.clientWidth - headers.width,
                height: root.clientHeight - headers.height,
              })
            ) {
              reply.bitmap.close();
              if (requested === key) requested = JSON.stringify(painted.request);
              return;
            }
            setNotice("");
            painted?.frame.bitmap.close();
            painted = { request: input, frame: reply };
            stale = false; // SCIENT-FORK
            editing?.drew(true); // SCIENT-FORK
            end = reply.end;
            schedule();
          })
          .catch((cause: unknown) => {
            if (!isSupersededError(cause) && !controller.signal.aborted) {
              if (requested === key) requested = "";
              editing?.drew(false); // SCIENT-FORK
              setNotice(readMessages()(msg("These cells could not be drawn.")));
            }
          });
      }
      if (
        target.width !== Math.round(width * ratio) ||
        target.height !== Math.round(height * ratio)
      ) {
        target.width = Math.round(width * ratio);
        target.height = Math.round(height * ratio);
        target.style.width = `${width}px`;
        target.style.height = `${height}px`;
      }
      if (!painted) {
        context.fillStyle = "#fff";
        context.fillRect(0, 0, target.width, target.height);
        return;
      }
      paintCells(context, painted, { ratio, headers, ...drawn, ...size });
      grid =
        painted.frame.grid &&
        shiftGrid(painted.frame.grid, frozen, painted.frame.frozen, {
          x: painted.frame.viewport.x - drawn.x,
          y: painted.frame.viewport.y - drawn.y,
        });
      if (!grid) return;
      for (const tell of painting) tell(); // SCIENT-FORK
      const anchor = origin(); // SCIENT-FORK
      paintSelection(context, {
        grid,
        ratio,
        headers,
        ...size,
        range: range(),
        active: coverMerges(
          { top: anchor.row, left: anchor.col, bottom: anchor.row, right: anchor.col },
          latest.merges,
        ),
      });
      paintHeaders(context, { grid, ratio, headers, width, height, selected: range() });
      if (resizing) {
        const edge = resizing.edge + resizing.delta;
        context.save();
        context.setTransform(ratio, 0, 0, ratio, 0, 0);
        context.strokeStyle = "#217346";
        context.lineWidth = 1;
        context.setLineDash([4, 3]);
        context.beginPath();
        if (resizing.axis === "column") {
          context.moveTo(edge + headers.width, 0);
          context.lineTo(edge + headers.width, height);
        } else {
          context.moveTo(0, edge + headers.height);
          context.lineTo(width, edge + headers.height);
        }
        context.stroke();
        context.restore();
      }
    };
    const read = () => {
      selectedRef.current = { sheet, selection };
      const focus = selection.focus;
      setActive(focus);
      readController?.abort();
      readController = new AbortController();
      const top = Math.max(0, focus.row - 5);
      const left = Math.max(0, focus.col - 3);
      const range = {
        top,
        left,
        bottom: Math.min(lastCell.row, top + 10),
        right: Math.min(lastCell.col, left + 6),
      };
      void engine
        .call("cells", { sheet, range }, { key: "reader", signal: readController.signal })
        .then((rows) => {
          if (!controller.signal.aborted)
            setReader(
              rows.flatMap((row, r) =>
                row.map((text, c) => ({ row: top + r, col: left + c, text })),
              ),
            );
        })
        .catch(() => undefined);
    };
    const select = (next: Selection) => {
      // A newer selection replaces any jump still waiting for its cell position.
      revealController?.abort();
      selection = next;
      read();
      schedule();
    };
    const reveal = () => {
      const cell = selection.focus;
      const revealing = new AbortController();
      revealController = revealing;
      void engine
        .call("position", { sheet, cell }, { key: "position", signal: revealing.signal })
        .then((position) => {
          if (!position || revealing.signal.aborted) return;
          const panes = painted?.frame.frozen ?? { width: 0, height: 0 };
          const place = (start: number, next: number, current: number, visible: number) =>
            start < current ? start : next > current + visible ? next - visible : current;
          const x =
            cell.col < info.frozenCols
              ? left
              : place(
                  position.start.x,
                  position.next.x,
                  left,
                  root.clientWidth - headers.width - panes.width,
                );
          const y =
            cell.row < info.frozenRows
              ? top
              : place(
                  position.start.y,
                  position.next.y,
                  top,
                  root.clientHeight - headers.height - panes.height,
                );
          reachX = Math.max(reachX, x + root.clientWidth);
          reachY = Math.max(reachY, y + root.clientHeight);
          resizeArea();
          root.scrollTo({ left: Math.max(0, x), top: Math.max(0, y) });
          schedule();
        })
        .catch(() => undefined);
    };
    // SCIENT-FORK: a mouse event, so a right-click finds its cell too.
    const hit = (event: MouseEvent) => {
      if (!grid) return;
      const rect = target.getBoundingClientRect();
      const x = event.clientX - rect.left - headers.width;
      const y = event.clientY - rect.top - headers.height;
      const frame = painted?.frame;
      if (
        frame &&
        ((x >= frame.frozen.width && x < frame.frozen.width + frame.viewport.x - drawn.x) ||
          (y >= frame.frozen.height && y < frame.frozen.height + frame.viewport.y - drawn.y))
      )
        return;
      const cell = cellAtPoint(
        grid,
        Math.max(0, Math.min(x, root.clientWidth - headers.width - 1)),
        Math.max(0, Math.min(y, root.clientHeight - headers.height - 1)),
      );
      return cell ? { cell, x, y } : undefined;
    };
    const resizeHit = (event: PointerEvent) => {
      if (!grid || resizingPending) return;
      if (editing?.waits) return; // SCIENT-FORK: a size is an edit, and none is made before a decision.
      const rect = target.getBoundingClientRect();
      const x = event.clientX - rect.left - headers.width;
      const y = event.clientY - rect.top - headers.height;
      const axis: "row" | "column" | undefined =
        x >= 0 && y < 0 ? "column" : y >= 0 && x < 0 ? "row" : undefined;
      if (!axis) return;
      const offsets = axis === "column" ? grid.colOffsets : grid.rowOffsets;
      const indices = axis === "column" ? grid.colIndices : grid.rowIndices;
      const start = axis === "column" ? grid.startCol : grid.startRow;
      const point = axis === "column" ? x : y;
      for (let i = 1; i < offsets.length; i++) {
        const edge = offsets[i]!;
        const size = edge - offsets[i - 1]!;
        if (edge > 0 && size > 0 && Math.abs(point - edge) <= 4)
          return {
            axis,
            pointerId: event.pointerId,
            pointerType: event.pointerType,
            index: indices?.[i - 1] ?? start + i - 1,
            start: axis === "column" ? event.clientX : event.clientY,
            delta: 0,
            edge,
          } satisfies NonNullable<typeof resizing>;
      }
    };
    const pointerDown = (event: PointerEvent) => {
      if (event.button !== 0 || resizingPending || resizing) return;
      // SCIENT-FORK: a press on the cell being typed in, or on what is offered beside it.
      if (event.target instanceof Element && event.target.closest("[data-sheet-editor]")) return;
      const rect = target.getBoundingClientRect();
      // Native scrollbars sit outside the client box; their presses belong to the browser.
      if (
        event.clientX >= rect.left + root.clientWidth ||
        event.clientY >= rect.top + root.clientHeight
      )
        return;
      // SCIENT-FORK:START — a new press withdraws Ask in chat; a Mac's Control+click is a
      // right-click, whose menu keeps or replaces the selection itself.
      if ((quote.current || editing) && event.ctrlKey && isMacPlatform(navigator.platform)) return;
      quote.current?.(null);
      // SCIENT-FORK:END
      const track = resizeHit(event);
      if (track) {
        event.preventDefault();
        root.focus({ preventScroll: true });
        root.setPointerCapture(event.pointerId);
        resizing = track;
        pressed = undefined;
        schedule();
        return;
      }
      const found = hit(event);
      if (!found) return;
      root.focus({ preventScroll: true });
      root.setPointerCapture(event.pointerId);
      drag = true;
      header = found.x < 0 ? (found.y < 0 ? "all" : "row") : found.y < 0 ? "column" : undefined;
      pressed = header || event.shiftKey ? undefined : found.cell;
      if (found.x < 0 && found.y < 0)
        select({ anchor: { row: lastCell.row, col: lastCell.col }, focus: { row: 0, col: 0 } });
      // SCIENT-FORK:START — Shift goes on from the lines selected before.
      else if (event.shiftKey && header === "row")
        select({
          anchor: { row: origin().row, col: lastCell.col },
          focus: { row: found.cell.row, col: 0 },
        });
      else if (event.shiftKey && header === "column")
        select({
          anchor: { row: lastCell.row, col: origin().col },
          focus: { row: 0, col: found.cell.col },
        });
      // SCIENT-FORK:END
      else if (found.x < 0)
        select({
          anchor: { row: found.cell.row, col: lastCell.col },
          focus: { row: found.cell.row, col: 0 },
        });
      else if (found.y < 0)
        select({
          anchor: { row: lastCell.row, col: found.cell.col },
          focus: { row: 0, col: found.cell.col },
        });
      else select(event.shiftKey ? extend(selection, found.cell) : at(found.cell));
    };
    const pointerMove = (event: PointerEvent) => {
      if (resizing) {
        if (!isPressMove(resizing, event)) return;
        const point = resizing.axis === "column" ? event.clientX : event.clientY;
        resizing.delta = Math.round(point - resizing.start);
        schedule();
        return;
      }
      const hovered = resizeHit(event);
      root.style.cursor = hovered ? (hovered.axis === "column" ? "col-resize" : "row-resize") : "";
      if (!drag) return;
      const found = hit(event);
      if (found && header !== "all")
        select(
          (header ? extendTo : extend)(selection, {
            row: header === "column" ? 0 : found.cell.row,
            col: header === "row" ? 0 : found.cell.col,
          }),
        );
    };
    const followLink = (selected: CellAddr) => {
      const merge = latest.merges.find((item) => contains(item, selected));
      const cell = merge ? { row: merge.top, col: merge.left } : selected;
      // A keyboard selection can be off the painted frame or ahead of its repaint,
      // so fall back to the sheet's metadata.
      const link =
        painted?.frame.hyperlinks.find((item) => contains(item, cell)) ??
        latest.hyperlinks.find((item) => contains(item, cell));
      if (!link) return;
      const url = safeExternalHyperlink(link);
      const safe = url && externalUrl(url);
      if (safe) {
        window.open(safe, "_blank", "noopener,noreferrer");
        return true;
      }
      const internal =
        link.location && parseHyperlinkLocation(link.location, info.sheetNames[sheet] ?? "");
      if (!internal) return;
      if (internal.sheetName.toLowerCase() !== (info.sheetNames[sheet] ?? "").toLowerCase())
        navigate.current(internal.sheetName, { row: internal.row, col: internal.col });
      else {
        select(at({ row: internal.row, col: internal.col }));
        reveal();
      }
      return true;
    };
    const pointerUp = (event: PointerEvent) => {
      if (resizing) {
        if (event.pointerId !== resizing.pointerId) return;
        const track = resizing;
        resizing = undefined;
        root.style.cursor = "";
        root.releasePointerCapture(event.pointerId);
        schedule();
        if (track.delta === 0) return;
        resizingPending = true;
        setNotice(readMessages()(msg("Resizing preview...")));
        // SCIENT-FORK:START — while editing it is a step like any other, also when the sheet is left right after.
        const size = { sheet, axis: track.axis, index: track.index, delta: track.delta };
        const sized = editing
          ? editing.resize(size)
          : engine.call("resize", size, { signal: controller.signal });
        // SCIENT-FORK:END
        void sized
          .then((nextLayout) => {
            if (controller.signal.aborted) return;
            info = nextLayout.info;
            chartWidth = nextLayout.chartWidth;
            chartHeight = nextLayout.chartHeight;
            painted?.frame.bitmap.close();
            painted = undefined;
            grid = undefined;
            sent += 1;
            received = sent;
            requested = "";
            end = undefined;
            schedule();
          })
          .catch(() => {
            if (!controller.signal.aborted)
              setNotice(readMessages()(msg("This row or column could not be resized.")));
          })
          .finally(() => {
            resizingPending = false;
          });
        return;
      }
      // SCIENT-FORK:START — a click, a drag across cells, a Shift+click or a header offers Ask in
      // chat for the selection.
      const dragged = drag;
      drag = false;
      // While editing, only a right-click asks: the next cells must stay free to type in.
      if (dragged && !editing) offer(event.clientX);
      // SCIENT-FORK:END
      const start = editing?.snapshot().typing ? undefined : pressed; // SCIENT-FORK: pointing for a formula follows no link
      pressed = undefined;
      const found = hit(event);
      if (!found || !start || found.cell.row !== start.row || found.cell.col !== start.col) return;
      followLink(found.cell);
    };
    // SCIENT-FORK: `as` is for usage reports, as a cut begins with a copy.
    const copy = (as: "copy" | "cut" = "copy") => {
      const selected = range();
      const clipped = {
        ...selected,
        bottom: Math.min(selected.bottom, Math.max(selected.top, used?.bottom ?? 0)),
        right: Math.min(selected.right, Math.max(selected.left, used?.right ?? 0)),
      };
      // SCIENT-FORK:START — what is pasted has the blanks that were selected, unless they run to the sheet's end.
      const cut = {
        rows: selected.bottom === lastCell.row,
        columns: selected.right === lastCell.col,
      };
      if (editing && !cut.rows) clipped.bottom = selected.bottom;
      if (editing && !cut.columns) clipped.right = selected.right;
      // SCIENT-FORK:END
      if ((clipped.bottom - clipped.top + 1) * (clipped.right - clipped.left + 1) > 200_000) {
        editing?.copiesTooMany(as); // SCIENT-FORK
        setNotice(readMessages()(msg("Select fewer than 200,000 cells to copy.")));
        return false; // SCIENT-FORK: cells are only cut once they are copied
      }
      const failed = () => {
        if (!controller.signal.aborted)
          setNotice(readMessages()(msg("The selected cells could not be copied.")));
      };
      // SCIENT-FORK:START — pasted into the same workbook, the cells keep their formulas and looks. Going to another
      // sheet does not stop the copy.
      if (editing) {
        const read = () => engine.call("copy", { sheet, range: selected, cut });
        const { mark, whole } = editing.copying(sheet, selected, cut, read);
        const written = copyCells(root.ownerDocument, mark, whole);
        void editing.copies(as, written);
        void written.catch(failed);
        return true;
      }
      // SCIENT-FORK:END
      void engine
        .call("copy", { sheet, range: clipped }, { signal: controller.signal })
        .then((text) => {
          if (text === undefined) throw new Error("No cells");
          return writeTextToClipboard(text);
        })
        .catch(failed);
      return true; // SCIENT-FORK
    };
    // SCIENT-FORK:START — offers the selected cells to Ask in chat; the sheet draws them itself.
    const offer = (anchorLeft: number | null) => {
      const offerQuote = quote.current;
      if (!offerQuote) return;
      const selected = range();
      // Cells wholly past the sheet's content hold nothing to quote.
      if (!used || selected.top > used.bottom || selected.left > used.right) {
        offerQuote(null);
        return;
      }
      // As a copy does, the cells past the sheet's content are left out.
      const clipped = {
        ...selected,
        bottom: Math.min(selected.bottom, Math.max(selected.top, used.bottom)),
        right: Math.min(selected.right, Math.max(selected.left, used.right)),
      };
      offerQuote({
        place: { unit: "cells", sheet: info.sheetNames[sheet] ?? "", range: clipped },
        count: (clipped.bottom - clipped.top + 1) * (clipped.right - clipped.left + 1),
        scroller: root,
        anchorLeft,
        rect: () => {
          const shown = grid && rangeRect(grid, selected);
          if (!shown) return null;
          const box = target.getBoundingClientRect();
          const cellsLeft = box.left + headers.width;
          const cellsTop = box.top + headers.height;
          const left = Math.max(cellsLeft, cellsLeft + shown.x);
          const top = Math.max(cellsTop, cellsTop + shown.y);
          const right = Math.min(box.left + root.clientWidth, cellsLeft + shown.x + shown.w);
          const bottom = Math.min(box.top + root.clientHeight, cellsTop + shown.y + shown.h);
          return right > left && bottom > top
            ? new DOMRect(left, top, right - left, bottom - top)
            : null;
        },
        text: async (signal) =>
          tableText(await engine.call("cells", { sheet, range: clipped }, { signal })),
        watch: (drawn) => {
          painting.add(drawn);
          return () => painting.delete(drawn);
        },
      });
    };
    // A right-click, or the menu key, offers whichever cells are selected, even one.
    const contextMenu = (event: MouseEvent) => {
      if (!quote.current) return;
      // A Control+click is a right-click on a Mac.
      const found = event.button === 2 || event.ctrlKey ? hit(event) : undefined;
      if (found && (found.x < 0 || found.y < 0)) return;
      event.preventDefault();
      if (found && !contains(range(), found.cell)) select(at(found.cell));
      offer(found ? event.clientX : null);
    };
    // SCIENT-FORK:END
    const key = (event: KeyboardEvent) => {
      // SCIENT-FORK: The editor's own buttons lie over the cells.
      if (isElementOfAnyWindow(event.target) && event.target.closest("button")) return;
      if (event.key === "Escape") quote.current?.(null); // SCIENT-FORK
      if (event.key === "Escape" && (resizing || event.repeat)) {
        event.preventDefault();
        event.stopPropagation();
        if (!resizing) return;
        root.releasePointerCapture(resizing.pointerId);
        resizing = undefined;
        root.style.cursor = "";
        schedule();
        return;
      }
      if (event.key === "Tab" || event.altKey || event.isComposing) return;
      const command = event.ctrlKey || event.metaKey;
      if (
        event.key === "Enter" &&
        !command &&
        !event.shiftKey &&
        !event.repeat &&
        selection.anchor.row === selection.focus.row &&
        selection.anchor.col === selection.focus.col &&
        followLink(selection.focus)
      ) {
        event.preventDefault();
        return;
      }
      if (command && !event.shiftKey && resolveEventKeys(event).has("c")) {
        event.preventDefault();
        copy();
        return;
      }
      // SCIENT-FORK: While editing, single steps and pages go on past the filled cells.
      const on = editing && !command && /^(?:Arrow|Page)/.test(event.key);
      const limits = {
        rows: on ? lastCell.row + 1 : Math.max((used?.bottom ?? 0) + 1, selection.focus.row + 1),
        cols: on ? lastCell.col + 1 : Math.max((used?.right ?? 0) + 1, selection.focus.col + 1),
        rowsPerPage: Math.max(1, Math.floor((root.clientHeight - headerHeight) / 20)),
      };
      const { merges, hidden } = latest;
      const action = selectionKeyReducer(
        selection,
        // The reducer only knows the Latin letter, which Ctrl+A does not type on non-Latin layouts.
        command && resolveEventKeys(event).has("a") ? { key: "a", ctrlKey: true } : event,
        limits,
        undefined,
        // Given any, the reducer keeps a range at the sheet's edge instead of collapsing it.
        hidden.rows.length || hidden.columns.length
          ? {
              isRowHidden: (row) => hiddenSpan(row, hidden.rows) !== undefined,
              isColHidden: (col) => hiddenSpan(col, hidden.columns) !== undefined,
            }
          : undefined,
        { mergeAt: (row, col) => merges.find((merge) => contains(merge, { row, col })) ?? null },
      );
      if (action.type !== "move") return;
      event.preventDefault();
      const { anchor, focus } = action.selection;
      select(anchor.row === focus.row && anchor.col === focus.col ? at(focus) : action.selection);
      reveal();
      if (!editing) offer(null); // SCIENT-FORK: a keyboard selection offers Ask in chat.
    };
    const cancel = (event: PointerEvent) => {
      if (resizing && event.pointerId !== resizing.pointerId) return;
      drag = false;
      pressed = undefined;
      resizing = undefined;
      root.style.cursor = "";
      schedule();
    };
    const leave = () => {
      if (!drag && !resizing) root.style.cursor = "";
    };
    root.addEventListener("scroll", schedule);
    root.addEventListener("keydown", key);
    root.addEventListener("pointerdown", pointerDown);
    root.addEventListener("pointermove", pointerMove);
    root.addEventListener("pointerup", pointerUp);
    root.addEventListener("pointercancel", cancel);
    root.addEventListener("lostpointercapture", cancel);
    root.addEventListener("pointerleave", leave);
    root.addEventListener("contextmenu", contextMenu); // SCIENT-FORK
    // SCIENT-FORK: Keep the canvas and the edit in sync with the panel before paint.
    const unobserve = observeResize(root, () => {
      if (target.clientWidth === root.clientWidth && target.clientHeight === root.clientHeight)
        return;
      cancelAnimationFrame(raf);
      raf = 0;
      paint();
    });
    const unobserveRatio = observePixelRatio(view, schedule);
    resizeArea();
    root.scrollTo({ left, top });
    if (initialCell) reveal();
    // SCIENT-FORK:START — the editor over the cells works through this.
    const detach = editing?.attach(
      {
        sheet,
        name: info.sheetNames[sheet] ?? "",
        root,
        headers,
        active: origin,
        range,
        picked: () => {
          const { top, left, bottom, right } = range();
          const merged = latest.merges.some(
            (one) =>
              one.top === top && one.left === left && one.bottom === bottom && one.right === right,
          );
          return merged ? { top, left, bottom: top, right: left } : { top, left, bottom, right };
        },
        used: () => used,
        charts: () => latest.charts,
        rect: (cells, exactly) => {
          const box = exactly ? cells : coverMerges(cells, latest.merges);
          const shown = grid && rangeRect(grid, box);
          return shown
            ? {
                left: headers.width + shown.x,
                top: headers.height + shown.y,
                width: shown.w,
                height: shown.h,
              }
            : undefined;
        },
        cellAt: (event) => {
          const found = hit(event);
          return found && found.x >= 0 && found.y >= 0 ? found.cell : undefined;
        },
        headingAt: (event) => {
          const found = hit(event);
          if (!found || found.x < 0 === found.y < 0) return;
          return found.x < 0
            ? { axis: "row", at: found.cell.row }
            : { axis: "column", at: found.cell.col };
        },
        asking: () => (quote.current ? offer : undefined),
        copy,
        select: (next) => {
          select("anchor" in next ? next : at(next));
          // Whole rows and columns begin at the edge, which is no reason to scroll there.
          const { top, left, bottom, right } = range();
          const whole =
            (left === 0 && right === lastCell.col) || (top === 0 && bottom === lastCell.row);
          if (!whole) reveal();
        },
        step: (down, across) => {
          const active = origin();
          const from = coverMerges(
            {
              top: active.row,
              left: active.col,
              bottom: active.row,
              right: active.col,
            },
            latest.merges,
          );
          const past = (cell: number, by: number, first: number, end: number, last: number) => {
            if (by === 0) return cell;
            return Math.max(0, Math.min(last, by > 0 ? end + 1 : first - 1));
          };
          const skip = (
            cell: number,
            by: number,
            spans: typeof latest.hidden.rows,
            last: number,
          ) => {
            const span = by === 0 ? undefined : hiddenSpan(cell, spans);
            return span
              ? Math.max(0, Math.min(last, by > 0 ? span.end + 1 : span.start - 1))
              : cell;
          };
          const row = past(active.row, down, from.top, from.bottom, lastCell.row);
          const col = past(active.col, across, from.left, from.right, lastCell.col);
          select(
            at({
              row: skip(row, down, latest.hidden.rows, lastCell.row),
              col: skip(col, across, latest.hidden.columns, lastCell.col),
            }),
          );
          reveal();
        },
        refresh: (next) => {
          latest = next;
          ({ info, used, chartWidth, chartHeight } = next);
          frozen = { rows: info.frozenRows, cols: info.frozenCols };
          stale = true;
          requested = "";
          end = undefined;
          read();
          schedule();
        },
        keepEditing: (cell) => {
          editedCell = coverMerges(cell, latest.merges);
          return () => {
            editedCell = undefined;
          };
        },
        watch: (drawn) => {
          painting.add(drawn);
          return () => painting.delete(drawn);
        },
      },
      engine,
    );
    // SCIENT-FORK:END
    if (initialFocus) root.focus({ preventScroll: true });
    read();
    schedule();
    return () => {
      controller.abort();
      detach?.(); // SCIENT-FORK
      quote.current?.(null); // SCIENT-FORK
      readController?.abort();
      revealController?.abort();
      cancelAnimationFrame(raf);
      unobserve();
      unobserveRatio();
      painted?.frame.bitmap.close();
      root.removeEventListener("scroll", schedule);
      root.removeEventListener("keydown", key);
      root.removeEventListener("pointerdown", pointerDown);
      root.removeEventListener("pointermove", pointerMove);
      root.removeEventListener("pointerup", pointerUp);
      root.removeEventListener("pointercancel", cancel);
      root.removeEventListener("lostpointercapture", cancel);
      root.removeEventListener("pointerleave", leave);
      root.removeEventListener("contextmenu", contextMenu); // SCIENT-FORK
    };
  }, [
    engine,
    layout,
    initialCell,
    initialSelection,
    initialFocus,
    selectedRef,
    scroller,
    editing,
    view,
  ]);
  return (
    <div className="relative flex min-h-0 flex-1">
      <div
        ref={scroller}
        dir="ltr"
        tabIndex={0}
        aria-keyshortcuts="Space Shift+Space"
        role="grid"
        aria-label={layout.info.sheetNames[layout.info.activeSheet]}
        data-sheet={layout.info.activeSheet}
        aria-readonly="true"
        aria-multiselectable="true"
        aria-rowcount={lastCell.row + 1}
        aria-colcount={lastCell.col + 1}
        aria-activedescendant={`office-cell-${active.row}-${active.col}`}
        // The sheet is white in every theme, so its scrollbars keep the light theme's thumb.
        className="relative min-h-0 min-w-0 flex-1 select-none overflow-auto bg-white scheme-light outline-none [--app-scrollbar-thumb-hover:rgb(191_191_191)] [--app-scrollbar-thumb:rgb(217_217_217)] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <div
          ref={spacer}
          aria-hidden="true"
          className="pointer-events-none absolute start-0 top-0"
        />
        <div aria-hidden="true" className="sticky start-0 top-0 h-0 w-0">
          <canvas ref={canvas} className="absolute start-0 top-0 block" />
          <div ref={columnHeaderBand} className="absolute start-11 top-0 h-5 touch-none" />
          <div ref={rowHeaderBand} className="absolute start-0 top-5 w-11 touch-none" />
        </div>
        {editing && host ? <host.Editor editing={editing} /> : null} {/* SCIENT-FORK */}
        <div className="sr-only">
          {[...new Set(reader.map((cell) => cell.row))].map((row) => (
            <div key={row} role="row" aria-rowindex={row + 1}>
              {reader
                .filter((cell) => cell.row === row)
                .map((cell) => (
                  <span
                    key={cell.col}
                    role="gridcell"
                    id={`office-cell-${cell.row}-${cell.col}`}
                    aria-colindex={cell.col + 1}
                    aria-label={`${columnName(cell.col)}${cell.row + 1}`}
                  >
                    {cell.text}
                  </span>
                ))}
            </div>
          ))}
        </div>
      </div>
      {notice ? (
        <div
          role="status"
          className="absolute inset-x-3 bottom-3 rounded-md bg-background p-2 text-xs text-foreground shadow-md"
        >
          {notice}
        </div>
      ) : null}
    </div>
  );
}
