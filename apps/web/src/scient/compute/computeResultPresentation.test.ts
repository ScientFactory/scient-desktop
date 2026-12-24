import type { ComputeOutput } from "@t3tools/contracts/scient-compute";
import { describe, expect, it } from "vite-plus/test";

import { mergeComputeOutputs } from "./computeResultPresentation";

describe("compute result presentation", () => {
  it("merges durable history with later live output without duplicating figures", () => {
    const firstFigure = {
      _tag: "image",
      sequence: 3,
      observedAt: "2026-08-21T09:00:00.000Z",
      mediaType: "image/svg+xml",
      contentHash: `sha256:${"a".repeat(64)}`,
      byteLength: 12,
      width: 4,
      height: 3,
    } as const satisfies ComputeOutput;
    const secondFigure = {
      ...firstFigure,
      contentHash: `sha256:${"b".repeat(64)}`,
    } as const satisfies ComputeOutput;
    const persisted: ReadonlyArray<ComputeOutput> = [
      {
        _tag: "stream",
        sequence: 1,
        observedAt: "2026-08-21T08:59:59.000Z",
        stream: "stdout",
        text: "started\n",
      },
      firstFigure,
    ];

    expect(mergeComputeOutputs(persisted, [firstFigure, secondFigure])).toEqual([
      persisted[0],
      firstFigure,
      secondFigure,
    ]);
  });

  it("deduplicates identical display lifecycle facts without hiding real revisions", () => {
    const displayed = {
      _tag: "display-data",
      sequence: 4,
      observedAt: "2026-08-21T09:00:00.000Z",
      bundle: {
        representations: [{ mediaType: "text/plain", data: { _tag: "text", text: "before" } }],
        metadataJson: null,
      },
      displayId: "progress",
    } as const satisfies ComputeOutput;
    const updated = {
      _tag: "display-update",
      sequence: 5,
      observedAt: "2026-08-21T09:00:01.000Z",
      bundle: {
        representations: [{ mediaType: "text/plain", data: { _tag: "text", text: "after" } }],
        metadataJson: null,
      },
      displayId: "progress",
    } as const satisfies ComputeOutput;

    expect(mergeComputeOutputs([displayed], [displayed, updated])).toEqual([displayed, updated]);
  });
});
