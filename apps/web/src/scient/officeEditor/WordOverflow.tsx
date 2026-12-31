import type { ChromeSlotId } from "@docx-editor.dev/core/editor";
import { DocxEditor } from "@docx-editor.dev/react";
import { useGT } from "gt-react";
import { Ellipsis } from "lucide-react";
import { useId, useLayoutEffect, useState } from "react";
import { createPortal } from "react-dom";
import { observeResize } from "~/lib/observeResize";

import { hasWordPopup } from "./WordTooltips";

const { Toolbar } = DocxEditor;

function readRow(bar: HTMLElement, group: Element) {
  const more = bar.querySelector<HTMLElement>("[data-toolbar-more]");
  const visible = Array.from(bar.querySelectorAll<HTMLElement>("[data-toolbar-item]"))
    .filter((item) => item.offsetWidth > 0)
    .map((item) => item.dataset.toolbarItem as ChromeSlotId);
  const contextual = !!bar.querySelector<HTMLElement>(".docx-toolbar__contextual")?.offsetWidth;
  // Leave the engine's measured widths alone. Use only the space between Insert
  // and More, reserving the 40px picker and a 4px gap on either side.
  const pinned = group.getBoundingClientRect();
  const end = more?.getBoundingClientRect();
  const quick =
    !!end &&
    !contextual &&
    !visible.includes("list.lineSpacing") &&
    Math.max(end.left - pinned.right, pinned.left - end.right) >= 48;
  if (quick) visible.push("list.lineSpacing");
  return { more, visible, quick, contextual };
}

/** The built-in More menu dismisses on editor focus. Keep a second native
 * toolbar in the document flow so it can stay open during editing. */
export function WordOverflow({ bar, group }: { bar: HTMLElement; group: Element }) {
  const gt = useGT();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [row, setRow] = useState(() => readRow(bar, group));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The packaged toolbar moves controls as it lays out its row.
  useLayoutEffect(() => {
    function measure() {
      const next = readRow(bar, group);
      setRow((prev) =>
        prev.more === next.more &&
        prev.quick === next.quick &&
        prev.contextual === next.contextual &&
        prev.visible.join() === next.visible.join()
          ? prev
          : next,
      );
    }
    const observer = new MutationObserver(measure);
    observer.observe(bar, { childList: true, subtree: true });
    const stop = observeResize([bar, group], measure);
    measure();
    return () => {
      observer.disconnect();
      stop();
    };
  }, [bar, group]);
  const { more, visible, quick, contextual } = row;
  const root = bar.closest<HTMLElement>(".scient-word");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The editor owns focus while typing and handles Escape in nested menus first.
  useLayoutEffect(() => {
    if (!open || !root || !more) return;
    const close = (event: KeyboardEvent) => {
      if (
        event.key !== "Escape" ||
        event.isComposing ||
        event.defaultPrevented ||
        root.querySelector(".docx-nav--open") ||
        hasWordPopup(root)
      )
        return;
      if (event.target instanceof Element && event.target.closest(".scient-word-extra"))
        more.querySelector<HTMLElement>(".scient-word-more")?.focus();
      setOpen(false);
    };
    root.addEventListener("keydown", close);
    return () => root.removeEventListener("keydown", close);
  }, [open, root, more]);
  if (!more || !bar.parentElement) return null;
  return (
    <>
      {createPortal(
        <>
          {quick && (
            <span className="scient-word-quick">
              {/* The picker needs the toolbar's Paragraph dialog provider even in a portal. */}
              <Toolbar preset={false}>
                <Toolbar.LineSpacing />
              </Toolbar>
            </span>
          )}
          <button
            type="button"
            className="docx-toolbar__button scient-word-more"
            aria-label={gt`More`}
            data-hint={open ? gt`Hide formatting tools` : gt`More formatting tools`}
            aria-expanded={open}
            aria-controls={open ? id : undefined}
            data-active={open ? "" : undefined}
            onClick={() => setOpen(!open)}
          >
            <Ellipsis size={17} />
          </button>
        </>,
        more,
      )}
      {open &&
        createPortal(
          <div
            id={id}
            className="scient-word-extra"
            data-testid="toolbar-overflow-panel"
            data-contextual={contextual ? "" : undefined}
          >
            <Toolbar overflow={false} writeLockStatus={false}>
              <Toolbar.Group id="review" hidden />
              <Toolbar.Group id="alignment" hidden />
              <Toolbar.Group id="zoom" hidden />
              {visible.map((slotId) => (
                <Toolbar.Slot key={slotId} slotId={slotId} hidden />
              ))}
            </Toolbar>
          </div>,
          bar.parentElement,
        )}
    </>
  );
}
