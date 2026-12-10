import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import {
  ComputeRepresentationBundle,
  computeRepresentationBundleByteLength,
  sameComputeRepresentationBundle,
} from "./representation.ts";

const decodeBundle = Schema.decodeUnknownSync(ComputeRepresentationBundle);

describe("compute representation bundle", () => {
  it("retains ordered text, JSON, and resource alternatives", () => {
    const bundle = decodeBundle({
      representations: [
        { mediaType: "text/plain", data: { _tag: "text", text: "answer: 42" } },
        {
          mediaType: "application/vnd.plotly.v1+json",
          data: { _tag: "json", json: '{"data":[]}' },
        },
        {
          mediaType: "image/png",
          data: { _tag: "resource", contentHash: "sha256:figure", byteLength: 128 },
        },
      ],
      metadataJson: '{"image/png":{"width":640}}',
    });

    expect(bundle.representations.map(({ mediaType }) => mediaType)).toEqual([
      "text/plain",
      "application/vnd.plotly.v1+json",
      "image/png",
    ]);
    expect(computeRepresentationBundleByteLength(bundle)).toBe(
      new TextEncoder().encode('answer: 42{"data":[]}').byteLength +
        128 +
        new TextEncoder().encode('{"image/png":{"width":640}}').byteLength,
    );
  });

  it("compares the complete ordered bundle rather than only its media keys", () => {
    const left = decodeBundle({
      representations: [{ mediaType: "text/plain", data: { _tag: "text", text: "one" } }],
      metadataJson: "{}",
    });
    const same = decodeBundle({
      representations: [{ mediaType: "text/plain", data: { _tag: "text", text: "one" } }],
      metadataJson: "{}",
    });
    const changed = decodeBundle({
      representations: [{ mediaType: "text/plain", data: { _tag: "text", text: "two" } }],
      metadataJson: "{}",
    });
    const reordered = decodeBundle({
      representations: [
        {
          mediaType: "image/png",
          data: { _tag: "resource", contentHash: "sha256:a", byteLength: 1 },
        },
        { mediaType: "text/plain", data: { _tag: "text", text: "one" } },
      ],
      metadataJson: "{}",
    });
    const sameReordered = decodeBundle({
      representations: [
        { mediaType: "text/plain", data: { _tag: "text", text: "one" } },
        {
          mediaType: "image/png",
          data: { _tag: "resource", contentHash: "sha256:a", byteLength: 1 },
        },
      ],
      metadataJson: "{}",
    });

    expect(sameComputeRepresentationBundle(left, same)).toBe(true);
    expect(sameComputeRepresentationBundle(left, changed)).toBe(false);
    expect(sameComputeRepresentationBundle(reordered, sameReordered)).toBe(true);
  });
});
