import { mountInk } from "@scientfactory/ink";
import { createScientexSession } from "@scientfactory/scientex";
import { expect, it } from "vite-plus/test";
import { userEvent } from "vitest/browser";
import "../scient-latex.css";

const mixedRows = () =>
  Array.from({ length: 240 }, (_, i) =>
    i % 4 === 0 ? "\\[\\frac{1}{2}+x_{" + i + "}\\]" : "Ordinary paragraph " + i + ".",
  );

function mountRows(paragraphs: string[]) {
  const session = createScientexSession(
    ["\\documentclass{article}", "\\begin{document}", ...paragraphs, "\\end{document}"].join(
      "\n\n",
    ),
  );
  const host = document.createElement("div");
  host.style.cssText = "position:relative;height:480px;width:740px;overflow:auto";
  document.body.append(host);
  const view = mountInk(host, session.paper, {
    scrollContainer: host,
    toolbar: false,
    hold: () => true,
    editing() {},
    writing: "Text",
    formula: "Formula",
    protectedContent: "Protected",
    refused: "Refused",
    unstored: "Unstored",
    pageMetrics: {
      paperWidth: 740,
      paperHeight: 900,
      marginLeft: 60,
      marginRight: 60,
      marginTop: 54,
      marginBottom: 54,
      gap: 24,
      fontSize: 16,
    },
  });
  return { session, host, view };
}

it("rebuilds scrolled formulas without carrying math or selection into a different row", async () => {
  const paragraphs = mixedRows();
  const { session, host, view } = mountRows(paragraphs);
  const row = (i: number) => host.querySelector<HTMLElement>('[data-block="' + i + '"]')!;
  const marks = (kind: string) =>
    [...host.querySelectorAll<HTMLElement>(kind)].map((mark) => mark.getBoundingClientRect());
  const over = (rect: DOMRect, i: number) => {
    const box = row(i).getBoundingClientRect();
    return rect.top < box.bottom && rect.bottom > box.top;
  };
  try {
    await document.fonts.ready;
    const formula = row(0).outerHTML;
    const neighbor = row(4).outerHTML;
    for (let y = 0; y < host.scrollHeight; y += 300) {
      view.setScrollTop(y);
      for (const el of host.querySelectorAll<HTMLElement>("[data-block]")) {
        const index = Number(el.dataset.block);
        // One formula, both seen and read aloud.
        expect(el.querySelectorAll("math")).toHaveLength(index % 4 === 0 ? 1 : 0);
        expect(el.closest("canvas,[aria-hidden]")).toBeNull();
        expect(el.textContent).toBe(index % 4 === 0 ? "12+x" + index : paragraphs[index]);
      }
    }
    view.setScrollTop(0);
    expect(row(0).outerHTML).toBe(formula);
    expect(row(4).outerHTML).toBe(neighbor);
    view.find("x");
    const found = marks("[data-scient-markdown-search-match]");
    expect(found.some((rect) => over(rect, 0))).toBe(true);
    for (const rect of found.filter((rect) => over(rect, 0)))
      expect(rect.left).toBeGreaterThan(
        row(0).querySelector("mfrac")!.getBoundingClientRect().right,
      );
    view.clearFind();
    expect(marks("[data-scient-markdown-search-match]")).toHaveLength(0);
    view.goToBlock(0);
    view.focus();
    await userEvent.keyboard("{ArrowRight}");
    const input = host.querySelector("textarea")!;
    expect(input.value).toBe("1");
    input.setSelectionRange(0, 1);
    input.dispatchEvent(new Event("selectionchange"));
    const numerator = () => {
      const [rect, ...rest] = marks("[data-ink-selection]");
      expect(rest).toHaveLength(0);
      const digit = row(0).querySelector("mfrac")!.firstElementChild!.getBoundingClientRect();
      expect(rect!.left).toBeCloseTo(digit.left, 0);
      expect(rect!.right).toBeCloseTo(digit.right, 0);
      expect(over(rect!, 0)).toBe(true);
      expect(over(rect!, 4)).toBe(false);
    };
    numerator();
    view.setScrollTop(host.scrollHeight);
    view.setScrollTop(0);
    numerator();
    expect(row(4).outerHTML).toBe(neighbor);
    expect(session.paper.replace(0, { block: 0, field: 1, caret: 1 }, "7")).toBe(true);
    expect(row(0).querySelector("math")?.textContent).toBe("72+x0");
    // A row that leaves the window must not survive an undo.
    const away = row(4);
    view.setScrollTop(host.scrollHeight);
    expect(away.isConnected).toBe(false);
    expect(view.history(false)).toBe(true);
    view.setScrollTop(0);
    expect(row(0).querySelector("math")?.textContent).toBe("12+x0");
    expect(row(4).outerHTML).toBe(neighbor);
  } finally {
    view.unmount();
    host.remove();
  }
});

it("mounts overlapping rows in document order without moving the ones already there", async () => {
  const paragraphs = mixedRows();
  paragraphs[101] = "Composing beside $x$ here.";
  const { host, view } = mountRows(paragraphs);
  const observer = new MutationObserver(() => {});
  const rows = () => [...host.querySelectorAll<HTMLElement>("[data-block]")];
  // Overlap the previous window, so most rows stay mounted across each step.
  const scrollThrough = (from: number, to: number) => {
    for (let y = from; from < to ? y <= to : y >= to; y += from < to ? 200 : -200) {
      const before = rows();
      view.setScrollTop(y);
      const after = rows();
      const blocks = after.map((row) => Number(row.dataset.block));
      expect(blocks).toEqual(blocks.toSorted((a, b) => a - b));
      const removed = observer.takeRecords().flatMap((record) => [...record.removedNodes]);
      expect(removed.filter((node) => node.isConnected)).toEqual([]);
      if (y !== from) expect(after.some((row) => before.includes(row))).toBe(true);
    }
  };
  try {
    await document.fonts.ready;
    observer.observe(rows()[0]!.parentElement!, { childList: true });
    scrollThrough(0, 3000);
    scrollThrough(3000, 0);

    // A composing row outlives its window on either side. Detaching it, even to
    // put it back in place, would end the composition.
    view.goToBlock(101);
    view.focus();
    const live = document.activeElement as HTMLElement;
    expect(live.dataset.block).toBe("101");
    live.dispatchEvent(new CompositionEvent("compositionstart"));
    const home = host.scrollTop;
    scrollThrough(home, home + 1400);
    expect(rows()[0]).toBe(live);
    scrollThrough(home + 1400, home - 1400);
    expect(rows().at(-1)).toBe(live);
    scrollThrough(home - 1400, home);
    expect(document.activeElement).toBe(live);
  } finally {
    observer.disconnect();
    view.unmount();
    host.remove();
  }
});
