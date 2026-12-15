import { msg, T, useGT, useMessages } from "gt-react";
import {
  type ComponentProps,
  type Ref,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Popover, PopoverPopup } from "~/components/ui/popover";
import { observeResize } from "~/lib/observeResize";
import { ScientTooltip } from "~/scient/presentation/ScientTooltip";
import { matchingMathCommands, MATH_GROUP_LABELS } from "./catalog";
import type { MathInputController } from "./controller";
import { MATRIX_ENVIRONMENTS, type MatrixEnvironment } from "./matrix";
import {
  commandKeys,
  getKeyboardPreferences,
  subscribeKeyboardPreferences,
} from "../../keyboard/preferences";
import { labelKeys } from "../../keyboard/keys";
import "./math-input.css";

const MATRIX_ACTION_LABELS = {
  addRow: msg("add Row"),
  deleteRow: msg("delete Row"),
  addColumn: msg("add Column"),
  deleteColumn: msg("delete Column"),
} as const;

/** Scrolls the palette so its focused control shows, also as the palette shrinks with its panel. */
function revealFocused(palette: HTMLElement) {
  const focused = document.activeElement;
  if (!(focused instanceof HTMLElement) || !palette.contains(focused)) return;
  const box = palette.getBoundingClientRect();
  const control = focused.getBoundingClientRect();
  if (control.bottom > box.bottom) palette.scrollTop += control.bottom - box.bottom;
  else if (control.top < box.top) palette.scrollTop -= box.top - control.top;
}

function keepFocusedInView(palette: HTMLElement | null) {
  return palette ? observeResize(palette, () => revealFocused(palette)) : undefined;
}

/**
 * The math palette. With `anchor`, it has no button of its own and opens next
 * to that element (a Math menu in the bar, for example) or at the caret.
 */
export function MathInputTools({
  controller,
  anchor,
  atCaret = false,
  boundary,
  popupRef,
  targetLost = false,
}: {
  readonly controller: MathInputController;
  readonly anchor?: ComponentProps<typeof PopoverPopup>["anchor"];
  /** `anchor` is the caret: open centred on it, above or below its line, never beside it. */
  readonly atCaret?: boolean;
  /** The area the palette stays inside, such as the document under the caret. */
  readonly boundary?: Element | undefined;
  /** The palette's popup element, for an anchor that keeps room for it. */
  readonly popupRef?: Ref<HTMLDivElement>;
  /** An edit changed the text the palette works on: it stays open but inserts nothing. */
  readonly targetLost?: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const panel = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );
  const [rows, setRows] = useState(2);
  const [columns, setColumns] = useState(2);
  const [environment, setEnvironment] = useState<MatrixEnvironment>("pmatrix");
  useSyncExternalStore(
    subscribeKeyboardPreferences,
    getKeyboardPreferences,
    getKeyboardPreferences,
  );
  const shortcutLabel = (id: string) =>
    commandKeys(id)
      .map((keys) => labelKeys(keys))
      .join(" / ");
  const [error, setError] = useState("");
  const searchInput = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const symbols = useRef<HTMLSpanElement>(null);
  const matches = matchingMathCommands(panel.query, messages);
  const run = (id: string) => {
    if (targetLost) return;
    if (controller.execute(id)) controller.close();
    else setError(gt`This command is unavailable at the current selection.`);
  };
  return (
    <span className="scient-math-tools" data-scient-math-tools="true" contentEditable={false}>
      {panel.sequenceHint ? (
        <span role="status" className="text-xs text-muted-foreground">
          {panel.sequenceHint}
        </span>
      ) : null}
      {/* At the caret the keyboard opens it; a button of its own would move the text below. */}
      {anchor || atCaret ? null : (
        <ScientTooltip
          content={
            gt`Math and symbols` +
            (shortcutLabel("math.palette") ? " (" + shortcutLabel("math.palette") + ")" : "")
          }
        >
          <button
            ref={trigger}
            type="button"
            aria-label={gt`Insert math or symbol`}
            aria-expanded={panel.open}
            aria-controls={panel.open ? panelId : undefined}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              setError("");

              if (panel.open) controller.close();
              else controller.open();
            }}
          >
            Ω
          </button>
        </ScientTooltip>
      )}
      <Popover
        open={panel.open}
        onOpenChange={(open, details) => {
          if (!open)
            controller.close(details.reason !== "outside-press" && details.reason !== "focus-out");
        }}
      >
        {panel.open ? (
          <PopoverPopup
            ref={popupRef}
            anchor={anchor ?? trigger}
            collisionBoundary={boundary}
            align={atCaret ? "center" : "start"}
            collisionAvoidance={atCaret ? { fallbackAxisSide: "none" } : undefined}
            padding="none"
            initialFocus={searchInput}
            finalFocus={false}
            data-keybinding-capture=""
            data-scient-math-tools="true"
            aria-label={gt`Math and symbols`}
          >
            <span
              ref={keepFocusedInView}
              id={panelId}
              className="scient-math-palette"
              onFocus={(event) => revealFocused(event.currentTarget)}
              data-at-caret={atCaret || undefined}
              onKeyDown={(event) => {
                event.stopPropagation();
                if (event.key === "Escape") {
                  event.preventDefault();
                  controller.close();
                }
              }}
            >
              <span className="scient-math-palette-heading">
                <strong>
                  <T>Math and symbols</T>
                </strong>
                <button
                  type="button"
                  aria-label={gt`Close math palette`}
                  onClick={() => controller.close()}
                >
                  ×
                </button>
              </span>
              <span className="scient-math-palette-actions">
                <button type="button" disabled={targetLost} onClick={() => run("math.inline")}>
                  <T>Inline equation</T>
                </button>
                <button type="button" disabled={targetLost} onClick={() => run("math.display")}>
                  <T>Display equation</T>
                </button>
                <button type="button" disabled={targetLost} onClick={() => run("math.fraction")}>
                  <T>Fraction</T>
                </button>
                <button type="button" disabled={targetLost} onClick={() => run("math.sqrt")}>
                  √
                </button>
              </span>
              <input
                ref={searchInput}
                aria-label={gt`Find a math symbol or command`}
                placeholder={gt`Search: alpha, fraction, arrow…`}
                value={panel.query}
                onChange={(event) => controller.search(event.target.value)}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing) return;
                  if (event.key === "Enter" && matches[0]) {
                    event.preventDefault();
                    run(matches[0].id);
                  } else if (event.key === "ArrowDown") {
                    event.preventDefault();
                    symbols.current?.querySelector<HTMLButtonElement>("button")?.focus();
                  }
                }}
              />
              <span
                ref={symbols}
                className="scient-math-symbols"
                onKeyDown={(event) => {
                  if (!["ArrowRight", "ArrowLeft", "ArrowUp", "ArrowDown"].includes(event.key))
                    return;
                  const buttons = [
                    ...event.currentTarget.querySelectorAll<HTMLButtonElement>("button"),
                  ];
                  const index = buttons.indexOf(event.target as HTMLButtonElement);
                  if (index < 0) return;
                  event.preventDefault();
                  const next =
                    index +
                    (event.key === "ArrowRight"
                      ? 1
                      : event.key === "ArrowLeft"
                        ? -1
                        : event.key === "ArrowDown"
                          ? 3
                          : -3);
                  if (next < 0) searchInput.current?.focus();
                  else buttons[Math.min(next, buttons.length - 1)]?.focus();
                }}
              >
                {matches.map((command) => {
                  const group = messages(MATH_GROUP_LABELS[command.group]);
                  const label = messages(command.label);
                  const shortcut = shortcutLabel(command.id);
                  return (
                    <ScientTooltip
                      key={command.id}
                      content={`${group}: ${label}${shortcut ? " · " + shortcut : ""}`}
                    >
                      <button type="button" disabled={targetLost} onClick={() => run(command.id)}>
                        {label}
                      </button>
                    </ScientTooltip>
                  );
                })}
              </span>
              <span className="scient-math-matrix-picker">
                <label>
                  <T>Matrix</T>{" "}
                  <select
                    aria-label={gt`Matrix style`}
                    value={environment}
                    onChange={(event) => setEnvironment(event.target.value as MatrixEnvironment)}
                  >
                    {MATRIX_ENVIRONMENTS.map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  <T>Rows</T>{" "}
                  <input
                    aria-label={gt`Matrix rows`}
                    type="number"
                    min={1}
                    max={20}
                    value={rows}
                    onChange={(event) => setRows(Number(event.target.value))}
                  />
                </label>
                <label>
                  <T>Columns</T>{" "}
                  <input
                    aria-label={gt`Matrix columns`}
                    type="number"
                    min={1}
                    max={20}
                    value={environment === "cases" || environment === "aligned" ? 2 : columns}
                    disabled={environment === "cases" || environment === "aligned"}
                    onChange={(event) => setColumns(Number(event.target.value))}
                  />
                </label>
                <button
                  type="button"
                  disabled={targetLost}
                  onClick={() => {
                    if (
                      controller.matrix(
                        environment,
                        rows,
                        environment === "cases" || environment === "aligned" ? 2 : columns,
                      )
                    )
                      controller.close();
                    else
                      setError(
                        gt`Use whole dimensions from 1 to 20 and place the caret in an editable equation or paragraph.`,
                      );
                  }}
                >
                  <T>Insert matrix</T>
                </button>
              </span>
              <span className="scient-math-palette-actions">
                {(["addRow", "deleteRow", "addColumn", "deleteColumn"] as const).map((action) => (
                  <button
                    type="button"
                    key={action}
                    disabled={targetLost}
                    onClick={() => {
                      if (controller.execute(`math.matrix.${action}`)) controller.close();
                      else setError(gt`Place the caret inside a supported matrix cell first.`);
                    }}
                  >
                    {messages(MATRIX_ACTION_LABELS[action])}
                  </button>
                ))}
              </span>
              <span className="text-xs">
                <T>Customize in Settings → Shortcuts → Math.</T>
              </span>
              {error || panel.notice ? (
                <span role="status">{panel.notice ? messages(panel.notice) : error}</span>
              ) : null}
            </span>
          </PopoverPopup>
        ) : null}
      </Popover>
    </span>
  );
}
