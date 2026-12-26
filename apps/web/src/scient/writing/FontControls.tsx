import { T, useGT, useMessages } from "gt-react";
import { ChevronDownIcon, RotateCcwIcon } from "lucide-react";
import { type MouseEvent, useRef, useState } from "react";
import { Input } from "~/components/ui/input";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import {
  NumberField,
  NumberFieldDecrement,
  NumberFieldIncrement,
  NumberFieldInput,
} from "~/components/ui/number-field";
import { isElementOfAnyWindow, useOwnerWindow } from "~/lib/ownerWindow";
import {
  FONT_GROUPS,
  FONT_SIZE_MAX,
  FONT_SIZE_MIN,
  FONT_SIZE_PRESETS,
  measureSelectionSize,
  normalizeFontSize,
} from "./fontChoices";
import { FONT_SIZE_STEP } from "./fontTarget";

/**
 * Content of `Text > Font / Size`, identical in both editors: a scrolling list of fonts and a
 * size row. A null value means the document default; a mixed selection leaves the field empty.
 */
export function FontControls(props: {
  readonly family: string | null;
  readonly size: number | null;
  readonly familyMixed?: boolean;
  readonly sizeMixed?: boolean;
  readonly disabled: boolean;
  /** Fonts the document cannot use are listed but disabled, with `unavailableNote` as the reason. */
  readonly isAvailable?: (name: string) => boolean;
  readonly unavailableNote?: string;
  readonly onFamily: (family: string | null) => void;
  readonly onSize: (size: number | null) => void;
  /** Moves every run of the selection by `steps` size steps, each from its own size. */
  readonly onStep: (steps: number) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [open, setOpen] = useState(false);
  const [presetsOpen, setPresetsOpen] = useState(false);
  const [query, setQuery] = useState("");
  // Choosing a preset replaces the size field, which drops a typed number not yet applied: the
  // field would otherwise keep showing it and apply it over the preset on Enter or blur.
  const [sizeField, setSizeField] = useState(0);
  const refocusSize = useRef(false);
  const ownerWindow = useOwnerWindow();
  // The size drawn when the text has no explicit size, measured while the selection is still in the page.
  const [defaultSize, setDefaultSize] = useState(() =>
    props.size === null ? measureSelectionSize(ownerWindow) : null,
  );
  const shownSize = props.sizeMixed ? null : (props.size ?? defaultSize);
  const needle = query.trim().toLowerCase();
  const groups = FONT_GROUPS.map((group) => ({
    ...group,
    fonts: group.fonts.filter((font) => font.name.toLowerCase().includes(needle)),
  })).filter((group) => group.fonts.length > 0);
  // A choice keeps the panel and its list open, so the result can be seen and another tried.
  const choose = (family: string | null) => props.onFamily(family);
  const chooseSize = (size: number) => {
    refocusSize.current =
      ownerWindow.document.activeElement?.hasAttribute("data-font-size-input") ?? false;
    setSizeField((field) => field + 1);
    props.onSize(size);
  };
  return (
    <div
      className="grid w-48 gap-2 p-2 text-sm"
      data-keybinding-capture=""
      onKeyDown={(event) => {
        if (event.key === "Escape") return;
        event.stopPropagation();
        // The number field only commits on blur, so Enter blurs it (which applies the size), then
        // takes focus back so the panel stays open.
        if (
          event.key === "Enter" &&
          isElementOfAnyWindow(event.target) &&
          event.target.hasAttribute("data-font-size-input")
        ) {
          // Without this, Enter would also reach the editor and replace the selected text.
          event.preventDefault();
          const input = event.target as HTMLInputElement;
          input.blur();
          input.focus();
        }
      }}
    >
      <div className="grid gap-1.5">
        <button
          type="button"
          aria-expanded={open}
          disabled={props.disabled}
          // The name uses the interface font, so the button keeps its width; the list shows each face.
          className="flex h-8 w-full min-w-0 items-center justify-between gap-2 rounded-md border border-input px-2 text-start hover:bg-accent disabled:opacity-50"
          onClick={() => setOpen(!open)}
        >
          <span className="min-w-0 truncate">
            {props.familyMixed ? gt`Mixed fonts` : (props.family ?? gt`Default font`)}
          </span>
          <ChevronDownIcon className="size-4 shrink-0 text-foreground/70" />
        </button>
        {open && (
          <>
            <Input
              size="sm"
              type="search"
              aria-label={gt`Search fonts`}
              placeholder={gt`Search fonts`}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <div
              className="max-h-52 overflow-y-auto"
              role="listbox"
              aria-label={gt({ context: "font family" })`Font`}
            >
              <FontOption
                label={gt`Default font`}
                selected={props.family === null && !props.familyMixed}
                disabled={props.disabled}
                onSelect={() => choose(null)}
              />
              {groups.map((group) => (
                <div key={group.category}>
                  <div className="px-2 pt-2 pb-0.5 text-xs text-foreground/70">
                    {messages(group.label)}
                  </div>
                  {group.fonts.map((font) => (
                    <FontOption
                      key={font.name}
                      label={font.name}
                      css={font.css}
                      selected={props.family === font.name}
                      disabled={props.disabled || props.isAvailable?.(font.name) === false}
                      note={
                        props.isAvailable?.(font.name) === false ? props.unavailableNote : undefined
                      }
                      onSelect={() => choose(font.name)}
                    />
                  ))}
                </div>
              ))}
            </div>
          </>
        )}
      </div>
      <div
        className="grid gap-1.5"
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setPresetsOpen(false);
        }}
      >
        <span className="text-xs text-foreground/70">
          <T>Size (pt)</T>
        </span>
        <NumberField
          key={sizeField}
          size="sm"
          variant="compact"
          min={FONT_SIZE_MIN}
          max={FONT_SIZE_MAX}
          step={FONT_SIZE_STEP}
          disabled={props.disabled}
          value={shownSize}
          format={{ maximumFractionDigits: 2 }}
          onValueChange={(_value, details) => {
            // Buttons and arrow keys step each run of the selection from its own size; typing
            // a number sets one size. Alt steps 0.5 pt and Shift 10 pt, as the field would.
            const direction =
              details.reason === "increment-press"
                ? 1
                : details.reason === "decrement-press"
                  ? -1
                  : details.reason === "keyboard" && "key" in details.event
                    ? ({ ArrowUp: 1, ArrowDown: -1 }[details.event.key] ?? 0)
                    : 0;
            if (direction === 0) return;
            details.cancel();
            const event = details.event as { altKey?: boolean; shiftKey?: boolean } | undefined;
            props.onStep(direction * (event?.altKey ? 0.5 : event?.shiftKey ? 10 : 1));
          }}
          onValueCommitted={(value) => {
            // A step commits the unchanged value too; only a new number sets one size.
            const size = value === null ? null : normalizeFontSize(value);
            if (size !== null && size !== shownSize) props.onSize(size);
          }}
        >
          <NumberFieldDecrement aria-label={gt({ context: "font size" })`Smaller`} />
          <NumberFieldInput
            aria-label={gt`Font size in points`}
            aria-expanded={presetsOpen}
            data-font-size-input=""
            ref={(input) => {
              if (input === null || !refocusSize.current) return;
              refocusSize.current = false;
              input.focus();
            }}
            onClick={() => setPresetsOpen(true)}
          />
          <NumberFieldIncrement aria-label={gt({ context: "font size" })`Larger`} />
          {/* An icon keeps the row on one line in every language; its name is the label and tooltip. */}
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  disabled={props.disabled || (props.size === null && !props.sizeMixed)}
                  aria-label={gt`Default size`}
                  className="ms-auto flex h-6.5 w-5 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:bg-accent focus-visible:text-foreground disabled:opacity-50"
                  onClick={() => {
                    props.onSize(null);
                    requestAnimationFrame(() => setDefaultSize(measureSelectionSize(ownerWindow)));
                  }}
                >
                  <RotateCcwIcon className="size-3" />
                </button>
              }
            />
            <TooltipPopup side="top">{gt`Default size`}</TooltipPopup>
          </Tooltip>
        </NumberField>
        {presetsOpen && (
          <div className="max-h-40 overflow-y-auto" role="listbox" aria-label={gt`Font size`}>
            {FONT_SIZE_PRESETS.map((size) => (
              <FontOption
                key={size}
                label={String(size)}
                selected={shownSize === size}
                disabled={props.disabled}
                // The field keeps focus, so its own commit on blur does not undo the choice.
                onMouseDown={(event) => event.preventDefault()}
                onSelect={() => chooseSize(size)}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function FontOption(props: {
  readonly label: string;
  readonly css?: string;
  readonly note?: string | undefined;
  readonly selected: boolean;
  readonly disabled: boolean;
  readonly onMouseDown?: (event: MouseEvent) => void;
  readonly onSelect: () => void;
}) {
  return (
    <button
      type="button"
      role="option"
      aria-selected={props.selected}
      disabled={props.disabled}
      className="flex w-full items-center justify-between gap-3 rounded-md px-2 py-1.5 text-start hover:bg-accent aria-selected:bg-accent disabled:opacity-50"
      style={props.css === undefined ? undefined : { fontFamily: props.css }}
      onMouseDown={props.onMouseDown}
      onClick={props.onSelect}
    >
      <span>{props.label}</span>
      {props.selected && (
        <span className="font-sans text-xs text-foreground/70">
          <T context="the font or size in use">current</T>
        </span>
      )}
      {props.note !== undefined && (
        <span className="font-sans text-xs text-foreground/70">{props.note}</span>
      )}
    </button>
  );
}
