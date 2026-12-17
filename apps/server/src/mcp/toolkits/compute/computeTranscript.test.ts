import type { ComputeOutput } from "@scientfactory/compute";
import { describe, expect, it } from "@effect/vitest";

import { computeTranscript, computeTranscriptFigures } from "./computeTranscript.ts";

let sequence = 0;
const fact = (output: Record<string, unknown>) =>
  ({
    sequence: (sequence += 1),
    observedAt: "2026-12-17T00:00:00.000Z",
    ...output,
  }) as ComputeOutput;
const display = (representations: ReadonlyArray<Record<string, unknown>>) =>
  fact({
    _tag: "display-data",
    displayId: null,
    bundle: { representations, metadataJson: null },
  });
const text = (mediaType: string, value: string) => ({
  mediaType,
  data: { _tag: "text", text: value },
});
const png = (contentHash: string) =>
  display([
    { mediaType: "image/png", data: { _tag: "resource", contentHash, byteLength: 10 } },
    text("text/plain", "<Figure size 640x480 with 1 Axes>"),
  ]);

describe("computeTranscript", () => {
  it("reads IPython Math and Markdown as their source, as the run showed in Compute", () => {
    const outputs = [
      display([
        text("text/plain", "<IPython.core.display.Math object>"),
        text("text/latex", "$\\displaystyle \\frac{a}{b} = c$"),
      ]),
      display([
        text("text/plain", "<IPython.core.display.Markdown object>"),
        text("text/markdown", "**bold** result"),
      ]),
    ];
    expect(computeTranscript(outputs).text).toBe(
      "$\\displaystyle \\frac{a}{b} = c$\n**bold** result",
    );
  });

  it("numbers figures by attachment, so a skipped one does not shift the rest", () => {
    const outputs = [png("hash-a"), png("hash-b"), png("hash-c")];
    expect(computeTranscriptFigures(outputs).map((figure) => figure.contentHash)).toEqual([
      "hash-a",
      "hash-b",
      "hash-c",
    ]);
    const transcript = computeTranscript(outputs, { attached: [true, false, true] });
    expect(transcript.text).toBe("[figure 1]\n[figure, not attached]\n[figure 2]");
    expect(transcript.figures).toHaveLength(3);
  });

  it("says when stored output records could not be read instead of reporting silence", () => {
    expect(computeTranscript([], { corruptLineCount: 2 }).text).toBe(
      "[transcript incomplete: 2 stored output records were unreadable]",
    );
  });

  it("keeps an error's cause when its traceback is only a location", () => {
    const outputs = [
      fact({
        _tag: "diagnostic",
        diagnostic: {
          errorName: "OperationalError",
          message: "no such table: t",
          traceback: ["line 3"],
          frames: [],
        },
      }),
    ];
    expect(computeTranscript(outputs).text).toBe("line 3\nOperationalError: no such table: t");
  });
});
