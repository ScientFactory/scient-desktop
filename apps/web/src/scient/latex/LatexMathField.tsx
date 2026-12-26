import { LATEX_DRAG_DISTANCE } from "./latexObjectSelection";
import { focusAdmittedMathField } from "./mathFieldAdmissionFocus";
import { attachShortcutHost } from "../keyboard/host";
import { getKeyboardPreferences, subscribeKeyboardPreferences } from "../keyboard/preferences";
import { mathCommand } from "../math/input/catalog";
import { MathfieldElement, type MacroDictionary } from "mathlive";
import { readLocalApi } from "~/localApi";
import { showContextMenuFallback } from "~/contextMenuFallback";
import { toastManager } from "~/components/ui/toast";
import { namedClipboardTarget, writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import { observeMathFieldReadiness } from "./mathFieldReadiness";
import {
  MATH_FORMATTING_ARGUMENTS,
  enterMathArgument,
  installMathFormattingScopes,
  mathTextFormatActive,
  mathTextFormattingInput,
  mathTextFormattingSource,
  toggleMathTextFormat,
  type MathTextFormat,
} from "./mathTextFormatting";
import {
  forwardRef,
  useContext,
  useEffect,
  useEffectEvent,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
} from "react";
import { LatexDraftContext, restoredLatexFieldDraft } from "./LatexTextField";
import { afterEditorPaint } from "./afterEditorPaint";
import { createEditorBackgroundTask } from "./editorBackgroundTask";
import { scheduleMathFieldMount } from "./mathFieldMountQueue";
import { observeMathReadingPriority } from "./mathReadingPriority";
import { retainMathField } from "./mathFieldPool";
import { mathBookmark, type MathBookmark, type MathEditSelection } from "./mathFieldHistory";
import { captureMathField, restoreMathField, type MathFieldSnapshot } from "./mathFieldSnapshot";
import { observeResize } from "~/lib/observeResize";
import { liveEnabled } from "./scientTeXSchedule";
import { refreshMathFieldAccessibleLabel } from "./mathFieldAccessibility";
import {
  installMathReadingPreview,
  mathReadingPreview,
  mathReadingPreviewContextId,
} from "./mathReadingPreview";
import { createLatexFieldJournal } from "./latexFieldJournal";
import "mathlive/fonts.css";
import { installMathEditingGuides } from "./mathEditingGuides";
import { installMathMatrixSpacing } from "./mathMatrixSpacing";
import { editableMathMacros, installMathMacroEditing, lockedMathMacros } from "./mathMacroEditing";
import { mathSymbolMacros } from "./mathSymbolPresentation";
import { LatexDocumentMathContext } from "./LatexDocumentMathContext";
import { LatexCommandContext } from "./LatexCompletionContext";
import { latexColorCss } from "./latexColorBoxes";
import { mathLiveFontDeclarations } from "./mathLiveFontDeclarations";
import { installMathCommandCompletion } from "./mathLiveCommandCompletion";
import { installLatexMathViewport } from "./latexMathViewport";
import { installMathSelectionSession } from "./mathSelectionSession";
import type { LatexKeptRuns } from "./latexEditRanges";
import {
  latexMathTokenKeys,
  mathFieldKeptAfter,
  mathFieldKeptFrom,
  type MathFieldInput,
  type MathFieldKept,
} from "./latexMathFieldEdit";
import { mathFieldTopIsDisplay, mathInputPlace } from "./mathFieldInputPlace";
import {
  latexSelectionCommand,
  runLatexSelectionCommand,
  readLatexSelection,
  retainLatexSelection,
} from "./latexSelectionSession";
import {
  createMathSelectionGeometry,
  applyMathSelection,
  prepareMathPointerSelection,
  setMathPointerPosition,
  mathArrayContext,
  mathStructureCommandReason,
  type MathArrayContext,
  type MathStructureCommand,
  restoreMathFieldValue,
  clearMathRectangle,
  splitMathRow,
  unwrapEmptyMathCell,
  mathFieldIsEmpty,
  firstMathCell,
  mathCellRectangle,
  mathLeftCellBoundary,
  mathRightCellBoundary,
  mathEditingScopes,
  mathSelectionAtOffset,
  mathSelectionPoint,
  mathSelectionEndpoints,
  mathSelectionRevision,
  mathHorizontalSelectionTarget,
  mathSelectionWrapReason,
  moveMathSlot,
  mathVerticalTarget,
  resolveMathDragSelection,
  selectMathRectangle,
  type MathCellSelection,
  type MathRectangleSelection,
  type MathSelectionGeometry,
  type MathSelectionPoint,
} from "./mathLiveSelection";
import { msg } from "gt-react";
import { m } from "~/scient/bidi/englishInterfaceMessages";

// Vite packages fonts alongside the renderer; no CDN or network math service.
MathfieldElement.fontsDirectory = null;
MathfieldElement.soundsDirectory = null;
MathfieldElement.computeEngine = null;

export interface LatexMathFieldHandle {
  readonly focus: () => void;
  readonly flush: () => boolean;
  readonly syncHistory: (value: string) => void;
  readonly getSource: () => string;
  readonly isEmpty: () => boolean;
  readonly clearSelection: () => void;
  readonly cancelPointerSelection: () => void;
  readonly insert: (latex: string) => void;
  readonly toggleTextFormat: (format: MathTextFormat) => boolean;
  readonly textFormatActive: (format: MathTextFormat) => boolean;
  readonly command: (
    command:
      | "moveToSuperscript"
      | "moveToSubscript"
      | "addRowAfter"
      | "addColumnAfter"
      | "removeRow"
      | "removeColumn"
      | "undo"
      | "redo",
  ) => boolean;
}

/** `try`/`finally` outside the component, where the React Compiler cannot follow it. */
function runWithCleanup(body: () => void, cleanup: () => void) {
  try {
    body();
  } finally {
    cleanup();
  }
}

export const LatexMathField = forwardRef<
  LatexMathFieldHandle,
  {
    readonly value: string;
    readonly draftKey?: string;
    readonly disabled: boolean;
    readonly display: boolean;
    readonly editing?: boolean;
    /**
     * `baseline` is the field's own spelling of the acknowledged value, so the owner can tell
     * the user's edit apart from MathLive's normalization of untouched source.
     */
    readonly onChange: (
      value: string,
      baseline: string,
      /** The runs of `baseline`'s tokens the user's inputs kept, when known. */
      kept: LatexKeptRuns | null,
      selection?: MathEditSelection,
    ) => { readonly accepted: boolean; readonly value: string };
    readonly historySelection?: (
      field: MathfieldElement,
      signature: string,
    ) => MathfieldElement["selection"] | undefined;
    readonly onFocus: () => void;
    readonly onContextChange?: (context: MathArrayContext | null) => void;
    readonly onFormattingChange?: (state: string) => void;
    readonly structureDisabledReason?: string | null | undefined;
    readonly onExit: (direction: -1 | 1, escape?: boolean) => void;
    readonly onExtendOutside: (direction: -1 | 1) => boolean;
    readonly onUndo: (redo: boolean) => boolean;
    readonly onRemoveEmpty: (direction: -1 | 1) => boolean | void;
    readonly onShortcut: (command: string) => boolean;
    readonly onShortcutHint: (text: string) => void;
    readonly formatCopiedMath: (tex: string) => string;
    readonly parsePastedMath: (source: string) => string | null;
  }
>(function LatexMathField(
  {
    value,
    draftKey,
    disabled,
    display,
    editing,
    historySelection,
    onChange,
    onFocus,
    onContextChange,
    onFormattingChange,
    structureDisabledReason,
    onExit,
    onExtendOutside,
    onUndo,
    onRemoveEmpty,
    onShortcut,
    onShortcutHint,
    formatCopiedMath,
    parsePastedMath,
  },
  forwardedRef,
) {
  const host = useRef<HTMLSpanElement>(null);
  const preview = useRef<HTMLSpanElement>(null);
  const renderPreview = useRef<() => void>(() => {});
  const field = useRef<MathfieldElement | null>(null);
  const suspended = useRef<
    { source: string; signature: string; display: boolean; state: MathFieldSnapshot } | undefined
  >(undefined);
  const mountField = useRef<() => void>(() => {});
  const viewport = useRef<ReturnType<typeof installLatexMathViewport> | null>(null);
  const viewportEditing = useRef(editing);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pushes editing state into the imperative math viewport controller
  useLayoutEffect(() => {
    viewportEditing.current = editing;
    viewport.current?.setEditing(Boolean(display && editing && !disabled));
  }, [display, editing, disabled]);
  const documentMacros = useContext(LatexDocumentMathContext);
  const commandContext = useContext(LatexCommandContext);
  const completionContext = useRef(commandContext);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps a ref mirroring the command context for the math field to read
  useLayoutEffect(() => {
    completionContext.current = commandContext;
  }, [commandContext]);
  const initialMacros = useRef(documentMacros);
  const currentConfiguration = useRef({ value, display, disabled });
  const baseMacros = useRef<MacroDictionary>({});
  const appliedMacroSignature = useRef("");
  const editStart = useRef<MathBookmark | null>(null);
  const takeSelection = useRef(historySelection);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Expose the committed selection to MathLive history.
  useLayoutEffect(() => {
    takeSelection.current = historySelection;
  }, [historySelection]);
  const displayMode = useRef(display);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps refs mirroring macros and configuration for the imperative math field to read
  useLayoutEffect(() => {
    initialMacros.current = documentMacros;
    currentConfiguration.current = { value, display, disabled };
    displayMode.current = display;
  }, [documentMacros, value, display, disabled]);
  const flush = useRef<() => boolean>(() => true);
  const clearSelection = useRef<() => void>(() => {});
  const withInsertionSelection = useRef<(insert: () => void) => void>((insert) => insert());
  const cancelPointerSelection = useRef<() => void>(() => {});
  const lastAcknowledged = useRef(value);
  /** The field's serialization of `lastAcknowledged`, read when that value was loaded. */
  const baseline = useRef(value);
  const dirty = useRef(false);
  /** What the inputs since the last publication kept; null before the first one. */
  const edits = useRef<MathFieldKept | null>(null);
  const fieldSource = (math: MathfieldElement, from = 0, to?: number) =>
    mathTextFormattingSource(
      from === 0 && to === undefined && mathFieldTopIsDisplay(math)
        ? math.getValue("latex-without-placeholders")
        : math.getValue(from, to ?? math.lastOffset, "latex-without-placeholders"),
      initialMacros.current,
      completionContext.current.source,
      currentConfiguration.current.value,
    );
  const syncValue = useRef<(next: string) => void>(() => {});
  const journalKey = useRef(draftKey);
  // An in-place rename moves where drafts are kept. A field with unsaved input
  // keeps its key until that input is published (a rename waits for it anyway).
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the draft journal key stable until unsaved input is published
  useLayoutEffect(() => {
    if (!dirty.current) journalKey.current = draftKey;
  }, [draftKey]);
  const { reportDraft } = useContext(LatexDraftContext);
  const draftId = useId();
  const change = useRef(onChange);
  const focus = useRef(onFocus);
  const contextChange = useRef(onContextChange);
  const formatChange = useRef(onFormattingChange);
  const refreshFormatting = useRef<() => void>(() => {});
  const structureRestriction = useRef(structureDisabledReason);
  const exit = useRef(onExit);
  const extendOutside = useRef(onExtendOutside);
  const undo = useRef(onUndo);
  const removeEmpty = useRef(onRemoveEmpty);
  const shortcut = useRef(onShortcut);
  const shortcutHint = useRef(onShortcutHint);
  const copyFormat = useRef(formatCopiedMath);
  const parseMathClipboard = useRef(parsePastedMath);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps refs mirroring event callbacks for the imperative math field to call
  useLayoutEffect(() => {
    change.current = onChange;
    focus.current = onFocus;
    contextChange.current = onContextChange;
    formatChange.current = onFormattingChange;
    structureRestriction.current = structureDisabledReason;
    exit.current = onExit;
    extendOutside.current = onExtendOutside;
    undo.current = onUndo;
    removeEmpty.current = onRemoveEmpty;
    shortcut.current = onShortcut;
    shortcutHint.current = onShortcutHint;
    copyFormat.current = formatCopiedMath;
    parseMathClipboard.current = parsePastedMath;
  }, [
    onChange,
    onFocus,
    onContextChange,
    onFormattingChange,
    structureDisabledReason,
    onExit,
    onExtendOutside,
    onUndo,
    onRemoveEmpty,
    onShortcut,
    onShortcutHint,
    formatCopiedMath,
    parsePastedMath,
  ]);
  useImperativeHandle(
    forwardedRef,
    () => ({
      focus: () => {
        mountField.current();
        // Passive-node admission initializes this field behind reading ink.
        // Defer focus until publication so hidden input cannot take the
        // original click or receive typing before its visible handoff.
        const math = field.current;
        if (!math || math.closest("[data-math-editor-staging]")) return;
        // Undo can reactivate a retained field just before the user clicks a
        // different formula. Protect the newer receiver from MathLive's second
        // (delayed) focus in exactly the same way as first-time admission.
        const editor = math.closest<HTMLElement>(".scient-latex-visual-document");
        if (editor) {
          focusAdmittedMathField(math, editor);
          return;
        }
        math.focus();
        // MathLive moves focus into its input 60 ms after focus(), and not at all while it
        // still believes it has focus (another field took focus without a blur it saw, as
        // the formula's LaTeX code field does): the next keys must reach the formula now.
        math.shadowRoot
          ?.querySelector<HTMLElement>(".ML__keyboard-sink")
          ?.focus({ preventScroll: true });
      },
      flush: () => {
        // Unopened reading previews have no input to publish. A document save
        // must never initialize every formula just to ask whether it is dirty.
        return flush.current();
      },
      syncHistory: (next) => {
        // A key and Undo can commit in one React batch. In that case the
        // value prop never changes, but the native field already did.
        if (field.current && !dirty.current && field.current.mode !== "latex")
          syncValue.current(next);
      },
      getSource: () =>
        field.current && (dirty.current || field.current.mode === "latex")
          ? mathTextFormattingSource(
              field.current.getValue("latex-without-placeholders"),
              initialMacros.current,
              completionContext.current.source,
              currentConfiguration.current.value,
            )
          : lastAcknowledged.current,
      isEmpty: () => {
        mountField.current();
        return Boolean(field.current && mathFieldIsEmpty(field.current));
      },
      clearSelection: () => clearSelection.current(),
      cancelPointerSelection: () => cancelPointerSelection.current(),
      toggleTextFormat: (format) => {
        mountField.current();
        const math = field.current;
        if (!math || math.readOnly || math.mode === "latex") return false;
        toggleMathTextFormat(math, format);
        refreshFormatting.current();
        math.focus();
        return flush.current();
      },
      textFormatActive: (format) => {
        const math = field.current;
        return Boolean(math && math.mode !== "latex" && mathTextFormatActive(math, format));
      },
      command: (command) => {
        mountField.current();
        const math = field.current;
        if (!math || math.readOnly) return false;
        if (["addRowAfter", "removeRow", "addColumnAfter", "removeColumn"].includes(command)) {
          const reason =
            structureRestriction.current ??
            mathStructureCommandReason(mathArrayContext(math), command as MathStructureCommand);
          if (reason) {
            shortcutHint.current(reason);
            return false;
          }
        }
        math.focus();
        if ((command === "undo" || command === "redo") && undo.current(command === "redo"))
          return true;
        return math.executeCommand(command);
      },
      insert: (latex) => {
        mountField.current();
        const math = field.current;
        if (!math || math.readOnly) return;
        const command = /^\\([A-Za-z]+)(?:\{(?:#0|#\?)?\})?$/u.exec(latex.trim())?.[1];
        const formatting =
          command &&
          Object.hasOwn(MATH_FORMATTING_ARGUMENTS, command) &&
          !Object.hasOwn(initialMacros.current, command)
            ? MATH_FORMATTING_ARGUMENTS[command]
            : undefined;
        const insertion = formatting ? `\\${command}{#0}` : latex;
        const selectedSource = math.getValue(math.selection, "latex-without-placeholders").trim();
        const emptyArgument = formatting && !selectedSource;
        const reason = insertion.includes("#0") ? mathSelectionWrapReason(math) : null;
        if (reason) {
          shortcutHint.current(reason);
          return;
        }
        // Empty automatic brackets use the same native empty body produced by
        // deleting their contents. A placeholder would enlarge the delimiters.
        const input =
          !selectedSource && /^\\(?:left|mleft)\b/u.test(insertion.trim())
            ? insertion.replaceAll("#0", "")
            : insertion;
        withInsertionSelection.current(() => {
          math.insert(
            mathTextFormattingInput(mathLiveFontDeclarations(input), initialMacros.current),
            {
              focus: true,
              format: "latex",
              insertionMode: "replaceSelection",
              selectionMode: "placeholder",
              ...(formatting ? { mode: "math" as const } : {}),
            },
          );
          if (formatting === "text" && emptyArgument) math.executeCommand(["switchMode", "text"]);
          enterMathArgument(math);
        });
      },
    }),
    [],
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- owns the MathLive mathfield element mounted into the container DOM node until unmount
  useEffect(() => {
    const container = host.current;
    if (!container) return;
    const stopObserving = observeMathReadingPriority(container);
    let frame = 0;
    let dispose: (() => void) | undefined;
    let queued: ReturnType<typeof scheduleMathFieldMount> | undefined;
    let cancelPreview: (() => void) | undefined;
    let previewConfiguration = "";
    let previewPending = false;
    const initialize = () => {
      let lease: ReturnType<typeof retainMathField> | undefined;
      cancelPreview?.();
      previewPending = false;
      if (preview.current) preview.current.hidden = true;
      const math = new MathfieldElement();
      // MathLive infers this from user-select at connection time. A staged
      // selected atom can inherit user-select:none, which otherwise leaves
      // its shadow keyboard sink without a native editing host after reveal.
      math.contentEditable = "true";
      math.id = `scient-latex-math-${draftId}`;
      container.append(math);
      const mathViewport = installLatexMathViewport(math, container);
      viewport.current = mathViewport;
      mathViewport.setEditing(
        Boolean(
          currentConfiguration.current.display &&
          viewportEditing.current &&
          !currentConfiguration.current.disabled,
        ),
      );
      const commandCompletion = installMathCommandCompletion(
        math,
        (command) => Object.hasOwn(initialMacros.current, command.slice(1)),
        () => ({ ...completionContext.current, macros: initialMacros.current }),
      );
      const removeEditingGuides = installMathEditingGuides(math);
      const removeMatrixSpacing = installMathMatrixSpacing(
        math,
        () => currentConfiguration.current.display,
      );
      const macroEditing = installMathMacroEditing(math);
      const formattingScopes = installMathFormattingScopes(math);
      // Use native caret placement and command completion inside the formula.
      // Scient supplies the surrounding toolbar instead of a second menu/keyboard.
      // MathLive's option setters require the custom element to be connected.
      math.readOnly = currentConfiguration.current.disabled;
      math.defaultMode = currentConfiguration.current.display ? "math" : "inline-math";
      math.setAttribute(
        "aria-label",
        currentConfiguration.current.display
          ? m(msg("Display equation"))
          : m(msg("Inline equation")),
      );
      math.mathVirtualKeyboardPolicy = "manual";
      math.popoverPolicy = "auto";
      math.environmentPopoverPolicy = "off";
      math.menuItems = [];
      const nativeColorMap = math.colorMap;
      math.colorMap = (name) => {
        const colors = completionContext.current.colors;
        const expression = colors && latexColorCss(name, { ...colors });
        return expression
          ? expression.replace(
              /var\(--scient-color-([A-Za-z0-9-]+)\)/gu,
              (_token, color: string) => colors![color]!,
            )
          : nativeColorMap(name);
      };
      const nativeBackgroundColorMap = math.backgroundColorMap;
      math.backgroundColorMap = (name) => {
        const colors = completionContext.current.colors;
        return colors && latexColorCss(name, { ...colors })
          ? math.colorMap(name)
          : nativeBackgroundColorMap(name);
      };
      let formattingState = "";
      refreshFormatting.current = () => {
        const next =
          math.mode === "latex"
            ? "latex"
            : (["bold", "italic", "monospace"] as const)
                .map((format) => Number(mathTextFormatActive(math, format)))
                .join("");
        if (next === formattingState) return;
        formattingState = next;
        formatChange.current?.(next);
      };
      baseMacros.current = { ...lockedMathMacros(math.macros), ...mathSymbolMacros() };
      math.macros = { ...baseMacros.current, ...editableMathMacros(initialMacros.current) };
      appliedMacroSignature.current = JSON.stringify({
        macros: initialMacros.current,
        colors: completionContext.current.colors,
      });
      lastAcknowledged.current = currentConfiguration.current.value;
      const fieldJournal = createLatexFieldJournal();
      fieldJournal.observe(journalKey.current, lastAcknowledged.current);
      const recovered = restoredLatexFieldDraft(journalKey.current, lastAcknowledged.current);
      if (recovered !== lastAcknowledged.current) {
        // A recovered draft still publishes against the saved value's spelling.
        math.setValue(
          mathTextFormattingInput(
            mathLiveFontDeclarations(lastAcknowledged.current),
            initialMacros.current,
          ),
          { silenceNotifications: true },
        );
        baseline.current = fieldSource(math);
      }
      math.setValue(
        mathTextFormattingInput(mathLiveFontDeclarations(recovered), initialMacros.current),
        {
          silenceNotifications: true,
        },
      );
      macroEditing.refresh();
      const firstCell = firstMathCell(math);
      if (firstCell) math.position = firstCell.cell[0];
      const retained = suspended.current;
      suspended.current = undefined;
      if (
        retained?.source === recovered &&
        retained.signature === appliedMacroSignature.current &&
        retained.display === currentConfiguration.current.display &&
        !restoreMathField(math, retained.state)
      ) {
        // Restore exact source if the native adapter becomes incompatible.
        math.setValue(
          mathTextFormattingInput(mathLiveFontDeclarations(recovered), initialMacros.current),
          { silenceNotifications: true },
        );
      }
      dirty.current = recovered !== lastAcknowledged.current;
      // A recovered draft's edits have no known place.
      edits.current = dirty.current ? { spelling: "", kept: null } : null;
      editStart.current = null;
      if (!dirty.current) {
        baseline.current = fieldSource(math);
        const bookmark = takeSelection.current?.(math, appliedMacroSignature.current);
        if (bookmark) applyMathSelection(math, bookmark);
      }
      refreshMathFieldAccessibleLabel(math);
      reportDraft(draftId, dirty.current);
      math.smartFence = true;
      math.smartSuperscript = true;
      // Plain typing stays literal. Commands start with a backslash; macros
      // come from the document, and keyboard actions from explicit bindings.
      math.inlineShortcuts = {};
      const applyPreferences = () => {
        const preferences = getKeyboardPreferences().preferences;
        const policy = preferences.completion === "off" ? "off" : "auto";
        if (math.popoverPolicy !== policy) math.popoverPolicy = policy;
        commandCompletion.refresh();
      };
      applyPreferences();
      const unsubscribe = subscribeKeyboardPreferences(applyPreferences);
      const detachShortcuts = attachShortcutHost(container, ["math", "latex"], {
        capture: true,
        feedback: (text) => shortcutHint.current(text),
        accepts: (_event, id) =>
          !math.readOnly &&
          math.mode !== "latex" &&
          (!id?.startsWith("latex.") ||
            Boolean(id && latexSelectionCommand(id)) ||
            ["latex.bold", "latex.italic", "latex.inlineCode"].includes(id)),
        execute: (id) => {
          const selectionCommand = latexSelectionCommand(id);
          if (selectionCommand) return runLatexSelectionCommand(math, selectionCommand);
          const textFormat =
            id === "latex.bold"
              ? "bold"
              : id === "latex.italic"
                ? "italic"
                : id === "latex.inlineCode"
                  ? "monospace"
                  : null;
          if (textFormat) {
            toggleMathTextFormat(math, textFormat);
            refreshFormatting.current();
            math.focus();
            return flush.current();
          }
          if (id === "math.inline" || id === "math.display" || id === "math.palette")
            return shortcut.current(id);
          if (id === "math.superscript") return math.executeCommand("moveToSuperscript");
          if (id === "math.subscript") return math.executeCommand("moveToSubscript");
          const matrixActions = {
            "math.matrix.addRow": "addRowAfter",
            "math.matrix.deleteRow": "removeRow",
            "math.matrix.addColumn": "addColumnAfter",
            "math.matrix.deleteColumn": "removeColumn",
          } as const;
          const matrixAction = matrixActions[id as keyof typeof matrixActions];
          if (matrixAction) return math.executeCommand(matrixAction);
          const custom = getKeyboardPreferences().preferences.customMath?.find(
            (entry) => entry.id === id,
          );
          const insertTemplate = (template: string) => {
            math.insert(mathTextFormattingInput(template, initialMacros.current), {
              format: "latex",
              insertionMode: "replaceSelection",
              selectionMode: "placeholder",
              focus: true,
            });
            enterMathArgument(math);
            return true;
          };
          if (custom)
            return insertTemplate(
              custom.latex.replaceAll("${selection}", "#0").replaceAll("${cursor}", "#?"),
            );
          const command = mathCommand(id);
          if (!command) return false;
          return insertTemplate(
            command.template
              .replaceAll("@", math.selectionIsCollapsed ? "#?" : "#0")
              .replaceAll("|", "#?"),
          );
        },
      });
      const publication = createEditorBackgroundTask();
      let cancelJournal: (() => void) | undefined;
      let composing = false;
      const journal = () => {
        if (!journalKey.current) return;
        fieldJournal.observe(journalKey.current, lastAcknowledged.current);
        if (dirty.current)
          fieldJournal.write(journalKey.current, lastAcknowledged.current, math.getValue("latex"));
        else fieldJournal.clear(journalKey.current);
      };
      const transfers = new Set<(status?: "reverted") => void>();
      const releaseTransfers = (status?: "reverted") => {
        for (const delivered of transfers) delivered(status);
        transfers.clear();
      };
      const transfer = (event: Event) => {
        if (
          field.current !== math ||
          composing ||
          fieldSource(math) === baseline.current ||
          !(event instanceof CustomEvent) ||
          typeof event.detail !== "function"
        )
          return;
        transfers.add(event.detail);
        event.preventDefault();
      };
      math.addEventListener("scient-equation-transfer", transfer);
      const checkpoint = (event: Event) => {
        if (event instanceof CustomEvent && journalKey.current?.startsWith(`${event.detail}:`))
          journal();
      };
      const publish = () => {
        publication.cancel();
        let spelling: string | undefined;
        if (!dirty.current) {
          // MathLive reports an edit a task after making it: keys typed just before an undo or
          // a save still count.
          if (field.current !== math) return true;
          spelling = fieldSource(math);
          if (spelling === baseline.current) {
            if (!composing && math.mode !== "latex") releaseTransfers("reverted");
            return true;
          }
          dirty.current = true;
        }
        // A command under construction (including its ghost suggestion) is a
        // local draft. Publish only after MathLive turns it into math atoms.
        if (composing || math.mode === "latex" || field.current !== math) {
          journal();
          return false;
        }
        // Editable slots belong to MathLive, not to the compiled LaTeX source.
        // Keep the live field intact when the parent acknowledges this projection.
        const source = spelling ?? fieldSource(math);
        const previousAcknowledged = lastAcknowledged.current;
        const returnedToBaseline = source === baseline.current;
        const kept = edits.current?.spelling === source ? edits.current.kept : null;
        const start = editStart.current;
        const result = change.current(
          source,
          baseline.current,
          kept,
          start && start.signature === appliedMacroSignature.current
            ? { before: start, after: mathBookmark(math, start.signature) }
            : undefined,
        );
        if (result.accepted) {
          editStart.current = null;
          lastAcknowledged.current = result.value;
          baseline.current = source;
          edits.current = null;
        }
        // A failed publication remains exact local input, available for recovery.
        dirty.current = !result.accepted;
        if (result.accepted && result.value !== previousAcknowledged) {
          math.resetUndo();
          releaseTransfers();
        } else if (result.accepted && returnedToBaseline) releaseTransfers("reverted");
        journal();
        reportDraft(draftId, dirty.current);
        return result.accepted;
      };
      flush.current = publish;
      const revealCaret = () => mathViewport.revealCaret();
      const input = () => {
        // MathLive may deliver several notifications for one painted value.
        // Read the latest model once, keeping caret and slot feedback synchronous.
        if (cancelJournal == null)
          cancelJournal = afterEditorPaint(() => {
            cancelJournal = undefined;
            if (field.current !== math) return;
            journal();
            refreshMathFieldAccessibleLabel(math);
          });
        lease?.touch();
        verticalIntent = null;
        selectionContinuation = null;
        refreshFormatting.current();
        revealCaret();
        // A delayed notification for a flushed key can arrive after Undo.
        if (announceSlot && !dirty.current && fieldSource(math) === baseline.current) return;
        dirty.current = true;
        reportDraft(draftId, true);
        publication.schedule(publish);
      };
      // MathLive announces an input before it edits and reports it a task later, after any
      // keys since. Its range is read here and what it changed right after the edit.
      const beforeInput = (event: InputEvent) => {
        const spelling = fieldSource(math);
        // Notifications may trail several keys. Preserve the range before the edit.
        if (announceSlot && takeSelection.current && spelling === baseline.current)
          editStart.current = mathBookmark(math, appliedMacroSignature.current);
        const place = mathInputPlace(
          math,
          event.inputType,
          (from, to) => fieldSource(math, from, to),
          latexMathTokenKeys,
        );
        const input: MathFieldInput | null = place && { spelling, ...place };
        queueMicrotask(() => {
          if (field.current !== math) return;
          edits.current = mathFieldKeptAfter(
            edits.current ?? mathFieldKeptFrom(baseline.current),
            input,
            fieldSource(math),
          );
        });
      };
      const compositionStart = () => {
        composing = true;
        publication.cancel();
      };
      const compositionEnd = () => {
        composing = false;
        if (dirty.current) publication.schedule(publish);
      };
      const contextMenu = (event: MouseEvent) => {
        event.preventDefault();
        event.stopImmediatePropagation();
        stopPointerSelection();
        math.focus();
        const root = math.closest<HTMLElement>(".scient-latex-visual-workspace") ?? math;
        const reading = readLatexSelection(root);
        if (reading?.element !== math) return;
        const snapshot = reading.snapshot;
        const selected = Boolean(rectangle) || !math.selectionIsCollapsed;
        const items = [
          { id: "cut", label: m(msg("Cut")), disabled: math.readOnly || !selected },
          { id: "copy", label: m(msg("Copy")), disabled: !selected },
          { id: "paste", label: m(msg("Paste")), disabled: math.readOnly },
          { id: "selectAll", label: m(msg("Select All")), disabled: mathFieldIsEmpty(math) },
        ] as const;
        const releaseSelection = retainLatexSelection(root);
        const position = { x: event.clientX, y: event.clientY };
        const api = readLocalApi();
        const menu =
          window.desktopBridge && api
            ? api.contextMenu.show(items, position)
            : showContextMenuFallback(items, position, undefined, m, undefined, root.id);
        void menu
          .then(async (action) => {
            releaseSelection?.();
            if (!action || !snapshot.restore(true)) return;
            if (action === "selectAll") runLatexSelectionCommand(math, "selectionExpand");
            else if (action === "copy" || (action === "cut" && !math.readOnly)) {
              const source = clipboardSource();
              const selection = selectionKey();
              const cells = rectangle;
              const copied = await writeTextToClipboard(source, namedClipboardTarget("math"), {
                "application/x-latex": source,
              });
              // Clipboard permissions may take time. Never cut a later selection.
              if (
                !copied ||
                action !== "cut" ||
                math.readOnly ||
                snapshot.isCurrent?.() === false ||
                selectionKey() !== selection ||
                rectangle !== cells
              )
                return;
              if (cells) {
                applyingSelection = true;
                if (clearMathRectangle(math, cells)) rectangle = null;
                applyingSelection = false;
              } else math.executeCommand("deleteBackward");
            } else if (!math.readOnly) math.executeCommand("pasteFromClipboard");
          })
          .catch(() => {
            releaseSelection?.();
            toastManager.add({
              type: "error",
              title: m(msg("Could not complete the editing action")),
            });
          });
      };
      let previousMode = math.mode;
      const modeChange = () => {
        const completedCommand = previousMode === "latex" && math.mode !== "latex";
        previousMode = math.mode;
        // Completion changes mode before inserting its atoms. Moving the caret
        // between math and text slots changes mode without editing the source.
        if (completedCommand) queueMicrotask(input);
      };
      const announceSlot = liveEnabled();
      const describeSlot = () => {
        if (!announceSlot || !math.isConnected) return;
        const path = mathEditingScopes(math)
          .filter((scope) => scope.kind === "slot" || scope.kind === "cell")
          .map((scope) => scope.label);
        const exit = m(msg("Escape to leave the equation"));
        const description = [...path, exit].join(". ");
        const sink = math.shadowRoot?.querySelector(".ML__keyboard-sink");
        for (const target of [math, sink]) {
          if (target && target.getAttribute("aria-description") !== description)
            target.setAttribute("aria-description", description);
        }
      };
      // MathLive sometimes clears the spoken label for aligned arrays.
      // Preserve its speech whenever present, including after later edits.
      const sink = math.shadowRoot?.querySelector(".ML__keyboard-sink");
      const ensureLabel = () => {
        const label = math.getAttribute("aria-label");
        if (label && sink && !sink.getAttribute("aria-label")?.trim()) {
          sink.setAttribute("aria-label", label);
        }
      };
      const speech = announceSlot && sink ? new MutationObserver(ensureLabel) : null;
      if (speech && sink)
        speech.observe(sink, { attributes: true, attributeFilter: ["aria-label"] });
      const focused = () => {
        if (speech) ensureLabel();
        describeSlot();
        lease?.touch();
        if (!math.readOnly) {
          mathViewport.setEditing(currentConfiguration.current.display);
          revealCaret();
          focus.current();
          refreshFormatting.current();
          contextChange.current?.(mathArrayContext(math));
        }
      };
      const blurred = () => {
        lastTap = null;
        lastEnvironment = null;
        lease?.touch();
        if (viewportEditing.current === undefined) mathViewport.setEditing(false);
        if (math.readOnly) return;
        // Preserve what was actually typed when leaving an unfinished command;
        // never accept a ghost suggestion just because focus moved elsewhere.
        if (math.mode === "latex") {
          if (!commandCompletion.completeTyped()) math.executeCommand("complete");
          publish();
        } else publish();
      };
      let rectangle: MathRectangleSelection | null = null;
      let applyingSelection = false;
      // Painted ranges can include an entire structure; extension keeps the
      // actual gesture endpoints so changing input or reversing can shrink it.
      let selectionContinuation: {
        anchor: number;
        head: number;
        revision: object | null;
        selection: string;
      } | null = null;
      const selectionKey = () => JSON.stringify(math.selection);
      const continuedEndpoints = (): readonly [number, number] => {
        if (
          selectionContinuation &&
          selectionContinuation.revision === mathSelectionRevision(math) &&
          selectionContinuation.selection === selectionKey()
        )
          return [selectionContinuation.anchor, selectionContinuation.head] as const;
        selectionContinuation = null;
        return mathSelectionEndpoints(math) ?? [math.position, math.position];
      };
      const applyExtendedSelection = (
        anchor: MathSelectionPoint,
        head: MathSelectionPoint,
        geometry?: MathSelectionGeometry,
      ) => {
        const selected = resolveMathDragSelection(
          math,
          anchor,
          head,
          geometry ? undefined : anchor.offset <= head.offset ? "forward" : "backward",
          geometry,
        );
        applyingSelection = true;
        runWithCleanup(
          () => {
            rectangle = selected.kind === "rectangle" ? selected.rectangle : null;
            if (selected.kind === "rectangle") selectMathRectangle(math, selected.rectangle);
            else
              applyMathSelection(math, {
                ranges: [[...selected.range]],
                direction: selected.direction,
              });
            selectionContinuation = {
              anchor: anchor.offset,
              head: head.offset,
              revision: mathSelectionRevision(math),
              selection: selectionKey(),
            };
          },
          () => {
            applyingSelection = false;
          },
        );
      };
      const selectionSession = installMathSelectionSession(math, {
        rectangle: () => rectangle,
        endpoints: continuedEndpoints,
        apply: (selection, selectedCells, endpoints) => {
          applyingSelection = true;
          rectangle = selectedCells;
          if (selectedCells) selectMathRectangle(math, selectedCells);
          else applyMathSelection(math, selection);
          selectionContinuation = endpoints
            ? {
                anchor: endpoints[0],
                head: endpoints[1],
                revision: mathSelectionRevision(math),
                selection: selectionKey(),
              }
            : null;
          applyingSelection = false;
        },
        exit: (direction) => {
          if (publish()) exit.current(direction);
        },
      });
      clearSelection.current = () => {
        if (math.selectionIsCollapsed && !rectangle) return;
        rectangle = null;
        selectionContinuation = null;
        applyingSelection = true;
        math.selection = { ranges: [[math.position, math.position]] };
        applyingSelection = false;
      };
      // MathLive briefly selects an empty argument during insertion. Keep that
      // range native until the insertion adapter puts the caret inside it;
      // gesture normalization would expand it to the containing expression.
      withInsertionSelection.current = (insert) => {
        rectangle = null;
        selectionContinuation = null;
        const previous = applyingSelection;
        applyingSelection = true;
        runWithCleanup(insert, () => {
          applyingSelection = previous;
          selectionSession.refresh();
        });
      };
      const selectEnvironment = (
        environment: MathCellSelection["environment"],
        direction: "forward" | "backward" = "forward",
      ) => {
        rectangle = null;
        selectionContinuation = null;
        applyingSelection = true;
        applyMathSelection(math, { ranges: [[...environment]], direction });
        applyingSelection = false;
      };
      const collapseRectangle = () => {
        if (!rectangle) return;
        const focusCell = rectangle.focus.cell;
        rectangle = null;
        applyingSelection = true;
        math.position = focusCell[1];
        applyingSelection = false;
      };
      let pointerSelection: {
        id: number;
        anchor: MathSelectionPoint;
        originX: number;
        originY: number;
        bounds: DOMRect;
        geometry: MathSelectionGeometry;
        active: boolean;
      } | null = null;
      let pointerResult: MathfieldElement["selection"] | null = null;
      const selectionChanged = () => {
        describeSlot();
        refreshFormatting.current();
        revealCaret();
        contextChange.current?.(mathArrayContext(math));
        if (applyingSelection || pointerSelection) return;
        if (
          selectionContinuation &&
          selectionContinuation.revision === mathSelectionRevision(math) &&
          selectionContinuation.selection === selectionKey()
        )
          return;
        selectionContinuation = null;
        if (
          rectangle &&
          rectangle.ranges.length === math.selection.ranges.length &&
          rectangle.ranges.every(([from, to], index) => {
            const range = math.selection.ranges[index];
            return range?.[0] === from && range[1] === to;
          })
        )
          return;
        const endpoints = mathSelectionEndpoints(math);
        if (!endpoints || math.selectionIsCollapsed) {
          rectangle = null;
          return;
        }
        const anchor = mathSelectionAtOffset(math, endpoints[0]);
        const head = mathSelectionAtOffset(math, endpoints[1]);
        const selection = resolveMathDragSelection(
          math,
          anchor,
          head,
          endpoints[0] <= endpoints[1] ? "forward" : "backward",
        );
        applyingSelection = true;
        if (selection.kind === "rectangle") {
          rectangle = selection.rectangle;
          selectMathRectangle(math, selection.rectangle);
        } else {
          rectangle = null;
          const current = math.selection.ranges[0];
          if (current?.[0] !== selection.range[0] || current?.[1] !== selection.range[1])
            applyMathSelection(math, {
              ranges: [[...selection.range]],
              direction: selection.direction,
            });
        }
        applyingSelection = false;
      };
      let verticalIntent: number | null = null;
      const keydown = (event: KeyboardEvent) => {
        if (math.readOnly || event.isComposing || event.defaultPrevented) return;
        if (commandCompletion.handleKeyDown(event)) return;
        const modifier = event.ctrlKey || event.metaKey;
        if ((event.key !== "ArrowUp" && event.key !== "ArrowDown") || modifier || event.altKey)
          verticalIntent = null;
        if (modifier && !event.altKey) {
          const key = event.key.toLowerCase();
          const redo = key === "y" || (key === "z" && event.shiftKey);
          if ((key === "z" || key === "y") && undo.current(redo)) {
            rectangle = null;
            event.preventDefault();
            event.stopPropagation();
            return;
          }
        }
        if (event.key === "Enter" && modifier && !event.altKey && !event.shiftKey) {
          event.preventDefault();
          event.stopPropagation();
          const reason = structureRestriction.current ?? splitMathRow(math);
          if (reason) shortcutHint.current(reason);
          else {
            rectangle = null;
            verticalIntent = null;
            refreshFormatting.current();
            revealCaret();
            contextChange.current?.(mathArrayContext(math));
          }
          return;
        }
        if (math.mode === "latex") {
          if (
            event.key === "Tab" &&
            !event.shiftKey &&
            getKeyboardPreferences().preferences.completion !== "off"
          ) {
            event.preventDefault();
            event.stopPropagation();
            math.executeCommand(["complete", "accept-all"]);
          }
          // Enter accepts a command and arrows select suggestions. They must
          // reach MathLive before any document-level navigation can take over.
          return;
        }
        if (event.key === "Tab" && !modifier && !event.altKey) {
          rectangle = null;
          event.preventDefault();
          event.stopPropagation();
          if (!moveMathSlot(math, event.shiftKey ? -1 : 1) && publish())
            exit.current(event.shiftKey ? -1 : 1);
          return;
        }
        if (
          event.shiftKey &&
          !modifier &&
          !event.altKey &&
          ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)
        ) {
          const [anchorOffset, headOffset] = continuedEndpoints();
          const direction = event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 1;
          const horizontal = event.key === "ArrowLeft" || event.key === "ArrowRight";
          event.preventDefault();
          event.stopImmediatePropagation();
          if (
            horizontal &&
            headOffset === (direction < 0 ? 0 : math.lastOffset) &&
            extendOutside.current(direction)
          )
            return;
          const vertical = horizontal
            ? null
            : mathVerticalTarget(math, direction, verticalIntent, headOffset);
          if (vertical) verticalIntent = vertical.intent;
          const target = horizontal
            ? mathHorizontalSelectionTarget(math, headOffset, direction)
            : (vertical?.position ?? (direction < 0 ? 0 : math.lastOffset));
          applyExtendedSelection(
            mathSelectionAtOffset(math, anchorOffset),
            mathSelectionAtOffset(math, target),
          );
          revealCaret();
          return;
        }
        if (
          ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "Tab"].includes(
            event.key,
          )
        )
          selectionContinuation = null;
        if (
          !modifier &&
          !event.altKey &&
          !event.shiftKey &&
          math.selectionIsCollapsed &&
          (event.key === "ArrowUp" || event.key === "ArrowDown")
        ) {
          const target = mathVerticalTarget(math, event.key === "ArrowUp" ? -1 : 1, verticalIntent);
          if (target) {
            verticalIntent = target.intent;
            event.preventDefault();
            event.stopPropagation();
            math.position = target.position;
            return;
          }
        }
        if (!modifier && !event.altKey && (event.key === "Backspace" || event.key === "Delete")) {
          const selectedCells = rectangle;
          applyingSelection = true;
          const handled = selectedCells
            ? clearMathRectangle(math, selectedCells)
            : unwrapEmptyMathCell(math);
          applyingSelection = false;
          if (handled) {
            rectangle = null;
            event.preventDefault();
            event.stopPropagation();
            return;
          }
        }
        if (
          displayMode.current &&
          !event.shiftKey &&
          !modifier &&
          !event.altKey &&
          math.position === math.lastOffset &&
          (event.key === "ArrowRight" || event.key === "ArrowDown")
        ) {
          event.preventDefault();
          event.stopPropagation();
          if (publish()) exit.current(1);
          return;
        }
        const horizontalDirection = event.key === "ArrowLeft" ? -1 : 1;
        const cellBoundary =
          !modifier && !event.altKey
            ? event.key === "ArrowLeft"
              ? mathLeftCellBoundary(math, math.position)
              : event.key === "ArrowRight"
                ? mathRightCellBoundary(math, math.position)
                : null
            : null;
        if (cellBoundary && math.selectionIsCollapsed) {
          event.preventDefault();
          event.stopPropagation();
          rectangle = null;
          applyingSelection = true;
          math.position = cellBoundary.environment[horizontalDirection === -1 ? 0 : 1];
          applyingSelection = false;
          return;
        }
        if (
          rectangle &&
          !event.shiftKey &&
          !modifier &&
          !event.altKey &&
          (event.key.length === 1 || event.key === "Backspace" || event.key === "Delete")
        )
          collapseRectangle();
        if (
          event.key === "Enter" &&
          event.shiftKey &&
          getKeyboardPreferences().preferences.matrixEnter
        ) {
          const reason =
            structureRestriction.current ??
            mathStructureCommandReason(mathArrayContext(math), "addRowAfter");
          if (reason) {
            shortcutHint.current(reason);
            event.preventDefault();
            event.stopPropagation();
          } else if (math.executeCommand("addRowAfter")) {
            event.preventDefault();
            event.stopPropagation();
            return;
          }
        }
        if (
          !modifier &&
          !event.altKey &&
          !event.shiftKey &&
          (event.key === "Backspace" || event.key === "Delete") &&
          mathFieldIsEmpty(math)
        ) {
          event.preventDefault();
          event.stopPropagation();
          // Removing the object is explicit even when its unfinished empty
          // structure cannot be published as a standalone equation.
          publish();
          if (removeEmpty.current(event.key === "Backspace" ? -1 : 1) !== false) {
            publication.cancel();
            dirty.current = false;
            reportDraft(draftId, false);
            journal();
          }
          return;
        }
        if (event.key === "Escape" || (event.key === "Enter" && !event.shiftKey)) {
          event.preventDefault();
          event.stopPropagation();
          if (publish()) exit.current(1, event.key === "Escape");
        }
      };
      const moveOut = (event: HTMLElementEventMap["move-out"]) => {
        if (math.readOnly) return;
        event.preventDefault();
        event.stopPropagation();
        const { direction } = event.detail;
        // In right-to-left text the formula's left side is what follows it.
        const line = math.closest(".node-latexInlineMath")?.parentElement;
        const reversed =
          (direction === "backward" || direction === "forward") &&
          !!line &&
          getComputedStyle(line).direction === "rtl";
        const before = direction === "backward" || direction === "upward";
        if (publish()) exit.current(before !== reversed ? -1 : 1);
      };
      let lastTap: { x: number; y: number; time: number; count: number } | null = null;
      let lastEnvironment: MathCellSelection["environment"] | null = null;
      const pointCell = (x: number, y: number) => {
        const point = mathSelectionPoint(math, x, y);
        return point.path.at(-1) ?? null;
      };
      const pointerMove = (event: PointerEvent) => {
        const drag = pointerSelection;
        if (!drag || drag.id !== event.pointerId || !(event.buttons & 1)) return;
        const fieldBounds = math.getBoundingClientRect();
        if (
          fieldBounds.left !== drag.bounds.left ||
          fieldBounds.top !== drag.bounds.top ||
          fieldBounds.width !== drag.bounds.width ||
          fieldBounds.height !== drag.bounds.height
        ) {
          drag.anchor = {
            ...drag.anchor,
            x: drag.anchor.x + fieldBounds.left - drag.bounds.left,
            y: drag.anchor.y + fieldBounds.top - drag.bounds.top,
          };
          drag.bounds = fieldBounds;
          drag.geometry = createMathSelectionGeometry(math);
        }
        if (
          event.clientX < fieldBounds.left ||
          event.clientX > fieldBounds.right ||
          event.clientY < fieldBounds.top ||
          event.clientY > fieldBounds.bottom
        )
          return;
        if (
          !drag.active &&
          Math.hypot(event.clientX - drag.originX, event.clientY - drag.originY) <
            LATEX_DRAG_DISTANCE
        )
          return;
        const head = mathSelectionPoint(
          math,
          event.clientX,
          event.clientY,
          undefined,
          drag.geometry,
        );
        applyExtendedSelection(drag.anchor, head, drag.geometry);
        drag.active = true;
        lastTap = null;
        lastEnvironment = null;
        pointerResult = {
          ranges: math.selection.ranges.map(([from, to]): [number, number] => [from, to]),
          ...(math.selection.direction === undefined
            ? {}
            : { direction: math.selection.direction }),
        };
        event.preventDefault();
        event.stopImmediatePropagation();
      };
      const stopPointerSelection = (event?: PointerEvent) => {
        if (event && pointerSelection?.id !== event.pointerId) return;
        const completed = event?.type === "pointerup" && pointerSelection?.active;
        const result = pointerResult;
        const cells = rectangle;
        pointerSelection = null;
        pointerResult = null;
        document.removeEventListener("pointermove", pointerMove, true);
        document.removeEventListener("pointerup", stopPointerSelection, true);
        document.removeEventListener("pointercancel", stopPointerSelection, true);
        if (completed && result)
          queueMicrotask(() => {
            if (!math.isConnected || !math.matches(":focus-within")) return;
            applyingSelection = true;
            if (cells) selectMathRectangle(math, cells);
            else applyMathSelection(math, result);
            applyingSelection = false;
          });
      };
      cancelPointerSelection.current = () => stopPointerSelection();
      const pointerDown = (event: PointerEvent) => {
        verticalIntent = null;
        if (math.readOnly || event.button !== 0 || !event.isPrimary) return;
        stopPointerSelection();
        // This handler owns the entire gesture. Letting MathLive start its
        // tracker too can overwrite cell ranges and replay its old row rules.
        event.preventDefault();
        event.stopImmediatePropagation();
        prepareMathPointerSelection(math);
        // Admission already focused the field and its keyboard sink. Repeating
        // MathLive focus here also schedules another delayed focus attempt.
        if (math.ownerDocument.activeElement !== math || !math.hasFocus()) math.focus();
        // A previously mounted field can still leave the keyboard in prose
        // until MathLive's delayed focus. Complete the handoff on this press.
        if (announceSlot && !math.closest("[data-math-editor-staging]")) {
          const sink = math.shadowRoot?.querySelector<HTMLElement>(".ML__keyboard-sink");
          if (sink && math.shadowRoot?.activeElement !== sink) sink.focus({ preventScroll: true });
        }
        const now = performance.now();
        const previousTap = lastTap;
        const repeated =
          previousTap !== null &&
          now - previousTap.time < 500 &&
          Math.abs(event.clientX - previousTap.x) < 5 &&
          Math.abs(event.clientY - previousTap.y) < 5;
        const tapCount = event.shiftKey ? 1 : repeated && previousTap ? previousTap.count + 1 : 1;
        lastTap = event.shiftKey
          ? null
          : { x: event.clientX, y: event.clientY, time: now, count: tapCount };
        if (!repeated && tapCount < 2) lastEnvironment = null;
        if (tapCount < 2) {
          const geometry = createMathSelectionGeometry(math);
          const hit = mathSelectionPoint(math, event.clientX, event.clientY, undefined, geometry);
          const anchor = event.shiftKey
            ? mathSelectionAtOffset(math, continuedEndpoints()[0])
            : hit;
          if (event.shiftKey) {
            applyExtendedSelection(anchor, hit, geometry);
          } else {
            selectionContinuation = null;
            rectangle = null;
            applyingSelection = true;
            setMathPointerPosition(math, hit.offset);
            applyingSelection = false;
          }
          pointerSelection = {
            id: event.pointerId,
            anchor,
            originX: event.clientX,
            originY: event.clientY,
            bounds: math.getBoundingClientRect(),
            geometry,
            active: false,
          };
          document.addEventListener("pointermove", pointerMove, true);
          document.addEventListener("pointerup", stopPointerSelection, true);
          document.addEventListener("pointercancel", stopPointerSelection, true);
          return;
        }
        selectionContinuation = null;
        const cell = pointCell(event.clientX, event.clientY);
        const environment = repeated ? (lastEnvironment ?? cell?.environment) : cell?.environment;
        if (tapCount >= 3 && environment) {
          event.preventDefault();
          event.stopImmediatePropagation();
          selectEnvironment(environment);
        } else if (tapCount === 2 && cell) {
          event.preventDefault();
          event.stopImmediatePropagation();
          lastEnvironment = cell.environment;
          rectangle = null;
          applyingSelection = true;
          rectangle = mathCellRectangle(math, cell, cell);
          if (rectangle) selectMathRectangle(math, rectangle);
          else applyMathSelection(math, { ranges: [[...cell.cell]] });
          applyingSelection = false;
        } else {
          // Outside arrays, double-click chooses the current editing scope;
          // a third click chooses the complete expression.
          rectangle = null;
          setMathPointerPosition(
            math,
            mathSelectionPoint(math, event.clientX, event.clientY).offset,
          );
          if (tapCount >= 3) applyMathSelection(math, { ranges: [[0, math.lastOffset]] });
          else runLatexSelectionCommand(math, "selectionScopeExpand");
        }
        if (tapCount === 2)
          math.dispatchEvent(
            new CustomEvent("scient-latex-reveal-source", {
              bubbles: true,
              detail: { left: event.clientX, top: event.clientY },
            }),
          );
      };
      const clipboardSource = () => {
        const tex =
          rectangle?.source ??
          (math.selectionIsCollapsed
            ? math.getValue("latex-without-placeholders")
            : math.getValue(math.selection, "latex-without-placeholders"));
        return copyFormat.current(
          mathTextFormattingSource(
            tex,
            initialMacros.current,
            completionContext.current.source,
            currentConfiguration.current.value,
          ),
        );
      };
      const copied = (event: ClipboardEvent) => {
        if (!event.clipboardData) return;
        const source = clipboardSource();
        event.clipboardData.setData("text/plain", source);
        event.clipboardData.setData("application/x-latex", source);
        event.preventDefault();
        event.stopImmediatePropagation();
      };
      const cut = (event: ClipboardEvent) => {
        if (!rectangle || math.readOnly || !event.clipboardData) return;
        copied(event);
        applyingSelection = true;
        if (clearMathRectangle(math, rectangle)) rectangle = null;
        applyingSelection = false;
      };
      const pasted = (event: ClipboardEvent) => {
        collapseRectangle();
        const source = (
          event.clipboardData?.getData("text/plain") ||
          event.clipboardData?.getData("application/x-latex")
        )?.trim();
        if (!source || math.readOnly) return;
        // The editor supplies the parser for its own math wrappers. Regular
        // unwrapped input remains MathLive's native paste behavior.
        const parsed = parseMathClipboard.current(source);
        if (parsed === null) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        math.insert(
          mathTextFormattingInput(mathLiveFontDeclarations(parsed), initialMacros.current),
          {
            format: "latex",
            insertionMode: "replaceSelection",
            selectionMode: "after",
            focus: true,
          },
        );
      };
      math.addEventListener("beforeinput", beforeInput);
      math.addEventListener("input", input);
      math.addEventListener("compositionstart", compositionStart);
      math.addEventListener("compositionend", compositionEnd);
      math.addEventListener("contextmenu", contextMenu, true);
      math.addEventListener("mode-change", modeChange);
      math.addEventListener("focus", focused);
      math.addEventListener("blur", blurred);
      math.addEventListener("keydown", keydown, true);
      math.addEventListener("move-out", moveOut);
      math.addEventListener("selection-change", selectionChanged);
      math.addEventListener("pointerdown", pointerDown, true);
      math.addEventListener("copy", copied, true);
      math.addEventListener("cut", cut, true);
      math.addEventListener("paste", pasted, true);
      const resetVerticalIntent = () => {
        verticalIntent = null;
      };
      document.addEventListener("pointerdown", resetVerticalIntent, true);
      window.addEventListener("resize", resetVerticalIntent);
      window.addEventListener("pagehide", publish);
      window.addEventListener("scient-latex-checkpoint-fields", checkpoint);
      field.current = math;
      const cancelReadiness = observeMathFieldReadiness(
        math,
        container,
        !currentConfiguration.current.value.trim(),
      );
      lease = retainMathField(() => {
        if (
          field.current !== math ||
          math.hasFocus() ||
          viewportEditing.current ||
          dirty.current ||
          currentConfiguration.current.value !== lastAcknowledged.current ||
          composing ||
          pointerSelection ||
          math.mode === "latex" ||
          !math.selectionIsCollapsed ||
          math.hasAttribute("data-scient-selection-held") ||
          container.closest("[data-scient-selection-held]")
        )
          return false;
        const state = captureMathField(math);
        if (!state) return false;
        suspended.current = {
          source: lastAcknowledged.current,
          signature: appliedMacroSignature.current,
          display: currentConfiguration.current.display,
          state,
        };
        const release = dispose;
        dispose = undefined;
        release?.();
        if (preview.current) preview.current.hidden = false;
        renderPreview.current();
        container.dispatchEvent(new CustomEvent("scient-latex-math-preview", { bubbles: true }));
        return true;
      });
      // History can set a new value before MathLive updates its ink. The
      // paragraph height need not change when the fraction wraps or returns.
      const stopFieldSize = announceSlot
        ? observeResize(
            math,
            () => {
              if (container.contains(math) && math.isConnected)
                math.dispatchEvent(new Event("scient-latex-content-resized", { bubbles: true }));
            },
            { box: "border-box" },
          )
        : undefined;
      return () => {
        stopFieldSize?.();
        cancelReadiness();
        lease?.release();
        selectionSession.dispose();
        document.removeEventListener("pointerdown", resetVerticalIntent, true);
        window.removeEventListener("resize", resetVerticalIntent);
        commandCompletion.dispose();
        removeEditingGuides();
        removeMatrixSpacing();
        stopPointerSelection();
        cancelPointerSelection.current = () => {};
        publication.cancel();
        cancelJournal?.();
        mathViewport.dispose();
        viewport.current = null;
        journal();
        math.removeEventListener("scient-equation-transfer", transfer);
        window.removeEventListener("scient-latex-checkpoint-fields", checkpoint);
        formattingScopes.dispose();
        macroEditing.dispose();
        reportDraft(draftId, false);
        flush.current = () => true;
        clearSelection.current = () => {};
        withInsertionSelection.current = (insert) => insert();
        refreshFormatting.current = () => {};
        detachShortcuts();
        unsubscribe();
        math.removeEventListener("beforeinput", beforeInput);
        math.removeEventListener("input", input);
        math.removeEventListener("compositionstart", compositionStart);
        math.removeEventListener("compositionend", compositionEnd);
        math.removeEventListener("contextmenu", contextMenu, true);
        math.removeEventListener("mode-change", modeChange);
        math.removeEventListener("focus", focused);
        math.removeEventListener("blur", blurred);
        math.removeEventListener("keydown", keydown, true);
        math.removeEventListener("move-out", moveOut);
        speech?.disconnect();
        math.removeEventListener("selection-change", selectionChanged);
        math.removeEventListener("pointerdown", pointerDown, true);
        math.removeEventListener("copy", copied, true);
        math.removeEventListener("cut", cut, true);
        math.removeEventListener("paste", pasted, true);
        window.removeEventListener("pagehide", publish);
        math.remove();
        field.current = null;
      };
    };
    const connect = () => {
      // React node-view portals can reconnect before their DOM is attached.
      // MathLive initializes its model in connectedCallback; its getters throw earlier.
      if (!container.isConnected) {
        frame = requestAnimationFrame(connect);
        return;
      }
      // Only explicit interaction creates an input model. Reading, scrolling,
      // saving and a hidden Visual view never enqueue hundreds of editors.
      mountField.current = () => {
        if (field.current || !container.isConnected) return;
        queued?.cancel();
        dispose = initialize();
        container.dispatchEvent(new CustomEvent("scient-latex-math-mounted", { bubbles: true }));
      };
      renderPreview.current = () => {
        if (field.current || !preview.current) return;
        // During admission the reading node already owns this preview. It
        // transfers its static ink on publication. Suspension renders afresh.
        if (container.closest('[data-math-editor-staging="reading"]')) return;
        const configuration = currentConfiguration.current;
        const next = JSON.stringify([
          configuration.value,
          configuration.display,
          mathReadingPreviewContextId(initialMacros.current, completionContext.current.colors),
        ]);
        if (
          next === previewConfiguration &&
          (previewPending || preview.current.dataset.mathPreviewReady)
        )
          return;
        previewConfiguration = next;
        previewPending = true;
        delete preview.current.dataset.mathPreviewReady;
        queued?.cancel();
        cancelPreview?.();
        const apply = (markup: string | null) => {
          // Only DOM installation needs a rendering budget. Submitting a
          // worker request must not wait for another browser paint first.
          queued = scheduleMathFieldMount(() => {
            if (field.current || !preview.current || !container.isConnected) return;
            if (previewConfiguration !== next) return;
            // A staged editor inherits the passive shadow contents on publication.
            // Allocate a fresh preview only when this field actually needs one.
            const reading = installMathReadingPreview(preview.current).querySelector<HTMLElement>(
              "[data-math-preview-content]",
            )!;
            if (markup === null) reading.textContent = currentConfiguration.current.value;
            else reading.innerHTML = markup;
            previewPending = false;
            preview.current.dataset.mathPreviewReady = "true";
            container.dispatchEvent(
              new CustomEvent("scient-latex-math-preview", { bubbles: true }),
            );
          }, container);
        };
        try {
          cancelPreview = mathReadingPreview(
            configuration.value,
            configuration.display,
            initialMacros.current,
            completionContext.current.colors,
            apply,
            container,
          );
        } catch {
          // A failed preview must retain readable source and remain editable.
          apply(null);
        }
      };
      // A live receiver belongs to this one staged reading node. Prepare
      // its model on connection, before the selected-node effect commits
      // editing. Admission still owns readiness, placement and key transfer.
      const receiver = container.ownerDocument.activeElement;
      if (
        !currentConfiguration.current.disabled &&
        receiver?.classList.contains("scient-latex-math-receiver") &&
        container.closest('[data-math-editor-staging="reading"]')?.parentElement ===
          receiver.parentElement?.parentElement
      ) {
        mountField.current();
      } else {
        renderPreview.current();
      }
    };
    const pointer = (event: PointerEvent) => {
      if (event.button !== 0 || currentConfiguration.current.disabled) return;
      if (
        event
          .composedPath()
          .some((target) => target instanceof Element && target.tagName === "MATH-FIELD")
      ) {
        if (field.current && !field.current.hasFocus()) field.current.focus();
        return;
      }
      const bounds = (field.current ?? preview.current)?.getBoundingClientRect();
      if (
        currentConfiguration.current.display &&
        bounds &&
        (event.clientX < bounds.left - 4 || event.clientX > bounds.right + 4)
      )
        return;
      mountField.current();
      const math = container.querySelector<MathfieldElement>("math-field");
      if (!math) return;
      // Route the first mouse, touch or pen press into the field's shadow
      // content, through the same selection handler; focus the input before
      // caret placement and suppress the old target's default focus action.
      event.preventDefault();
      event.stopImmediatePropagation();
      math.focus();
      const content =
        math.shadowRoot?.elementFromPoint(event.clientX, event.clientY) ??
        math.shadowRoot?.querySelector(".ML__content") ??
        math;
      content.dispatchEvent(new PointerEvent("pointerdown", event));
    };
    container.addEventListener("pointerdown", pointer, true);
    connect();
    return () => {
      stopObserving();
      cancelAnimationFrame(frame);
      queued?.cancel();
      cancelPreview?.();
      mountField.current = () => {};
      renderPreview.current = () => {};
      container.removeEventListener("pointerdown", pointer, true);
      dispose?.();
    };
  }, [draftId, reportDraft]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mounts the math field into its DOM host when editing begins
  useEffect(() => {
    if (editing) mountField.current();
  }, [editing]);
  const refreshPreview = useEffectEvent((..._changes: readonly unknown[]) => {
    renderPreview.current();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- re-renders the math preview DOM when the value, display, or macros change
  useEffect(
    () => refreshPreview(value, display, documentMacros, commandContext.colors),
    [value, display, documentMacros, commandContext.colors],
  );
  // A remounted field (new draft or reporter) takes the document macros again.
  const applyDocumentMacros = useEffectEvent((..._changes: readonly unknown[]) => {
    const math = field.current;
    if (!math) return;
    const signature = JSON.stringify({ macros: documentMacros, colors: commandContext.colors });
    const apply = () => {
      if (math.mode === "latex" || signature === appliedMacroSignature.current) return;
      // MathLive reparses silently and preserves the command spelling and selection.
      // Start from built-ins each time so removed document definitions do not linger.
      const source = math.getValue("latex");
      const selection = math.selection;
      const mode = math.mode;
      math.macros = { ...baseMacros.current, ...editableMathMacros(documentMacros) };
      restoreMathFieldValue(
        math,
        mathTextFormattingInput(mathLiveFontDeclarations(source), documentMacros),
      );
      math.selection = {
        ...selection,
        ranges: selection.ranges.map(([from, to]) => [
          Math.min(from, math.lastOffset),
          Math.min(to, math.lastOffset),
        ]),
      };
      math.executeCommand(["switchMode", mode]);
      appliedMacroSignature.current = signature;
      if (!dirty.current) baseline.current = fieldSource(math);
      refreshMathFieldAccessibleLabel(math);
    };
    apply();
    math.addEventListener("mode-change", apply);
    return () => math.removeEventListener("mode-change", apply);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- applies document macros into the MathLive field when the document context changes
  useEffect(
    () => applyDocumentMacros(documentMacros, commandContext.colors, draftId, reportDraft),
    [documentMacros, commandContext.colors, draftId, reportDraft],
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- syncs aria label and default mode onto the MathLive field DOM element
  useEffect(() => {
    if (!field.current) return;
    // A staged receiver can already have initialized both values this commit.
    const label = display ? m(msg("Display equation")) : m(msg("Inline equation"));
    if (field.current.getAttribute("aria-label") !== label)
      field.current.setAttribute("aria-label", label);
    const mode = display ? "math" : "inline-math";
    if (field.current.defaultMode !== mode) field.current.defaultMode = mode;
  }, [display]);
  // Both a prop refresh and synchronous document history use the same setter.
  const synchronize = (value: string) => {
    if (!field.current) return;
    if (
      lastAcknowledged.current !== value &&
      field.current.getValue("latex-without-placeholders") !== value
    ) {
      const selection = field.current.selection;
      cancelPointerSelection.current();
      clearSelection.current();
      restoreMathFieldValue(
        field.current,
        mathTextFormattingInput(mathLiveFontDeclarations(value), initialMacros.current),
      );
      field.current.resetUndo();
      const end = field.current.lastOffset;
      editStart.current = null;
      edits.current = null;
      const bookmark = takeSelection.current?.(field.current, appliedMacroSignature.current);
      if (bookmark) applyMathSelection(field.current, bookmark);
      else
        field.current.selection = {
          ...selection,
          ranges: selection.ranges.map(([from, to]) => [Math.min(from, end), Math.min(to, end)]),
        };
      dirty.current = false;
      reportDraft(draftId, false);
    }
    if (lastAcknowledged.current !== value && !dirty.current)
      baseline.current = fieldSource(field.current);
    lastAcknowledged.current = value;
    refreshMathFieldAccessibleLabel(field.current);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Expose the current value synchronizer to MathLive.
  useLayoutEffect(() => {
    syncValue.current = synchronize;
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- syncs external changes into the mounted field
  useEffect(() => {
    if (!field.current) return;
    if (field.current.readOnly !== disabled) field.current.readOnly = disabled;
    syncValue.current(value);
  }, [disabled, value, reportDraft, draftId]);
  return (
    <span ref={host} className="scient-latex-mathfield" contentEditable={false}>
      <span ref={preview} className="scient-latex-math-preview" aria-label={value} />
    </span>
  );
});
