import { shortcutLetter } from "../keyboard/keys";
import { fieldNavigation } from "./latexFieldNavigation";
import { createPortal } from "react-dom";
import {
  useContext,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { Extension, Node, type Editor, type Extensions, type JSONContent } from "@tiptap/core";
import type { Node as ProseMirrorNode, Slice } from "@tiptap/pm/model";
import { isLatexEmptyWrapper } from "./latexBeamer";
import { pasteInsideLatexWrapper } from "./latexWrapperTyping";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { Plugin, TextSelection, type Transaction } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { useStableCallback } from "~/hooks/useStableCallback";
import { LatexFocusNow } from "./latexFocusNow";
import { LatexDraftContext, restoredLatexFieldDraft } from "./LatexTextField";
import {
  latexInlineFieldContent,
  latexInlineFieldEdges,
  latexTableInlineContent,
  latexVisualNodeSignature,
  patchLatexInlineSource,
} from "./latexVisualDocument";
import { LatexWritingKeys } from "./latexWritingKeys";
import { LatexProseCompletion } from "./latexProseCompletion";
import { LatexCommandContext } from "./LatexCompletionContext";
import { createEditorBackgroundTask } from "./editorBackgroundTask";
import { afterEditorPaint } from "./afterEditorPaint";
import { createLatexFieldJournal } from "./latexFieldJournal";
import { latexProseEdit, type LatexFieldChange } from "./latexEditRanges";
import {
  latexEditedContent,
  latexEditsAccepted,
  latexEditsAfter,
  type LatexEditTracker,
  type LatexFieldHistory,
  latexFieldSelection,
} from "./latexEditTracker";
import { isSourceOwnedTyping } from "./visualTyping";
import { LatexStructuredSelection } from "./latexStructuredSelection";
import { latexAdmittedHtml, latexPastedTables } from "./latexPasteAdmission";
import { useLatexActionNotice } from "./latexObjectAuthoring";
import { useGT } from "gt-react";
import {
  activateLatexEditingTarget,
  clearLatexEditingTarget,
  LatexInlineOwnerContext,
} from "./latexEditingTarget";

/** The field's paragraph, carrying where `tracker`'s edits changed it when that is known. */
function editedParagraph(tracker: LatexEditTracker | null, doc: ProseMirrorNode) {
  return latexEditedContent(tracker, doc, doc.toJSON() as JSONContent).content?.[0];
}

/** What `paragraph` shows and where its edit changed it, when that is known. */
function fieldChange(paragraph: JSONContent | undefined): LatexFieldChange | null {
  if (!paragraph) return null;
  const edit = latexProseEdit(paragraph);
  return edit ? { edit, content: paragraph.content ?? [] } : null;
}

const inlineDocument = (source: string) => ({
  type: "doc",
  content: [{ type: "paragraph", content: latexInlineFieldContent(source) ?? [] }],
});

/** Source adoption is not an edit; outside the component, which the compiler cannot hold. */
function whileAdopting(adopting: { current: boolean }, adopt: () => void) {
  adopting.current = true;
  try {
    adopt();
  } finally {
    adopting.current = false;
  }
}

/**
 * Keys sent faster than `selectionchange` find the state's caret behind the one on screen,
 * where a previous key such as Home put it. Line checks and the caret's place read the screen's.
 */
function followDomCaret(view: EditorView) {
  const { selection } = view.state;
  const shown = view.dom.ownerDocument.getSelection();
  if (!(selection instanceof TextSelection) || !shown?.anchorNode || !shown.focusNode) return;
  if (!view.dom.contains(shown.anchorNode) || !view.dom.contains(shown.focusNode)) return;
  const anchor = view.posAtDOM(shown.anchorNode, shown.anchorOffset);
  const head = view.posAtDOM(shown.focusNode, shown.focusOffset);
  if (anchor === selection.anchor && head === selection.head) return;
  const { doc } = view.state;
  const at = (position: number) => doc.resolve(Math.max(0, Math.min(position, doc.content.size)));
  view.dispatch(view.state.tr.setSelection(TextSelection.between(at(anchor), at(head))));
}

/** Inline content in source-owned objects shares the document's math views and history. */
export function LatexInlineField(props: {
  owner: Editor;
  source: string;
  label: string;
  cell: string;
  width: string;
  style?: CSSProperties | undefined;
  disabled: boolean;
  draftKey?: string | undefined;
  extensions: Extensions;
  onFocus: () => void;
  /** `change` is what the field shows and where its edit changed it: the writer places it. */
  onChange: (
    source: string,
    change: LatexFieldChange | null,
    history?: LatexFieldHistory,
  ) => boolean | "refused";
  onTab: (direction: -1 | 1) => void;
  /**
   * Up on the field's first visual line or Down on its last, with the caret's left edge.
   * Without it the browser moves the caret, which in a table cell reaches its neighbour.
   */
  onVertical?: ((direction: -1 | 1, left: number) => void) | undefined;
  onExit: (direction: -1 | 1) => void;
  /** An extra delete press in an empty field removes what owns it, such as a caption. */
  onRemoveEmpty?: ((direction: -1 | 1) => void) | undefined;
}) {
  const [fieldJournal] = useState(createLatexFieldJournal);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observes the draft key and source into the external field journal store
  useLayoutEffect(
    () => fieldJournal.observe(props.draftKey, props.source),
    [fieldJournal, props.draftKey, props.source],
  );
  const current = useRef(props);
  const context = useContext(LatexCommandContext);
  const completionContext = useRef(context);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps refs mirroring props and command context for the imperative editor to read
  useLayoutEffect(() => {
    current.current = props;
    completionContext.current = context;
  });
  const { reportDraft } = useContext(LatexDraftContext);
  const gt = useGT();
  const notice = useLatexActionNotice();
  const id = useId();
  const [initialSource] = useState(() => restoredLatexFieldDraft(props.draftKey, props.source));
  const pending = useRef<string | null>(initialSource === props.source ? null : initialSource);
  // Where the edits since the field's source was accepted changed it, and the edit of `pending`.
  const edits = useRef<LatexEditTracker | null>(null);
  const pendingEdit = useRef<LatexFieldChange | null>(null);
  // Input composed that the writer cannot place yet: it is checked again when composition ends.
  const unwritten = useRef(false);
  // The whitespace the shown source hid at its edges; spaces typed since are text.
  const hidden = useRef(latexInlineFieldEdges(initialSource));
  const acknowledged = useRef(props.source);
  const root = useRef<HTMLDivElement>(null);
  // Set up nested ProseMirror fields before attaching them. Reconfiguring
  // each connected table cell can otherwise force page-wide layout.
  const [host] = useState(() => {
    if (props.owner.isDestroyed || !props.owner.view.dom.hasAttribute("data-stable-opening"))
      return null;
    const element = props.owner.view.dom.ownerDocument.createElement("div");
    element.style.display = "contents";
    return element;
  });
  const innerEditor = useRef<Editor | null>(null);
  const adopting = useRef(false);
  const [publication] = useState(createEditorBackgroundTask);
  const cancelJournal = useRef<(() => void) | null>(null);
  const journal = () => {
    const key = current.current.draftKey;
    if (!key) return;
    if (pending.current === null) fieldJournal.clear(key);
    else fieldJournal.write(key, acknowledged.current, pending.current);
  };
  const publishPending = () => {
    publication.cancel();
    if (unwritten.current) return false;
    const source = pending.current;
    if (source === null) return true;
    journal();
    if (innerEditor.current?.view.composing) return false;
    if (current.current.disabled) return false;
    const outcome = current.current.onChange(source, pendingEdit.current);
    // Failed publication stays recoverable. Only a writer refusal invalidates the edit.
    if (outcome !== true) {
      if (outcome === "refused" && innerEditor.current) refuseFieldEdit(innerEditor.current);
      return false;
    }
    acknowledged.current = source;
    pending.current = null;
    pendingEdit.current = null;
    const field = innerEditor.current;
    if (field && !field.isDestroyed) edits.current = latexEditsAccepted(field.state.doc);
    reportDraft(id, false);
    journal();
    return true;
  };
  const flushCell = useRef<() => boolean>(() => true);
  // The document a guarded edit was accepted with: the field's edits count from it.
  const accepted = useRef<ProseMirrorNode | null>(null);
  // The editor keeps its first configuration; these forward to the latest field state.
  const readField = useStableCallback(() => current.current);
  const readCompletionContext = useStableCallback(() => completionContext.current);
  const filterSourceTransaction = useStableCallback((transaction: Transaction) => {
    if (!transaction.docChanged || adopting.current) return true;
    if (current.current.disabled) return false;
    if (isSourceOwnedTyping(transaction, () => true)) return true;
    if (!flushCell.current()) return false;
    const paragraph = editedParagraph(
      latexEditsAfter(edits.current, [transaction]),
      transaction.doc,
    );
    const source = paragraph
      ? patchLatexInlineSource(acknowledged.current, paragraph, hidden.current)
      : "";
    const selection = innerEditor.current?.state.selection;
    const history = selection && {
      id,
      anchor: selection.anchor,
      head: selection.head,
      appended: !!transaction.getMeta("appendedTransaction"),
    };
    const content = source == null ? null : latexTableInlineContent(source);
    // Formatting and embedded objects must pass the owning table's
    // source check. Ordinary typing uses the coalesced task instead.
    if (
      source == null ||
      !content ||
      current.current.onChange(source, fieldChange(paragraph), history) !== true
    ) {
      notice(gt`This edit is unavailable in Visual. Edit this part in Source.`);
      return false;
    }
    // The schema sorts marks by kind. Only the saved source knows which wrapper is inner.
    const pieces = content.filter(isLatexEmptyWrapper);
    if (pieces.length) {
      let index = 0;
      transaction.doc.firstChild?.forEach((node, offset) => {
        if (!isLatexEmptyWrapper(node)) return;
        const argument = pieces[index]?.attrs?.argument;
        index += 1;
        if (typeof argument === "string" && node.attrs.argument !== argument)
          transaction.setNodeAttribute(offset + 1, "argument", argument);
      });
    }
    acknowledged.current = source;
    accepted.current = transaction.doc;
    return true;
  });
  const handleFieldKeyDown = useStableCallback((view: EditorView, event: KeyboardEvent) => {
    if (event.isComposing) return false;
    const command = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    // Chromium's document-boundary motion can escape a nested editing
    // host and put the very next character at the end of the paper.
    if (
      command &&
      !event.altKey &&
      (key === "home" || key === "end") &&
      /^\d+-\d+$/.test(current.current.cell) &&
      view.hasFocus() &&
      event.target === view.dom &&
      !view.composing
    ) {
      event.preventDefault();
      const { doc, selection } = view.state;
      const edge = key === "home" ? TextSelection.atStart(doc) : TextSelection.atEnd(doc);
      const next = event.shiftKey ? TextSelection.between(selection.$anchor, edge.$head) : edge;
      view.dispatch(view.state.tr.setSelection(next).scrollIntoView());
      return true;
    }
    const letter = shortcutLetter(event);
    if (command && (letter === "z" || letter === "y")) {
      event.preventDefault();
      if (!flushCell.current()) return true;
      return letter === "y" || event.shiftKey
        ? current.current.owner.commands.redo()
        : current.current.owner.commands.undo();
    }
    const navigation = fieldNavigation("inline", event);
    if (navigation === "next" || navigation === "previous") {
      event.preventDefault();
      if (flushCell.current()) current.current.onTab(navigation === "previous" ? -1 : 1);
      return true;
    }
    const removeEmpty = current.current.onRemoveEmpty;
    if (
      removeEmpty &&
      !current.current.disabled &&
      !command &&
      !event.altKey &&
      !event.shiftKey &&
      (event.key === "Backspace" || event.key === "Delete") &&
      view.state.doc.textContent === "" &&
      view.state.doc.childCount === 1 &&
      view.state.doc.firstChild?.childCount === 0
    ) {
      event.preventDefault();
      if (flushCell.current()) removeEmpty(event.key === "Backspace" ? -1 : 1);
      return true;
    }
    if (event.key === "Escape") {
      if (flushCell.current()) current.current.onExit(1);
      return true;
    }
    const vertical = current.current.onVertical;
    if (
      vertical &&
      !command &&
      !event.altKey &&
      !event.shiftKey &&
      (event.key === "ArrowUp" || event.key === "ArrowDown")
    ) {
      const direction = event.key === "ArrowUp" ? -1 : 1;
      followDomCaret(view);
      // Within the field the line above or below is the browser's: only its edge lines leave.
      if (!view.endOfTextblock(direction < 0 ? "up" : "down")) return false;
      event.preventDefault();
      const { left } = view.coordsAtPos(view.state.selection.head);
      if (flushCell.current()) vertical(direction, left);
      return true;
    }
    if (!command && !event.altKey && !event.shiftKey && view.state.selection.empty) {
      const { $from } = view.state.selection;
      if (navigation === "start" && $from.parentOffset === 0) {
        if (flushCell.current()) current.current.onTab(-1);
        return true;
      }
      if (navigation === "end" && $from.parentOffset === $from.parent.content.size) {
        if (flushCell.current()) current.current.onTab(1);
        return true;
      }
    }
    return false;
  });
  // A table pasted into a cell or caption is refused, as where no table stands in the document.
  // Text over a wrapper's goes in as typing it would, as in the document.
  const handleFieldPaste = useStableCallback(
    (view: EditorView, event: ClipboardEvent | DragEvent, slice: Slice) => {
      const data = event instanceof DragEvent ? event.dataTransfer : event.clipboardData;
      const entered =
        latexPastedTables(view, data, false) === null
          ? pasteInsideLatexWrapper(view, event, slice)
          : "refused";
      if (entered === "none") return false;
      event.preventDefault();
      if (entered === "refused")
        notice(gt`This edit is unavailable in Visual. Edit this part in Source.`);
      return true;
    },
  );
  const handleFieldFocus = useStableCallback((field: Editor) => {
    activateLatexEditingTarget(current.current.owner, field);
    current.current.onFocus();
  });
  const handleFieldBlur = useStableCallback((field: Editor, event: FocusEvent) => {
    flushCell.current();
    const next = event.relatedTarget;
    if (
      next instanceof Element &&
      next.closest(".scient-latex-visual-document") &&
      !root.current?.contains(next)
    )
      clearLatexEditingTarget(current.current.owner, field);
  });
  // What the source holds, shown again: the selection stays where it can.
  const showSource = useStableCallback(
    (field: Editor, source: string, bookmark?: LatexFieldHistory | null) => {
      const { anchor, head } = bookmark ?? field.state.selection;
      const marks = field.state.storedMarks;
      whileAdopting(adopting, () =>
        field.commands.setContent(inlineDocument(source), { emitUpdate: false }),
      );
      hidden.current = latexInlineFieldEdges(source);
      const size = field.state.doc.content.size - 1;
      field.view.dispatch(
        field.state.tr
          .setSelection(
            TextSelection.between(
              field.state.doc.resolve(Math.min(anchor, size)),
              field.state.doc.resolve(Math.min(head, size)),
            ),
          )
          .setStoredMarks(anchor === head ? marks : null),
      );
    },
  );
  // An edit the writer refuses is taken back, in the same task: nothing stays unsaved on screen.
  const refuseFieldEdit = (field: Editor) => {
    unwritten.current = false;
    pending.current = null;
    pendingEdit.current = null;
    publication.cancel();
    reportDraft(id, false);
    journal();
    notice(gt`This edit is unavailable in Visual. Edit this part in Source.`);
    queueMicrotask(() => {
      if (!field.isDestroyed && !field.view.composing) showSource(field, acknowledged.current);
    });
  };
  const handleFieldUpdate = useStableCallback((field: Editor) => {
    // A guarded transaction already wrote its exact patch during admission.
    if (edits.current?.base === field.state.doc) return;
    const paragraph = editedParagraph(edits.current, field.state.doc);
    // Only the edited bytes change; the cell's other source keeps its spelling.
    const source = paragraph
      ? patchLatexInlineSource(acknowledged.current, paragraph, hidden.current)
      : "";
    unwritten.current = source === null || source === undefined;
    if (unwritten.current) {
      if (!field.view.composing) refuseFieldEdit(field);
      else reportDraft(id, true, field.view.dom);
      return;
    }
    pending.current = source === acknowledged.current ? null : source;
    pendingEdit.current = pending.current === null ? null : fieldChange(paragraph);
    reportDraft(id, pending.current !== null, field.view.dom);
    publication.schedule(() => flushCell.current());
    if (cancelJournal.current == null)
      cancelJournal.current = afterEditorPaint(() => {
        cancelJournal.current = null;
        journal();
      });
  });
  const editor = useEditor({
    shouldRerenderOnTransaction: false,
    extensions: [
      LatexFocusNow,
      LatexWritingKeys,
      LatexProseCompletion.configure({ context: readCompletionContext }),
      LatexStructuredSelection.configure({
        source: (node) => {
          const field = readField();
          const document = inlineDocument(field.source);
          return latexVisualNodeSignature(document.content[0]!) ===
            latexVisualNodeSignature(node.toJSON())
            ? field.source
            : null;
        },
      }),
      StarterKit.configure({
        document: false,
        undoRedo: false,
        heading: false,
        blockquote: false,
        bulletList: false,
        orderedList: false,
        listItem: false,
        codeBlock: false,
        horizontalRule: false,
        hardBreak: false,
        link: false,
        strike: false,
        code: false,
        trailingNode: false,
      }),
      Node.create({ name: "doc", topNode: true, content: "paragraph" }),
      ...props.extensions,
      Extension.create({
        name: "objectDocumentHistory",
        addCommands: () => ({
          undo: () => () => readField().owner.commands.undo(),
          redo: () => () => readField().owner.commands.redo(),
        }),
      }),
      Extension.create({
        name: "objectSourceGuard",
        addProseMirrorPlugins: () => [
          new Plugin({ filterTransaction: (transaction) => filterSourceTransaction(transaction) }),
        ],
      }),
    ],
    content: inlineDocument(initialSource),
    editable: !props.disabled,
    enableInputRules: false,
    enablePasteRules: false,
    editorProps: {
      attributes: {
        role: "textbox",
        "aria-label": props.label,
        "data-table-cell": props.cell,
        class: "scient-latex-inline-field-content",
      },
      handleKeyDown: (view, event) => handleFieldKeyDown(view, event),
      handlePaste: (view, event, slice) => handleFieldPaste(view, event, slice),
      handleDrop: (view, event, slice, moved) => !moved && handleFieldPaste(view, event, slice),
      handleDOMEvents: {
        // Composed input the writer could not place yet is checked once composition ends.
        compositionend: () => {
          publication.schedule(() => {
            const field = innerEditor.current;
            if (field && !field.isDestroyed) {
              if (unwritten.current) handleFieldUpdate(field);
              else flushCell.current();
            }
          });
          return false;
        },
      },
      transformPastedHTML: latexAdmittedHtml,
    },
    onFocus: ({ editor: field }) => handleFieldFocus(field),
    onBlur: ({ editor: field, event }) => handleFieldBlur(field, event),
    onTransaction: ({ editor: field, transaction, appendedTransactions }) => {
      if (adopting.current) edits.current = latexEditsAccepted(field.state.doc);
      // An edit the guard accepted is the source's: the edits count from its document.
      else if (accepted.current === transaction.doc)
        edits.current = latexEditsAfter(latexEditsAccepted(transaction.doc), appendedTransactions);
      else edits.current = latexEditsAfter(edits.current, [transaction, ...appendedTransactions]);
      accepted.current = null;
    },
    onUpdate: ({ editor: field }) => handleFieldUpdate(field),
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps refs mirroring the editor and flush callback for imperative handlers to read
  useLayoutEffect(() => {
    innerEditor.current = editor;
    flushCell.current = publishPending;
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- attach the initialized editor host before the first paint
  useLayoutEffect(() => {
    if (!host || !editor || !root.current) return;
    root.current.append(host);
    return () => host.remove();
  }, [host, editor]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- syncs editability, aria label, and adopted content into the ProseMirror editor DOM and state
  useLayoutEffect(() => {
    if (!editor) return;
    // setEditable refreshes the whole nested view, even for a no-op. Initial
    // options already carry these values for every cell on the page.
    const editable = !props.disabled;
    if (editor.options.editable !== editable) editor.setEditable(editable, false);
    const dom = editor.view.dom;
    if (dom.getAttribute("aria-label") !== props.label) dom.setAttribute("aria-label", props.label);
    if (dom.dataset.tableCell !== props.cell) dom.setAttribute("data-table-cell", props.cell);
    if (props.source !== acknowledged.current && pending.current === null && !unwritten.current) {
      let cancelled = false;
      // React node views must update after the enclosing document's commit.
      queueMicrotask(() => {
        if (cancelled || editor.isDestroyed || pending.current !== null || unwritten.current)
          return;
        showSource(editor, props.source, latexFieldSelection(props.owner.state.doc, id));
        acknowledged.current = props.source;
      });
      return () => {
        cancelled = true;
      };
    }
  }, [editor, props.source, props.disabled, props.label, props.cell, props.owner, id, showSource]);
  // Listeners belong to one editor; the journal and task they reach are this field's.
  const listenToField = useEffectEvent((..._changes: readonly unknown[]) => {
    if (!editor) return;
    const element = editor.view.dom;
    const replace = (event: Event) => {
      if (!(event instanceof CustomEvent) || typeof event.detail !== "string") return;
      pending.current = null;
      pendingEdit.current = null;
      unwritten.current = false;
      publication.cancel();
      cancelJournal.current?.();
      cancelJournal.current = null;
      acknowledged.current = event.detail;
      whileAdopting(adopting, () =>
        editor.commands.setContent(inlineDocument(event.detail), { emitUpdate: false }),
      );
      hidden.current = latexInlineFieldEdges(event.detail);
      reportDraft(id, false);
      const key = current.current.draftKey;
      fieldJournal.clear(key);
    };
    element.addEventListener("scient-latex-replace-field-draft", replace);
    const flush = () => flushCell.current();
    const checkpoint = (event: Event) => {
      if (event instanceof CustomEvent && current.current.draftKey?.startsWith(`${event.detail}:`))
        journal();
    };
    element.addEventListener("scient-latex-flush-field", flush);
    window.addEventListener("pagehide", flush);
    window.addEventListener("scient-latex-checkpoint-fields", checkpoint);
    return () => {
      element.removeEventListener("scient-latex-replace-field-draft", replace);
      element.removeEventListener("scient-latex-flush-field", flush);
      window.removeEventListener("pagehide", flush);
      window.removeEventListener("scient-latex-checkpoint-fields", checkpoint);
      publication.cancel();
      cancelJournal.current?.();
      cancelJournal.current = null;
      journal();
    };
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes the field to the draft-report listener registry until unmount
  useEffect(() => listenToField(editor, id, reportDraft), [editor, id, reportDraft]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports draft state to the draft context and listens for outside pointerdown on the document until unmount
  useEffect(() => {
    if (!editor) return;
    reportDraft(id, pending.current !== null || unwritten.current, editor.view.dom);
    const clear = (event: PointerEvent) => {
      if (
        event.target instanceof Element &&
        event.target.closest(".scient-latex-visual-document") &&
        !root.current?.contains(event.target)
      )
        clearLatexEditingTarget(props.owner, editor);
    };
    document.addEventListener("pointerdown", clear, true);
    return () => {
      document.removeEventListener("pointerdown", clear, true);
      clearLatexEditingTarget(props.owner, editor);
      reportDraft(id, false);
    };
  }, [editor, props.owner, id, reportDraft]);
  return (
    <div
      ref={root}
      className="scient-latex-inline-field"
      data-table-cell-width={props.width}
      data-empty={!latexTableInlineContent(props.source)?.length || undefined}
      style={props.style}
      onFocusCapture={(event) => {
        if (editor && event.currentTarget.contains(event.target))
          activateLatexEditingTarget(props.owner, editor);
      }}
    >
      <LatexInlineOwnerContext value={props.owner}>
        {host ? (
          createPortal(<EditorContent editor={editor} />, host)
        ) : (
          <EditorContent editor={editor} />
        )}
      </LatexInlineOwnerContext>
    </div>
  );
}
