import { mSource } from "gt-react";
import { EditorState } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import { expect, it } from "vite-plus/test";

import { buildScientMarkdownDirectionDecorations } from "./directionPresentation";
import { buildScientMarkdownListGutters } from "./listGutters";
import { buildScientMarkdownOutline } from "./outline";
import { buildScientMarkdownPlugins } from "./plugins";
import { editorResultReferences } from "./results";
import { scientMarkdownParser } from "./schema";
import { ScientMarkdownEditorView } from "./view";
import { ScientProseMirrorSession } from "./session";

const strictQualification = process.env.SCIENT_MARKDOWN_PERF_STRICT === "1";
const singleSample = { time: 0, iterations: 1, warmup: false } as const;
const TOGGLE_SAMPLES = 10;
// Auto-detection calls a workload once before timing, which would consume a cold mount.
const synchronous = { async: false } as const;

function representativeDocument(minimumLength: number): string {
  const blocks: string[] = [];
  const encoder = new TextEncoder();
  let length = 0;
  let index = 1;
  while (length < minimumLength) {
    const block = `## Result ${index}\n\nMeasurement ${index}: mean **2.40** ± 0.12; תוצאה יציבה; see [[Methods/Protocol]].\n\n`;
    blocks.push(block);
    length += encoder.encode(block).byteLength;
    index += 1;
  }
  return blocks.join("");
}

function percentile(values: ReadonlyArray<number>, quantile: number): number {
  const sorted = values.toSorted((left, right) => left - right);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * quantile))] ?? 0;
}

/**
 * The median catches slower code on any machine. The p95 of so few samples is the second or third
 * slowest, so two pauses on a shared CI runner decide it: its target holds only on an idle machine.
 */
function expectTyping(
  samples: ReadonlyArray<number>,
  budget: { readonly medianMs: number; readonly p95Ms: number },
): void {
  expect(percentile(samples, 0.5)).toBeLessThan(budget.medianMs);
  expect(percentile(samples, 0.95)).toBeLessThan(budget.p95Ms * (strictQualification ? 1 : 4));
}

it("keeps a 100 KiB source-preserving document responsive", async ({ bench }) => {
  using cleanup = new DisposableStack();
  const source = representativeDocument(100 * 1024);
  const host = document.createElement("div");
  document.body.append(host);
  cleanup.defer(() => host.remove());
  const captured: { controller?: ScientMarkdownEditorView; view?: EditorView } = {};
  cleanup.defer(() => captured.controller?.destroy());
  const construction = await bench("construct 100 KiB", synchronous, () => {
    captured.controller = new ScientMarkdownEditorView({
      messages: () => mSource,
      source,
      revision: "sha256:performance",
      mode: "write",
      ariaLabel: "Performance qualification document",
    });
  }).run(singleSample);
  const controller = captured.controller!;
  const mounting = await bench("mount 100 KiB", synchronous, () => {
    captured.view = controller.mount(host);
  }).run(singleSample);
  // Ten timed runs of ten pairs, judged by their median: one pause on a shared runner
  // (garbage collection, a busy neighbour) no longer decides the result.
  const toggling = await bench("10 read/write mode pairs", synchronous, () => {
    for (let index = 0; index < 10; index++) {
      controller.setMode("read");
      controller.setMode("write");
    }
  }).run({ time: 0, iterations: TOGGLE_SAMPLES, warmup: false, retainSamples: true });
  expect(toggling.latency.samples).toHaveLength(TOGGLE_SAMPLES);
  let index = 0;
  const typing = await bench("type into 100 KiB", synchronous, () => {
    const view = captured.view!;
    view.dispatch(view.state.tr.insertText(index++ % 2 === 0 ? "a" : "ב", 1, 1));
  }).run({ time: 0, iterations: 60, warmup: false, retainSamples: true });
  expect(typing.latency.samples).toHaveLength(60);
  expect(index).toBe(60);
  const result = {
    bytes: new TextEncoder().encode(source).byteLength,
    constructMs: construction.latency.mean,
    mountMs: mounting.latency.mean,
    toggleAverageMs: percentile(toggling.latency.samples!, 0.5) / 20,
    typingP95Ms: percentile(typing.latency.samples!, 0.95),
  };
  console.info("SCIENT_MARKDOWN_PERFORMANCE", JSON.stringify(result));
  expect(result.constructMs).toBeLessThan(1_500);
  expect(result.mountMs).toBeLessThan(3_000);
  expect(result.toggleAverageMs).toBeLessThan(16);
  expectTyping(typing.latency.samples!, { medianMs: 8, p95Ms: 16 });
});

it("keeps 500 KiB source projection within the extended typing budget", async ({ bench }) => {
  const source = representativeDocument(500 * 1024);
  const session = new ScientProseMirrorSession({
    source,
    revision: "sha256:large-performance",
    mode: "write",
  });
  let index = 0;
  const result = await bench("type into 500 KiB", synchronous, () => {
    session.applyTransaction(
      session.state.tr.insertText(index++ % 2 === 0 ? "x" : "ש", 1, 1),
      "user",
    );
  }).run({ time: 0, iterations: 30, warmup: false, retainSamples: true });
  expect(result.latency.samples).toHaveLength(30);
  expect(index).toBe(30);
  const typingP95Ms = percentile(result.latency.samples!, 0.95);
  console.info(
    "SCIENT_MARKDOWN_LARGE_PERFORMANCE",
    JSON.stringify({ bytes: new TextEncoder().encode(source).byteLength, typingP95Ms }),
  );
  expectTyping(result.latency.samples!, { medianMs: 16, p95Ms: 32 });
});

it.for(["table", "references"])(
  "bounds typing work for a 100 KiB %s document",
  async (kind, { bench }) => {
    let source = kind === "table" ? "| A | B |\n| --- | --- |\n" : "";
    for (let index = 0; source.length < 100 * 1024; index++) {
      source +=
        kind === "table"
          ? `| sample ${index} | stable measurement **2.40** and detailed text |\n`
          : `Paragraph ${index}: stable measurement **2.40** and detailed text.\n\n`;
    }
    if (kind === "references") source += "[reference]: https://example.org\n";
    const session = new ScientProseMirrorSession({ source, revision: "r1", mode: "write" });
    let position: number | undefined;
    session.state.doc.descendants((node, offset) => {
      if (position === undefined && node.isText) position = offset;
    });
    const result = await bench(`type into ${kind}`, synchronous, () => {
      session.applyTransaction(session.state.tr.insertText("x", position!, position!), "user");
    }).run({ time: 0, iterations: 30, warmup: false, retainSamples: true });
    expect(result.latency.samples).toHaveLength(30);
    expectTyping(result.latency.samples!, { medianMs: 8, p95Ms: 16 });
  },
);

it("mounts 64 persistent code surfaces within budget", async ({ bench }) => {
  using cleanup = new DisposableStack();
  const source = Array.from(
    { length: 64 },
    (_, index) => `\`\`\`typescript\nconst value${index}: number = ${index};\n\`\`\`\n`,
  ).join("\n");
  const controller = new ScientMarkdownEditorView({
    messages: () => mSource,
    source,
    revision: "sha256:code-dense-performance",
    mode: "write",
    ariaLabel: "Code-dense performance qualification document",
  });
  const host = document.createElement("div");
  document.body.append(host);
  cleanup.defer(() => host.remove());
  cleanup.defer(() => controller.destroy());
  const result = await bench("mount 64 code surfaces", synchronous, () =>
    controller.mount(host),
  ).run(singleSample);
  expect(host.querySelectorAll(".cm-editor")).toHaveLength(64);
  expect(result.latency.mean).toBeLessThan(3_000);
});

function denseDocument(minimumLength: number): string {
  const blocks: string[] = [];
  let length = 0;
  for (let index = 1; length < minimumLength; index += 1) {
    const block = `## כותרת ${index} heading\n\nShort *paragraph* with **bold** text ${index}.\n\n- first ${index}\n- שני ${index}\n\n`;
    blocks.push(block);
    length += block.length;
  }
  return blocks.join("");
}

it.for([100, 500])(
  "keeps rich presentation work per keystroke local in a %i KiB block-dense document",
  async (kibibytes, { bench }) => {
    // Plugins only (direction, outline, gutters, results, tables, pins, identity): the parser's
    // share is measured by the session benchmarks above.
    const doc = scientMarkdownParser.parse(denseDocument(kibibytes * 1024));
    let state = EditorState.create({ doc, plugins: [...buildScientMarkdownPlugins()] });
    // The first transaction names every parsed block; projected documents arrive named.
    state = state.apply(state.tr.insertText(" ", 2));
    let middle = 0;
    state.doc.forEach((node, position, index) => {
      if (index === Math.floor(state.doc.childCount / 2)) middle = position + 2;
    });
    let index = 0;
    const typing = await bench(`type into ${kibibytes} KiB (plugins)`, synchronous, () => {
      // Alternate a heading near the start (direction sections) and a block in the middle.
      const at = index % 2 === 0 ? 3 : middle;
      state = state.apply(state.tr.insertText(index++ % 3 === 0 ? "ב" : "a", at, at));
    }).run({ time: 0, iterations: 40, warmup: false, retainSamples: true });
    const full = await bench(`fresh presentation of ${kibibytes} KiB`, synchronous, () => {
      buildScientMarkdownDirectionDecorations(state.doc);
      buildScientMarkdownOutline(state.doc);
      buildScientMarkdownListGutters(state.doc);
      editorResultReferences(state.doc);
    }).run({ time: 0, iterations: 5, warmup: false, retainSamples: true });
    const result = {
      blocks: state.doc.childCount,
      typingP95Ms: percentile(typing.latency.samples!, 0.95),
      typingWorstMs: Math.max(...typing.latency.samples!),
      // What every keystroke used to cost in these plugins alone.
      freshMedianMs: percentile(full.latency.samples!, 0.5),
    };
    console.info(
      "SCIENT_MARKDOWN_PRESENTATION_PERFORMANCE",
      JSON.stringify({ kibibytes, ...result }),
    );
    expectTyping(typing.latency.samples!, { medianMs: 8, p95Ms: 8 });
  },
);
