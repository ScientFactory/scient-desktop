import type { EditorView } from "@tiptap/pm/view";

type ObservedView = EditorView & { domObserver: { stop(): void; start(): void } };

/**
 * How far this pass's change to a paragraph's interword spacing moves the blocks after it.
 * Their origins are read before the spacing applies, so each must include the shift.
 */
export function latexSpacingShift(
  view: EditorView,
  element: HTMLElement,
  planned: number | undefined,
  scale: number,
): number {
  const { wordSpacing } = element.style;
  const current = parseFloat(wordSpacing);
  if (planned === undefined ? Number.isNaN(current) : Math.abs(current - planned) < 0.001) return 0;
  const observer = (view as ObservedView).domObserver;
  const before = element.getBoundingClientRect().height;
  observer.stop();
  try {
    element.style.wordSpacing = planned === undefined ? "" : `${planned}px`;
    return (element.getBoundingClientRect().height - before) / scale;
  } finally {
    element.style.wordSpacing = wordSpacing;
    observer.start();
  }
}
