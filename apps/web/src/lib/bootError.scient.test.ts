import type { DesktopUpdateState } from "@t3tools/contracts/ipc";
import { describe, expect, it } from "vite-plus/test";

import { updateActionFor } from "./bootError";

describe("updateActionFor", () => {
  it("offers an action only when a newer build exists", () => {
    const state = (status: DesktopUpdateState["status"], downloadPercent: number | null = null) =>
      ({ enabled: true, status, downloadPercent }) as DesktopUpdateState;
    expect(updateActionFor(state("available"))).toEqual({ kind: "download" });
    expect(updateActionFor(state("downloading", 41.6))).toEqual({
      kind: "downloading",
      percent: 42,
    });
    expect(updateActionFor(state("downloaded"))).toEqual({ kind: "install" });
    expect(updateActionFor({ ...state("downloaded"), enabled: false })).toBeNull();
    expect(
      updateActionFor({ ...state("error"), errorContext: "install", downloadedVersion: "0.6.26" }),
    ).toEqual({ kind: "install" });
    expect(
      updateActionFor({ ...state("error"), errorContext: "download", availableVersion: "0.6.26" }),
    ).toEqual({ kind: "download" });
    for (const status of ["disabled", "idle", "checking", "up-to-date", "error"] as const) {
      expect(updateActionFor(state(status))).toBeNull();
    }
    expect(updateActionFor(undefined)).toBeNull();
  });
});
