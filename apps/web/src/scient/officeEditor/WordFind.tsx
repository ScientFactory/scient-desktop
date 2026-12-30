import { DocxEditor, useDocumentSearch, useDocxEditor } from "@docx-editor.dev/react";
import { useGT } from "gt-react";
import { useLayoutEffect, useRef, useState } from "react";

import { findBarStepFromKey } from "~/keybindings";
import { observeResize } from "~/lib/observeResize";

import type { WordEditor } from "./WordReviewCards";

type Matches = ReturnType<typeof useDocumentSearch>["matches"];

// Search includes struck words for review. Read both halves separately so a
// replacement's new text remains eligible, even when it precedes the deletion.
function deletedMatches(editor: WordEditor, matches: Matches) {
  const removed = new Map<string, { start: number; end: number }[]>();
  for (const item of editor.getReviewItems({ placement: false, pairReplacements: false })) {
    if (item.kind !== "revision" || !["delete", "moveFrom"].includes(item.revisionKind)) continue;
    for (const { start, end } of item.item.ranges) {
      const ranges = removed.get(start.paragraphId) ?? [];
      ranges.push({ start: start.offset, end: end.offset });
      removed.set(start.paragraphId, ranges);
    }
  }
  return matches.map(
    ({ blockId, start, length }) =>
      removed.get(blockId)?.some((span) => span.start < start + length && span.end > start) ??
      false,
  );
}

// The engine scrolls a hit to the top of its viewport. Keep that space clear
// without changing its width, fit scale or scroll origin.
function placeFind(root: HTMLElement, activeIndex: number) {
  const shell = root.closest<HTMLElement>(".docx-nav__panel-shell");
  const scroller = root
    .closest(".scient-word")
    ?.querySelector<HTMLElement>(".docx-editor__scroll-container");
  if (!shell || !scroller) return;
  const page = scroller.querySelector(".docx-page");
  const list = root.querySelector(".docx-nav__list");
  const row = list?.children[activeIndex];
  const place = () => {
    const viewport = scroller.getBoundingClientRect();
    const paper = page?.getBoundingClientRect();
    const gutter =
      paper &&
      (shell.matches(":dir(rtl)") ? viewport.right - paper.right : paper.left - viewport.left);
    const beside = gutter !== undefined && gutter >= 264 && viewport.height >= 440;
    shell.toggleAttribute("data-find-beside", beside);
    if (list && row) {
      const box = row.getBoundingClientRect();
      const view = list.getBoundingClientRect();
      if (box.top < view.top) list.scrollTop += box.top - view.top;
      else if (box.bottom > view.bottom) list.scrollTop += box.bottom - view.bottom;
    }
    if (activeIndex < 0) return;
    const hit = scroller.querySelector(".docx-text-highlight--active")?.getBoundingClientRect();
    if (!hit) return;
    const bottom = beside ? viewport.bottom : shell.getBoundingClientRect().top;
    if (hit.bottom > bottom) {
      // Give the last line room to scroll above the bar too.
      if (!beside) scroller.style.setProperty("--word-find-room", `${shell.offsetHeight}px`);
      scroller.scrollTop += hit.bottom - bottom + 8;
    }
    if (hit.left < viewport.left) scroller.scrollLeft += hit.left - viewport.left - 8;
    else if (hit.right > viewport.right) scroller.scrollLeft += hit.right - viewport.right + 8;
  };
  const frame = requestAnimationFrame(place);
  const stop = observeResize([scroller, shell, ...(page ? [page] : [])], place);
  return () => {
    cancelAnimationFrame(frame);
    stop();
    shell.removeAttribute("data-find-beside");
    scroller.style.removeProperty("--word-find-room");
  };
}

/** Keep the editor's Find shortcut, tabs, selection and replacement session.
 * Its panel has no slots for annotating rows or disabling a refused action. */
export function WordFind({ active }: { readonly active: boolean }) {
  const gt = useGT();
  const editor = useDocxEditor();
  const search = useDocumentSearch({ highlight: "none" });
  const { matches, activeIndex, activeMatch, isPending, query } = search;
  const root = useRef<HTMLDivElement>(null);
  const [summary, setSummary] = useState("");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Clear the completed count after Undo or another edit.
  useLayoutEffect(() => editor?.on("change", () => setSummary("")), [editor]);
  const [waiting, setWaiting] = useState(false);
  const attempt = useRef(0);
  const reset = () => {
    attempt.current++;
    setSummary("");
  };

  const replaceAll = async (text: string) => {
    if (!editor || waiting) return;
    const current = ++attempt.current;
    const suggesting = editor.getEditingMode() === "suggesting";
    const result = search.replaceAll(text);
    let outcome = result;
    if ("afterTurn" in result) {
      setWaiting(true);
      outcome = (await Promise.resolve(result.afterTurn).finally(() =>
        setWaiting(false),
      )) as typeof outcome;
    }
    if (current !== attempt.current) return;
    const counts = outcome.replacements;
    if (!counts) {
      setSummary(gt`Could not replace matches.`);
      return;
    }
    const message = suggesting
      ? counts.replaced === 1
        ? gt`1 change suggested`
        : gt`${counts.replaced} changes suggested`
      : gt`${counts.replaced} replaced`;
    setSummary(counts.skipped ? gt`${message}, ${counts.skipped} skipped` : message);
  };
  const deleted = active && editor && matches.length ? deletedMatches(editor, matches) : [];
  const allDeleted = deleted.length > 0 && deleted.every(Boolean);
  const currentDeleted = deleted[activeIndex] === true;
  const label = gt`Pending deletion`;

  // A replacement can leave the next hit at the same result index and offset.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The engine publishes new geometry for each selected match.
  useLayoutEffect(() => {
    if (active && root.current) return placeFind(root.current, activeMatch ? activeIndex : -1);
  }, [active, activeIndex, activeMatch]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Sync the editor's own result rows and dynamically mounted Replace actions.
  useLayoutEffect(() => {
    const panel = root.current?.querySelector<HTMLElement>('[data-docx-nav-panel="find"]');
    if (!active || !panel) return;
    const rows = panel.querySelectorAll<HTMLElement>(".docx-nav__result");
    rows.forEach((row, i) => {
      row.toggleAttribute("data-deleted", deleted[i] === true);
      if (deleted[i]) row.setAttribute("data-label", label);
      else row.removeAttribute("data-label");
    });
    const sync = () => {
      panel
        .querySelectorAll<HTMLButtonElement>(".docx-nav__replace-button")
        .forEach((button, i) => {
          button.disabled =
            waiting ||
            !query ||
            (!isPending && (!matches.length || allDeleted || (i === 0 && currentDeleted)));
        });
    };
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(panel, { childList: true });
    return () => observer.disconnect();
  }, [active, deleted, label, isPending, matches, query, allDeleted, currentDeleted, waiting]);

  return (
    <div
      ref={root}
      className="contents"
      role={active ? "search" : undefined}
      aria-label={active ? gt`Find` : undefined}
      onChangeCapture={reset}
      onKeyDownCapture={(event) => {
        // The editor owns Enter in both fields, including Replace.
        const step = active ? findBarStepFromKey(event.nativeEvent, null) : null;
        if (step !== null) {
          event.preventDefault();
          event.stopPropagation();
          if (isPending) search.find(query);
          if (step === -1) search.previous();
          else search.next();
          return;
        }
        if (
          event.key === "Enter" &&
          !event.nativeEvent.isComposing &&
          (waiting || (!isPending && (currentDeleted || allDeleted))) &&
          event.target instanceof Element &&
          event.target.matches(".docx-nav__replace-input")
        ) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}
      onClickCapture={(event) => {
        if (!(event.target instanceof Element)) return;
        if (event.target.closest(".docx-nav__search-clear")) reset();
        const action = event.target.closest(".docx-nav__replace-button");
        if (!action) return;
        // A disabled button loses focus to the body before Escape reaches Navigation.
        const panel = event.currentTarget;
        panel
          .querySelector<HTMLInputElement>(".docx-nav__search-input")
          ?.focus({ preventScroll: true });
        reset();
        if (action.nextElementSibling || !editor) return;
        const input = panel.querySelector<HTMLInputElement>(".docx-nav__replace-input");
        if (!input) return;
        event.stopPropagation();
        void replaceAll(input.value);
      }}
    >
      <DocxEditor.Navigation.Find />
      {active && summary && (
        <span className="text-xs text-muted-foreground" role="status">
          {summary}
        </span>
      )}
    </div>
  );
}
