import { render } from "../../../test/render";
import "../../index.css";

import { expect, it, vi } from "vite-plus/test";
import { page } from "vitest/browser";

import { SCIENT_RELEASE_NOTES } from "./catalog";
import {
  ScientReleaseCard,
  ScientReleaseNotesDialogHost,
  ScientReleaseNotesProvider,
} from "./ScientReleaseNotes";

// Mounts the pieces the way the app does: the card in the sidebar, the dialog at app level.
function ScientReleaseNotes() {
  return (
    <ScientReleaseNotesProvider>
      <ScientReleaseCard />
      <ScientReleaseNotesDialogHost />
    </ScientReleaseNotesProvider>
  );
}

// Use the real upgrade decision and dialog state with the latest catalog version.
vi.mock(import("./useScientReleaseNotes"), async (original) => {
  const { useScientReleaseNotes } = await original();
  const { SCIENT_RELEASE_NOTES: notes } = await import("./catalog");
  return {
    useScientReleaseNotes: () => useScientReleaseNotes({ currentVersion: notes[0].version }),
  };
});

it("keeps English notes left to right and shows artwork only for its release", async () => {
  using cleanup = new DisposableStack();
  const key = "scient:release-notes:v1";
  const previous = localStorage.getItem(key);
  const direction = document.documentElement.getAttribute("dir");
  cleanup.defer(() => {
    if (previous === null) localStorage.removeItem(key);
    else localStorage.setItem(key, previous);
    if (direction === null) document.documentElement.removeAttribute("dir");
    else document.documentElement.dir = direction;
  });
  localStorage.setItem(
    key,
    JSON.stringify({ lastHandledVersion: SCIENT_RELEASE_NOTES[1].version }),
  );
  document.documentElement.dir = "rtl";
  // The sidebar card and dialog share a provider without a route.
  await using _screen = await render(<ScientReleaseNotes />, { router: false });
  const headline = page.getByText(SCIENT_RELEASE_NOTES[0].headline, { exact: true });
  expect(getComputedStyle(headline.element()).direction).toBe("ltr");
  await page
    .getByRole("button", {
      name: `Read what is new in Scient version ${SCIENT_RELEASE_NOTES[0].version}`,
    })
    .click();
  const dialog = page.getByRole("dialog");
  await expect.element(dialog).toBeVisible();
  const notes = [...document.querySelectorAll('[role="dialog"] :is(ol, ol p)')];
  expect(new Set(notes.map((note) => getComputedStyle(note).direction))).toEqual(new Set(["ltr"]));
  // The artwork belongs to its release, including when opened from history.
  for (const version of ["0.6.46", "0.6.45"]) {
    await dialog.getByRole("button", { name: "Release history" }).click();
    await dialog
      .getByRole("button", { name: `Read release notes for Scient ${version}`, exact: false })
      .click();
    const logos = [
      ...dialog.element().querySelectorAll<HTMLImageElement>("[data-release-artwork] img"),
    ];
    expect(logos).toHaveLength(version === "0.6.46" ? 3 : 0);
    await Promise.all(logos.map((logo) => logo.decode()));
    for (const logo of logos) expect(logo.alt).toBe("");
  }
  await dialog.getByRole("button", { name: "Done", exact: true }).click();
});
