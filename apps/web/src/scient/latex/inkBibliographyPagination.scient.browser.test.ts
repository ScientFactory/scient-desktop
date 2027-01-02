import { expect, it } from "vite-plus/test";
import { userEvent } from "vitest/browser";
import { mountInk } from "@scientfactory/ink";
import { rangeFixture } from "./scientTeXRangeFixture";
import { createInkSession } from "./scientTeX/inkDocument";
import { prepareInkBibliography } from "./scientTeX/inkBibliography";
import "./scient-latex.css";

it("paginates references between complete entries and jumps past the continuation gap", async () => {
  const keys = Array.from({ length: 20 }, (_, index) => "work" + index);
  const f = rangeFixture("See \\cite{" + keys.join(",") + "}.\r\n\r\n\\bibliography{refs}");
  const session = createInkSession(f.doc, f.read().editorSnapshot, {
    read: f.read,
    write: f.write,
    reveal: () => {},
  });
  const bibliography = keys.map((key) => "@article{" + key + ", title={A short paper}}").join("\n");
  session.setBibliography(prepareInkBibliography([bibliography]));
  const host = document.createElement("div");
  host.style.cssText = "position:relative;width:440px;height:240px;overflow:auto";
  document.body.append(host);
  const metrics = {
    paperWidth: 440,
    paperHeight: 240,
    marginLeft: 36,
    marginRight: 36,
    marginTop: 30,
    marginBottom: 30,
    gap: 24,
    fontSize: 16,
  };
  const view = mountInk(host, session.paper, {
    scrollContainer: host,
    pageMetrics: metrics,
    toolbar: false,
    hold: () => true,
    editing() {},
    writing: "Text",
    formula: "Formula",
    protectedContent: "Protected",
    refused: "Refused",
    unstored: "Unstored",
  });
  try {
    const entries = [...host.querySelectorAll<HTMLElement>("[data-ink-bibliography-key]")];
    expect(entries).toHaveLength(keys.length);
    const stride = metrics.paperHeight + metrics.gap;
    const frame = host.getBoundingClientRect();
    const sheet = (element: Element) =>
      Math.floor((element.getBoundingClientRect().top - frame.top) / stride);
    const heading = host.querySelector('[data-ink-bibliography] > [role="heading"]')!;
    expect(sheet(heading)).toBe(sheet(entries[0]!));
    expect(view.pageCount()).toBeGreaterThan(2);
    let destination: HTMLElement | undefined;
    for (const entry of entries) {
      const rect = entry.getBoundingClientRect();
      const top = frame.top + sheet(entry) * stride;
      expect(rect.top - top).toBeGreaterThanOrEqual(metrics.marginTop - 1);
      expect(rect.bottom - top).toBeLessThanOrEqual(metrics.paperHeight - metrics.marginBottom + 1);
      if (sheet(entry) >= 2 && !destination) destination = entry;
    }
    // Pick the first item on a continuation page. Padding inside the
    // target would scroll to the end of the preceding sheet instead.
    expect(destination).toBeDefined();
    const key = destination!.dataset.inkBibliographyKey;
    host.querySelector<HTMLElement>('[data-ink-reference-key="' + key + '"]')!.click();
    expect(view.scrollTop()).toBeGreaterThanOrEqual(2 * stride - 1);
    expect(
      Math.abs(destination!.getBoundingClientRect().top - frame.top - metrics.marginTop),
    ).toBeLessThanOrEqual(1);
    await userEvent.keyboard("{Alt>}{ArrowLeft}{/Alt}");
    expect(view.scrollTop()).toBe(0);
    expect(f.writes).toEqual([]);
    expect(session.current().source).toBe(f.initial);
  } finally {
    view.unmount();
    host.remove();
  }
});
