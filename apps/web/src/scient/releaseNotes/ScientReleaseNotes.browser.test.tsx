import { render as _fixtureRender, type Screen } from "../../../test/render";
import "../../index.css";

import { expect, it, vi } from "vite-plus/test";
import { page } from "vitest/browser";

import { SCIENT_RELEASE_NOTES } from "./catalog";
import { requestReleaseHistory } from "./releaseHistoryRequests";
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

// Exercise the real dialog with synthetic upgrade state, without a live profile.
vi.mock("./useScientReleaseNotes", async () => {
  const { useState } = await import("react");
  const { SCIENT_RELEASE_NOTES: notes } = await import("./catalog");
  return {
    useScientReleaseNotes: () => {
      const [open, setOpen] = useState(false);
      const [view, setView] = useState<"release" | "history">("release");
      return {
        current: notes[0],
        installedVersion: notes[0].version,
        history: notes,
        dialogView: view,
        isCardVisible: true,
        isDialogOpen: open,
        openDialog: () => {
          setView("release");
          setOpen(true);
        },
        openHistory: () => {
          setView("history");
          setOpen(true);
        },
        dismissCard: () => {},
        setDialogOpen: setOpen,
      };
    },
  };
});

async function _cleanupFixture0(_fixture: _Fixture) {
  await _fixture.root0?.unmount();
  _fixture.host?.remove();
  _fixture.root0 = undefined;
  _fixture.host = undefined;
}

function _createFixture() {
  const stack = new AsyncDisposableStack();
  const cleanup = new AsyncDisposableStack();
  return {
    host: undefined! as HTMLDivElement | undefined,
    stack,
    cleanup,
    root0: undefined! as Screen | undefined,
    async [Symbol.asyncDispose]() {
      try {
        await cleanup.disposeAsync();
      } finally {
        await stack.disposeAsync();
      }
    },
  };
}
type _Fixture = ReturnType<typeof _createFixture>;

it("keeps the English notes left to right in a right-to-left interface", async () => {
  await using _fixture = _createFixture();
  _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));
  document.documentElement.dir = "rtl";
  _fixture.cleanup.defer(() => document.documentElement.removeAttribute("dir"));
  _fixture.host = document.createElement("div");
  document.body.append(_fixture.host);
  _fixture.root0 = _fixture.stack.use(
    await _fixtureRender(null, { container: _fixture.host, router: false }),
  );
  await _fixture.root0.rerender(<ScientReleaseNotes />);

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
  expect(notes.length).toBeGreaterThan(0);
  expect(new Set(notes.map((note) => getComputedStyle(note).direction))).toEqual(new Set(["ltr"]));
  await dialog.getByRole("button", { name: "Done", exact: true }).click();
});

// The current release's highlight is strongest at the start edge, where its title starts.
it.each([
  ["ltr", "to right|90deg"],
  ["rtl", "to left|270deg"],
] as const)("starts the current release's highlight at the start edge (%s)", async (dir, runs) => {
  await using _fixture = _createFixture();
  _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));
  document.documentElement.dir = dir;
  _fixture.cleanup.defer(() => document.documentElement.removeAttribute("dir"));
  _fixture.host = document.createElement("div");
  document.body.append(_fixture.host);
  _fixture.root0 = _fixture.stack.use(
    await _fixtureRender(null, { container: _fixture.host, router: false }),
  );
  await _fixture.root0.rerender(<ScientReleaseNotes />);

  requestReleaseHistory();
  const current = page.getByRole("button", {
    name: `Read release notes for Scient ${SCIENT_RELEASE_NOTES[0].version}, current version`,
  });
  await expect.element(current).toBeVisible();
  expect(getComputedStyle(current.element()).backgroundImage).toMatch(
    new RegExp(`^linear-gradient\\((?:${runs})[ ,]`),
  );
  await page.getByRole("dialog").getByRole("button", { name: "Done", exact: true }).click();
});
