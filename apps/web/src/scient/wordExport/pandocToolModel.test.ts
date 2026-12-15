import type { ScientPandocToolStatus } from "@t3tools/contracts";
import { mSource } from "gt-react";
import { describe, expect, it } from "vite-plus/test";

import { pandocToolView } from "./pandocToolModel";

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
  it("offers a reinstall when the installed Pandoc could not be started", () => {
    const view = pandocToolView({
      status: status({ reinstallRequired: true }),
      requesting: false,
      error: null,
      resolve: mSource,
    });
    expect(view).toMatchObject({
      kind: "reinstall",
      actionLabel: "Reinstall Pandoc (40 MB)",
      busy: false,
    });
    expect(view.detail).toBe("Pandoc could not be started. Reinstall it to export to Word.");
    // While the reinstall runs, and if it fails, the usual progress and retry show.
    expect(
      pandocToolView({
        status: status({ reinstallRequired: true }),
        requesting: true,
        error: null,
        resolve: mSource,
      }).kind,
    ).toBe("installing");
    expect(
      pandocToolView({
        status: status({
          reinstallRequired: true,
          install: {
            state: "failed",
            bytesReceived: null,
            totalBytes: null,
            failureReason: "download-failed",
            updatedAtEpochMs: 4,
          },
        }),
        requesting: false,
        error: null,
        resolve: mSource,
      }).actionLabel,
    ).toBe("Try again");
  });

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
