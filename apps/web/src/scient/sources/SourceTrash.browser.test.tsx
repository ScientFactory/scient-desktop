import "../../index.css";

import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScientSourceTrashListing } from "@t3tools/contracts/scientSources";
import { useRef } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";

import { SourceHistoryDialog } from "./SourceHistory";
import { SourceTrashPopover } from "./SourceTrash";

const mocks = vi.hoisted(() => ({
  readScientSourceTrash: vi.fn(),
  restoreScientSource: vi.fn(),
  deleteScientSourcesPermanently: vi.fn(),
  readScientSourceRevisions: vi.fn(),
  revertScientSource: vi.fn(),
}));
vi.mock("./client", () => mocks);
vi.mock("./sourcesCommands", () => ({ useCanChangeLibrary: () => true }));

function resetClientMocks() {
  for (const mock of Object.values(mocks)) mock.mockReset();
}

describe("restoring library sources", () => {
  const entry = {
    sourceId: "paper",
    revision: 2,
    type: "article" as const,
    title: "Existing study",
    creators: [],
    issuedYear: 2024,
    removedAt: "2026-11-20T10:00:00.000Z",
    removedBy: "user" as const,
  };

  function Harness(props: { readonly onChanged: () => Promise<unknown> }) {
    const anchor = useRef<HTMLButtonElement>(null);
    return (
      <>
        <button ref={anchor} type="button">
          Trash
        </button>
        <SourceTrashPopover
          environmentId={"environment-1" as EnvironmentId}
          root="/project"
          open
          anchor={anchor}
          onOpenChange={() => undefined}
          onChanged={props.onChanged}
        />
      </>
    );
  }

  it("reports a restore from its own answer and reads the Trash again when the Library read fails", async () => {
    resetClientMocks();
    mocks.readScientSourceTrash
      .mockResolvedValueOnce({ entries: [entry], issues: [] })
      .mockResolvedValue({ entries: [], issues: [] });
    mocks.restoreScientSource.mockResolvedValue({ outcome: "restored" });
    const onChanged = vi.fn(async () => {
      throw new Error("The Library could not be read.");
    });
    await using _screen = await render(<Harness onChanged={onChanged} />, { router: false });

    await userEvent.click(page.getByRole("button", { name: "Restore" }));
    await expect.element(page.getByText("The trash is empty.")).toBeVisible();
    expect(onChanged).toHaveBeenCalledTimes(1);
    await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
  });
});

describe("Empty trash", () => {
  const environmentId = "environment-1" as EnvironmentId;

  function entry(sourceId: string, title: string): ScientSourceTrashListing["entries"][number] {
    return {
      sourceId,
      removalId: `removal-${sourceId}`,
      revision: 2,
      type: "article",
      title,
      creators: [],
      issuedYear: 2026,
      removedAt: "2026-11-25T10:00:00.000Z",
      removedBy: "user",
    };
  }

  function Harness() {
    const anchor = useRef<HTMLButtonElement>(null);
    return (
      <>
        <button ref={anchor} type="button">
          Trash anchor
        </button>
        <SourceTrashPopover
          environmentId={environmentId}
          root="/project"
          open
          anchor={anchor}
          onOpenChange={() => undefined}
          onChanged={async () => undefined}
        />
      </>
    );
  }

  it("names the listing it confirmed, and asks again when the Trash changed since", async () => {
    resetClientMocks();
    const shown: ScientSourceTrashListing = {
      entries: [entry("source_a", "Shown paper")],
      issues: [],
      revision: "listing-1",
    };
    const now: ScientSourceTrashListing = {
      entries: [entry("source_b", "Trashed meanwhile"), entry("source_a", "Shown paper")],
      issues: [],
      revision: "listing-2",
    };
    mocks.readScientSourceTrash.mockResolvedValueOnce(shown).mockResolvedValue(now);
    mocks.deleteScientSourcesPermanently.mockResolvedValue({
      outcome: "changed",
      deletedSourceIds: [],
      removedFileCount: 0,
    });
    await using screen = await render(<Harness />, { router: false });

    await expect.element(screen.getByText("Shown paper")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Empty trash" }));
    await userEvent.click(screen.getByRole("button", { name: "Delete", exact: true }));

    expect(mocks.deleteScientSourcesPermanently).toHaveBeenCalledWith(environmentId, {
      root: "/project",
      trashRevision: "listing-1",
    });
    await expect.element(screen.getByRole("alert")).toBeVisible();
    await expect.element(screen.getByText("Trashed meanwhile")).toBeVisible();
    await expect.element(screen.getByText("Delete 2 papers for good?")).toBeVisible();
    // Still asking: the next confirmation names what the Trash holds now.
    await userEvent.click(screen.getByRole("button", { name: "Delete", exact: true }));
    expect(mocks.deleteScientSourcesPermanently).toHaveBeenLastCalledWith(environmentId, {
      root: "/project",
      trashRevision: "listing-2",
    });
  });

  it("finishes a deletion for good that stopped, even when the Trash lists nothing", async () => {
    resetClientMocks();
    mocks.readScientSourceTrash
      .mockResolvedValueOnce({ entries: [], issues: [], revision: "empty", unfinished: ["r-1"] })
      .mockResolvedValue({ entries: [], issues: [], revision: "empty" });
    mocks.deleteScientSourcesPermanently.mockResolvedValue({
      outcome: "deleted",
      deletedSourceIds: ["source_a"],
      removedFileCount: 1,
    });
    await using screen = await render(<Harness />, { router: false });

    await userEvent.click(screen.getByRole("button", { name: "Finish deleting" }));
    expect(mocks.deleteScientSourcesPermanently).toHaveBeenLastCalledWith(environmentId, {
      root: "/project",
      removalIds: ["r-1"],
    });
    await expect
      .element(screen.getByText("Deleting for good did not finish."))
      .not.toBeInTheDocument();
    await expect.element(screen.getByText("The trash is empty.")).toBeVisible();
  });
});

describe("a source's History", () => {
  it("offers Restore only on versions whose details a restore brings back", async () => {
    resetClientMocks();
    const version = (revision: number, changes: ReadonlyArray<string>) => ({
      revision,
      savedAt: `2026-11-25T19:${10 + revision}:00.000Z`,
      savedBy: "user" as const,
      changes,
      current: revision === 6,
    });
    mocks.readScientSourceRevisions.mockResolvedValue({
      revisions: [
        version(6, ["title"]),
        version(5, ["note"]),
        version(4, ["attachments"]),
        version(3, ["note", "attachments"]),
        version(2, ["title", "note"]),
        version(1, []),
      ],
    });
    await using _screen = await render(
      <SourceHistoryDialog
        environmentId={EnvironmentId.make("environment_test")}
        root="/project"
        sourceId="source_a"
        revision={6}
        onClose={() => undefined}
        onReverted={() => undefined}
      />,
      { router: false },
    );

    const rows = page.getByRole("listitem");
    await expect.element(rows.nth(5)).toBeVisible();
    const restores = rows.elements().map((row) => row.querySelector("button")?.textContent ?? null);
    // My note and the PDFs stay as they are now, so versions that changed only them offer none.
    expect(restores).toEqual([null, null, null, null, "Restore", "Restore"]);
  });
});
