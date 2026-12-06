import { describe, expect, it } from "vite-plus/test";
import type { DesktopUpdateState } from "@t3tools/contracts";

import {
  getDesktopUpdateBackgroundTooltip,
  getDesktopUpdateButtonTooltip,
  getDesktopUpdateReleaseHistoryUrl,
  getDesktopUpdateActionError,
  getDesktopUpdateReleaseUrl,
  installDesktopUpdate,
  isBackgroundDesktopUpdate,
  resolveDesktopUpdateButtonAction,
} from "./desktopUpdate.logic";

const baseState: DesktopUpdateState = {
  enabled: true,
  status: "idle",
  channel: "latest",
  currentVersion: "1.0.0",
  hostArch: "x64",
  appArch: "x64",
  runningUnderArm64Translation: false,
  availableVersion: null,
  downloadedVersion: null,
  releaseNotes: [],
  omittedReleaseCount: 0,
  downloadPercent: null,
  checkedAt: null,
  message: null,
  errorContext: null,
  canRetry: false,
};

describe("Scient update labels", () => {
  it("keeps the desktop's own download behind the idle control", () => {
    const available: DesktopUpdateState = {
      ...baseState,
      status: "available",
      availableVersion: "1.1.0",
    };
    const downloading: DesktopUpdateState = {
      ...available,
      status: "downloading",
      downloadPercent: 42.7,
    };
    expect(isBackgroundDesktopUpdate(available, false)).toBe(true);
    expect(isBackgroundDesktopUpdate(downloading, false)).toBe(true);
    expect(getDesktopUpdateBackgroundTooltip(downloading)).toBe(
      "Downloading update 1.1.0 in the background (42%)",
    );
    // A failed download offers Retry, and a download the user started shows its progress.
    expect(isBackgroundDesktopUpdate({ ...available, errorContext: "download" }, false)).toBe(
      false,
    );
    expect(isBackgroundDesktopUpdate(downloading, true)).toBe(false);
    // Ready and idle states are never background work.
    expect(
      isBackgroundDesktopUpdate(
        { ...available, status: "downloaded", downloadedVersion: "1.1.0" },
        false,
      ),
    ).toBe(false);
    expect(isBackgroundDesktopUpdate(baseState, false)).toBe(false);
  });
});

describe("desktop update button state", () => {
  it("keeps retry action available after a download error", () => {
    const state: DesktopUpdateState = {
      ...baseState,
      status: "error",
      availableVersion: "1.1.0",
      message: "network timeout",
      errorContext: "download",
      canRetry: true,
    };
    expect(resolveDesktopUpdateButtonAction(state)).toBe("download");
    expect(getDesktopUpdateButtonTooltip(state)).toContain("Click to retry");
  });

  it("reports an install the desktop refuses after accepting it", async () => {
    const downloaded: DesktopUpdateState = {
      ...baseState,
      status: "downloaded",
      availableVersion: "1.1.0",
      downloadedVersion: "1.1.0",
    };
    const failed: DesktopUpdateState = {
      ...downloaded,
      message: "OSStatus error -60006.",
      errorContext: "install",
      canRetry: true,
    };
    const listeners = new Set<(state: DesktopUpdateState) => void>();
    const emit = (state: DesktopUpdateState) => listeners.forEach((listener) => listener(state));
    const install = installDesktopUpdate({
      onUpdateState: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      installUpdate: async () => {
        // A retry's pre-install check can restore the previous failure before the restart starts.
        emit(failed);
        return { accepted: true, completed: false, state: downloaded };
      },
    });
    let settled = false;
    void install.then(() => {
      settled = true;
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(settled).toBe(false);
    emit(failed);
    const result = await install;
    expect(getDesktopUpdateActionError(result)).toBe("OSStatus error -60006.");
    expect(listeners.size).toBe(0);
  });

  it("prefers a newly available release over a stale downloaded version", () => {
    const state: DesktopUpdateState = {
      ...baseState,
      status: "available",
      availableVersion: "1.2.0",
      downloadedVersion: "1.1.0",
    };
    expect(resolveDesktopUpdateButtonAction(state)).toBe("download");
  });
});

describe("desktop update UI helpers", () => {
  it.each(["   ", "../repo", "owner/repo/extra", "owner#notes/repo"])(
    "falls back to Scient for an invalid configured repository: %s",
    (repository) => {
      expect(getDesktopUpdateReleaseHistoryUrl(repository)).toBe(
        "https://github.com/ScientFactory/scient-desktop/releases",
      );
      expect(getDesktopUpdateReleaseUrl("1.2.3", repository)).toBe(
        "https://github.com/ScientFactory/scient-desktop/releases/tag/v1.2.3",
      );
    },
  );

  it("builds the nightly release URL without dropping its version suffix", () => {
    expect(getDesktopUpdateReleaseUrl("0.0.30-nightly.20260728.931")).toBe(
      "https://github.com/ScientFactory/scient-desktop/releases/tag/v0.0.30-nightly.20260728.931",
    );
  });

  it("links Beta release notes and history to the isolated repository", () => {
    expect(getDesktopUpdateReleaseUrl("0.6.23-beta.20261010.1")).toBe(
      "https://github.com/ScientFactory/scient-desktop-beta/releases/tag/v0.6.23-beta.20261010.1",
    );
    expect(
      getDesktopUpdateReleaseUrl("0.6.23-beta.20261010.1", "ScientFactory/scient-desktop"),
    ).toBe(
      "https://github.com/ScientFactory/scient-desktop-beta/releases/tag/v0.6.23-beta.20261010.1",
    );
    expect(getDesktopUpdateReleaseHistoryUrl("beta", "ScientFactory/scient-desktop")).toBe(
      "https://github.com/ScientFactory/scient-desktop-beta/releases",
    );
  });
});
