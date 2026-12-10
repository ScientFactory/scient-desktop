import { render } from "../../../test/render";
import "../../index.css";

import type {
  EnvironmentId,
  ScientSourcesBackupStatus,
  ScientSourcesJoinStatus,
  ScientSourcesRestoreStatus,
} from "@t3tools/contracts";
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
  return (
    <>
      {libraryBackupActivity(backup).map((item) => (
        <div key={item.key}>{item.body}</div>
      ))}
    </>
  );
}

/**
 * Answers each status read in turn, repeating the last; `null` is a read that fails. `restores`
 * does the same for the restore's side of the answer.
 */
function setup(
  statuses: ReadonlyArray<ScientSourcesBackupStatus | null>,
  restores: ReadonlyArray<ScientSourcesRestoreStatus> = [{ state: "none" }],
  joins: ReadonlyArray<ScientSourcesJoinStatus> = [{ state: "none" }],
) {
  mocks.readLibraryBackupStatus.mockReset();
  mocks.organizeScientSources.mockReset().mockResolvedValue({ outcome: "backup-started" });
  mocks.changeLibraryRestore.mockReset();
  let read = 0;
  mocks.readLibraryBackupStatus.mockImplementation(async () => {
    const backup = statuses[Math.min(read, statuses.length - 1)]!;
    const restore = restores[Math.min(read, restores.length - 1)]!;
    const join = joins[Math.min(read, joins.length - 1)]!;
    read += 1;
    if (!backup) throw new Error("The server did not answer.");
    return { backup, restore, join };
  });
}

describe("backing up the Library from the panel", () => {
  it("says that an earlier Library waits to be put back, and can cancel that", async () => {
    setup(
      [{ state: "none" }],
      [
        {
          state: "ready",
          restoreId: "restore_shown",
          backupCreatedAt: "2026-11-14T07:00:00.000Z",
          sources: 1204,
          pdfs: 980,
          putBack: true,
        },
      ],
    );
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
