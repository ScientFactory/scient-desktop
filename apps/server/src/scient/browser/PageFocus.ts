import type { Frame, Page } from "playwright-core";

// Matches the depth the desktop follows when it routes keys into frames.
const MAX_FRAME_DEPTH = 8;

type Focusable = {
  readonly shadowRoot?: { readonly activeElement: Focusable | null } | null;
};

// Serialized into the page's main world, so it must not reference module scope.
const deepActiveElement = () => {
  // The server compiles without DOM types; this runs in a document.
  const view = globalThis as unknown as { document: { activeElement: Focusable | null } };
  let element = view.document.activeElement;
  while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement;
  return element;
};

/** Bounds one page evaluation, which can stop answering while a page script runs. */
export type PageAnswer = <A>(answer: Promise<A>) => Promise<A>;

/**
 * The innermost frame the page's focus reaches, through shadow roots and same-origin and
 * cross-origin frames, which is where typed keys go. When focus leaves a frame, its document's
 * focused element blurs, so a check inside that frame also notices focus moving away.
 */
export const focusedFrame = async (page: Page, answer: PageAnswer): Promise<Frame> => {
  let frame = page.mainFrame();
  for (let depth = 0; depth < MAX_FRAME_DEPTH; depth++) {
    await using active = await answer(frame.evaluateHandle(deepActiveElement));
    const element = active.asElement();
    const inner = element ? await answer(element.contentFrame()) : null;
    if (!inner) break;
    frame = inner;
  }
  return frame;
};
