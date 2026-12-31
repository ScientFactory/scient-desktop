import {
  type Align,
  type CellLook,
  custom,
  general,
  type LookChange,
  type NumberFormat,
  regionalDate,
  regionFromLocale,
  textFormat,
} from "@scientfactory/scient-sheets";
import { useGT } from "gt-react";
import {
  BanIcon,
  BaselineIcon,
  BoldIcon,
  ChevronDownIcon,
  DecimalsArrowLeftIcon,
  DecimalsArrowRightIcon,
  ItalicIcon,
  PaintBucketIcon,
  PaintbrushIcon,
  TextAlignCenterIcon,
  TextAlignEndIcon,
  TextAlignJustifyIcon,
  TextAlignStartIcon,
  UnderlineIcon,
} from "lucide-react";
import {
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
  useState,
  useSyncExternalStore,
} from "react";
import { FileSurfaceAction } from "~/components/files/fileSurfaceChrome";
import { Button } from "~/components/ui/button";
import {
  Menu,
  MenuItemDetail,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuTrigger,
} from "~/components/ui/menu";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { cn } from "~/lib/utils";

import { type SheetDocument, systemLocale } from "./sheetDocument";

interface Tools {
  readonly look: CellLook;
  readonly ready: boolean;
  readonly format: (change: LookChange) => void;
  readonly toggle: (one: "bold" | "italic" | "underline") => void;
  /** Where the focus goes when a menu closes. */
  readonly focus: () => HTMLElement | boolean | null;
}

const plainLook: CellLook = {
  bold: false,
  italic: false,
  underline: false,
  textColor: undefined,
  fillColor: undefined,
  align: undefined,
  number: "general",
};

/** What changes how the selected cells look. Where there is no room for it, one button holds it all. */
export function SheetFormatTools({ editing }: { readonly editing: SheetDocument }) {
  const {
    look = plainLook,
    editable,
    moving,
    grid,
  } = useSyncExternalStore(editing.subscribe, editing.snapshot);
  const gt = useGT();
  const cells = () => editing.snapshot().grid?.root ?? null;
  const ready = editable && !moving && grid !== undefined;
  const tools = {
    look,
    ready,
    format: (change: LookChange) => void editing.format(change),
    toggle: (one: "bold" | "italic" | "underline") => void editing.toggle(one),
  };
  // What is typed next is for the cells.
  const leave = () => cells()?.focus({ preventScroll: true });
  return (
    <>
      <div className="hidden shrink-0 items-center gap-0.5 @min-[52rem]/sheet-tools:flex">
        <FormatControls
          {...tools}
          format={(change) => {
            tools.format(change);
            leave();
          }}
          toggle={(one) => {
            tools.toggle(one);
            leave();
          }}
          focus={cells}
        />
        <Rule />
      </div>
      <div className="shrink-0 @min-[52rem]/sheet-tools:hidden">
        <Popover>
          <SharedTooltipTrigger
            label={gt`Format`}
            render={
              <PopoverTrigger
                render={<Button variant="ghost" size="icon-sm" aria-label={gt`Format`} />}
                disabled={!ready}
              />
            }
          >
            <PaintbrushIcon />
          </SharedTooltipTrigger>
          <PopoverPopup align="start" padding="tight" finalFocus={cells}>
            <div className="flex items-center gap-0.5">
              {/* It stays open for the next one, so its menus give the focus back to it. */}
              <FormatControls {...tools} focus={() => true} />
            </div>
          </PopoverPopup>
        </Popover>
      </div>
    </>
  );
}

const Rule = () => <span aria-hidden className="mx-1 h-4 w-px shrink-0 bg-border" />;

function FormatControls(tools: Tools) {
  const { look, ready, format, toggle } = tools;
  const gt = useGT();
  const press = (label: string, onPress: () => void, icon: ReactNode, pressed?: boolean) => (
    <FileSurfaceAction
      label={label}
      {...(pressed === undefined ? {} : { pressed })}
      disabled={!ready}
      focusableWhenDisabled
      onPress={onPress}
    >
      {icon}
    </FileSurfaceAction>
  );
  return (
    <>
      <NumberMenu {...tools} />
      {press(gt`Fewer decimals`, () => format({ decimals: -1 }), <DecimalsArrowLeftIcon />)}
      {press(gt`More decimals`, () => format({ decimals: 1 }), <DecimalsArrowRightIcon />)}
      <Rule />
      {press(gt`Bold`, () => toggle("bold"), <BoldIcon />, look.bold)}
      {press(gt`Italic`, () => toggle("italic"), <ItalicIcon />, look.italic)}
      {press(gt`Underline`, () => toggle("underline"), <UnderlineIcon />, look.underline)}
      <Rule />
      <ColorMenu
        ready={ready}
        format={format}
        focus={tools.focus}
        label={gt`Text color`}
        none={gt`Automatic`}
        color={look.textColor}
        change={(textColor) => ({ textColor })}
        icon={<BaselineIcon />}
      />
      <ColorMenu
        ready={ready}
        format={format}
        focus={tools.focus}
        label={gt`Fill color`}
        none={gt`No fill`}
        color={look.fillColor}
        change={(fillColor) => ({ fillColor })}
        icon={<PaintBucketIcon />}
      />
      <Rule />
      <AlignMenu {...tools} />
    </>
  );
}

function Trigger({ label, children }: { readonly label: string; readonly children: ReactElement }) {
  return <SharedTooltipTrigger label={label} render={children} />;
}

function NumberMenu({ look, ready, format, focus }: Tools) {
  const gt = useGT();
  const date = regionalDate(regionFromLocale(systemLocale()));
  const names: Readonly<Record<CellLook["number"], string>> = {
    general: gt({ context: "number format" })`General`,
    number: gt({ context: "number format" })`Number`,
    percent: gt`Percent`,
    scientific: gt`Scientific`,
    date: gt`Date`,
    time: gt({ context: "number format" })`Time`,
    datetime: gt`Date and time`,
    duration: gt`Duration`,
    text: gt`Text`,
  };
  const formats: readonly (readonly [CellLook["number"], NumberFormat, string])[] = [
    ["general", general, "1234.5"],
    ["number", { kind: "builtin", id: 4 }, "1,234.50"],
    ["percent", { kind: "builtin", id: 10 }, "12.50%"],
    ["scientific", { kind: "builtin", id: 11 }, "1.23E+03"],
    ["date", custom(date), example(date)],
    ["time", custom("h:mm"), "14:30"],
    ["text", textFormat, "00123"],
  ];
  return (
    <Menu>
      <Trigger label={gt`Number format`}>
        <MenuTrigger
          disabled={!ready}
          render={
            <Button
              variant="ghost"
              size="sm"
              aria-label={gt`Number format: ${{ format: names[look.number] }}`}
              className="w-28 justify-between"
            />
          }
        >
          <span className="truncate">{names[look.number]}</span>
          <ChevronDownIcon className="size-3.5 opacity-60" />
        </MenuTrigger>
      </Trigger>
      <MenuPopup align="start" finalFocus={focus}>
        <MenuRadioGroup
          value={look.number}
          onValueChange={(value) => {
            const chosen = formats.find(([kind]) => kind === value);
            if (chosen) format({ numberFormat: chosen[1] });
          }}
        >
          {formats.map(([kind, , example]) => (
            <MenuRadioItem key={kind} value={kind} closeOnClick>
              <span className="flex min-w-40 items-center justify-between gap-6">
                {names[kind]}
                <MenuItemDetail dir="ltr">{example}</MenuItemDetail>
              </span>
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  );
}

const example = (date: string) =>
  date.replace("yyyy", "2026").replace("mm", "12").replace("dd", "31");

const alignIcons = {
  auto: TextAlignJustifyIcon,
  left: TextAlignStartIcon,
  center: TextAlignCenterIcon,
  right: TextAlignEndIcon,
} as const;

function AlignMenu({ look, ready, format, focus }: Tools) {
  const gt = useGT();
  const names = {
    auto: gt`Automatic`,
    left: gt({ context: "text alignment" })`Left`,
    center: gt({ context: "text alignment" })`Center`,
    right: gt({ context: "text alignment" })`Right`,
  } as const;
  const now = look.align ?? "auto";
  const Now = alignIcons[now];
  const choices: readonly (Align | "auto")[] = ["auto", "left", "center", "right"];
  return (
    <Menu>
      <Trigger label={gt`Alignment`}>
        <MenuTrigger
          disabled={!ready}
          render={<Button variant="ghost" size="icon-sm" aria-label={gt`Alignment`} />}
        >
          {/* Left stays left in a language read from the right. */}
          <Now />
        </MenuTrigger>
      </Trigger>
      <MenuPopup align="start" finalFocus={focus}>
        <MenuRadioGroup
          value={now}
          onValueChange={(value: Align | "auto") =>
            format({ align: value === "auto" ? null : value })
          }
        >
          {choices.map((choice) => {
            const Icon = alignIcons[choice];
            return (
              <MenuRadioItem key={choice} value={choice} closeOnClick>
                <span className="flex items-center gap-2">
                  <Icon className="size-4" />
                  {names[choice]}
                </span>
              </MenuRadioItem>
            );
          })}
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  );
}

// One hue in each column, from light to dark.
const swatches = [
  ["#F2F2F2", "#F8CECC", "#FBE0C8", "#FFF2B3", "#DCEFD0", "#CDECEC", "#D3E4F7", "#E5D9F2"],
  ["#A6A6A6", "#E8605A", "#F0914A", "#FFD633", "#7DBE5A", "#4DB8B8", "#5B9BE0", "#A47BD0"],
  ["#000000", "#B3261E", "#B85410", "#8A6D00", "#3C7A1E", "#1A7575", "#1F5FAD", "#6B3FA0"],
] as const;
const across = swatches[0].length;

function ColorMenu({
  ready,
  format,
  focus,
  label,
  none,
  color,
  change,
  icon,
}: Pick<Tools, "ready" | "format" | "focus"> & {
  readonly label: string;
  /** What it is called to have no color of one's own. */
  readonly none: string;
  readonly color: string | undefined;
  readonly change: (color: string | null) => LookChange;
  readonly icon: ReactNode;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const hues = [
    gt`Gray`,
    gt`Red`,
    gt`Orange`,
    gt`Yellow`,
    gt`Green`,
    gt`Teal`,
    gt`Blue`,
    gt`Purple`,
  ];
  const nameOf = (row: number, column: number) => {
    const hue = hues[column] ?? "";
    if (row === 2 && column === 0) return gt`Black`;
    if (row === 1) return hue;
    return row === 0 ? gt`${{ color: hue }}, light` : gt`${{ color: hue }}, dark`;
  };
  const choose = (next: string | null) => {
    setOpen(false);
    format(change(next));
  };
  const isNow = (one: string) => one.toLowerCase() === color?.toLowerCase();
  const first = Math.max(0, swatches.flat().findIndex(isNow));
  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    const buttons = [...event.currentTarget.querySelectorAll("button")];
    const at = buttons.findIndex((one) => one === event.target);
    const by = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -across, ArrowDown: across }[event.key];
    if (at < 0 || by === undefined) return;
    event.preventDefault();
    buttons[at + by]?.focus();
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Trigger label={label}>
        <PopoverTrigger
          disabled={!ready}
          render={<Button variant="ghost" size="icon-sm" aria-label={label} className="relative" />}
        >
          {icon}
          {color ? (
            <span
              aria-hidden
              className="absolute inset-x-1.5 bottom-0.5 h-0.75 rounded-full ring-1 ring-foreground/20 ring-inset forced-color-adjust-none"
              style={{ background: color }}
            />
          ) : null}
        </PopoverTrigger>
      </Trigger>
      <PopoverPopup align="start" padding="tight" finalFocus={focus}>
        <div className="flex flex-col gap-1">
          <Button variant="ghost" size="sm" className="justify-start" onClick={() => choose(null)}>
            <BanIcon />
            {none}
          </Button>
          <div role="group" aria-label={label} dir="ltr" onKeyDown={move}>
            {swatches.map((row, index) => (
              <div key={row[0]} className="flex">
                {row.map((one, column) => (
                  <button
                    key={one}
                    type="button"
                    tabIndex={index * across + column === first ? 0 : -1}
                    aria-label={nameOf(index, column)}
                    aria-pressed={isNow(one)}
                    onClick={() => choose(one)}
                    className={cn(
                      "flex size-7 items-center justify-center rounded-md outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                      isNow(one) &&
                        "bg-accent forced-colors:outline-2 forced-colors:outline-solid forced-colors:-outline-offset-2",
                    )}
                  >
                    <span
                      className="size-4 rounded-full ring-1 ring-foreground/20 ring-inset forced-color-adjust-none"
                      style={{ background: one }}
                    />
                  </button>
                ))}
              </div>
            ))}
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}
