import type { InkControls } from "../VisualInk";

export function observePortals(
  controls: Pick<InkControls, "figures" | "artworks">,
  painted: ReadonlyMap<number, { element: HTMLElement; plan: unknown }>,
  heightsForPaper: () => number[],
  resize: (first: number, last: number) => void,
) {
  let detached = false;
  let figures = new Map<number, HTMLElement>();
  let artworks = new Map<string, HTMLElement>();
  // A page is first measured before its external artwork loads. Keep the
  // resulting height when the virtualized figure leaves the viewport.
  const figureSize =
    controls.figures || controls.artworks
      ? new ResizeObserver((changes) => {
          if (detached) return;
          const heights = heightsForPaper();
          let first = Infinity;
          let last = -1;
          for (const { target } of changes) {
            const element = target.closest<HTMLElement>("[data-block]");
            const index = Number(element?.dataset.block);
            if (
              !element ||
              (figures.get(index) !== target &&
                artworks.get(index + ":" + target.getAttribute("data-ink-artwork")) !== target) ||
              !target.getClientRects().length
            )
              continue;
            const h = element.offsetHeight;
            if (h <= 0 || heights[index] === h) continue;
            heights[index] = h;
            first = Math.min(first, index);
            last = Math.max(last, index);
          }
          if (last < 0) return;
          resize(first, last);
        })
      : undefined;

  function syncPortals() {
    if (controls.figures) {
      const next = new Map<number, HTMLElement>();
      for (const [i, row] of painted) {
        if (row.plan) continue;
        const target = row.element.querySelector<HTMLElement>("[data-ink-figure]");
        if (target) next.set(i, target);
      }
      if (next.size !== figures.size || Array.from(next).some(([i, el]) => figures.get(i) !== el)) {
        for (const [index, el] of figures) if (next.get(index) !== el) figureSize?.unobserve(el);
        for (const [index, el] of next) if (figures.get(index) !== el) figureSize?.observe(el);
        figures = next;
        controls.figures(next);
      }
    }
    if (controls.artworks) {
      const next = new Map<string, HTMLElement>();
      for (const [i, row] of painted) {
        if (row.plan) continue;
        for (const target of row.element.querySelectorAll<HTMLElement>("[data-ink-artwork]")) {
          const panelId = target.dataset.inkArtwork;
          if (panelId) next.set(i + ":" + panelId, target);
        }
      }
      if (
        next.size !== artworks.size ||
        Array.from(next).some(([key, el]) => artworks.get(key) !== el)
      ) {
        // An inline title graphic can make a long author name wrap.
        // Share the figure observer to preserve the caret during reflow.
        for (const [key, el] of artworks) {
          if (next.get(key) !== el) figureSize?.unobserve(el);
        }
        for (const [key, el] of next) {
          if (artworks.get(key) !== el) figureSize?.observe(el);
        }
        artworks = next;
        controls.artworks(next);
      }
    }
  }

  function retainPortals(i: number, previousRow: HTMLElement, nextEl: HTMLElement) {
    // Keep portal containers for unchanged images when only a caption
    // changes. The host still updates props if its asset revision changes.
    for (const slot of nextEl.querySelectorAll<HTMLElement>(
      "[data-ink-figure],[data-ink-artwork]",
    )) {
      const previous = slot.dataset.inkArtwork
        ? artworks.get(i + ":" + slot.dataset.inkArtwork)
        : figures.get(i);
      if (
        previous &&
        previousRow.contains(previous) &&
        previous.tagName === slot.tagName &&
        previous.style.cssText === slot.style.cssText &&
        previous.className === slot.className
      )
        slot.replaceWith(previous);
    }
  }
  return {
    syncPortals,
    retainPortals,
    disconnectPortals() {
      detached = true;
      figureSize?.disconnect();
    },
  };
}
