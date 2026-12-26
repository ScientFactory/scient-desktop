import { moveFocus } from "../writing/menuCommand";
import { Extension, type Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import { useEditorState } from "@tiptap/react";
import { useEffect, useRef, useState } from "react";
import {
  clearScientMarkdownSearch,
  configureScientMarkdownSearch,
  navigateScientMarkdownSearch,
  scientMarkdownSearchPlugin,
  scientMarkdownSearchState,
} from "../markdownEditor/prosemirror/search";
import type { ScientFindBarController, ScientFindBarState } from "../writing/ScientFindBar";
import { afterEditorPaint } from "./afterEditorPaint";
import { isLatexBodyDefinition, isLatexLockedAtom } from "./latexVisualDocument";

export const LATEX_PROJECTION_METADATA_REPAIR = "latexProjectionMetadataRepair";

/** A locked atom or a definition is a hard match boundary: Find and Replace never span one. */
function unlocked(doc: ProseMirrorNode, match: { readonly from: number; readonly to: number }) {
  let locked = false;
  doc.nodesBetween(match.from, match.to, (node) => {
    locked = locked || isLatexLockedAtom(node) || isLatexBodyDefinition(node);
    return !locked;
  });
  return !locked;
}

/**
 * Replace stays inside one visible text run: it never bridges an atom,
 * overwrites code or consumes formatting at a run's edge. Find shows the rest.
 */
function replaceable(doc: ProseMirrorNode, match: { readonly from: number; readonly to: number }) {
  const start = doc.resolve(match.from);
  const run = start.nodeAfter;
  return (
    ["paragraph", "heading"].includes(start.parent.type.name) &&
    !!run?.isText &&
    match.to - match.from <= run.nodeSize &&
    !run.marks.some((mark) => mark.type.name === "code") &&
    unlocked(doc, match)
  );
}

/** Reuse document-text search without sending search transactions through the save lane. */
export const LatexVisualSearch = Extension.create({
  name: "latexVisualSearch",
  addProseMirrorPlugins: () => [scientMarkdownSearchPlugin(unlocked, { blockLocal: true })],
});

/**
 * Replace last block first to preserve positions, committing one block per paint. Stop on any
 * deviation from the prior replacement's document, source refusal, or composition;
 * typing/undo/external revisions must never receive stale offsets.
 */
function replaceByBlock(
  editor: Editor,
  targets: readonly { readonly from: number; readonly to: number }[],
  replacement: string,
  commit: () => boolean,
): () => void {
  let cancel = () => {};
  // Pending typing goes to the source first, so each block below is one change.
  if (editor.view.composing || !commit()) return cancel;
  const blocks = new Map<number, { readonly from: number; readonly to: number }[]>();
  for (const { from, to } of targets) {
    const block = editor.state.doc.resolve(from).start();
    blocks.set(block, [...(blocks.get(block) ?? []), { from, to }]);
  }
  const order = [...blocks.keys()].sort((a, b) => b - a);
  let expected = editor.state.doc;
  const trackMetadataRepair = ({ transaction }: { transaction: Transaction }) => {
    if (transaction.getMeta(LATEX_PROJECTION_METADATA_REPAIR) && transaction.before === expected)
      expected = transaction.doc;
  };
  editor.on("transaction", trackMetadataRepair);
  const stop = () => {
    cancel();
    editor.off("transaction", trackMetadataRepair);
  };
  const replaceBlock = (index: number) => {
    cancel = () => {};
    const matches = blocks.get(order[index]!);
    if (
      !matches ||
      editor.isDestroyed ||
      !editor.isEditable ||
      editor.view.composing ||
      editor.state.doc !== expected
    ) {
      stop();
      return;
    }
    let transaction = editor.state.tr;
    for (const match of matches.toReversed())
      transaction = transaction.insertText(replacement, match.from, match.to);
    editor.view.dispatch(index === 0 ? transaction.scrollIntoView() : transaction);
    // The editor refuses an edit its source cannot hold.
    if (editor.state.doc === expected || !commit()) {
      stop();
      return;
    }
    expected = editor.state.doc;
    if (index + 1 < order.length) cancel = afterEditorPaint(() => replaceBlock(index + 1));
    else editor.off("transaction", trackMetadataRepair);
  };
  replaceBlock(0);
  return stop;
}

/**
 * Use ordinary source commits for replacement, one block per paint and undo step. Stop at the first
 * refused block rather than continuing with stale or uncommitted positions.
 */
export function useLatexVisualSearch(
  editor: Editor | null,
  editable = false,
  commit: () => boolean = () => true,
  ownsRange: (from: number, to: number) => boolean = () => true,
) {
  const [open, setOpen] = useState(false);
  const [focusRequest, setFocusRequest] = useState(0);
  const returnFocus = useRef<HTMLElement | null>(null);
  // Replace all runs over several paints; closing the bar or starting again stops it.
  const stopReplacing = useRef(() => {});
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stops the in-flight replace-all walk on unmount
  useEffect(() => () => stopReplacing.current(), []);
  const search = useEditorState({
    editor,
    selector: ({ editor }) => (editor ? scientMarkdownSearchState(editor.state) : null),
  });
  const revealMatch = () => {
    editor?.view.dom
      .querySelector<HTMLElement>('[data-scient-markdown-search-match="active"]')
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  };
  const close = () => {
    stopReplacing.current();
    setOpen(false);
    if (editor)
      editor.view.dispatch(
        clearScientMarkdownSearch(editor.state.tr).setMeta("addToHistory", false),
      );
    const target = returnFocus.current;
    returnFocus.current = null;
    // The editor through its view, which puts back its selection; a native focus would
    // put the caret at the start. In the task that closed the bar, so the next keys reach it.
    moveFocus(() =>
      editor && !editor.isDestroyed && (!target?.isConnected || target === editor.view.dom)
        ? editor.view
        : target,
    );
  };
  const show = () => {
    if (!open)
      returnFocus.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setOpen(true);
    setFocusRequest((value) => value + 1);
  };
  const controller: ScientFindBarController = {
    view: editor?.view ?? null,
    configureFind: (input) => {
      if (!editor) return;
      editor.view.dispatch(
        configureScientMarkdownSearch(editor.state.tr, input).setMeta("addToHistory", false),
      );
      revealMatch();
    },
    navigateFind: (direction) => {
      if (!editor) return;
      editor.view.dispatch(
        navigateScientMarkdownSearch(editor.state.tr, direction).setMeta("addToHistory", false),
      );
      revealMatch();
    },
    replaceFind: (replacement, all) => {
      if (!editor || !editable) return false;
      const search = scientMarkdownSearchState(editor.state);
      const doc = editor.state.doc;
      // Found matches already skip locked atoms; checked again against the current document.
      const targets = (
        all ? search.matches : search.matches.slice(search.activeIndex).slice(0, 1)
      ).filter((match) => replaceable(doc, match));
      if (!targets.length || !commit() || editor.state.doc !== doc) return false;
      // Reject a batch crossing an include before publishing its last block.
      if (!ownsRange(targets[0]!.from, targets[targets.length - 1]!.to)) return false;
      stopReplacing.current();
      stopReplacing.current = replaceByBlock(editor, targets, replacement, commit);
      return true;
    },
    closeFind: close,
    setFindOpen: (value) => (value ? show() : close()),
  };
  const snapshot: ScientFindBarState = {
    editable,
    findActiveIndex: search?.activeIndex ?? 0,
    findCaseSensitive: search?.caseSensitive ?? false,
    findFocusRequest: focusRequest,
    findMatchCount: search?.matches.length ?? 0,
    findOpen: open,
    findQuery: search?.query ?? "",
    findWholeWord: search?.wholeWord ?? false,
  };
  return { controller, snapshot, open, show, close };
}
