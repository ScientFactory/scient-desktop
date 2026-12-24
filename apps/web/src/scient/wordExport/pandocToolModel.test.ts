import { mSource } from "gt-react";
import { describe, expect, it } from "vite-plus/test";

import { pandocToolView } from "./pandocToolModel";
import type { ScientPandocToolStatus } from "@t3tools/contracts/scientPandoc";

function status(overrides: Partial<ScientPandocToolStatus> = {}): ScientPandocToolStatus {
  return {
    version: "3.11",
    installed: false,
    canInstall: true,
    unavailableReason: null,
    downloadBytes: 41_832_712,
    install: {
      state: "idle",
      bytesReceived: null,
      totalBytes: null,
      failureReason: null,
      updatedAtEpochMs: 1,
    },
    ...overrides,
  };
}

describe("pandocToolView", () => {
  it("lets a status that could not be read be read again", () => {
    expect(
      pandocToolView({ status: null, requesting: false, error: "Offline.", resolve: mSource }),
    ).toMatchObject({
      kind: "failed",
      detail: "Offline.",
      actionLabel: "Check again",
      unchecked: true,
    });
    expect(
      pandocToolView({ status: null, requesting: false, error: null, resolve: mSource }).kind,
    ).toBe("loading");
  });

  it("shows a failed progress poll over stale downloading status and offers a status retry", () => {
    expect(
      pandocToolView({
        status: status({
          install: {
            state: "downloading",
            bytesReceived: 12 * 1024 * 1024,
            totalBytes: 41_832_712,
            failureReason: null,
            updatedAtEpochMs: 2,
          },
        }),
        requesting: false,
        error: "Status temporarily unavailable.",
        resolve: mSource,
      }),
    ).toMatchObject({
      kind: "failed",
      detail: "Status temporarily unavailable.",
      actionLabel: "Try again",
    });
  });
});
