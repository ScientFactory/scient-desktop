import { mountInk } from "@scientfactory/ink";
import { createScientexSession } from "@scientfactory/scientex";
import { expect, it } from "vite-plus/test";
import { userEvent } from "vitest/browser";
import { createMathRenderer } from "./scientTeX/mathRenderer";
import "./scient-latex.css";

const first = "Introduction";
const source = [
  "\\documentclass{article}",
  "\\begin{document}",
  first,
  ...Array.from({ length: 600 }, (_, i) =>
    i % 4 === 0
      ? "A mixed paragraph containing $\\frac{1}{2}$ and more prose." +
        (i === 4 ? " Additional evidence.".repeat(40) + "\\footnote{See the calculations.}" : "")
      : "A plain paragraph with several terms about measurement and analysis.",
  ),
  "\\end{document}",
].join("\n\n");

// Measure the synchronous edit and layout separately from desktop input-to-frame timing.
it("edits and scrolls a long Visual paper without changing adjacent source", async ({ bench }) => {
  const session = createScientexSession(source);
  const { paper } = session;
  const host = document.createElement("div");
  host.style.cssText = "position:relative;width:816px;height:720px;overflow:auto";
  document.body.append(host);
  const view = mountInk(host, paper, {
    renderMath: createMathRenderer(),
    scrollContainer: host,
    toolbar: false,
    writing: "Text",
    formula: "Formula",
    protectedContent: "Protected",
    refused: "Refused",
    unstored: "Unstored",
    hold: () => true,
    editing() {},
    pageMetrics: {
      paperWidth: 816,
      paperHeight: 1056,
      marginLeft: 96,
      marginRight: 96,
      marginTop: 96,
      marginBottom: 96,
      gap: 24,
      fontSize: 14.54,
    },
  });
  try {
    await document.fonts.ready;
    view.goToBlock(0);
    view.focus();
    expect(paper.block(0).fields[0]?.text).toBe(first);
    let text = first;
    const options = { time: 0, iterations: 60, warmup: false, retainSamples: true } as const;
    const typing = await bench("Visual paragraph edit through layout", { async: false }, () => {
      text += "x";
      if (!paper.replace(paper.revision, { block: 0, field: 0, caret: text.length }, text))
        throw new Error("Paragraph edit refused");
      return host.scrollHeight;
    }).run(options);
    expect(typing.latency.samples).toHaveLength(options.iterations);
    expect(text).toBe(first + "x".repeat(options.iterations));
    // Keep the source-only benchmark separate from real keyboard dispatch.
    // These samples include the browser test driver's dispatch overhead.

    const expected = source.split("\n\n");
    expected[2] = text;
    for (const [index, label] of [
      [1, "short"],
      [5, "wrapped with a note"],
    ] as const) {
      view.goToBlock(index);
      const run = host.querySelector('[contenteditable="true"]');
      expect(run).toBeTruthy();
      expect(document.activeElement).toBe(run);
      const count = 12;
      const keys = await bench("Visual native mixed prose " + label, { async: true }, async () => {
        await userEvent.keyboard("q");
      }).run({ ...options, iterations: count });
      expect(keys.latency.samples).toHaveLength(count);
      expect(document.activeElement).toBe(run);
      expected[index + 2] = "q".repeat(count) + expected[index + 2]!;
      expect(session.source()).toBe(expected.join("\n\n"));
    }
    // Each step measures painted lines and crosses into the next paragraph.
    view.goToBlock(6);
    const lines = 12;
    const down = await bench("Visual line by line with Down", { async: true }, async () => {
      await userEvent.keyboard("{ArrowDown}");
    }).run({ ...options, iterations: lines });
    expect(down.latency.samples).toHaveLength(lines);
    expect(view.readSelection().active?.block).toBe(6 + lines);
    const distance = host.scrollHeight - host.clientHeight;
    expect(distance).toBeGreaterThan(0);
    let step = 0;
    const scrolling = await bench("Visual scroll through layout", { async: false }, () => {
      // Visible rows replace estimates during this pass. Track the current
      // scroll range so the final sample still asks for the bottom.
      view.setScrollTop((++step / options.iterations) * (host.scrollHeight - host.clientHeight));
      return host.scrollHeight;
    }).run(options);
    expect(scrolling.latency.samples).toHaveLength(options.iterations);
    expect(host.querySelector('[data-block="600"]')).toBeTruthy();
    expect(session.source()).toBe(expected.join("\n\n"));
  } finally {
    view.unmount();
    host.remove();
  }
});
