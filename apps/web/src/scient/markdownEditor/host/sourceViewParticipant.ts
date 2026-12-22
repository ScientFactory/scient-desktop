import type { Editor, EditorSelection } from "@pierre/diffs/edit";
import { SourceText } from "@scientfactory/scient-document";
import { useEffect, useLayoutEffect, useRef, type MutableRefObject, type RefObject } from "react";

import {
  applyShownSource,
  minimalSourceEdit,
  prepareShownSourceEdits,
} from "~/scient/fileSurfaces/scientFileEditorBindings";
import { matchesScientMarkdownShortcut } from "../shortcuts";

import type { MarkdownPersistenceLease } from "../persistence/markdownPersistenceRegistry";
import { markdownViewIsActive, type MarkdownViewBinding } from "./MarkdownPairedViews";
import { leaseSharesHistory } from "./sharedHistoryLease";
import type {
  MarkdownViewAnchor,
  MarkdownViewParticipant,
  MarkdownViewRequestOptions,
  MarkdownViewTarget,
} from "./markdownViewSwitch";
import { pierreForm, pierrePosition, sourceOffsetOfPierrePosition } from "./sourceLineEndings";
import { viewCatchUpPatches } from "./viewCatchUp";

/**
 * The line index of the source the editor shows, built once per version it shows. Ordinary
 * typing asks for the version it just produced, so this rebuilds at most once per edit.
 */
export function useShownSourceText(
  persistence: MarkdownPersistenceLease | undefined,
): (source: string) => SourceText {
  const cache = useRef<{ source: string; text: SourceText } | null>(null);
  return (source) => {
    const cached = cache.current;
    if (cached !== null && cached.source === source) return cached.text;
    // The document keeps an index of its current draft, updated patch by patch.
    const text =
      persistence !== undefined &&
      leaseSharesHistory(persistence) &&
      persistence.getSnapshot().draftSource === source
        ? persistence.getDraftText()
        : SourceText.from(source);
    cache.current = { source, text };
    return text;
  };
}

type FileEditor<Annotation> = Editor<"file", Annotation, undefined>;

/**
 * Undo or redo a key press asks for, by the writer's Markdown shortcuts (a non-Latin layout
 * matches by the physical key, as in Rendered).
 */
function historyKey(event: KeyboardEvent): "undo" | "redo" | null {
  if (event.isComposing) return null;
  if (matchesScientMarkdownShortcut(event, "redo")) return "redo";
  if (matchesScientMarkdownShortcut(event, "undo")) return "undo";
  return null;
}

export interface SourceViewBindings<Annotation> {
  readonly viewBinding: MarkdownViewBinding | undefined;
  readonly persistence: MarkdownPersistenceLease | undefined;
  readonly editor: FileEditor<Annotation> | null;
  readonly surfaceRef: RefObject<HTMLDivElement | null>;
  /** The editor shows the lease's projection and may take edits. */
  readonly projectionReady: MutableRefObject<boolean>;
  readonly applyingExternal: MutableRefObject<boolean>;
  readonly projectedSource: MutableRefObject<string | null>;
  /** The exact source (all its line endings) the editor shows. */
  readonly shownSource: () => string;
  /** The accepted version the editor's text was last taken from; null when unknown. */
  readonly appliedVersion: () => number | null;
  readonly shownText: (source: string) => SourceText;
  /** The editor now shows `source`, accepted at `version`. */
  readonly onShown: (source: string, version: number) => void;
}

const ROW_SELECTOR = "[data-line]";

function viewportOf(surface: HTMLElement | null): HTMLElement | null {
  return surface?.querySelector<HTMLElement>(".file-preview-virtualizer") ?? null;
}

function lineRows(viewport: HTMLElement): HTMLElement[] {
  const root = viewport.querySelector("diffs-container")?.shadowRoot;
  return root ? [...root.querySelectorAll<HTMLElement>(ROW_SELECTOR)] : [];
}

/** The first line whose row reaches below the viewport's top, and its offset from that top. */
function firstVisibleLine(viewport: HTMLElement): { line: number; pixelOffset: number } | null {
  const top = viewport.getBoundingClientRect().top;
  for (const row of lineRows(viewport)) {
    const line = Number.parseInt(row.dataset.line ?? "", 10);
    if (!Number.isFinite(line)) continue;
    const rect = row.getBoundingClientRect();
    if (rect.bottom > top) return { line: line - 1, pixelOffset: rect.top - top };
  }
  return null;
}

function scrollLineTo(viewport: HTMLElement, line: number, pixelOffset: number): boolean {
  const top = viewport.getBoundingClientRect().top;
  const row = lineRows(viewport).find(
    (candidate) => Number.parseInt(candidate.dataset.line ?? "", 10) === line + 1,
  );
  if (row === undefined) return false;
  viewport.scrollTop += row.getBoundingClientRect().top - top - pixelOffset;
  return true;
}

function selectionAnchor(
  text: SourceText,
  selection: EditorSelection | undefined,
): MarkdownViewAnchor["selection"] {
  if (selection === undefined) return null;
  const start = sourceOffsetOfPierrePosition(text, selection.start);
  const end = sourceOffsetOfPierrePosition(text, selection.end);
  if (start === null || end === null) return null;
  return selection.direction === -1 ? { anchor: end, head: start } : { anchor: start, head: end };
}

/**
 * Brings Pierre to `target` in place, as the same changes Rendered made where the document's log
 * still has them (a caret between two of them stays put), else as one edit; either way it ends on
 * the text Pierre shows for it (`pierreForm`). False when Pierre cannot take it now.
 */
export function prepareSourceEditor<Annotation>(
  bindings: SourceViewBindings<Annotation>,
  editor: FileEditor<Annotation>,
  persistence: MarkdownPersistenceLease,
  target: MarkdownViewTarget,
): boolean {
  const next = pierreForm(target.source);
  const shown = bindings.shownSource();
  if (shown !== target.source && editor.getText() === pierreForm(shown)) {
    const patches = viewCatchUpPatches(persistence, shown, bindings.appliedVersion(), target);
    const exact = prepareShownSourceEdits(editor, shown, shown, patches);
    if (exact !== null) applyShownSource(bindings, target.source, exact);
  }
  // Whatever Pierre shows now, one edit takes it the rest of the way.
  const displayed = editor.getText();
  if (displayed !== next) {
    const prepared = editor.prepareExternalEdits(displayed, [minimalSourceEdit(displayed, next)]);
    if (prepared === null) return false;
    applyShownSource(bindings, target.source, prepared);
  }
  return editor.getText() === next;
}

/**
 * Takes the document's next undo or redo step in a shown Source view, and shows it there. With
 * `basedOnVersion` only that step: nothing when the document has moved on since.
 */
function takeHistoryStep<Annotation>(
  bindings: SourceViewBindings<Annotation>,
  viewBinding: MarkdownViewBinding,
  persistence: MarkdownPersistenceLease,
  command: "undo" | "redo",
  basedOnVersion?: number,
): void {
  const editor = bindings.editor;
  if (!editor || !markdownViewIsActive(viewBinding) || editor.isComposing) return;
  const before = bindings.shownSource();
  if (before !== persistence.getSnapshot().draftSource) return;
  const options = {
    origin: "source" as const,
    ...(basedOnVersion === undefined ? {} : { basedOnVersion }),
  };
  const outcome = command === "undo" ? persistence.undo(options) : persistence.redo(options);
  if (!outcome.applied) return;
  const after = persistence.getSnapshot();
  const prepared = prepareShownSourceEdits(editor, before, before, outcome.change.patches);
  // Without an in-place edit the editor reloads the accepted source on its next render.
  if (prepared === null) return;
  applyShownSource(bindings, after.draftSource, prepared);
  bindings.onShown(after.draftSource, after.editVersion);
  if (outcome.selection !== null) {
    const text = persistence.getDraftText();
    const start = Math.min(outcome.selection.anchor, outcome.selection.head);
    const end = Math.max(outcome.selection.anchor, outcome.selection.head);
    editor.setViewState({
      selections: [
        {
          start: pierrePosition(text, start),
          end: pierrePosition(text, end),
          direction: start === end ? 0 : outcome.selection.head < outcome.selection.anchor ? -1 : 1,
        },
      ],
    });
  }
}

/** Registers a paired Source view with its document's view switch. */
export function useMarkdownSourceView<Annotation>(bindings: SourceViewBindings<Annotation>) {
  const latest = useRef(bindings);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the latest bindings for the switch's synchronous callbacks
  useLayoutEffect(() => {
    latest.current = bindings;
  });
  const { viewBinding, persistence, editor } = bindings;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers this source view with the document's view switch while its editor is attached
  useEffect(() => {
    if (!viewBinding || !persistence || !editor) return;
    const read = () => latest.current;
    /** Gives this view input at `anchor` (or the revealed line), and focus unless asked not to. */
    const takeInput = (anchor: MarkdownViewAnchor | null, options: MarkdownViewRequestOptions) => {
      // Input is given only once this view shows the accepted text. Its version can be newer
      // than the one this view last took (the text went back to what it shows: A, B, A, with
      // nothing to prepare): edits are based on it from now on.
      const accepted = persistence.getSnapshot();
      if (read().shownSource() === accepted.draftSource)
        read().onShown(accepted.draftSource, accepted.editVersion);
      if (options.revealLine !== undefined) {
        editor.focus({ lineNumber: options.revealLine, preventScroll: false });
        return;
      }
      const text = read().shownText(read().shownSource());
      const viewport = viewportOf(read().surfaceRef.current);
      if (anchor?.top && viewport) {
        const { line } = pierrePosition(text, anchor.top.sourceOffset);
        if (!scrollLineTo(viewport, line, anchor.top.pixelOffset)) {
          // The line is not rendered yet: estimate, then settle once the virtualizer draws it.
          const rowHeight = lineRows(viewport)[0]?.getBoundingClientRect().height || 20;
          viewport.scrollTop = Math.max(0, line * rowHeight - anchor.top.pixelOffset);
          const pixelOffset = anchor.top.pixelOffset;
          requestAnimationFrame(() => scrollLineTo(viewport, line, pixelOffset));
        }
      }
      if (anchor?.selection) {
        const { selection } = anchor;
        const state = editor.getViewState();
        const start = Math.min(selection.anchor, selection.head);
        const end = Math.max(selection.anchor, selection.head);
        editor.setViewState({
          selections: [
            {
              start: pierrePosition(text, start),
              end: pierrePosition(text, end),
              direction: start === end ? 0 : selection.head < selection.anchor ? -1 : 1,
            },
          ],
          // Supplying the view keeps Pierre from scrolling to the caret.
          view: {
            scrollLeft: state.view?.scrollLeft ?? 0,
            ...(viewport ? { scrollTop: viewport.scrollTop } : {}),
          },
        });
      }
      if (options.focus !== false) editor.focus({ preventScroll: anchor?.top != null });
    };
    const participant: MarkdownViewParticipant = {
      isComposing: () => editor.isComposing,
      // Unconverted input belongs to the rich view; Source never retains any.
      holdReason: () => null,
      shownVersion: () => {
        const snapshot = persistence.getSnapshot();
        return read().projectionReady.current && read().shownSource() === snapshot.draftSource
          ? snapshot.editVersion
          : null;
      },
      prepare: (target) => {
        if (!editor.getFile() || editor.isComposing) return false;
        if (read().shownSource() !== target.source) {
          if (!prepareSourceEditor(read(), editor, persistence, target)) return false;
        }
        read().projectionReady.current = true;
        read().onShown(target.source, target.editVersion);
        return true;
      },
      captureAnchor: () => {
        const text = read().shownText(read().shownSource());
        const selection = selectionAnchor(text, editor.getViewState().selections?.at(-1));
        const viewport = viewportOf(read().surfaceRef.current);
        const visible = viewport ? firstVisibleLine(viewport) : null;
        const top =
          visible === null || visible.line >= text.lineCount
            ? null
            : { sourceOffset: text.lineStart(visible.line), pixelOffset: visible.pixelOffset };
        return selection === null && top === null ? null : { selection, top };
      },
      activate: (anchor, options) => {
        takeInput(anchor, options);
        // Then a step Rendered could not show, at the caret both had. Only Rendered's shared
        // history hands one over, so the lease has that history.
        const step = options.historyStep;
        if (step)
          takeHistoryStep(read(), viewBinding, persistence, step.direction, step.basedOnVersion);
      },
      deactivate: () => {
        const surface = read().surfaceRef.current;
        if (surface?.contains(surface.ownerDocument.activeElement)) editor.blur();
      },
      reveal: (line) => editor.focus({ lineNumber: line, preventScroll: false }),
      focus: () => editor.focus({ preventScroll: true }),
    };
    return viewBinding.viewSwitch.register("source", participant);
  }, [viewBinding, persistence, editor]);

  // Undo and redo in a paired Source view go to the document's one history (shared with
  // Rendered), never to Pierre's own stack: keys, the Edit menu and the browser's history input.
  // Attached for the surface's whole life, so an editor being reattached (a reload) never lets
  // one reach Pierre; with no editor to show it, the input is dropped.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- routes the source editor's undo inputs to the document history until unmount
  useEffect(() => {
    const surface = bindings.surfaceRef.current;
    // A lease without the document's history leaves undo to the editor.
    if (!viewBinding || !persistence || !leaseSharesHistory(persistence) || surface === null)
      return;
    const read = () => latest.current;
    const perform = (command: "undo" | "redo") =>
      takeHistoryStep(read(), viewBinding, persistence, command);
    const onKeyDown = (event: KeyboardEvent) => {
      const command = historyKey(event);
      if (command === null) return;
      event.preventDefault();
      event.stopPropagation();
      perform(command);
    };
    const onBeforeInput = (event: InputEvent) => {
      if (event.inputType !== "historyUndo" && event.inputType !== "historyRedo") return;
      event.preventDefault();
      event.stopPropagation();
      perform(event.inputType === "historyUndo" ? "undo" : "redo");
    };
    surface.addEventListener("keydown", onKeyDown, { capture: true });
    surface.addEventListener("beforeinput", onBeforeInput, { capture: true });
    return () => {
      surface.removeEventListener("keydown", onKeyDown, { capture: true });
      surface.removeEventListener("beforeinput", onBeforeInput, { capture: true });
    };
  }, [viewBinding, persistence, bindings.surfaceRef]);
}
