import { resolveProviderAppUpdateAction } from "~/scient/desktopUpdate/providerAppUpdate.logic";
import type { DesktopUpdateState } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  getDesktopUpdateActionError,
  getDesktopUpdateBackgroundTooltip,
  getDesktopUpdateDownloadedVersion,
  getDesktopUpdateReleaseHistoryUrl,
  getDesktopUpdateReleaseUrl,
  isBackgroundDesktopUpdate,
  canCheckForUpdate,
  getDesktopUpdateButtonTooltip,
  isDesktopUpdateButtonDisabled,
  resolveDesktopUpdateButtonAction,
} from "./desktopUpdate.logic";

// Restored from the upstream-deleted desktopUpdate.toast.test.tsx against the live helpers: the
// toast is gone, and the update-ready notice now opens release notes through these.
const downloaded: DesktopUpdateState = {
  enabled: true,
  status: "downloaded",
  channel: "latest",
  currentVersion: "0.6.7",
  hostArch: "arm64",
  appArch: "arm64",
  runningUnderArm64Translation: false,
  availableVersion: "0.6.8",
  downloadedVersion: "0.6.8",
  releaseNotes: [],
  omittedReleaseCount: 0,
  downloadPercent: 100,
  checkedAt: null,
  message: null,
  errorContext: null,
  canRetry: true,
};

describe("Scient update labels", () => {
  it("keeps the desktop's own download behind the idle control", () => {
    const available: DesktopUpdateState = {
      ...downloaded,
      status: "available",
      downloadedVersion: null,
      downloadPercent: null,
      canRetry: false,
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
    expect(isBackgroundDesktopUpdate({ ...available, status: "idle" }, false)).toBe(false);
  });
});

describe("Scient release links", () => {
  it("falls back to Scient for an invalid configured repository", () => {
    for (const repository of ["../repo", "owner#notes/repo"]) {
      expect(getDesktopUpdateReleaseHistoryUrl(repository)).toBe(
        "https://github.com/ScientFactory/scient-desktop/releases",
      );
      expect(getDesktopUpdateReleaseUrl("1.2.3", repository)).toBe(
        "https://github.com/ScientFactory/scient-desktop/releases/tag/v1.2.3",
      );
    }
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

describe("desktop update release notes", () => {
  // regression: 555fb6f821 fix(web): follow configured desktop update repository (#21210)
  it("opens release notes from the configured repository", () => {
    expect(getDesktopUpdateReleaseUrl("0.6.8", "JustYannicc/t3code")).toBe(
      "https://github.com/JustYannicc/t3code/releases/tag/v0.6.8",
    );
  });

  // regression: 41124c7260 fix(desktop): link release notes from the update downloaded toast (#4771)
  it("falls back to the version the download was started for", () => {
    // The `update-downloaded` event can land after the download RPC resolves.
    expect(getDesktopUpdateDownloadedVersion({ ...downloaded, downloadedVersion: null })).toBe(
      "0.6.8",
    );
  });
});

it("native preparation blocks every update action even while the archive remains downloaded", () => {
  const preparing: DesktopUpdateState = {
    ...downloaded,
    status: "preparing",
    message: "Preparing update… Verifying the authorized release.",
  };
  expect(resolveDesktopUpdateButtonAction(preparing)).toBe("none");
  expect(canCheckForUpdate(preparing)).toBe(false);
  expect(isDesktopUpdateButtonDisabled(preparing)).toBe(true);
  expect(getDesktopUpdateButtonTooltip(preparing)).toBe(preparing.message);
  // The installer took over while its progress still read "preparing"; that is not a failure.
  expect(
    getDesktopUpdateActionError({ accepted: true, completed: false, state: preparing }),
  ).toBeNull();
});

describe("updating the app for a provider", () => {
  it("asks for a restart when the update is ready", () => {
    expect(resolveProviderAppUpdateAction(downloaded)).toBe("confirm-install");
  });

  it("retries a restart that the user already confirmed", () => {
    expect(
      resolveProviderAppUpdateAction({ ...downloaded, status: "error", errorContext: "install" }),
    ).toBe("retry-install");
  });

  it("downloads the available update, including after a failed download", () => {
    const available: DesktopUpdateState = {
      ...downloaded,
      downloadedVersion: null,
      status: "available",
    };
    expect(resolveProviderAppUpdateAction(available)).toBe("download");
    expect(
      resolveProviderAppUpdateAction({ ...available, status: "error", errorContext: "download" }),
    ).toBe("download");
  });

  it("waits for the updater state and leaves an active or disabled updater alone", () => {
    expect(resolveProviderAppUpdateAction(null)).toBeNull();
    for (const status of ["checking", "downloading", "preparing", "disabled"] as const) {
      expect(resolveProviderAppUpdateAction({ ...downloaded, status }), status).toBeNull();
    }
  });
});
