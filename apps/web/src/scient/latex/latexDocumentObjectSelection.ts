import { Plugin, NodeSelection, type Selection } from "@tiptap/pm/state";
import { pagedPositionAtPoint } from "./latexPagedGeometry";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import {
  captureLatexObjectDrag,
  LatexWholeObjectSelection,
  isLatexSelectionObject,
  latexObjectOwnsPointerSelection,
  latexDocumentSelectionAtPointer,
  latexObjectSelectionAtPointer,
  latexSelectionObjectAtElement,
  pointerInsideLatexObject,
  readLatexObjectDragSelection,
  setLatexObjectDragSelection,
} from "./latexObjectSelection";

/** Prose drags crossing embedded editors remain one document selection. */
export function latexDocumentObjectSelection() {
  return new Plugin({
    props: {
      createSelectionBetween(view) {
        return readLatexObjectDragSelection(view)?.selection ?? null;
      },
      decorations(state) {
        const { selection, doc } = state;
        if (selection.empty || selection instanceof NodeSelection) return null;
        const decorations: Decoration[] = [];
        doc.nodesBetween(selection.from, selection.to, (node, position) => {
          if (!isLatexSelectionObject(node)) return;
          if (selection.from <= position && selection.to >= position + node.nodeSize)
            decorations.push(
              Decoration.node(
                position,
                position + node.nodeSize,
                {
                  "data-latex-document-selection": "",
                },
                { latexDocumentSelected: true },
              ),
            );
          return false;
        });
        return DecorationSet.create(doc, decorations);
      },
    },
    view(view) {
      let drag: {
        anchor: number;
        locked: boolean;
        managed: boolean;
        origin: ReturnType<typeof latexSelectionObjectAtElement>;
      } | null = null;
      let suppressClick = false;
      let pointerId: number | null = null;
      let generation = 0;
      let release: (() => void) | null = null;
      let finishing: {
        selection: Selection;
        doc: typeof view.state.doc;
        generation: number;
        nested: boolean;
      } | null = null;
      const apply = (selection: Selection, pin = true) => {
        if (view.isDestroyed) return;
        if (pin) setLatexObjectDragSelection(view, selection);
        if (!view.state.selection.eq(selection))
          view.dispatch(view.state.tr.setSelection(selection).setMeta("pointer", true));
        // Force DOM synchronization even while Chrome's native drag is active.
        // Focus belongs to the document, not a textarea crossed by the pointer.
        view.focus();
      };
      const stop = () => {
        release?.();
        release = null;
        drag = null;
        setLatexObjectDragSelection(view, null);
      };
      const move = (event: PointerEvent) => {
        if (!drag || view.isDestroyed) return;
        if (
          drag.origin &&
          (!drag.origin.element.isConnected ||
            view.state.doc.nodeAt(drag.origin.position) !== drag.origin.node)
        ) {
          stop();
          return;
        }
        if (drag.origin && !drag.managed) {
          const bounds = drag.origin.element.getBoundingClientRect();
          if (pointerInsideLatexObject(event, bounds)) return;
          // An object's own editor (a footnote's text field) can open outside
          // its box; pointing into it has not left the object.
          const over = view.dom.ownerDocument.elementFromPoint(event.clientX, event.clientY);
          if (over && drag.origin.element.contains(over)) return;
          drag.locked = true;
        }
        if (!drag.locked) {
          const native = view.dom.ownerDocument.getSelection();
          // Focus can restore the old caret before the first move. Only an
          // extended native selection can supersede the press position.
          if (native?.anchorNode && !native.isCollapsed && view.dom.contains(native.anchorNode)) {
            const owner =
              native.anchorNode.nodeType === 1
                ? (native.anchorNode as Element)
                : native.anchorNode.parentElement;
            if (!owner?.closest('[contenteditable="false"]')) {
              drag.anchor = view.posAtDOM(native.anchorNode, native.anchorOffset);
              drag.locked = true;
            }
          }
        }
        const anchor = Math.min(drag.anchor, view.state.doc.content.size);
        const selection = drag.origin
          ? latexObjectSelectionAtPointer(
              view,
              drag.origin.position,
              event,
              drag.origin.element.getBoundingClientRect(),
            )
          : latexDocumentSelectionAtPointer(view, anchor, event);
        if (!selection) return;
        let includesObject = false;
        view.state.doc.nodesBetween(selection.from, selection.to, (node) => {
          if (!isLatexSelectionObject(node)) return;
          includesObject = true;
          return false;
        });
        if (!drag.managed && !includesObject) return;
        drag.managed = true;
        drag.locked = true;
        event.preventDefault();
        event.stopImmediatePropagation();
        apply(selection);
      };
      const finish = (event: PointerEvent) => {
        if (drag?.managed && event.type === "pointerup") {
          suppressClick = true;
          // The capture handler already resolved the release coordinates. Focusing
          // that selection can scroll the page, so a second hit test is stale.
          const pending = readLatexObjectDragSelection(view);
          if (pending) finishing = { ...pending, generation, nested: false };
        }
        stop();
      };
      const start = (event: PointerEvent) => {
        if (event.button !== 0) return;
        stop();
        generation++;
        pointerId = event.pointerId;
        finishing = null;
        suppressClick = false;
        if (!view.editable || event.pointerType === "touch" || !(event.target instanceof Element))
          return;
        const origin = latexSelectionObjectAtElement(view, event.target);
        if (event.ctrlKey || event.metaKey) return;
        if (origin && event.altKey && !event.shiftKey && NodeSelection.isSelectable(origin.node)) {
          event.preventDefault();
          event.stopImmediatePropagation();
          suppressClick = true;
          apply(new LatexWholeObjectSelection(view.state.doc.resolve(origin.position)), false);
          return;
        }
        if (event.altKey) return;
        // Shift from prose includes even passive math and nested controls. Inside a
        // field, let its own range or table-cell selection keep the anchor.
        const extendFromProse = event.shiftKey && view.hasFocus();
        if (!extendFromProse && event.target.closest("button,select")) return;
        if (origin && !extendFromProse && latexObjectOwnsPointerSelection(origin.node)) return;
        // A gesture on the object already selected moves it: its native drag goes on.
        const { selection } = view.state;
        if (
          origin &&
          !event.shiftKey &&
          selection instanceof NodeSelection &&
          selection.from === origin.position
        )
          return;
        if (!origin && event.target.closest('input,textarea,[contenteditable="false"]')) return;
        const hit = origin?.position ?? pagedPositionAtPoint(view, event.clientX, event.clientY);
        if (hit === null) return;
        drag = {
          anchor: event.shiftKey ? view.state.selection.anchor : hit,
          locked: event.shiftKey || Boolean(origin),
          managed: false,
          origin: event.shiftKey ? null : origin,
        };
        if (origin && event.shiftKey) {
          const selection = latexDocumentSelectionAtPointer(view, drag.anchor, event);
          if (selection) {
            drag.managed = true;
            suppressClick = true;
            event.preventDefault();
            event.stopImmediatePropagation();
            apply(selection);
          }
        }
        release = captureLatexObjectDrag(event, move, finish);
      };
      // The editor took a repeated press. It extends by words, over formulas too. The browser still
      // owes the first press on a selection its caret, and would place it at this release.
      const taken = (event: MouseEvent) => {
        if (event.detail < 2 || !event.defaultPrevented) return;
        if (!(event.target instanceof Element) || !view.dom.contains(event.target)) return;
        if (!drag?.origin) stop();
        window.addEventListener("mouseup", (released) => released.preventDefault(), { once: true });
      };
      const click = (event: MouseEvent) => {
        if (!suppressClick) return;
        suppressClick = false;
        event.preventDefault();
        event.stopImmediatePropagation();
      };
      const dragStart = (event: DragEvent) => {
        // Chromium can start a native move on the range we just painted under
        // the pointer. Only a selection that existed before this drag may move.
        if (drag?.origin || drag?.managed) event.preventDefault();
      };
      const nativeMove = (event: MouseEvent) => {
        if (readLatexObjectDragSelection(view) && event.buttons & 1) {
          event.preventDefault();
          event.stopImmediatePropagation();
        }
      };
      const pointerFinished = (event: PointerEvent) => {
        if (event.pointerId !== pointerId) return;
        pointerId = null;
        const pending = readLatexObjectDragSelection(view);
        if (event.type === "pointerup" && pending) {
          finishing = { ...pending, generation, nested: true };
          suppressClick = true;
        } else {
          finishing = null;
          setLatexObjectDragSelection(view, null);
        }
      };
      const nativeFinish = (event: MouseEvent) => {
        const selection = readLatexObjectDragSelection(view);
        const pending =
          pointerId === null
            ? selection
              ? { ...selection, generation }
              : finishing?.nested
                ? null
                : finishing
            : null;
        finishing = null;
        setLatexObjectDragSelection(view, null);
        if (!pending) return;
        suppressClick = true;
        event.preventDefault();
        // ProseMirror may finish its own mouse tracker in this same event.
        queueMicrotask(() => {
          if (
            !view.isDestroyed &&
            generation === pending.generation &&
            view.state.doc === pending.doc
          )
            apply(pending.selection, false);
        });
      };
      const blurred = () => {
        stop();
        generation++;
        pointerId = null;
        finishing = null;
      };
      view.dom.addEventListener("pointerdown", start, true);
      view.dom.addEventListener("click", click, true);
      view.dom.addEventListener("dragstart", dragStart, true);
      window.addEventListener("mousedown", taken);
      window.addEventListener("mousemove", nativeMove, true);
      window.addEventListener("pointerup", pointerFinished, true);
      window.addEventListener("pointercancel", pointerFinished, true);
      window.addEventListener("mouseup", nativeFinish, true);
      window.addEventListener("blur", blurred);
      return {
        destroy() {
          blurred();
          view.dom.removeEventListener("pointerdown", start, true);
          view.dom.removeEventListener("click", click, true);
          view.dom.removeEventListener("dragstart", dragStart, true);
          window.removeEventListener("mousedown", taken);
          window.removeEventListener("mousemove", nativeMove, true);
          window.removeEventListener("pointerup", pointerFinished, true);
          window.removeEventListener("pointercancel", pointerFinished, true);
          window.removeEventListener("mouseup", nativeFinish, true);
          window.removeEventListener("blur", blurred);
        },
      };
    },
  });
}
