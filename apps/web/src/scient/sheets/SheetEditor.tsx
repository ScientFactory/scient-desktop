import {
  boxCells,
  boxName,
  type CellBox,
  type CellPoint,
  lastCol,
  lastRow,
  type LineChange,
  parseDelimited,
  referenceSpot,
  referenceTo,
  type SheetCommand,
  type SheetNote,
  type SheetResult,
  type Span,
} from "@scientfactory/scient-sheets";
import { resolveEventKeys } from "@t3tools/shared/keybindingMatching";
import { part, plural, useGT } from "gt-react";
import { ChevronDownIcon } from "lucide-react";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import { Button } from "~/components/ui/button";
import { Spinner } from "~/components/ui/spinner";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { cn, isMacPlatform } from "~/lib/utils";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import { readLocalApi } from "~/localApi";
import { registerShortcutClaim } from "~/scient/keyboard/ownership";

import { type Clip, pasted } from "./sheetClipboard";
import {
  type ComingBack,
  type CopiedCells,
  type SheetDocument,
  type SheetState,
  stillCopying,
} from "./sheetDocument";
import type { SheetGridHandle, SheetRect } from "./sheetGrid";

/** Typing, pasting and filling, drawn over the cells of the sheet on show. */
export function SheetEditor({ editing }: { readonly editing: SheetDocument }) {
  const state = useSyncExternalStore(editing.subscribe, editing.snapshot);
  const { grid } = state;
  return grid && state.editable ? (
    <CellEditor key={grid.sheet} editing={editing} state={state} grid={grid} />
  ) : null;
}

interface Typing {
  /** Another than the one on show while a formula takes cells from there. */
  readonly sheet: number;
  readonly at: CellPoint;
  /** `over` replaces the cell, and arrows leave it. `into` changes what is there, and arrows move in it. */
  readonly how: "over" | "into";
  /** What the cell holds, when the text began as that. */
  readonly was?: string | undefined;
}

type Entering = Promise<SheetResult | undefined>;
const still = { down: 0, across: 0 };
const arrows: Readonly<Record<string, readonly [down: number, across: number]>> = {
  ArrowUp: [-1, 0],
  ArrowDown: [1, 0],
  ArrowLeft: [0, -1],
  ArrowRight: [0, 1],
};
const boxOf = ({ row, col }: CellPoint): CellBox => ({
  top: row,
  left: col,
  bottom: row,
  right: col,
});
/** One cell goes to the whole selection. */
function repeated<T>(rows: readonly (readonly T[])[], to: CellBox): readonly (readonly T[])[] {
  const [[only] = []] = rows;
  if (rows.length !== 1 || rows[0]?.length !== 1 || only === undefined) return rows;
  const row = Array.from({ length: to.right - to.left + 1 }, () => only);
  return Array.from({ length: to.bottom - to.top + 1 }, () => row);
}
/** More than this many cells are pasted once instead of over the whole selection. */
const mostRepeated = 50_000;
/** What pasting on a selection does: with cells copied from a workbook, or the text of any other program. */
function pasting(
  sheet: number,
  range: CellBox,
  text: string,
  copied: CopiedCells | undefined,
): SheetCommand {
  const { cells, cut } = copied ?? {};
  const once = boxCells(range) > mostRepeated;
  // Of rows or columns that were cut short, a second copy would begin where blank cells belong.
  const to = {
    ...range,
    ...(once || cut?.rows ? { bottom: range.top } : {}),
    ...(once || cut?.columns ? { right: range.left } : {}),
  };
  const corner = { sheet, at: { row: to.top, col: to.left } };
  if (!cells) return { kind: "paste", ...corner, rows: repeated(parseDelimited(text, "\t"), to) };
  return "rows" in cells
    ? { kind: "set", ...corner, rows: repeated(cells.rows, to) }
    : { kind: "copy", ...cells, sheet, to };
}

function CellEditor(props: {
  readonly editing: SheetDocument;
  readonly state: SheetState;
  readonly grid: SheetGridHandle;
}) {
  const { editing, state, grid } = props;
  const { sheet, root } = grid;
  const { bar: slot } = state;
  const gt = useGT();
  const layer = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  /** The formula bar. It always has the same text as `input` while a cell is typed in. */
  const bar = useRef<HTMLTextAreaElement>(null);
  const corner = useRef<HTMLDivElement>(null);
  const outline = useRef<HTMLDivElement>(null);
  const cut = useRef<HTMLDivElement>(null);
  const labels = useRef<HTMLDivElement>(null);
  const [charts, setCharts] = useState(() => grid.charts());
  const beside = useRef<HTMLDivElement>(null);
  const arrow = useRef<HTMLDivElement>(null);
  const [typing, setTyping] = useState<Typing | undefined>(() => {
    const { aside } = editing;
    return aside && { ...aside.entry, how: aside.how, was: aside.was };
  });
  /** The fields have the text to go on from, and `typing` is still to be rendered. */
  const beginning = useRef(false);
  /** The field that was typed in last. */
  const used = useRef<HTMLTextAreaElement>(null);
  /** The part of the formula that the selected cells take, and what they were last called there. */
  const pointing = useRef<Span & { readonly called: string }>(undefined);
  const [refused, setRefused] = useState<{ readonly at: CellPoint; readonly reason: string }>();
  const [active, setActive] = useState<CellPoint>(() => grid.active());
  const [found, setFound] = useState<{
    readonly at: CellPoint;
    readonly text: string;
    readonly items: readonly string[] | undefined;
  }>();
  const [listing, setListing] = useState(false);
  const filling = useRef<{ from: CellBox; to: CellBox | undefined }>(undefined);
  /** The column a row of entries started in, to go back to on Enter. */
  const home = useRef<number>(undefined);

  const notes = state.notes?.sheet === sheet ? state.notes.list : undefined;
  const cell = found?.at.row === active.row && found.at.col === active.col ? found : undefined;
  const items = cell?.items ?? [];

  const called = () =>
    referenceTo(grid.picked(), typing && typing.sheet !== sheet ? grid.name : undefined);
  /** Puts the selected cells in the formula. */
  const point = ({ start, end }: Span) => {
    const field = input.current;
    if (!field || !typing) return;
    const name = called();
    const text = field.value.slice(0, start) + name + field.value.slice(end);
    pointing.current = { start, end: start + name.length, called: name };
    for (const one of [field, bar.current]) {
      write(one, text);
      one?.setSelectionRange(start + name.length, start + name.length);
    }
    editing.typed({ kind: "enter", sheet: typing.sheet, at: typing.at, text });
  };
  /** The formula follows the selection when the grid paints. Whatever takes its text before that calls this first. */
  const follow = () => {
    if (typing && pointing.current && called() !== pointing.current.called) point(pointing.current);
  };
  /** Where the next cell pointed at goes: in the place of the last one, or where a reference can stand. */
  const spot = (): Span | undefined => {
    const field = used.current ?? input.current;
    if (!typing || !field) return undefined;
    const { selectionStart: start, selectionEnd: end, value } = field;
    const last = pointing.current;
    return last && start === end && end === last.end ? last : referenceSpot(value, { start, end });
  };
  const shownIn = ({ row, col }: CellPoint) =>
    found?.at.row === row && found.at.col === col ? found.text : "";
  const place = useEffectEvent(() => {
    const over = layer.current;
    const field = input.current;
    if (!over || !field) return;
    const view = {
      width: root.clientWidth - grid.headers.width,
      height: root.clientHeight - grid.headers.height,
    };
    over.style.left = `${grid.headers.width}px`;
    over.style.top = `${grid.headers.height}px`;
    over.style.width = `${view.width}px`;
    over.style.height = `${view.height}px`;
    const rect = (box: CellBox, exactly?: boolean) => {
      const found = grid.rect(box, exactly);
      return (
        found && {
          ...found,
          left: found.left - grid.headers.width,
          top: found.top - grid.headers.height,
        }
      );
    };
    const now = grid.active();
    if (now.row !== active.row || now.col !== active.col) setActive(now);
    if (grid.charts() !== charts) setCharts(grid.charts());
    follow();
    const cell = typing && typing.sheet !== sheet ? undefined : rect(boxOf(typing?.at ?? now));
    if (typing) beginning.current = false;
    else if (!beginning.current) write(bar.current, shownIn(now));
    field.style.left = `${cell?.left ?? 0}px`;
    field.style.top = `${cell?.top ?? 0}px`;
    field.style.minWidth = `${(cell?.width ?? 0) + 1}px`;
    field.style.minHeight = `${(cell?.height ?? 0) + 1}px`;
    field.style.maxWidth = `${Math.max(cell?.width ?? 0, view.width - (cell?.left ?? 0) - 4)}px`;
    field.style.maxHeight = `${Math.max(cell?.height ?? 0, view.height - (cell?.top ?? 0) - 4)}px`;
    // It keeps the focus while its cell is out of sight, so it is only made invisible.
    field.style.opacity = typing && cell ? "1" : "0";
    field.style.pointerEvents = typing && cell ? "auto" : "none";
    // A long text is wider than its cell.
    const typed = typing &&
      cell && {
        left: cell.left,
        top: cell.top,
        width: Math.max(cell.width, field.offsetWidth),
        height: Math.max(cell.height, field.offsetHeight),
      };

    const range = grid.range();
    const chosen = typing ? undefined : rect(range);
    put(
      corner.current,
      chosen && { left: chosen.left + chosen.width - 4, top: chosen.top + chosen.height - 4 },
    );
    const { from, to } = filling.current ?? {};
    const filled = from && to && rect(around(from, to));
    frame(outline.current, filled);
    charts?.forEach(({ box, x, y }, index) => {
      const label = labels.current?.children[index];
      const place = rect(box, true);
      if (label instanceof HTMLElement)
        put(label, place && { left: place.left + x + 1, top: place.top + y + 1 });
    });
    const { cutting } = state;
    frame(cut.current, cutting?.sheet === sheet ? rect(cutting.box) : undefined);
    put(
      arrow.current,
      cell && { left: Math.min(cell.left + cell.width + 2, view.width - 22), top: cell.top },
    );

    const noted = notes?.map((note) => note.box).reduce(around);
    // What was pasted or filled is still selected, so it can be seen as a whole.
    const about = refused
      ? boxOf(refused.at)
      : noted && touching(noted, range)
        ? around(noted, range)
        : noted;
    const spot =
      about &&
      (refused && typing && boxName(boxOf(refused.at)) === boxName(boxOf(typing.at))
        ? typed
        : rect(about));
    const { offsetWidth: width = 0, offsetHeight: height = 0 } = beside.current ?? {};
    // Beside the cells it is about, and never over the selected ones or what is being typed.
    const next = typed ?? rect(range);
    const places = spot
      ? [
          { left: spot.left + spot.width + (items.length > 0 && !typing ? 28 : 6), top: spot.top },
          { left: spot.left, top: spot.top + spot.height + 6 },
          { left: spot.left, top: spot.top - height - 6 },
          { left: spot.left - width - 6, top: spot.top },
        ]
      : [];
    const free = places.find(
      (one) =>
        one.left >= 0 &&
        one.top >= 0 &&
        one.left + width <= view.width &&
        one.top + height <= view.height &&
        !(
          next &&
          one.left < next.left + next.width &&
          one.left + width > next.left &&
          one.top < next.top + next.height &&
          one.top + height > next.top
        ),
    );
    put(
      beside.current,
      spot && (free ?? { left: view.width - width - 6, top: view.height - height - 6 }),
    );
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync, react/set-state-in-effect -- puts what was just rendered where the grid, which paints by itself, has its cells
  useLayoutEffect(() => place());

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the canvas needs the live edit even before the first keystroke in F2 mode
  useLayoutEffect(
    () => (typing?.sheet === sheet ? grid.keepEditing(boxOf(typing.at)) : undefined),
    [grid, sheet, typing],
  );

  const begin = useEffectEvent((next: Typing, text?: string) => {
    const field = input.current;
    if (!field) return;
    if (text !== undefined) for (const one of [field, bar.current]) write(one, text);
    beginning.current = true;
    setTyping(next);
  });
  const end = useEffectEvent(() => {
    if (document.activeElement === bar.current) input.current?.focus({ preventScroll: true });
    write(input.current, "");
    pointing.current = undefined;
    used.current = null;
    beginning.current = false;
    // Pointing went to other cells.
    const now = grid.active();
    if (typing?.sheet === sheet && (typing.at.row !== now.row || typing.at.col !== now.col))
      grid.select(typing.at);
    editing.typed(undefined);
    setTyping(undefined);
    setRefused(undefined);
  });

  /** Shows what was refused beside its cell. */
  const told = useEffectEvent(async (ran: Promise<SheetResult | undefined>, cell?: CellPoint) => {
    const result = await ran;
    if (result && !result.ok) {
      // With no reason of its own, it was only left out after something else that was refused.
      const [first] = result.refused;
      if (first)
        setRefused({
          at: cell ?? grid.active(),
          reason: [first.cell, first.reason].filter(Boolean).join(": "),
        });
    } else setRefused(undefined);
    return result;
  });
  const run = useEffectEvent((command: SheetCommand) =>
    told(
      editing.run(command),
      "at" in command && typeof command.at === "object" ? command.at : undefined,
    ),
  );
  /** Gives what was refused back to its cell. */
  const entered = useEffectEvent(async (at: CellPoint, text: string, ran: Entering) => {
    const result = await ran;
    if (!result || result.ok) return true;
    const reason = result.refused[0]?.reason ?? "";
    // Someone already typing in another cell is not pulled back; what was refused is shown beside its cell.
    if (input.current?.value) {
      setRefused({ at, reason: `${reason} (${text})` });
      return false;
    }
    grid.select(at);
    begin({ sheet, at, how: "into" }, text);
    editing.typed({ kind: "enter", sheet, at, text });
    setRefused({ at, reason });
    return false;
  });
  const enter = useEffectEvent(async (at: CellPoint, text: string, item?: number) => {
    const chosen = item === undefined ? {} : { item };
    return entered(at, text, editing.run({ kind: "enter", sheet, at, text, ...chosen }));
  });
  /** Enters what is being typed. The field is free for the next cell at once. */
  const commit = useEffectEvent(async () => {
    if (!typing) return true;
    follow();
    const text = input.current?.value ?? "";
    // First on its way to the workbook, and only then no longer typing: at no moment is it neither.
    const same = typing.how === "into" && text === typing.was;
    const { sheet: on, at } = typing;
    const took = same
      ? true
      : on === sheet
        ? enter(at, text)
        : editing.enterLeft({ kind: "enter", sheet: on, at, text });
    end();
    return took;
  });
  const change = useEffectEvent(async () => {
    const at = grid.active();
    const inBar = document.activeElement === bar.current;
    const found = await editing.inspect(sheet, at, "edit");
    const now = grid.active();
    if (inBar !== (document.activeElement === bar.current)) return;
    if (!found || input.current?.value || now.row !== at.row || now.col !== at.col) return;
    begin({ sheet, at, how: "into", was: found.text }, found.text);
  });
  /** What was just typed in one of the two fields is in both. */
  const took = useEffectEvent((from: HTMLTextAreaElement) => {
    const at = typing?.at ?? grid.active();
    if (editing.comingBack) return;
    if (!typing) begin({ sheet, at, how: "over" });
    pointing.current = undefined;
    used.current = from;
    for (const one of [input.current, bar.current]) write(one, from.value);
    editing.typed({ kind: "enter", sheet: typing?.sheet ?? sheet, at, text: from.value });
    if (refused) setRefused(undefined);
    // Otherwise it is placed with the next render, which is the first to know of the typing.
    if (typing) place();
  });
  const step = useEffectEvent((down: number, across: number) => {
    if (across !== 0) home.current ??= grid.active().col;
    else if (home.current !== undefined) {
      grid.select({ row: grid.active().row, col: home.current });
      home.current = undefined;
    }
    grid.step(down, across);
  });
  /** Ends a formula that is written on over another sheet than its own, and goes back there. */
  const goBack = useEffectEvent(
    ({ sheet, at }: Typing, step?: { down: number; across: number }) => {
      follow();
      const text = input.current?.value ?? "";
      const ran = step && editing.run({ kind: "enter", sheet, at, text });
      end();
      const steps = step ? [step] : [];
      editing.comeBack({ sheet, at, steps, ...(ran && { entered: { text, ran } }) });
    },
  );
  /** Keys that come before the sheet is back are kept for the cells there. */
  const ahead = useEffectEvent((event: KeyboardEvent, back: ComingBack) => {
    const field = input.current;
    event.stopImmediatePropagation();
    if (!field) return;
    const { key } = event;
    const combined = event.metaKey || event.ctrlKey;
    if (key === "Dead" || key === "Process" || (key.length === 1 && !combined)) return;
    if (key === "Backspace" && field.value !== "") return;
    event.preventDefault();
    if (key === "Escape") field.value = "";
    const arrow = !event.shiftKey && !event.altKey ? arrows[key] : undefined;
    if (combined || (key !== "Enter" && key !== "Tab" && !arrow)) return;
    if (key === "Enter" && event.altKey) {
      field.setRangeText("\n", field.selectionStart, field.selectionEnd, "end");
      return;
    }
    const by = event.shiftKey ? -1 : 1;
    const [down, across] = arrow ?? (key === "Enter" ? [by, 0] : [0, by]);
    const step = { down, across, ...(arrow && { arrow: true }) };
    const typed = field.value === "" ? {} : { text: field.value };
    field.value = "";
    editing.goingBack({ ...back, steps: [...back.steps, { ...typed, ...step }] });
  });
  /** Whether an arrow or a page key points at a cell now instead of moving the cursor or entering the text. */
  const aimed = useEffectEvent((event: KeyboardEvent) => {
    const arrow = event.key.startsWith("Arrow");
    if (!typing || event.altKey || event.target === bar.current) return false;
    if (!arrow && !["Home", "End", "PageUp", "PageDown"].includes(event.key)) return false;
    const at = spot();
    const goesOn = at !== undefined && at === pointing.current;
    if (!at || !(goesOn || (arrow && typing.how === "over"))) return false;
    if (!goesOn) {
      if (typing.sheet === sheet) grid.select(typing.at);
      pointing.current = { ...at, called: called() };
    }
    return true;
  });
  const choose = useEffectEvent((box: CellBox) => grid.select(selectionOf(box)));
  const paste = useEffectEvent(async (clip: Clip) => {
    const range = grid.range();
    const ran = editing.paste(clip, (text, copied) => pasting(sheet, range, text, copied));
    const result = await told(ran, grid.active());
    // Whoever went on to other cells meanwhile stays there.
    const stayed = boxName(grid.range()) === boxName(range) && !input.current?.value;
    if (result?.ok && result.box && stayed) choose(result.box);
  });
  /** Adds or deletes rows or columns. Those added are selected then, so that typing goes into them. */
  const move = useEffectEvent((command: LineChange) => {
    const { kind, axis, at } = command;
    const range = grid.range();
    const by = at - (axis === "row" ? range.top : range.left);
    home.current = undefined;
    const select = selectionOf(
      axis === "row"
        ? { ...range, top: range.top + by, bottom: range.bottom + by }
        : { ...range, left: range.left + by, right: range.right + by },
    );
    // What comes of it is told once what was typed meanwhile has its cells.
    setRefused(undefined);
    void editing.press(command, kind === "insert" && by > 0 ? select : undefined);
  });
  const lineItems = (range: CellBox) => {
    const lines = wholeLines(range);
    if (lines === "all") return [];
    const rows = range.bottom - range.top + 1;
    const columns = range.right - range.left + 1;
    const change = (kind: LineChange["kind"], axis: LineChange["axis"], after = false) => {
      const [first, count] = axis === "row" ? [range.top, rows] : [range.left, columns];
      return () => move({ kind, sheet, axis, at: after ? first + count : first, count });
    };
    const rowItems = [
      {
        id: "rows-above",
        label: gt`${plural({ rows }, { one: part`Insert row above`, other: part`Insert ${{ rows }} rows above` })}`,
        run: change("insert", "row"),
      },
      {
        id: "rows-below",
        label: gt`${plural({ rows }, { one: part`Insert row below`, other: part`Insert ${{ rows }} rows below` })}`,
        run: change("insert", "row", true),
      },
    ];
    const columnItems = [
      {
        id: "columns-before",
        label: gt`${plural({ columns }, { one: part`Insert column to the left`, other: part`Insert ${{ columns }} columns to the left` })}`,
        run: change("insert", "column"),
      },
      {
        id: "columns-after",
        label: gt`${plural({ columns }, { one: part`Insert column to the right`, other: part`Insert ${{ columns }} columns to the right` })}`,
        run: change("insert", "column", true),
      },
    ];
    const deleteRows = {
      id: "rows-delete",
      label: gt`${plural({ rows }, { one: part`Delete row`, other: part`Delete ${{ rows }} rows` })}`,
      run: change("remove", "row"),
    };
    const deleteColumns = {
      id: "columns-delete",
      label: gt`${plural({ columns }, { one: part`Delete column`, other: part`Delete ${{ columns }} columns` })}`,
      run: change("remove", "column"),
    };
    const inserts = [
      ...(lines === "column" ? [] : rowItems),
      ...(lines === "row" ? [] : columnItems),
    ];
    const deletes = [
      ...(lines === "column" ? [] : [deleteRows]),
      ...(lines === "row" ? [] : [deleteColumns]),
    ];
    return [inserts, deletes].flatMap((group) =>
      group.map((item, index) => ({ ...item, separatorBefore: index === 0 })),
    );
  };
  /** What a right-click offers for the selected cells. */
  const offered = useEffectEvent(async (event: MouseEvent) => {
    const field = input.current;
    const pointed = event.button === 2 || event.ctrlKey;
    // The text in a cell has the menu of any other text.
    if (
      typing ||
      (pointed && event.target instanceof Node && layer.current?.contains(event.target))
    )
      return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (state.moving) return;
    if (pointed) {
      const heading = grid.headingAt(event);
      const cell = grid.cellAt(event);
      const range = grid.range();
      const lines = wholeLines(range);
      if (heading) {
        const { axis, at } = heading;
        const { top: first, bottom: last } = axis === "row" ? range : turned(range);
        if (lines !== axis || at < first || at > last)
          grid.select(
            selectionOf(
              axis === "row"
                ? { top: at, left: 0, bottom: at, right: lastCol }
                : { top: 0, left: at, bottom: lastRow, right: at },
            ),
          );
      } else if (!cell) return;
      else if (!touching(boxOf(cell), range)) grid.select(cell);
    }
    const range = grid.range();
    const place = grid.rect(boxOf(grid.active()));
    const { left, top } = root.getBoundingClientRect();
    const position = pointed
      ? { x: event.clientX, y: event.clientY }
      : { x: left + (place?.left ?? 0), y: top + (place?.top ?? 0) + (place?.height ?? 0) };
    const ask = grid.asking();
    const items = [
      ...(ask ? [{ id: "ask", label: gt`Ask in chat`, run: () => ask(event.clientX) }] : []),
      ...lineItems(range),
    ];
    const id = await readLocalApi()?.contextMenu.show(
      items.map(({ run: _run, ...item }) => item),
      position,
      pointed ? "mouse" : "keyboard",
    );
    field?.focus({ preventScroll: true });
    items.find((item) => item.id === id)?.run();
  });
  /** The key that adds or deletes the selected rows or columns, as in Excel. */
  const lineKey = useEffectEvent((event: KeyboardEvent): LineChange | undefined => {
    if (typing || event.altKey || !(event.ctrlKey || event.metaKey)) return undefined;
    const keys = resolveEventKeys(event);
    const insert = keys.has("+") || (event.shiftKey && keys.has("="));
    if (!insert && !(keys.has("-") && !event.shiftKey)) return undefined;
    const range = grid.range();
    const axis = wholeLines(range);
    if (axis !== "row" && axis !== "column") return undefined;
    const { top: at, bottom: last } = axis === "row" ? range : turned(range);
    return { kind: insert ? "insert" : "remove", sheet, axis, at, count: last - at + 1 };
  });
  const claimed = useEffectEvent(
    (event: KeyboardEvent) => lookKey(event) !== undefined || lineKey(event) !== undefined,
  );
  const fillDown = useEffectEvent(() => {
    const range = grid.range();
    const one = range.top === range.bottom;
    if (one && range.top === 0) return;
    const source = one ? range.top - 1 : range.top;
    void run({
      kind: "fill",
      sheet,
      from: { ...range, top: source, bottom: source },
      to: { ...range, top: source + 1 },
      how: "copy",
    });
  });

  const key = useEffectEvent((event: KeyboardEvent) => {
    const field = event.target === bar.current ? bar.current : input.current;
    if (event.target !== field && event.target !== root) return;
    if (event.isComposing) return;
    const command = isMacPlatform(navigator.platform) ? event.metaKey : event.ctrlKey;
    const pressed = (letter: string) => command && resolveEventKeys(event).has(letter);
    const done = () => {
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    const { comingBack } = editing;
    if (comingBack) return ahead(event, comingBack);
    follow();
    if (pressed("s") && !event.shiftKey) {
      done();
      void editing.save();
      return;
    }
    const look = lookKey(event);
    if (look) {
      done();
      if (look !== "find" && !event.repeat) void editing.toggle(look);
      return;
    }
    const lines = lineKey(event);
    if (lines) {
      done();
      if (!event.repeat) move(lines);
      return;
    }
    if (!typing && field === bar.current) {
      // Until the workbook has answered, a key here must not do what it does while the cells have the focus.
      if (event.key === "Tab") return;
      event.stopImmediatePropagation();
      if (event.key === "Escape") input.current?.focus({ preventScroll: true });
      return;
    }
    if (typing) {
      if (event.key === "Tab" && field === bar.current && field?.value === typing.was) {
        // Only passed through on the way to the next button.
        event.stopImmediatePropagation();
      } else if (event.key === "Enter" && event.altKey) {
        done();
        field?.setRangeText("\n", field.selectionStart, field.selectionEnd, "end");
        if (field) took(field);
      } else if (event.key === "Enter" || event.key === "Tab") {
        done();
        const by = event.shiftKey ? -1 : 1;
        if (typing.sheet !== sheet) {
          const enter = event.key === "Enter";
          return goBack(typing, { down: enter ? by : 0, across: enter ? 0 : by });
        }
        void commit();
        step(event.key === "Enter" ? by : 0, event.key === "Tab" ? by : 0);
      } else if (event.key === "Escape") {
        done();
        if (typing.sheet !== sheet) goBack(typing);
        else end();
      } else if (event.key === "F2") {
        done();
        pointing.current = undefined;
        setTyping({ ...typing, how: typing.how === "over" ? "into" : "over" });
      } else if (aimed(event)) {
        // The grid moves the selection, and the formula follows it.
      } else if (
        typing.how === "over" &&
        event.key.startsWith("Arrow") &&
        !(event.shiftKey || event.altKey || event.ctrlKey || event.metaKey)
      ) {
        void commit();
        home.current = undefined;
      } else {
        event.stopImmediatePropagation();
        // A key that cannot move the cursor any further would scroll the sheet away instead.
        const at = field && field.selectionStart === field.selectionEnd ? field.selectionEnd : -1;
        const stuck =
          (at === 0 && ["Home", "PageUp", "ArrowUp"].includes(event.key)) ||
          (at === field?.value.length && ["End", "PageDown", "ArrowDown"].includes(event.key));
        if (stuck) event.preventDefault();
      }
      return;
    }
    if (event.key === "Enter" || event.key === "Tab") {
      if (command || event.altKey) return;
      done();
      const by = event.shiftKey ? -1 : 1;
      step(event.key === "Enter" ? by : 0, event.key === "Tab" ? by : 0);
    } else if (event.key === "F2") {
      done();
      void change();
    } else if (event.key === "Delete" || event.key === "Backspace") {
      done();
      if (!event.repeat) void run({ kind: "clear", sheet, box: grid.range() });
    } else if (event.key === "Escape") {
      setRefused(undefined);
      editing.uncut();
      editing.dismiss("notes");
    } else if (event.key === "ArrowDown" && event.altKey && items.length > 0) {
      done();
      setListing(true);
    } else if (pressed("z") || pressed("y")) {
      done();
      void run({ kind: event.shiftKey || pressed("y") ? "redo" : "undo" });
    } else if (pressed("d")) {
      done();
      fillDown();
    } else if (pressed("x")) {
      done();
      if (grid.copy("cut")) editing.cutCopied();
    } else if (event.key.length === 1 && !command && !(event.key === " " && event.shiftKey))
      // The field takes it, and typing starts with its input event.
      event.stopImmediatePropagation();
    else if (event.key.startsWith("Arrow")) home.current = undefined;
  });

  const press = useEffectEvent((event: PointerEvent) => {
    if (state.moving) {
      // The cells are about to be others than those on show.
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    if (event.target instanceof Node && layer.current?.contains(event.target)) return;
    editing.goingBack(undefined);
    follow();
    const at = event.button === 0 ? spot() : undefined;
    if (at) {
      // The same cell can be pointed at again. A press on a scrollbar points at nothing.
      const { left, top } = root.getBoundingClientRect();
      const inside =
        event.clientX < left + root.clientWidth && event.clientY < top + root.clientHeight;
      pointing.current = { ...at, called: inside && grid.cellAt(event) ? "" : called() };
      setRefused(undefined);
      return;
    }
    void commit();
    setRefused(undefined);
    home.current = undefined;
  });
  const twice = useEffectEvent((event: MouseEvent) => {
    if (event.target instanceof Node && layer.current?.contains(event.target)) return;
    if (!typing && grid.cellAt(event)) void change();
  });
  const leave = useEffectEvent(() => {
    // The sheet or the file gives way while a cell is typed in: what is there is entered, not lost.
    const { comingBack } = editing;
    if (comingBack) {
      const text = input.current?.value;
      if (text)
        editing.goingBack({ ...comingBack, steps: [...comingBack.steps, { ...still, text }] });
      return;
    }
    if (editing.aside || !typing) return;
    follow();
    const text = input.current?.value ?? "";
    const entry = { kind: "enter", sheet: typing.sheet, at: typing.at, text } as const;
    const at = spot();
    if (at && editing.setAside({ entry, how: typing.how, was: typing.was, spot: at })) return;
    if (text !== (typing.how === "over" ? "" : typing.was)) void editing.enterLeft(entry);
  });

  const type = useEffectEvent((at: CellPoint, text: string) => {
    begin({ sheet, at, how: "over" }, text);
    editing.typed({ kind: "enter", sheet, at, text });
  });
  const arrive = useEffectEvent(({ at, entered: first, steps, moved }: ComingBack) => {
    const held = input.current?.value ?? "";
    if (moved?.refused !== undefined) {
      // It was meant for other cells. The first of it is there to go on with, and the rest is told.
      const [text, ...others] = [...steps.map((one) => one.text), held].filter(Boolean);
      if (text) type(grid.active(), text);
      const rest = others.length > 0 ? ` (${others.join(", ")})` : "";
      if (moved.refused || rest)
        setRefused({ at: grid.active(), reason: `${moved.refused}${rest}`.trim() });
      return;
    }
    if (!moved) grid.select(at);
    else if (moved.select) grid.select(moved.select);
    if (first) void entered(at, first.text, first.ran);
    for (const { text, down, across, arrow } of steps) {
      const here = grid.active();
      if (down === 0 && across === 0 && text !== undefined) type(here, text);
      else if (text !== undefined) void enter(here, text);
      if (arrow) home.current = undefined;
      if (down !== 0 || across !== 0) step(down, across);
    }
    if (moved && held) type(grid.active(), held);
    if (!moved || steps.length > 0) input.current?.focus({ preventScroll: true });
  });
  const goOn = useEffectEvent(() => {
    const { aside, comingBack } = editing;
    if (state.moving) return;
    editing.goingBack(undefined);
    if (comingBack?.sheet === sheet) return arrive(comingBack);
    if (!aside || !typing) return;
    if (typing.sheet === sheet) grid.select(typing.at);
    for (const one of [input.current, bar.current]) {
      write(one, aside.entry.text);
      one?.setSelectionRange(aside.spot.end, aside.spot.end);
    }
    pointing.current = { ...aside.spot, called: called() };
    input.current?.focus({ preventScroll: true });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- goes on with the formula that was being written on another sheet
  useEffect(() => goOn(), []);
  const landed = useEffectEvent(() => {
    const { comingBack } = editing;
    if (state.moving || !comingBack?.moved || comingBack.sheet !== sheet) return;
    editing.goingBack(undefined);
    arrive(comingBack);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync, react/exhaustive-effect-dependencies -- once the workbook has moved its rows or columns, gives the cells what was typed meanwhile
  useEffect(() => landed(), [state.moving]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens on the grid's own element, before the grid's native listeners, and places the editor each time the grid paints
  useEffect(() => {
    const field = input.current;
    if (!field) return;
    const focus = () => field.focus({ preventScroll: true });
    const onKey = (event: KeyboardEvent) => key(event);
    const onPress = (event: PointerEvent) => press(event);
    const onTwice = (event: MouseEvent) => twice(event);
    const onMenu = (event: MouseEvent) => void offered(event);
    root.addEventListener("keydown", onKey, { capture: true });
    slot?.addEventListener("keydown", onKey, { capture: true });
    root.addEventListener("pointerdown", onPress, { capture: true });
    root.addEventListener("dblclick", onTwice);
    root.addEventListener("contextmenu", onMenu, { capture: true });
    root.addEventListener("focus", focus);
    if (root.ownerDocument.activeElement === root) focus();
    const unwatch = grid.watch(() => place());
    const release = editing.onEnterTyping(() => commit());
    const claims = [root, slot].map(
      (host) => host && registerShortcutClaim(host, (event) => claimed(event)),
    );
    return () => {
      for (const drop of claims) drop?.();
      root.removeEventListener("keydown", onKey, { capture: true });
      slot?.removeEventListener("keydown", onKey, { capture: true });
      root.removeEventListener("pointerdown", onPress, { capture: true });
      root.removeEventListener("dblclick", onTwice);
      root.removeEventListener("contextmenu", onMenu, { capture: true });
      root.removeEventListener("focus", focus);
      unwatch();
      release();
    };
  }, [editing, grid, root, slot]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the grid itself does not know when its cells take input
  useLayoutEffect(() => {
    root.setAttribute("aria-readonly", "false");
    return () => root.setAttribute("aria-readonly", "true");
  }, [root]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- enters unfinished typing when the grid unmounts
  useLayoutEffect(() => () => leave(), []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the workbook worker what the selected cell offers
  useEffect(() => {
    let current = true;
    void editing.inspect(sheet, active, "select").then((found) => {
      if (current && found) setFound({ at: active, text: found.text, items: found.items });
    });
    return () => {
      current = false;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- an edit can change what the same cell offers
  }, [editing, sheet, active, state.version]);

  const fill = {
    start: (event: React.PointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      filling.current = { from: grid.range(), to: undefined };
    },
    move: (event: React.PointerEvent<HTMLDivElement>) => {
      const cell = filling.current && grid.cellAt(event.nativeEvent);
      if (!filling.current || !cell) return;
      filling.current.to = beyond(filling.current.from, cell);
      place();
    },
    end: (event: React.PointerEvent<HTMLDivElement>) => {
      const { from, to } = filling.current ?? {};
      filling.current = undefined;
      place();
      if (!from || !to || event.type !== "pointerup") return;
      void run({ kind: "fill", sheet, from, to }).then((result) => {
        if (result?.ok) choose(around(from, to));
      });
    },
  };

  const name = boxName(boxOf(typing?.at ?? active));
  const formulaBar = (
    <>
      <bdi
        dir="ltr"
        className="ms-1 min-w-10 shrink-0 border-s border-border ps-2 text-xs text-muted-foreground tabular-nums"
      >
        {name}
      </bdi>
      <div className="relative mx-1 h-7 min-w-0 flex-1 [--start:left] rtl:[--start:right]">
        {/* One line, beside the address in any language, until it is typed in. Then it grows over the cells below. */}
        <textarea
          ref={bar}
          rows={1}
          // What the workbook answers is what is changed, not what was last shown.
          readOnly={!typing}
          spellCheck={false}
          autoComplete="off"
          aria-label={gt`Formula bar, cell ${{ cell: name }}`}
          className="absolute inset-x-0 top-0 z-20 h-7 w-full resize-none overflow-hidden rounded-md border border-transparent bg-transparent px-1.5 py-1 font-sans text-sm leading-tight [text-align:var(--start)] whitespace-pre text-foreground outline-none select-text hover:border-border focus:field-sizing-content focus:h-auto focus:max-h-40 focus:min-h-7 focus:overflow-y-auto focus:border-ring focus:bg-popover focus:wrap-anywhere focus:whitespace-pre-wrap"
          onFocus={() => {
            used.current = bar.current;
            if (typing) setTyping({ ...typing, how: "into" });
            else void change();
          }}
          onClick={() => {
            if (!typing) void change();
          }}
          onBlur={(event) => {
            // Only looked at, it is no reason to keep the cell open.
            const same = event.currentTarget.value === typing?.was && !pointing.current && !spot();
            const to = event.relatedTarget;
            if (same && !(to instanceof Node && root.contains(to))) end();
          }}
          onInput={(event) => took(event.currentTarget)}
          onPaste={(event) => {
            if (!pasted(event.clipboardData).coming) return;
            event.preventDefault();
            setRefused({ at: typing?.at ?? active, reason: stillCopying.reason });
            editing.pasteRefused(stillCopying);
          }}
        />
      </div>
    </>
  );
  return (
    <div className="sticky start-0 top-0 h-0 w-0" data-sheet-editor="">
      {slot ? createPortal(formulaBar, slot) : null}
      <div ref={layer} className="pointer-events-none absolute overflow-clip">
        <div
          ref={outline}
          aria-hidden="true"
          className="absolute border border-dashed border-[#217346]"
        />
        <div
          ref={cut}
          aria-hidden="true"
          data-cut-cells=""
          className="absolute border-2 border-dashed border-[#217346]"
        />
        <div ref={labels}>
          {charts?.map(({ id, shows }) => (
            <div
              key={id}
              role="note"
              className="absolute w-max max-w-72 bg-white px-1.5 py-0.5 text-neutral-600 text-xs"
            >
              {shows === "earlier"
                ? gt`Shows older values, not those of its cells`
                : gt`Not drawn correctly while a cell of its range is empty or holds text`}
            </div>
          ))}
        </div>
        <div
          ref={corner}
          aria-hidden="true"
          onPointerDown={fill.start}
          onPointerMove={fill.move}
          onPointerUp={fill.end}
          onPointerCancel={fill.end}
          className="pointer-events-auto absolute size-2 cursor-crosshair touch-none border border-white bg-[#217346]"
        />
        {/* Always there and focused with the sheet, so that every keyboard and input method can start typing in it. */}
        <textarea
          ref={input}
          rows={1}
          dir="auto"
          spellCheck={false}
          autoComplete="off"
          aria-label={gt`Cell ${{ cell: name }}`}
          className={cn(
            "absolute field-sizing-content resize-none overflow-hidden border-2 border-[#217346] bg-white px-0.5 py-0 font-sans text-sm leading-tight text-black outline-none select-text",
            refused && typing && "border-destructive",
          )}
          onCompositionStart={() => {
            if (!typing && !editing.comingBack) begin({ sheet, at: grid.active(), how: "over" });
          }}
          onInput={(event) => {
            took(event.currentTarget);
          }}
          onPaste={(event) => {
            const clip = pasted(event.clipboardData);
            if (typing && !clip.coming) return;
            event.preventDefault();
            if (typing) {
              setRefused({ at: typing.at, reason: stillCopying.reason });
              editing.pasteRefused(stillCopying);
            } else void paste(clip);
          }}
        />
        {items.length > 0 && !typing ? (
          <div ref={arrow} className="pointer-events-auto absolute">
            <Menu open={listing} onOpenChange={setListing}>
              <MenuTrigger
                render={
                  <Button size="icon-micro" variant="outline" aria-label={gt`Choose a value`} />
                }
              >
                <ChevronDownIcon />
              </MenuTrigger>
              <MenuPopup align="end" finalFocus={input}>
                {/* Two items can show the same. */}
                {items
                  .map((text, place) => ({ text, place }))
                  .map(({ text, place }) => (
                    <MenuItem key={place} onClick={() => void enter(active, text, place)}>
                      <bdi>{text}</bdi>
                    </MenuItem>
                  ))}
              </MenuPopup>
            </Menu>
          </div>
        ) : null}
        {state.moving ? (
          <div className="absolute inset-x-0 top-2 flex justify-center">
            {/* A small workbook is done before this would show. */}
            <div
              role="status"
              className="flex items-center gap-1.5 rounded-md border border-border bg-popover px-2 py-1 text-xs text-popover-foreground shadow-md transition-opacity delay-400 starting:opacity-0"
            >
              <Spinner className="size-3" />
              {moving(state.moving, gt)}
            </div>
          </div>
        ) : null}
        {refused || notes ? (
          <div
            {...(!refused && notes?.some(({ others }) => others.length > 0)
              ? workspaceAreaProps("sheet-notes", 5)
              : undefined)}
            ref={beside}
            role="status"
            onKeyDown={(event) => {
              if (event.key !== "Escape") return;
              event.preventDefault();
              event.stopPropagation();
              input.current?.focus({ preventScroll: true });
            }}
            className="pointer-events-auto absolute flex max-h-32 max-w-80 flex-col gap-1 overflow-y-auto rounded-md border border-border bg-popover px-1.5 py-1 text-xs text-popover-foreground shadow-md"
          >
            {refused ? (
              <span dir="auto">{refused.reason}</span>
            ) : (
              notes?.map((note) => (
                <Note
                  key={`${note.kind} ${placesOf(note)} ${note.as} ${note.reason ?? ""}`}
                  note={note}
                  named={notes.length > 1 || note.cells > 1}
                  onChoose={(other) => {
                    void run({ kind: "choose", sheet, boxes: note.boxes, to: other });
                    input.current?.focus({ preventScroll: true });
                  }}
                />
              ))
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** The cells a note is about, named one by one while they are few. */
function placesOf({ boxes }: SheetNote): string {
  const named = boxes.slice(0, 3).map(boxName).join(", ");
  return boxes.length > 3 ? `${named}, …` : named;
}

/** How cells were read, with the other ways to read them, each one click away. */
function Note(props: {
  readonly note: SheetNote;
  readonly named: boolean;
  readonly onChoose: (other: SheetNote["others"][number]) => void;
}) {
  const { note } = props;
  const gt = useGT();
  if (note.kind === "waiting") {
    const more = note.cells - 1;
    return (
      <span>
        {more === 0
          ? gt`Excel will calculate ${{ cell: note.label }}`
          : gt`${plural(
              { count: more },
              {
                one: part`Excel will calculate ${{ cell: note.label }} and ${{ count: more }} more`,
                other: part`Excel will calculate ${{ cell: note.label }} and ${{ count: more }} more`,
              },
            )}`}
      </span>
    );
  }
  const named = ({ as, label }: { as: SheetNote["as"]; label: string }) =>
    as === "text" ? gt`Text` : label;
  return (
    <div className="flex items-center gap-1.5 whitespace-nowrap">
      {props.named ? (
        <span dir="ltr" className="text-muted-foreground">
          {placesOf(note)}
        </span>
      ) : null}
      <span className="font-medium">{note.reason ?? named(note)}</span>
      {note.others.map((other) => (
        <Button
          key={`${other.as} ${other.way ?? ""}`}
          size="compact-sm"
          variant="outline"
          onClick={() => props.onChoose(other)}
        >
          {named(other)}
        </Button>
      ))}
    </div>
  );
}

function moving(command: NonNullable<SheetState["moving"]>, gt: ReturnType<typeof useGT>): string {
  if (command.kind === "move") return gt`Moving cells…`;
  if (!("axis" in command)) return command.kind === "undo" ? gt`Undoing…` : gt`Redoing…`;
  if (command.axis === "row")
    return command.kind === "insert" ? gt`Inserting rows…` : gt`Deleting rows…`;
  return command.kind === "insert" ? gt`Inserting columns…` : gt`Deleting columns…`;
}

const looks = { b: "bold", i: "italic", u: "underline" } as const;
/** Bold, italic and underline, and find, which there is none of yet: in a sheet it must not do something else either. */
function lookKey(event: KeyboardEvent): (typeof looks)[keyof typeof looks] | "find" | undefined {
  const command = isMacPlatform(navigator.platform) ? event.metaKey : event.ctrlKey;
  if (!command || event.shiftKey || event.altKey) return undefined;
  const keys = resolveEventKeys(event);
  if (keys.has("f")) return "find";
  const key = (["b", "i", "u"] as const).find((one) => keys.has(one));
  return key && looks[key];
}

/** Leaves the cursor alone in the field that has this text already. */
function write(field: HTMLTextAreaElement | null, text: string) {
  if (!field) return;
  // A formula reads from the left, also when the first letters in it are a Hebrew sheet's.
  field.dir = text.startsWith("=") ? "ltr" : "auto";
  if (field.value === text) return;
  field.value = text;
  field.setSelectionRange(text.length, text.length);
}

function put(element: HTMLElement | null, at: { left: number; top: number } | undefined) {
  if (!element) return;
  element.style.visibility = at ? "visible" : "hidden";
  if (!at) return;
  element.style.left = `${at.left}px`;
  element.style.top = `${at.top}px`;
}

function frame(element: HTMLElement | null, at: SheetRect | undefined) {
  put(element, at);
  if (!element || !at) return;
  element.style.width = `${at.width}px`;
  element.style.height = `${at.height}px`;
}

const around = (a: CellBox, b: CellBox): CellBox => ({
  top: Math.min(a.top, b.top),
  left: Math.min(a.left, b.left),
  bottom: Math.max(a.bottom, b.bottom),
  right: Math.max(a.right, b.right),
});

/** Whether these are whole rows, whole columns or the whole sheet. */
function wholeLines({ top, left, bottom, right }: CellBox): "row" | "column" | "all" | undefined {
  const rows = left === 0 && right === lastCol;
  const columns = top === 0 && bottom === lastRow;
  if (rows && columns) return "all";
  return rows ? "row" : columns ? "column" : undefined;
}
/** Selects these cells from the first one. The grid holds whole rows and columns from their far end. */
function selectionOf(box: CellBox) {
  const rows = box.left === 0 && box.right === lastCol;
  const columns = box.top === 0 && box.bottom === lastRow;
  return {
    anchor: { row: columns ? lastRow : box.top, col: rows ? lastCol : box.left },
    focus: { row: columns ? 0 : box.bottom, col: rows ? 0 : box.right },
  };
}
/** The columns in place of the rows. */
const turned = ({ top, left, bottom, right }: CellBox): CellBox => ({
  top: left,
  left: top,
  bottom: right,
  right: bottom,
});

const touching = (a: CellBox, b: CellBox) =>
  a.top <= b.bottom && b.top <= a.bottom && a.left <= b.right && b.left <= a.right;

/** The cells between the filled ones and the pointer, on the side it went furthest. */
function beyond(from: CellBox, { row, col }: CellPoint): CellBox | undefined {
  const sides = [
    { by: row - from.bottom, box: { ...from, top: from.bottom + 1, bottom: row } },
    { by: col - from.right, box: { ...from, left: from.right + 1, right: col } },
    { by: from.top - row, box: { ...from, top: row, bottom: from.top - 1 } },
    { by: from.left - col, box: { ...from, left: col, right: from.left - 1 } },
  ];
  const furthest = sides.reduce((most, one) => (one.by > most.by ? one : most));
  return furthest.by > 0 ? furthest.box : undefined;
}
