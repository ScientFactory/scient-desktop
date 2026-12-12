import { act, render } from "../../../test/render";
import "../../index.css";

import { useEffect } from "react";
import { expect, it } from "vite-plus/test";

import { SCIENT_RELEASE_NOTES } from "./catalog";
import { useScientReleaseNotes, type ScientReleaseNotesController } from "./useScientReleaseNotes";

// The upgrade card counts as seen only once its own dialog closes; reading the list from About must
// leave it waiting.
it("keeps the upgrade card pending when the list opened from About closes", async () => {
  const storageKey = "scient:release-notes:v1";
  const [newest, previous] = SCIENT_RELEASE_NOTES;
  localStorage.setItem(storageKey, JSON.stringify({ lastHandledVersion: previous!.version }));
  let controller: ScientReleaseNotesController | undefined;
  function Probe({
    onRender,
  }: {
    readonly onRender: (next: ScientReleaseNotesController) => void;
  }) {
    const next = useScientReleaseNotes({ currentVersion: newest!.version });
    useEffect(() => onRender(next));
    return null;
  }
  try {
    // The hook reads the upgrade state directly from storage.
    await using _screen = await render(
      <Probe
        onRender={(next) => {
          controller = next;
        }}
      />,
      { router: false },
    );
    expect(controller!.isCardVisible).toBe(true);

    await act(() => controller!.openHistory());
    await act(() => controller!.setDialogOpen(false));
    expect(controller!.isCardVisible).toBe(true);
    expect(JSON.parse(localStorage.getItem(storageKey)!).lastHandledVersion).toBe(
      previous!.version,
    );

    // The card's own dialog still marks the release as seen, even after a visit to the list.
    await act(() => controller!.openDialog());
    await act(() => controller!.setDialogOpen(false));
    expect(controller!.isCardVisible).toBe(false);
    expect(JSON.parse(localStorage.getItem(storageKey)!).lastHandledVersion).toBe(newest!.version);
  } finally {
    localStorage.removeItem(storageKey);
  }
});
