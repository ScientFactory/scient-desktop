import { describe, expect, it } from "@effect/vitest";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";

import {
  PreviewAutomationClickInput,
  PreviewAutomationEvaluateInput,
  PreviewAutomationNavigateInput,
  PreviewAutomationOpenInput,
} from "./previewAutomation.ts";

describe("PreviewAutomationEvaluateInput", () => {
  const decode = Schema.decodeUnknownExit(PreviewAutomationEvaluateInput);

  it("waits up to ten minutes for a script, or for one still running", () => {
    expect(decode({ expression: "run()", timeoutMs: 600_000 })).toEqual(
      Exit.succeed({ expression: "run()", timeoutMs: 600_000 }),
    );
    expect(decode({ jobId: "a1b2c3d4", timeoutMs: 120_000 })).toEqual(
      Exit.succeed({ jobId: "a1b2c3d4", timeoutMs: 120_000 }),
    );
    expect(Exit.isFailure(decode({ expression: "run()", timeoutMs: 600_001 }))).toBe(true);
  });

  it("takes exactly one of a script and a job to wait for", () => {
    expect(Exit.isFailure(decode({}))).toBe(true);
    expect(Exit.isFailure(decode({ expression: "run()", jobId: "a1b2c3d4" }))).toBe(true);
  });
});

describe("PreviewAutomationClickInput", () => {
  const decode = Schema.decodeUnknownExit(PreviewAutomationClickInput);

  it("reads x and y in the snapshot's picture when asked, and only for x and y", () => {
    expect(decode({ x: 800, y: 400, coordinateSpace: "screenshot" })).toEqual(
      Exit.succeed({ x: 800, y: 400, coordinateSpace: "screenshot" }),
    );
    expect(Exit.isFailure(decode({ locator: "#save", coordinateSpace: "screenshot" }))).toBe(true);
  });
});

it("opens a signed link, which is longer than an ordinary address", () => {
  // A publisher's PDF link signed with temporary AWS credentials carries a token this long.
  const url = `https://pdf.publisher.example/main.pdf?X-Amz-Security-Token=${"a".repeat(3_000)}`;
  const open = Schema.decodeUnknownExit(PreviewAutomationOpenInput);
  const navigate = Schema.decodeUnknownExit(PreviewAutomationNavigateInput);
  expect(open({ url })).toEqual(Exit.succeed({ url }));
  expect(navigate({ url })).toEqual(Exit.succeed({ url }));
  expect(Exit.isFailure(open({ url: `https://example.com/${"a".repeat(40_000)}` }))).toBe(true);
});
