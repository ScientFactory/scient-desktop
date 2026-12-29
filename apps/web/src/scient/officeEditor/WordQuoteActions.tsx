import type { WordClient } from "@scientfactory/scient-office/session";
import { msg, useMessages } from "gt-react";
import { use, useEffect } from "react";

import { SelectionCitationToolbar } from "~/components/chat/AssistantSelectionToolbar";
import { toastManager } from "~/components/ui/toast";
import { useStableCallback } from "~/hooks/useStableCallback";
import { isElementOfAnyWindow } from "~/lib/ownerWindow";
import {
  OfficeFileContext,
  takeOfficeReveal,
  useOfficeCite,
  useOfficeReveal,
} from "../office/officeQuote";
import { useShelfHidden, useShelfParked } from "../documentShelf/ScientDocumentShelf";
import { wordAnchor, wordPassage, wordQuoteRanges } from "./wordQuote";
import type { WordEditor } from "./WordReviewCards";

const startsOnPage = (target: EventTarget | null) =>
  isElementOfAnyWindow(target) && target.closest(".docx-pages") !== null;

/** Word owns the selection. Its painted runs can be split by bidi, formatting and pagination. */
export function WordQuoteActions({
  editor,
  here,
  word,
}: {
  editor: WordEditor;
  here: HTMLElement;
  word: WordClient;
}) {
  const hidden = useShelfHidden();
  const parked = useShelfParked();
  const office = useOfficeCite();
  const m = useMessages();
  const file = use(OfficeFileContext);
  const pending = useOfficeReveal(file);
  const threadId = file && !("attachment" in file) ? file.citeThread.threadId : undefined;
  const viewport =
    here
      .closest("[data-office-editor]")
      ?.querySelector<HTMLElement>(".docx-editor__scroll-container") ?? null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- report this tab's visibility and selection through its own document connection.
  useEffect(() => {
    if (!threadId || !viewport || hidden || parked) return;
    const doc = viewport.ownerDocument;
    let inView = false;
    let sent = "";
    let frame = 0;
    const report = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      const visible =
        inView && !doc.hidden && viewport.checkVisibility({ visibilityProperty: true });
      const { drafts, isWaiting } = word.view();
      const passage =
        visible && !isWaiting ? wordPassage(editor, editor.getSelectionRange()) : null;
      const anchor = wordAnchor(word, passage);
      const panel = {
        threadId,
        visible,
        waitingDrafts: drafts.length,
        pending: isWaiting,
        ...(anchor &&
          passage && {
            selection: {
              ...anchor,
              text: passage.text,
              ...(passage.from.blockId === passage.to.blockId && {
                model: [passage.from.offset, passage.to.offset] as const,
              }),
            },
          }),
      };
      const next = JSON.stringify(panel);
      if (next === sent) return;
      sent = next;
      word.setPanel(panel);
    };
    const changed = () => {
      if (!frame) frame = requestAnimationFrame(report);
    };
    const visibility = new IntersectionObserver(([entry]) => {
      inView = !!entry?.isIntersecting;
      changed();
    });
    visibility.observe(viewport);
    const off = editor.on("selectionChange", changed);
    const stop = word.subscribe(changed);
    doc.addEventListener("visibilitychange", report);
    return () => {
      visibility.disconnect();
      off();
      stop();
      cancelAnimationFrame(frame);
      doc.removeEventListener("visibilitychange", report);
      word.setPanel(null);
    };
  }, [editor, word, threadId, viewport, hidden, parked]);

  const subscribe = useStableCallback((changed: () => void) =>
    editor.on("selectionChange", changed),
  );
  const capture = useStableCallback(() => {
    if (!office || "attachment" in office.file || !viewport) return null;
    const source = viewport.querySelector<HTMLElement>(".docx-pages:focus");
    const selection = editor.getSelectionRange();
    if (!source || !selection) return null;
    const passage = wordPassage(editor, selection);
    if (!passage) return null;
    const { text, prefix, suffix } = passage;
    const anchor = wordAnchor(word, passage);

    const native = source.ownerDocument.getSelection();
    const range =
      native?.rangeCount &&
      !native.isCollapsed &&
      source.contains(native.getRangeAt(0).commonAncestorContainer)
        ? native.getRangeAt(0).cloneRange()
        : source.ownerDocument.createRange();
    const page =
      editor.getSelectionPlacement()?.pageIndex ??
      Number(
        range.startContainer.parentElement?.closest<HTMLElement>("[data-page-index]")?.dataset
          .pageIndex,
      );
    if (!Number.isSafeInteger(page) || page < 0) return null;

    const { cwd, path, citeThread } = office.file;
    return {
      citation: {
        kind: "office",
        version: 1,
        ...citeThread,
        cwd,
        path,
        unit: "page",
        page: page + 1,
        text,
        prefix,
        suffix,
        ...(anchor && { word: anchor }),
      } as const,
      sourceAnchor: {
        source,
        range,
        viewport,
        resolveRects: () => {
          if (editor.getSelectionRange() !== selection) return [];
          const rects = [...range.getClientRects()].filter((rect) => rect.width && rect.height);
          if (rects.length) return rects;
          // A virtualized range may have no corresponding native selection.
          const caret = editor.getCaretRect();
          return caret
            ? [new DOMRect(caret.left, caret.top, caret.width || 1, caret.height || 1)]
            : [];
        },
        retainSelection: () => {
          const pin = editor.retainSelection();
          return pin ? () => editor.releaseSelection(pin) : null;
        },
      },
    };
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens the quoted page without replacing the editing selection.
  useEffect(() => {
    if (pending?.unit !== "page" || !viewport) return;
    const ranges = wordQuoteRanges(editor, pending.text);
    if (!ranges.length || !editor.scrollToBlock(ranges[0]!.blockId))
      editor.scrollToPage(pending.page);
    if (ranges.length) editor.setHighlights("quote", ranges);
    const dismiss = () => takeOfficeReveal(pending);
    viewport.addEventListener("pointerdown", dismiss, true);
    viewport.addEventListener("keydown", dismiss, true);
    return () => {
      viewport.removeEventListener("pointerdown", dismiss, true);
      viewport.removeEventListener("keydown", dismiss, true);
      if (ranges.length) editor.clearHighlights("quote");
    };
  }, [pending, viewport, editor]);

  if (!office || !viewport) return null;
  return (
    <SelectionCitationToolbar
      viewport={viewport}
      capture={capture}
      subscribeSelection={subscribe}
      preserveSelection
      keepSelectionVisible
      allowPreventedSelectionStart={startsOnPage}
      editorHandlesTab={(target) => startsOnPage(target) && editor.snapshot().editable}
      onCite={(citation, anchor, destination) => {
        const current = wordPassage(editor, editor.getSelectionRange());
        // A collaborator can change the passage while the toolbar is open.
        if (
          !anchor.source.isConnected ||
          !anchor.resolveRects?.().length ||
          current?.text !== citation.text ||
          ("word" in citation &&
            citation.word &&
            JSON.stringify(citation.word) !== JSON.stringify(wordAnchor(word, current))) ||
          office.file.citeThread.environmentId !== citation.environmentId ||
          office.file.citeThread.threadId !== citation.threadId
        ) {
          toastManager.add({
            type: "warning",
            title: m(msg("The selection has changed")),
            description: m(msg("Select the text again to cite its current version.")),
          });
          return false;
        }
        return office.cite(citation, anchor, destination);
      }}
    />
  );
}
