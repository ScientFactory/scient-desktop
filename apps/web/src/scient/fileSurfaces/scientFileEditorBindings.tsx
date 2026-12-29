import { useStableCallback } from "~/hooks/useStableCallback";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { EditorSelection } from "@pierre/diffs/edit";
import type { GetHoveredLineResult, SelectedLineRange } from "@pierre/diffs";
import type { Editor } from "@pierre/diffs/edit";
import { useGT } from "gt-react";
import { MessageSquarePlus } from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  type KeyboardEvent,
  type MutableRefObject,
  type ReactNode,
  type RefObject,
} from "react";

import { normalizeLineBreaks } from "@pierre/diffs";
import { MathInputTools } from "~/scient/math/input/MathInputTools";
import type { MathInputController } from "~/scient/math/input/controller";
import { sourceMathController, sourceMathOwnsEvent } from "~/scient/math/input/sourceAdapter";
import { installLatexFileCompletion } from "~/scient/latex/latexFileCompletion";
import { bibliographyPaths } from "~/scient/latex/latexAuthoringModel";
import { useLatexCitationSuggestions } from "~/scient/latex/useLatexCitationSuggestions";
import type { MarkdownPersistenceLease } from "~/scient/markdownEditor/persistence/markdownPersistenceRegistry";
import {
  diffSourceLines,
  diffSourceStrings,
  normalizedEditsFromSourcePatches,
  sourceStringChange,
  SourceText,
  type DocumentSourcePatch,
} from "@scientfactory/scient-document";
import {
  pierreForm,
  pierreLineEnding,
  pierrePosition,
  pierreText,
  sourceEditHistoryOptions,
  sourceOffsetOfPierrePosition,
} from "~/scient/markdownEditor/host/sourceLineEndings";

import {
  FILE_ACTIVE_RANGE_ATTRIBUTE,
  SCIENT_FILE_UNSAFE_CSS,
  type FilePostRender,
} from "./StaticTextFileSurface";

// The workspace can focus a heading or the first visible line just by opening
// a file or closing a menu. Only an editor gesture gives review a return point.
export function useReviewEditor(surfaceRef: RefObject<HTMLElement | null>, enabled = true) {
  const last = useRef<WeakRef<Element> | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observe native beforeinput before Pierre consumes it without firing input
  useLayoutEffect(() => {
    const surface = surfaceRef.current;
    if (!surface || !enabled) return;
    const remember = (event: Event) => {
      if (
        event.type === "keydown" &&
        !/^(Arrow(Left|Right|Up|Down)|Home|End|PageUp|PageDown)$/.test(
          (event as globalThis.KeyboardEvent).key,
        )
      )
        return;
      const editor = (event.target as Element | null)?.closest?.("diffs-container, .ProseMirror");
      if (editor && last.current?.deref() !== editor) last.current = new WeakRef(editor);
    };
    const controller = new AbortController();
    for (const type of ["pointerdown", "keydown", "beforeinput", "input"]) {
      surface.addEventListener(type, remember, { capture: true, signal: controller.signal });
    }
    return () => {
      controller.abort();
      last.current = null;
    };
  }, [surfaceRef, enabled]);
  return last;
}

const sourceSurfaces = new WeakMap<
  object,
  {
    surface: HTMLElement;
    gesture: ReturnType<typeof useReviewEditor> | null;
  }
>();

export function focusFileEditorFromPanel<Annotation>(
  editor: Editor<"file", Annotation, undefined>,
  revealLine: number | null,
) {
  if (editor.getViewState().selections?.length) {
    editor.focus({ preventScroll: true });
    return;
  }
  // A previous caret may have been dismissed since the last interaction.
  const gesture = sourceSurfaces.get(editor)?.gesture;
  if (gesture) gesture.current = null;
  editor.focus({ preventScroll: true, lineNumber: revealLine ?? "first-visible" });
}

/** A review choice can unmount its own button. Restore only an actual
 * caret, since focusing an empty selection can type at the file start. */
export function focusSourceCaret<Annotation>(editor: Editor<"file", Annotation, undefined> | null) {
  if (!editor?.getFile() || !editor.getViewState().selections?.length) return false;
  const binding = sourceSurfaces.get(editor);
  const host = binding?.surface.querySelector("diffs-container");
  if (binding?.gesture && binding.gesture.current?.deref() !== host) return false;
  const input = host?.shadowRoot?.querySelector<HTMLElement>(
    '[data-content][contenteditable="true"]',
  );
  if (!input?.isConnected) return false;
  // Pierre places the selection now but can defer focus until the next frame.
  // The review button disappears in this event, before the next key arrives.
  editor.focus({ preventScroll: true });
  input.focus({ preventScroll: true });
  return host?.shadowRoot?.activeElement === input;
}

// The disk version and the draft can change adjacent lines. One coarse
// replacement moves a caret on the first line into the last. Refine small,
// line-aligned changes so Pierre maps each caret through its own edit.
function diskEdits(patch: ReturnType<typeof diffSourceLines>[number]) {
  const before = patch.removed.split(/(?<=\n)/u, 65);
  if (before.length < 2 || before.length > 64) return [patch];
  const after = patch.replacement.split(/(?<=\n)/u, 65);
  if (before.length !== after.length) return [patch];
  let offset = patch.start;
  return before.flatMap((line, index) => {
    const start = offset;
    offset += line.length;
    return diffSourceStrings(line, after[index]!).map((edit) => ({
      ...edit,
      start: start + edit.start,
      end: start + edit.end,
    }));
  });
}

// With no line-by-line match, the end of a replacement may be in a
// different paragraph. Anchor a single caret inside it to the last common
// prefix. Leave ranges, multiple cursors and unaffected lines to Pierre.
function diskCaret(
  selections: readonly EditorSelection[] | undefined,
  shown: string,
  patches: ReturnType<typeof diffSourceLines>,
) {
  if (selections?.length !== 1) return null;
  const { start, end } = selections[0]!;
  if (start.line !== end.line || start.character !== end.character) return null;
  const offset = sourceOffsetOfPierrePosition(SourceText.from(shown), start);
  if (offset === null) return null;
  let delta = 0;
  for (const patch of patches) {
    if (offset < patch.start) break;
    if (offset < patch.end && (/[\r\n]/u.test(patch.removed) || /[\r\n]/u.test(patch.replacement)))
      return patch.start + delta;
    delta += patch.replacement.length - patch.removed.length;
  }
  return null;
}

/**
 * Scient behaviour of the inherited workspace file editor: external document
 * session edits projected into the open editor, the reported editor
 * selection, the source math input, and the run shortcut.
 */
export function useScientFileEditorBindings<Annotation>({
  editor,
  environmentId,
  cwd,
  relativePath,
  editingBlocked,
  surfaceRef,
  externalPersistence,
  externalBindings,
  sharesHistory,
  dropsUndo,
  isReplaying,
  applyingExternal,
  editorSelectionFrameRef,
  reportEditorSelectionRef,
  onEditorSelectionChange,
  onRunShortcut,
  outsideSource,
  viewActive = true,
  projectedSource,
  shownSource,
  onShown,
  onCompositionSettled,
}: {
  editor: Editor<"file", Annotation, undefined> | null;
  environmentId: EnvironmentId;
  cwd: string;
  relativePath: string;
  editingBlocked: boolean;
  surfaceRef: RefObject<HTMLDivElement | null>;
  externalPersistence: MarkdownPersistenceLease | undefined;
  externalBindings: MutableRefObject<{
    externalPersistence: MarkdownPersistenceLease | undefined;
  }>;
  /** Undo and redo belong to a history shared with another view, not to this editor. */
  sharesHistory: boolean;
  /** Undo that no longer fits a newer version is dropped: no other view can take the writer on. */
  dropsUndo: boolean;
  /** Whether the change being made is this view's own Undo or Redo, replayed by another view. */
  isReplaying?: (() => boolean) | undefined;
  applyingExternal: MutableRefObject<boolean>;
  editorSelectionFrameRef: MutableRefObject<number | null>;
  reportEditorSelectionRef: MutableRefObject<() => void>;
  onEditorSelectionChange: ((selection: EditorSelection | null) => void) | undefined;
  onRunShortcut: ((selection: EditorSelection | null) => void) | undefined;
  /** A new version of the file, while the editor still shows the one before it. */
  outsideSource: string | null;
  /**
   * False while this editor is the dormant view of a paired document: it then takes no outside
   * update (it catches up when it becomes active) and so never refuses one for the document.
   */
  viewActive?: boolean;
  /** Set during an in-place projection to the exact source it moves the editor to. */
  projectedSource?: MutableRefObject<string | null>;
  /** The exact source the editor shows, when it can differ from Pierre's one-ending text. */
  shownSource?: () => string;
  /** The editor now shows `source`, accepted at `version`: its next edits are read against both. */
  onShown: (source: string, version: number) => void;
  onCompositionSettled?: () => void;
}) {
  const markShown = useStableCallback(onShown);
  const readShownSource = useStableCallback(() => shownSource?.() ?? editor?.getText() ?? "");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the editor stops recording its own undo once the history is shared
  useLayoutEffect(() => {
    if (sharesHistory) editor?.setOptions({ externalHistory: true });
  }, [editor, sharesHistory]);
  // Takes the newer version that waits for the composition in this editor to end.
  const takeHeldVersion = useRef<(() => void) | null>(null);
  const replayedVersion = useRef<number | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- notes which document version this view's own Undo or Redo made
  useLayoutEffect(
    () =>
      isReplaying
        ? externalPersistence?.subscribe(() => {
            if (isReplaying())
              replayedVersion.current = externalPersistence.getSnapshot().editVersion;
          })
        : undefined,
    [externalPersistence, isReplaying],
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- brings a new version of the file into the open editor, which holds its own text.
  useLayoutEffect(() => {
    takeHeldVersion.current = null;
    if (editor === null || outsideSource === null) return;
    if (externalPersistence === undefined) {
      moveEditorToSource(editor, outsideSource, applyingExternal);
      return;
    }
    const take = () => {
      takeHeldVersion.current = null;
      const { draftSource, editVersion, recoverySource } = externalPersistence.getSnapshot();
      // A newer version is on its way to this view.
      if (draftSource !== outsideSource) return;
      // Changing the text now would drop what is being composed.
      if (editor.isComposing) {
        takeHeldVersion.current = take;
        return;
      }
      const shown = readShownSource();
      const changes = diffSourceLines(shown, outsideSource);
      const choosingDisk = recoverySource === shown;
      const patches = choosingDisk ? changes.flatMap(diskEdits) : changes;
      const anchor = choosingDisk
        ? diskCaret(editor.getViewState().selections, shown, patches)
        : null;
      const prepare = () => prepareShownSourceEdits(editor, shown, shown, patches);
      // A discarded draft must not be reachable through the old native undo stack.
      const prepared =
        dropsUndo && !sharesHistory ? prepareWithoutUndo(editor, prepare) : prepare();
      if (prepared === null) return;
      applyShownSource({ applyingExternal, projectedSource }, outsideSource, prepared);
      markShown(outsideSource, editVersion);
      const offset =
        replayedVersion.current === editVersion
          ? sourceEditHistoryOptions(patches).selectionAfter?.head
          : anchor;
      if (offset == null) return;
      const caret = pierrePosition(SourceText.from(outsideSource), offset);
      editor.setViewState({ selections: [{ start: caret, end: caret, direction: 0 }] });
    };
    take();
  }, [
    applyingExternal,
    dropsUndo,
    sharesHistory,
    editor,
    externalPersistence,
    markShown,
    outsideSource,
    projectedSource,
    readShownSource,
  ]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers an external-projection applier with the editor persistence layer until unmount
  useLayoutEffect(
    () =>
      viewActive
        ? externalPersistence?.registerExternalProjection((update) => {
            if (!editor || !editor.getFile() || editor.isComposing) return "defer";
            const shown = readShownSource();
            const prepare = () =>
              prepareShownSourceEdits(editor, shown, update.previousSource, update.patches);
            const prepared =
              prepare() ??
              (dropsUndo && !sharesHistory && shown === update.previousSource
                ? prepareWithoutUndo(editor, prepare)
                : null);
            if (!prepared) return null;
            return () => {
              applyShownSource({ applyingExternal, projectedSource }, update.source, prepared);
              markShown(update.source, update.editVersion);
            };
          })
        : undefined,
    [
      applyingExternal,
      dropsUndo,
      editor,
      externalPersistence,
      markShown,
      sharesHistory,
      viewActive,
      projectedSource,
      readShownSource,
    ],
  );

  const reportEditorSelection = () => {
    if (onEditorSelectionChange === undefined) return;
    if (editorSelectionFrameRef.current !== null) {
      cancelAnimationFrame(editorSelectionFrameRef.current);
    }
    editorSelectionFrameRef.current = requestAnimationFrame(() => {
      editorSelectionFrameRef.current = null;
      onEditorSelectionChange(editor?.getViewState().selections?.at(-1) ?? null);
    });
  };
  const mathEditable = useRef(!editingBlocked);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps a ref mirroring whether editing is blocked for imperative math handlers to read
  useLayoutEffect(() => {
    mathEditable.current = !editingBlocked;
  });
  // The manuscript surface tracks both panes together. A bibliography can
  // open directly in the panel or in a linked Source pane.
  const bibliography = /\.bib$/iu.test(relativePath);
  const gesture = useReviewEditor(surfaceRef, bibliography);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- bind review focus to this editor's mounted input
  useLayoutEffect(() => {
    const surface = surfaceRef.current;
    if (!editor || !surface || !externalPersistence || !viewActive || editingBlocked) return;
    sourceSurfaces.set(editor, { surface, gesture: bibliography ? gesture : null });
    return () => {
      sourceSurfaces.delete(editor);
    };
  }, [editor, surfaceRef, externalPersistence, viewActive, editingBlocked, bibliography, gesture]);

  const canEditMath = useStableCallback(() => mathEditable.current);
  const mathInput = (() => {
    const format = /\.tex$/iu.test(relativePath)
      ? "latex"
      : /\.(?:md|markdown)$/iu.test(relativePath)
        ? "markdown"
        : null;
    return format && editor ? sourceMathController(editor, format, canEditMath) : null;
  })();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- attaches the math input controller to the surface DOM node until unmount
  useEffect(() => {
    const host = surfaceRef.current;
    if (!host || !mathInput) return;
    return mathInput.attach(host, sourceMathOwnsEvent);
  }, [mathInput, surfaceRef]);
  const isLatex = /\.tex$/iu.test(relativePath);
  const citationSuggestions = useLatexCitationSuggestions({
    environmentId: isLatex ? environmentId : null,
    root: cwd,
    bibliography: () => {
      const source = editor?.getText() ?? "";
      // A file included by another has its bibliography there, which this editor does not read.
      return {
        paths: bibliographyPaths(source, relativePath),
        wholeDocument: /\\documentclass\b/u.test(source),
      };
    },
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- installs LaTeX completion on the editor and surface DOM node until unmount
  useEffect(() => {
    const host = surfaceRef.current;
    if (!host || !editor || !isLatex) return;
    return installLatexFileCompletion(
      editor,
      host,
      () => mathEditable.current,
      citationSuggestions,
    );
  }, [editor, isLatex, citationSuggestions, surfaceRef]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps a ref mirroring the selection reporter for the document listener to call
  useLayoutEffect(() => {
    reportEditorSelectionRef.current = reportEditorSelection;
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for document selectionchange events and reports the editor selection until unmount
  useEffect(() => {
    if (onEditorSelectionChange === undefined) return;
    const handleSelectionChange = () => {
      const surface = surfaceRef.current;
      if (surface === null || !surface.contains(document.activeElement)) return;
      reportEditorSelection();
    };
    document.addEventListener("selectionchange", handleSelectionChange);
    return () => {
      document.removeEventListener("selectionchange", handleSelectionChange);
      if (editorSelectionFrameRef.current !== null) {
        cancelAnimationFrame(editorSelectionFrameRef.current);
        editorSelectionFrameRef.current = null;
      }
    };
  }, [editorSelectionFrameRef, onEditorSelectionChange, reportEditorSelection, surfaceRef]);

  return {
    mathInput,
    /** Whether a newer version waits for the composition in this editor to end. */
    isHolding: () => takeHeldVersion.current !== null,
    onCompositionEnd: () =>
      queueMicrotask(() => {
        externalBindings.current.externalPersistence?.resumeExternalUpdates();
        takeHeldVersion.current?.();
        onCompositionSettled?.();
      }),
    onKeyDownCapture: (event: KeyboardEvent<HTMLDivElement>) => {
      if (
        onRunShortcut === undefined ||
        event.key !== "Enter" ||
        (!event.metaKey && !event.ctrlKey) ||
        event.altKey ||
        event.shiftKey
      ) {
        return;
      }
      event.preventDefault();
      // The editor's own Cmd+Enter inserts a line, which would make the file differ from the save.
      event.stopPropagation();
      onRunShortcut(editor?.getViewState().selections?.at(-1) ?? null);
    },
  };
}

/**
 * Prepares exact source patches against an editor that shows `shown` (the exact source) in its
 * own single line ending. Offsets go through the source's line table, and inserted line breaks
 * are written in the editor's ending. Null when the editor does not show `previousSource`.
 */
export function prepareShownSourceEdits<Annotation>(
  editor: Editor<"file", Annotation, undefined>,
  shown: string,
  previousSource: string,
  patches: ReadonlyArray<DocumentSourcePatch>,
) {
  if (shown !== previousSource) return null;
  const displayed = editor.getText();
  const ending = pierreLineEnding(displayed);
  const previous = SourceText.from(previousSource);
  const next = previous
    .apply(
      patches.map((patch) => ({ ...patch, removed: previousSource.slice(patch.start, patch.end) })),
    )
    .toString();
  const nextEnding = pierreLineEnding(next);
  const hasBreaks = /[\r\n]/u;
  if (
    displayed === previousSource &&
    next === pierreForm(next) &&
    (nextEnding === ending || !hasBreaks.test(displayed) || !hasBreaks.test(next))
  )
    return editor.prepareExternalEdits(
      previousSource,
      patches.map((patch) => ({ start: patch.start, end: patch.end, text: patch.replacement })),
    );
  // Pierre shows a source in one ending, its first: map through the normalized text. Line breaks
  // that change only their ending are no edit there, and would carry off a caret between them.
  const text = normalizeLineBreaks(displayed);
  const display = SourceText.from(displayed);
  const edits = normalizedEditsFromSourcePatches(
    previous,
    patches.map((patch) => ({ ...patch, removed: previousSource.slice(patch.start, patch.end) })),
  ).flatMap((edit) =>
    diffSourceLines(text.slice(edit.start, edit.end), edit.text).map((part) => ({
      start: display.sourceOffset(edit.start + part.start),
      end: display.sourceOffset(edit.start + part.end),
      text: pierreText(part.replacement, ending),
    })),
  );
  const prepared = editor.prepareExternalEdits(displayed, edits);
  if (prepared === null || nextEnding === ending || !hasBreaks.test(next)) return prepared;
  return () => {
    prepared();
    adoptLineEnding(editor, nextEnding);
  };
}

/**
 * Has the editor write `ending`, with its selection and scroll as they are. Not when its own undo
 * reaches into the text: it then keeps the ending it has, and its edits still map to the source.
 */
function adoptLineEnding<Annotation>(
  editor: Editor<"file", Annotation, undefined>,
  ending: string,
) {
  const displayed = editor.getText();
  const adopted = pierreText(displayed, ending);
  if (adopted === displayed) return;
  const prepared = editor.prepareExternalEdits(displayed, [minimalSourceEdit(displayed, adopted)]);
  if (prepared === null) return;
  const view = editor.getViewState();
  prepared();
  editor.setViewState(view);
}

/** The smallest edit from one source to another, so a caret elsewhere stays where it is. */
export function minimalSourceEdit(previous: string, current: string) {
  const { start, end, afterEnd } = sourceStringChange(previous, current);
  return { start, end, text: current.slice(start, afterEnd) };
}

/**
 * Moves an editor to a source as the smallest edit, which keeps your place.
 * It never joins your undo history, where undoing it would save the older text over the newer file:
 * your own edits are rebased around it, or dropped where they cannot be.
 */
export function moveEditorToSource<Annotation>(
  editor: Editor<"file", Annotation, undefined>,
  source: string,
  applyingExternal: MutableRefObject<boolean>,
) {
  const previous = editor.getText();
  if (editor.isComposing || normalizeLineBreaks(previous) === normalizeLineBreaks(source)) return;
  // The editor keeps its own line ending, whatever the source has: endings are no part of the edit.
  const shown = pierreText(source, pierreLineEnding(previous));
  const edit = minimalSourceEdit(previous, shown);
  const prepare = () => editor.prepareExternalEdits(previous, [edit]);
  const prepared = prepare() ?? prepareWithoutUndo(editor, prepare);
  if (prepared !== null) applyShownSource({ applyingExternal }, source, prepared);
}

/**
 * An outside edit your own undo could not be rebased around: without a history to rebase, Pierre
 * takes it, and clears what it had recorded only as it is applied. Your next edits are recorded
 * again. Null, with your undo kept, when Pierre refuses the edit for another reason.
 */
export function prepareWithoutUndo<Annotation>(
  editor: Editor<"file", Annotation, undefined>,
  prepare: () => (() => void) | null,
): (() => void) | null {
  const withoutHistory = <Result,>(run: () => Result): Result => {
    editor.setOptions({ externalHistory: true });
    try {
      return run();
    } finally {
      editor.setOptions({ externalHistory: false });
    }
  };
  // Pierre applies an edit only in the history setting it was prepared in.
  const apply = withoutHistory(prepare);
  return apply && (() => withoutHistory(apply));
}

/**
 * Runs an edit that moves the editor to the document's `source` (not the writer's typing): the
 * change Pierre reports for it is not taken as an edit, and while it runs the editor is known to
 * show `source` exactly, every line ending included.
 */
export function applyShownSource(
  guards: {
    readonly applyingExternal: MutableRefObject<boolean>;
    readonly projectedSource?: MutableRefObject<string | null> | undefined;
  },
  source: string,
  apply: () => void,
): void {
  guards.applyingExternal.current = true;
  if (guards.projectedSource) guards.projectedSource.current = source;
  try {
    apply();
  } finally {
    guards.applyingExternal.current = false;
    if (guards.projectedSource) guards.projectedSource.current = null;
  }
}

type RenderedFile = Pick<Parameters<FilePostRender>[1], "setSelectedLines">;

/**
 * Draws the selected or active line range in place. The range stays out of the editor's options,
 * since a change there rebuilds the editor, which collapses a drag and can lose a click.
 */
export function useScientFileLineRange(
  selectedRange: SelectedLineRange | null,
  activeLineRange: SelectedLineRange | null | undefined,
) {
  const rendered = useRef<{ fileContainer: HTMLElement; instance: RenderedFile } | null>(null);
  const draw = useStableCallback((fileContainer: HTMLElement, instance: RenderedFile) => {
    rendered.current = { fileContainer, instance };
    const showsActiveRange = selectedRange === null && activeLineRange != null;
    fileContainer.toggleAttribute(FILE_ACTIVE_RANGE_ATTRIBUTE, showsActiveRange);
    instance.setSelectedLines(
      selectedRange ?? activeLineRange ?? null,
      showsActiveRange
        ? { notify: false, activeLineSide: "additions", lineNumberOnly: false }
        : { notify: false },
    );
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the editor sets its selected lines plainly as it renders, so the range's style is drawn after that.
  useLayoutEffect(() => {
    if (rendered.current === null || !rendered.current.fileContainer.isConnected) return;
    draw(rendered.current.fileContainer, rendered.current.instance);
  });
  return draw;
}

/** The source math input row above an editable `.tex` or Markdown source. */
export function ScientMathSourceToolbar(props: {
  readonly mathInput: MathInputController | null;
  readonly editingBlocked: boolean;
}) {
  return props.mathInput && !props.editingBlocked ? (
    <div className="scient-math-source-toolbar">
      <MathInputTools controller={props.mathInput} />
    </div>
  ) : null;
}

const FILE_EDITOR_ACTION_GUTTER_UNSAFE_CSS = `
  ${SCIENT_FILE_UNSAFE_CSS}

  [data-gutter-utility-slot] {
    right: auto;
    left: 0;
    justify-content: flex-start;
    opacity: 0;
    pointer-events: none;
  }

  [data-line]:hover [data-gutter-utility-slot],
  [data-line]:focus-within [data-gutter-utility-slot],
  [data-gutter-utility-slot]:focus-within {
    opacity: 1;
    pointer-events: auto;
  }
`;

/** The editor's styles; compute actions stay quiet until their source line is engaged. */
export function scientFileEditorUnsafeCss(gutterUtilityVisibility: "always" | "hover"): string {
  const base =
    gutterUtilityVisibility === "hover"
      ? FILE_EDITOR_ACTION_GUTTER_UNSAFE_CSS
      : SCIENT_FILE_UNSAFE_CSS;
  return `${base}
    :host([data-scient-retained-selection]) [data-caret] {
      visibility: visible !important;
    }
    :host([data-scient-retained-selection]:not(:focus-within)) [data-caret] {
      animation: none;
      opacity: 0.65;
    }
  `;
}

/**
 * The editor's gutter utility when a surface adds its own action (the compute
 * run-cell button): that action, then Add comment for the hovered line.
 */
export function scientEditorGutterUtility(
  renderEditorGutterAction:
    | ((getHoveredLine: () => GetHoveredLineResult<"file"> | undefined) => ReactNode)
    | undefined,
  enableFileComments: boolean,
  handleGutterUtilityClick: (range: SelectedLineRange) => void,
) {
  return renderEditorGutterAction === undefined
    ? {}
    : {
        renderGutterUtility: (getHoveredLine: () => GetHoveredLineResult<"file"> | undefined) => (
          <div className="flex items-center gap-px">
            {renderEditorGutterAction(getHoveredLine)}
            {enableFileComments ? (
              <AddCommentGutterButton
                onClick={() => {
                  const hoveredLine = getHoveredLine();
                  if (hoveredLine !== undefined) {
                    handleGutterUtilityClick({
                      start: hoveredLine.lineNumber,
                      end: hoveredLine.lineNumber,
                    });
                  }
                }}
              />
            ) : null}
          </div>
        ),
      };
}

function AddCommentGutterButton(props: { readonly onClick: () => void }) {
  const gt = useGT();
  return (
    <button
      type="button"
      className="flex size-5 cursor-pointer items-center justify-center rounded-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
      aria-label={gt`Add comment`}
      onClick={props.onClick}
    >
      <MessageSquarePlus className="size-3" />
    </button>
  );
}
