import type { ComputeOutput } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { computeProjectedStaticImage, mergeComputeOutputs } from "./computeResultPresentation";

it("adapts a retained rich static image without losing its immutable identity", () => {
  expect(
    computeProjectedStaticImage({
      _tag: "representation",
      kind: "display-data",
      sequence: 4,
      observedAt: "2026-08-23T12:00:00.000Z",
      revisionSequence: 7,
      revisedAt: "2026-08-23T12:00:01.000Z",
      bundle: {
        representations: [
          { mediaType: "text/plain", data: { _tag: "text", text: "fallback" } },
          {
            mediaType: "image/png",
            data: { _tag: "resource", contentHash: "sha256:figure", byteLength: 128 },
          },
        ],
        metadataJson: null,
      },
      displayId: "display-1",
      executionCount: null,
    }),
  ).toMatchObject({
    _tag: "image",
    sequence: 4,
    mediaType: "image/png",
    contentHash: "sha256:figure",
    origin: { _tag: "runtime-display" },
  });
});

describe("compute result presentation", () => {
  it("shows live output even when the first durable read was empty", () => {
    const live: ReadonlyArray<ComputeOutput> = [
      {
        _tag: "stream",
        sequence: 2,
        observedAt: "2026-08-21T09:00:00.000Z",
        stream: "stdout",
        text: "finished\n",
      },
    ];

    expect(mergeComputeOutputs([], live)).toEqual(live);
  });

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
