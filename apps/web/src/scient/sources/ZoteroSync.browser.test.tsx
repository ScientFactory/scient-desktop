import "../../index.css";

import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScientSourceZoteroRefreshItem } from "@scientfactory/scient-sources";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { useZoteroSync, ZoteroRefreshDialog } from "./ZoteroSync";

const mocks = vi.hoisted(() => ({
  readZoteroStatus: vi.fn(),
  refreshZoteroSources: vi.fn(),
  sendSourcesToZotero: vi.fn(),
}));

vi.mock("./client", () => mocks);

const conflicted: ScientSourceZoteroRefreshItem = {
  sourceId: "source_a",
  title: "Engines",
  outcome: "unchanged",
  changedFields: [],
  addedPdfCount: 0,
  conflicts: [{ field: "title", local: "Mine", zotero: "Theirs" }],
  message: null,
};

function setup() {
  mocks.readZoteroStatus.mockReset().mockResolvedValue({
    state: "ready",
    apiVersion: 3,
    connection: "local",
    message: "Ready.",
  });
  mocks.refreshZoteroSources
    .mockReset()
    .mockResolvedValueOnce({ connection: "local", items: [conflicted] })
    .mockResolvedValueOnce({
      connection: "local",
      items: [{ ...conflicted, outcome: "updated", changedFields: ["title"], conflicts: [] }],
    });
  return { onChanged: vi.fn() };
}

function Harness(props: { readonly onChanged: () => void; readonly allLibrary?: boolean }) {
  const sync = useZoteroSync({
    environmentId: "environment-1" as EnvironmentId,
    root: "/project",
    allLibrary: props.allLibrary === true,
    onChanged: props.onChanged,
  });
  return (
    <>
      <button type="button" onClick={() => void sync.startRefresh()}>
        Start
      </button>
      <ZoteroRefreshDialog
        state={sync.refresh}
        resolving={sync.resolving}
        onClose={sync.closeRefresh}
        onCheckAgain={() => void sync.startRefresh()}
        onResolve={(sourceId, field, side) => void sync.resolveConflict(sourceId, field, side)}
      />
    </>
  );
}

describe("Refresh from Zotero", () => {
  it("shows a clash and takes Zotero's value for just that field", async () => {
    const { onChanged } = setup();
    await using _screen = await render(<Harness onChanged={onChanged} />, { router: false });

    await page.getByRole("button", { name: "Start" }).click();
    await expect.element(page.getByText("Here: Mine")).toBeVisible();
    await page.getByRole("button", { name: "Use Zotero's" }).click();

    await expect.element(page.getByText("Here: Mine")).not.toBeInTheDocument();
    expect(mocks.refreshZoteroSources).toHaveBeenLastCalledWith("environment-1", {
      root: "/project",
      sourceIds: ["source_a"],
      connection: "local",
      useZotero: ["title"],
    });
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it("reads a large Library again batch after batch, each following the last source checked", async () => {
    const { onChanged } = setup();
    const checked = (sourceId: string) => ({ ...conflicted, sourceId, conflicts: [] });
    mocks.refreshZoteroSources
      .mockReset()
      .mockResolvedValueOnce({
        connection: "local",
        items: [checked("source_a")],
        total: 2,
        next: "source_a",
      })
      .mockResolvedValueOnce({ connection: "local", items: [checked("source_b")], total: 2 });
    await using _screen = await render(<Harness onChanged={onChanged} allLibrary />, {
      router: false,
    });

    await page.getByRole("button", { name: "Start" }).click();

    await expect.element(page.getByText("Everything matches Zotero.")).toBeVisible();
    const asked = { root: "/project", connection: "local", allLibrary: true };
    expect(mocks.refreshZoteroSources.mock.calls.map(([, request]) => request)).toEqual([
      { ...asked, after: null },
      { ...asked, after: "source_a" },
    ]);
  });

  it("shows the sources a refresh changed before a later batch failed", async () => {
    const { onChanged } = setup();
    mocks.refreshZoteroSources
      .mockReset()
      .mockResolvedValueOnce({
        connection: "local",
        items: [{ ...conflicted, outcome: "updated", changedFields: ["title"], conflicts: [] }],
        total: 2,
        next: "source_a",
      })
      .mockRejectedValueOnce(new Error("Zotero is busy. Try again in a minute."));
    await using _screen = await render(<Harness onChanged={onChanged} allLibrary />, {
      router: false,
    });

    await page.getByRole("button", { name: "Start" }).click();

    await expect.poll(() => onChanged.mock.calls.length).toBe(1);
  });

  it("takes a copy that looks older only when asked", async () => {
    const { onChanged } = setup();
    const message = "Zotero's copy looks older than what Scient last read.";
    mocks.refreshZoteroSources
      .mockReset()
      .mockResolvedValueOnce({
        connection: "local",
        items: [{ ...conflicted, outcome: "stale", conflicts: [], message, olderCopy: true }],
      })
      .mockResolvedValueOnce({
        connection: "local",
        items: [{ ...conflicted, outcome: "updated", changedFields: ["title"], conflicts: [] }],
      });
    await using _screen = await render(<Harness onChanged={onChanged} />, { router: false });

    await page.getByRole("button", { name: "Start" }).click();
    await page.getByRole("button", { name: "Use Zotero's copy" }).click();

    await expect.element(page.getByText(message)).not.toBeInTheDocument();
    expect(mocks.refreshZoteroSources).toHaveBeenLastCalledWith("environment-1", {
      root: "/project",
      sourceIds: ["source_a"],
      connection: "local",
      olderCopy: true,
    });
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it("does not say everything matches when a source could not be refreshed", async () => {
    const { onChanged } = setup();
    const message = "This Zotero library's owner could not be verified. No source was refreshed.";
    mocks.refreshZoteroSources.mockReset().mockResolvedValueOnce({
      connection: "local",
      items: [{ ...conflicted, outcome: "failed", conflicts: [], message }],
    });
    await using _screen = await render(<Harness onChanged={onChanged} />, { router: false });

    await page.getByRole("button", { name: "Start" }).click();

    await expect.element(page.getByText(message)).toBeVisible();
    await expect.element(page.getByText("No source was updated from Zotero.")).toBeVisible();
    await expect.element(page.getByText("Everything matches Zotero.")).not.toBeInTheDocument();
  });
});
