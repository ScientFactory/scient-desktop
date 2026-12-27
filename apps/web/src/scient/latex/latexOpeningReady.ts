import { observeResize } from "~/lib/observeResize";
import { useLayoutEffect, useState } from "react";
import type { Editor } from "@tiptap/core";
import { latexPagedKey, pagedLayoutSettled } from "./latexPagedGeometry";
import { mathReadingPreviewReady } from "./mathReadingPreview";

export function openingMathPending(root: HTMLElement) {
  // The live collection follows replaced hosts. Resume at the last unfinished
  // formula without walking every ready shadow root again on each frame.
  let cursor = 0;
  return () => {
    const previews = root.getElementsByClassName("scient-latex-math-preview");
    const start = cursor;
    const scanUntil = (end: number) => {
      for (; cursor < end; cursor++) {
        const preview = previews.item(cursor);
        if (!preview) break;
        // Parked previews carry the completion marker directly on their host.
        if (!preview.hasAttribute("data-math-preview-ready") && !mathReadingPreviewReady(preview)) {
          return true;
        }
      }
      return false;
    };
    if (scanUntil(Infinity)) return true;
    // A retry or insertion can invalidate any earlier result. Only report
    // completion after checking the entire current collection in this call.
    cursor = 0;
    if (scanUntil(start)) return true;
    cursor = 0;
    return false;
  };
}

/** Whether a formula on the screen being opened is not drawn yet. */
function screenMathPending(root: HTMLElement, paper: Element) {
  const box = paper.getBoundingClientRect();
  for (const preview of root.getElementsByClassName("scient-latex-math-preview")) {
    const place = preview.getBoundingClientRect();
    if (place.top >= box.bottom) return false;
    if (place.bottom > box.top && !mathReadingPreviewReady(preview)) return true;
  }
  return false;
}

/**
 * One reveal per physical editor, once its first screen can be read. The rest loads and is paged
 * behind it, and takes input meanwhile; `ready` follows when the whole paper has settled.
 */
export function useStableLatexOpening(editor: Editor | null, loading: boolean, enabled: boolean) {
  const [readable, setReadable] = useState(false);
  const [settled, setSettled] = useState(false);
  const covered = enabled && !readable;
  const ready = !enabled || settled;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observe the pane and its previews until the first screen can be shown
  useLayoutEffect(() => {
    if (!covered || !editor || editor.isDestroyed) return;
    const root = editor.view.dom;
    let resume: (() => void) | undefined;
    let frame = 0;
    const check = () => {
      if (editor.isDestroyed || editor.view.isDestroyed) return;
      const paper = root.closest(".scient-latex-visual-scroll");
      if (!paper?.clientWidth) {
        resume = observeResize(paper ?? root, () => {
          if (!(paper ?? root).clientWidth) return;
          resume?.();
          frame = requestAnimationFrame(check);
        });
      } else if (screenMathPending(root, paper)) frame = requestAnimationFrame(check);
      else setReadable(true);
    };
    frame = requestAnimationFrame(check);
    return () => {
      resume?.();
      cancelAnimationFrame(frame);
    };
  }, [editor, covered]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observe the browser font, page and preview lifecycles before exposing the editor
  useLayoutEffect(() => {
    if (ready || loading || !editor || editor.isDestroyed) return;
    const view = editor.view;
    const root = view.dom;
    const pendingMath = openingMathPending(root);
    let frame = 0;
    let prior = "";
    let stable = 0;
    // A missing external graphic has a local placeholder with Retry. A slow
    // image must not hold the entire paper, nor replace the placeholder later.
    const expiry = window.setTimeout(() => {
      if (editor.isDestroyed || view.isDestroyed) return;
      for (const image of root.querySelectorAll('[data-latex-preview-state="pending"]'))
        image.dispatchEvent(new Event("scient-latex-preview-fallback"));
    }, 5000);
    let resume: (() => void) | undefined;
    const check = () => {
      if (editor.isDestroyed || view.isDestroyed) return;
      const layout = latexPagedKey.getState(view.state);
      const paper = root.closest(".scient-latex-visual-scroll");
      if (!paper?.clientWidth) {
        stable = 0;
        resume = observeResize(paper ?? root, () => {
          if (!(paper ?? root).clientWidth) return;
          resume?.();
          frame = requestAnimationFrame(check);
        });
        return;
      }
      if (
        !layout?.plan ||
        !pagedLayoutSettled(view) ||
        root.ownerDocument.fonts?.status === "loading" ||
        root.hasAttribute("data-latex-loading") ||
        pendingMath() ||
        root.querySelector('[data-latex-preview-state="pending"]')
      ) {
        stable = 0;
      } else {
        const signature = [layout.revision, paper.clientWidth, paper.scrollHeight].join("/");
        if (prior !== signature) stable = 0;
        prior = signature;
        // Leave two full paints for resize and font callbacks to invalidate the plan.
        stable += 1;
        if (stable >= 3) {
          setSettled(true);
          return;
        }
      }
      frame = requestAnimationFrame(check);
    };
    frame = requestAnimationFrame(check);
    return () => {
      resume?.();
      window.clearTimeout(expiry);
      cancelAnimationFrame(frame);
    };
  }, [editor, loading, ready]);
  return { covered, ready };
}
