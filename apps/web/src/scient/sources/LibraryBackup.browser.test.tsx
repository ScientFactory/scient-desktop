import { render } from "../../../test/render";
import "../../index.css";

import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useMessages } from "gt-react";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { libraryBackupActivity, useLibraryBackup } from "./LibraryBackup";

const mocks = vi.hoisted(() => ({
  readLibraryBackupStatus: vi.fn(),
  organizeScientSources: vi.fn(),
  changeLibraryRestore: vi.fn(),
}));
vi.mock("./client", () => ({
  readLibraryBackupStatus: mocks.readLibraryBackupStatus,
  organizeScientSources: mocks.organizeScientSources,
  changeLibraryRestore: mocks.changeLibraryRestore,
}));

const environmentId = "environment-1" as EnvironmentId;

function Harness() {
  const backup = useLibraryBackup({ environmentId, root: "/project", enabled: true });
  const m = useMessages();
  return (
    <>
      {libraryBackupActivity(backup, m).map((item) => (
        <div key={item.key}>{item.body}</div>
      ))}
    </>
  );
}

describe("backing up the Library from the panel", () => {
  it("says that an earlier Library waits to be put back, and can cancel that", async () => {
    mocks.readLibraryBackupStatus.mockResolvedValue({
      backup: { state: "none" },
      join: { state: "none" },
      restore: {
        state: "ready",
        restoreId: "restore_shown",
        backupCreatedAt: "2026-11-14T07:00:00.000Z",
        sources: 1204,
        pdfs: 980,
        putBack: true,
      },
    });
    mocks.changeLibraryRestore.mockResolvedValueOnce({ state: "none" });
    await using screen = await render(<Harness />, { router: false });
    await expect
      .element(screen.getByText(/^The Library that was replaced on .* is ready to come back/u))
      .toBeVisible();
    // Cancel names the restore this window shows, so one chosen elsewhere since is not dropped.
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(mocks.changeLibraryRestore).toHaveBeenCalledWith(environmentId, {
      root: "/project",
      change: { action: "cancel", restoreId: "restore_shown" },
    });
  });
});
