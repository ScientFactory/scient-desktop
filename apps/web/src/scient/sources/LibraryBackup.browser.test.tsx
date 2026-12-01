import { act, fakeTimers, render } from "../../../test/render";
import "../../index.css";

import type {
  EnvironmentId,
  ScientSourcesBackupStatus,
  ScientSourcesJoinStatus,
  ScientSourcesLibraryCopies,
  ScientSourcesRestoreStatus,
} from "@t3tools/contracts";
import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { advanceTestClock } from "../../../test/testClock";
import { libraryBackupActivity, useLibraryBackup, type LibraryCopyEnding } from "./LibraryBackup";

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

function Harness(props: {
  readonly enabled?: boolean;
  readonly copyOperationId?: string;
  readonly onAdded?: () => void;
  readonly onEnded?: (ending: LibraryCopyEnding) => boolean;
}) {
  const [root, setRoot] = useState("/project");
  const backup = useLibraryBackup({
    environmentId,
    root,
    enabled: props.enabled ?? true,
    ...(props.onAdded ? { onAdded: props.onAdded } : {}),
    ...(props.onEnded ? { onEnded: props.onEnded } : {}),
  });
  return (
    <>
      <button
        type="button"
        onClick={() =>
          void backup.start("/Users/ada/Backups", props.copyOperationId ?? "op-backup")
        }
      >
        Back up
      </button>
      <button type="button" onClick={() => setRoot("/other-project")}>
        Other project
      </button>
      <button type="button" onClick={() => void backup.restoreFrom("/Users/ada/Backups/One")}>
        Restore
      </button>
      <button
        type="button"
        onClick={() => void backup.addFrom("/Users/ada/Backups/One", props.copyOperationId)}
      >
        Add from
      </button>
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

type Screen = Awaited<ReturnType<typeof render>>;

/** Endings are listed with a Dismiss each; nothing else in the harness offers one. */
const endingsShown = (screen: Screen) =>
  screen.getByRole("button", { name: "Dismiss" }).elements().length;

async function expectEnding(screen: Screen, title: string, description?: string) {
  await expect.element(screen.getByText(title, { exact: true })).toBeVisible();
  if (description)
    await expect.element(screen.getByText(description, { exact: true })).toBeVisible();
}

const done: ScientSourcesBackupStatus = {
  state: "done",
  path: "/Users/ada/Backups/Scient Library backup 2026-11-15 0700",
  finishedAt: "2026-11-15T07:00:30.000Z",
  sources: 1204,
  pdfs: 980,
  bytes: 3 * 1024 * 1024 * 1024,
  unfinishedMoves: 0,
  skipped: 0,
};

describe("backing up the Library from the panel", () => {
  it("starts a backup into the chosen folder, shows that changes wait, and says where it is", async ({
    signal,
  }) => {
    using _timers = fakeTimers();
    setup([{ state: "none" }, { state: "running", done: 10, total: 40 }, done]);
    await using screen = await render(<Harness />, { router: false });
    await vi.waitFor(() => expect(mocks.readLibraryBackupStatus).toHaveBeenCalledTimes(1));

    await userEvent.click(screen.getByRole("button", { name: "Back up" }));
    expect(mocks.organizeScientSources).toHaveBeenCalledWith(environmentId, {
      root: "/project",
      change: { action: "back-up-library", inFolder: "/Users/ada/Backups" },
    });
    await expect.element(screen.getByText("Backing up the Library: 10 of 40 files.")).toBeVisible();

    await advanceTestClock(signal, 1_000);
    await expectEnding(
      screen,
      "Library backed up",
      "1,204 sources and 980 PDFs (3,072 MB) in /Users/ada/Backups/Scient Library backup 2026-11-15 0700",
    );
    await expect.element(screen.getByText(/^Backing up/u)).not.toBeInTheDocument();
    // It ended; nothing asks again.
    const reads = mocks.readLibraryBackupStatus.mock.calls.length;
    await advanceTestClock(signal, 5_000);
    expect(mocks.readLibraryBackupStatus).toHaveBeenCalledTimes(reads);
  });

  it("says why a backup failed, and says nothing about one this panel did not follow", async ({
    signal,
  }) => {
    using _timers = fakeTimers();
    const failed: ScientSourcesBackupStatus = {
      state: "failed",
      finishedAt: "2026-11-15T07:00:30.000Z",
      reason: "Choose a folder that exists and is not inside the Library.",
    };
    // An earlier failure is already on record when the panel opens: no message for it.
    setup([failed, { state: "running", done: 0, total: 0 }, failed]);
    await using screen = await render(<Harness />, { router: false });
    await vi.waitFor(() => expect(mocks.readLibraryBackupStatus).toHaveBeenCalledTimes(1));
    expect(endingsShown(screen)).toBe(0);

    await userEvent.click(screen.getByRole("button", { name: "Back up" }));
    await expect.element(screen.getByText("Backing up the Library.")).toBeVisible();
    await advanceTestClock(signal, 1_000);
    await expectEnding(screen, "The Library was not backed up", failed.reason);
  });

  it("keeps asking after a read fails, also the first one, waiting longer, and names what the backup lacks", async ({
    signal,
  }) => {
    using _timers = fakeTimers();
    setup([
      { state: "none" },
      null,
      { state: "running", done: 1, total: 4 },
      null,
      { ...done, unfinishedMoves: 1, skipped: 2 },
    ]);
    await using screen = await render(<Harness />, { router: false });
    await vi.waitFor(() => expect(mocks.readLibraryBackupStatus).toHaveBeenCalledTimes(1));

    await userEvent.click(screen.getByRole("button", { name: "Back up" }));
    // The first read after starting failed: the line shows anyway and the next read is made.
    await expect.element(screen.getByText("Backing up the Library.")).toBeVisible();
    // After a failed read the next waits twice as long.
    await advanceTestClock(signal, 1_000);
    expect(mocks.readLibraryBackupStatus).toHaveBeenCalledTimes(2);
    await advanceTestClock(signal, 1_000);
    await expect.element(screen.getByText(/1 of 4 files/u)).toBeVisible();
    await advanceTestClock(signal, 1_000);
    expect(endingsShown(screen)).toBe(0);
    await advanceTestClock(signal, 2_000);
    await expectEnding(
      screen,
      "Library backed up",
      "1,204 sources and 980 PDFs (3,072 MB) in /Users/ada/Backups/Scient Library backup 2026-11-15 0700. One project has not finished moving into or out of the Library. Keep that project folder too: some of its sources may be only there. 2 entries that are not files were not copied; the backup's README lists them.",
    );
  });

  const running = { state: "running", done: 1, total: 4 } as const;
  const backupCopy = {
    kind: "backup",
    button: "Back up",
    started: "backup-started",
    refused: "backup-running",
    runningText: "Backing up the Library: 1 of 4 files.",
    refusedTitle: "An earlier backup is still running",
    finishedTitle: "Library backed up",
    terminal: done,
  } as const;
  const joined: ScientSourcesJoinStatus = {
    state: "done",
    joinId: "join-late-refusal",
    finishedAt: "2026-11-15T11:00:00.000Z",
    added: 4,
    skipped: 0,
    different: 0,
    removedHere: 0,
    removedThere: 0,
    missingPdfs: 0,
    unplacedIn: [],
  };
  const joinCopy = {
    kind: "join",
    button: "Add from",
    started: "join-started",
    refused: "join-running",
    runningText: "Adding sources from the other Library: 1 of 4 done.",
    refusedTitle: "Sources are still being added from another Library",
    finishedTitle: "Sources added from the other Library",
    terminal: joined,
  } as const;

  it.for([
    { copy: backupCopy, order: "before" },
    { copy: backupCopy, order: "after" },
    { copy: joinCopy, order: "after" },
  ] as const)(
    "reports the $copy.kind refusal $order completion without giving it the result",
    async ({ copy, order }, { signal }) => {
      using _timers = fakeTimers();
      setup([{ state: "none" }]);
      let copies: ScientSourcesLibraryCopies = {
        backup: { state: "none" },
        restore: { state: "none" },
        join: { state: "none" },
      };
      mocks.readLibraryBackupStatus.mockImplementation(async () => copies);
      const refusal = Promise.withResolvers<{ outcome: typeof copy.refused }>();
      mocks.organizeScientSources.mockImplementation(async () => {
        if (copies[copy.kind].state === "running") return refusal.promise;
        copies = { ...copies, [copy.kind]: running };
        return { outcome: copy.started };
      });
      const ended: LibraryCopyEnding[] = [];
      const onAdded = vi.fn();
      const onEnded = (ending: LibraryCopyEnding) => {
        ended.push(ending);
        return true;
      };
      const view = (operationId: string) => (
        <Harness copyOperationId={operationId} onAdded={onAdded} onEnded={onEnded} />
      );
      await using screen = await render(view(`op-${copy.kind}`), { router: false });
      await vi.waitFor(() => expect(mocks.readLibraryBackupStatus).toHaveBeenCalledTimes(1));
      const button = screen.getByRole("button", { name: copy.button });
      await userEvent.click(button);
      await expect.element(screen.getByText(copy.runningText)).toBeVisible();
      await screen.rerender(view(`op-${copy.kind}-again`));
      await userEvent.click(button);
      expect(mocks.organizeScientSources).toHaveBeenCalledTimes(2);

      const completed = {
        title: copy.finishedTitle,
        operationId: `op-${copy.kind}`,
        failed: false,
      };
      const refused = {
        title: copy.refusedTitle,
        operationId: `op-${copy.kind}-again`,
        failed: true,
      };
      const complete = async () => {
        copies = { ...copies, [copy.kind]: copy.terminal };
        await advanceTestClock(signal, 1_000);
      };
      const refuse = () => act(() => refusal.resolve({ outcome: copy.refused }));

      if (order === "before") {
        await refuse();
        expect(ended).toMatchObject([refused]);
        await complete();
        expect(ended).toMatchObject([refused, completed]);
      } else {
        await complete();
        expect(ended).toMatchObject([completed]);
        await refuse();
        expect(ended).toMatchObject([completed, refused]);
      }
      expect(onAdded).toHaveBeenCalledTimes(copy.kind === "join" ? 1 : 0);
    },
  );

  it("reports a backup started elsewhere if it finishes before its first status read", async () => {
    setup([{ state: "none" }]);
    mocks.organizeScientSources.mockImplementation(async () => {
      mocks.readLibraryBackupStatus.mockResolvedValue({
        backup: { ...done, finishedAt: "2026-11-15T12:00:00.000Z" },
        restore: { state: "none" },
        join: { state: "none" },
      });
      return { outcome: "backup-running" };
    });
    const onEnded = vi.fn(() => true);
    await using screen = await render(<Harness onEnded={onEnded} />, { router: false });
    await vi.waitFor(() => expect(mocks.readLibraryBackupStatus).toHaveBeenCalledTimes(1));

    await userEvent.click(screen.getByRole("button", { name: "Back up" }));
    await vi.waitFor(() => expect(onEnded).toHaveBeenCalledTimes(2));
    expect(onEnded).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        title: "An earlier backup is still running",
        operationId: "op-backup",
      }),
    );
    expect(onEnded).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ title: "Library backed up", operationId: null }),
    );
  });

  it("says how a backup ended after a switch to another project", async ({ signal }) => {
    using _timers = fakeTimers();
    setup([{ state: "none" }, { state: "running", done: 1, total: 4 }, done]);
    await using screen = await render(<Harness />, { router: false });
    await vi.waitFor(() => expect(mocks.readLibraryBackupStatus).toHaveBeenCalledTimes(1));
    await userEvent.click(screen.getByRole("button", { name: "Back up" }));
    await expect.element(screen.getByText(/1 of 4 files/u)).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "Other project" }));
    await expectEnding(screen, "Library backed up");
    await advanceTestClock(signal, 3_000);
    expect(endingsShown(screen)).toBe(1);
  });

  it("copies a backup beside the Library, says it waits for the next start, and can cancel it", async ({
    signal,
  }) => {
    using _timers = fakeTimers();
    const ready: ScientSourcesRestoreStatus = {
      state: "ready",
      backupCreatedAt: "2026-11-14T07:00:00.000Z",
      sources: 1204,
      pdfs: 980,
    };
    setup(
      [{ state: "none" }],
      [{ state: "none" }, { state: "preparing", done: 3, total: 40 }, ready],
    );
    mocks.changeLibraryRestore
      .mockResolvedValueOnce({ state: "preparing", done: 0, total: 0 })
      .mockResolvedValueOnce({ state: "none" });
    await using screen = await render(<Harness />, { router: false });
    await vi.waitFor(() => expect(mocks.readLibraryBackupStatus).toHaveBeenCalledTimes(1));

    await userEvent.click(screen.getByRole("button", { name: "Restore" }));
    expect(mocks.changeLibraryRestore).toHaveBeenCalledWith(environmentId, {
      root: "/project",
      change: { action: "prepare", fromFolder: "/Users/ada/Backups/One" },
    });
    await expect.element(screen.getByText("Checking and copying the backup.")).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Cancel" })).not.toBeInTheDocument();
    await advanceTestClock(signal, 1_000);
    await expect.element(screen.getByText(/3 of 40 files/u)).toBeVisible();
    await advanceTestClock(signal, 1_000);

    const day = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(
      new Date(ready.backupCreatedAt),
    );
    await expect
      .element(
        screen.getByText(
          `The backup of ${day} is ready: 1,204 sources and 980 PDFs. It replaces this Library when Scient restarts.`,
        ),
      )
      .toBeVisible();
    // It waits; nothing asks again, and nothing is announced.
    const reads = mocks.readLibraryBackupStatus.mock.calls.length;
    await advanceTestClock(signal, 5_000);
    expect(mocks.readLibraryBackupStatus).toHaveBeenCalledTimes(reads);
    expect(endingsShown(screen)).toBe(0);

    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(mocks.changeLibraryRestore).toHaveBeenLastCalledWith(environmentId, {
      root: "/project",
      change: { action: "cancel" },
    });
    await expect.element(screen.getByText(/is ready/u)).not.toBeInTheDocument();
  });

  it("says once what a start of Scient restored, and where the replaced Library is kept", async () => {
    const restored: ScientSourcesRestoreStatus = {
      state: "restored",
      restoreId: "restore_1",
      backupCreatedAt: "2026-11-14T07:00:00.000Z",
      sources: 1204,
      pdfs: 980,
      kept: { path: "/state/scient/library.replaced-restore_1", sources: 4 },
    };
    setup([{ state: "none" }], [restored]);
    await using screen = await render(<Harness />, { router: false });
    const day = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(
      new Date(restored.backupCreatedAt),
    );
    await expectEnding(
      screen,
      "Library restored from the backup",
      `1,204 sources and 980 PDFs from the backup of ${day}. The Library that was here (4 sources) is kept in /state/scient/library.replaced-restore_1`,
    );
    // Another project's panel in the same window reads the same answer and stays quiet.
    await userEvent.click(screen.getByRole("button", { name: "Other project" }));
    await vi.waitFor(() => expect(mocks.readLibraryBackupStatus).toHaveBeenCalledTimes(2));
    expect(endingsShown(screen)).toBe(1);
  });

  it("says why a backup could not be restored", async () => {
    setup([{ state: "none" }]);
    mocks.changeLibraryRestore.mockResolvedValueOnce({
      state: "failed",
      failedAt: "2026-11-15T08:00:00.000Z",
      reason: "This folder is not a finished Scient Library backup.",
    });
    await using screen = await render(<Harness />, { router: false });
    await vi.waitFor(() => expect(mocks.readLibraryBackupStatus).toHaveBeenCalledTimes(1));
    await userEvent.click(screen.getByRole("button", { name: "Restore" }));
    await expectEnding(
      screen,
      "The backup was not restored",
      "This folder is not a finished Scient Library backup.",
    );
  });

  it("drops an answer that arrives for a project the panel has left", async ({ signal }) => {
    using _timers = fakeTimers();
    setup([{ state: "none" }]);
    // The first project's read is held; the second project's read says a backup runs.
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    mocks.readLibraryBackupStatus.mockReset();
    mocks.readLibraryBackupStatus
      .mockImplementationOnce(async () => {
        await held;
        return { backup: { state: "none" }, restore: { state: "none" }, join: { state: "none" } };
      })
      .mockImplementation(async () => ({
        backup: { state: "running", done: 2, total: 9 },
        restore: { state: "none" },
        join: { state: "none" },
      }));
    await using screen = await render(<Harness />, { router: false });
    await userEvent.click(screen.getByRole("button", { name: "Other project" }));
    await expect.element(screen.getByText(/2 of 9 files/u)).toBeVisible();

    release();
    await vi.waitFor(async () => {
      await expect(mocks.readLibraryBackupStatus.mock.results[0]!.value).resolves.toBeDefined();
    });
    // The late answer changed nothing. Less than the asking interval passes, so nothing has
    // asked again to repair it: the line is still there.
    await advanceTestClock(signal, 100);
    expect(screen.getByText(/2 of 9 files/u).query()).not.toBeNull();
    const reads = mocks.readLibraryBackupStatus.mock.calls.length;
    await advanceTestClock(signal, 1_000);
    expect(mocks.readLibraryBackupStatus.mock.calls.length).toBeGreaterThan(reads);
    expect(screen.getByText(/2 of 9 files/u).query()).not.toBeNull();
  });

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

  it("offers no Cancel for a restore that a start left part way through", async () => {
    setup(
      [{ state: "none" }],
      [
        {
          state: "ready",
          backupCreatedAt: "2026-11-14T07:00:00.000Z",
          sources: 1204,
          pdfs: 980,
          begun: true,
        },
      ],
    );
    await using screen = await render(<Harness />, { router: false });
    await expect
      .element(screen.getByText(/^Restoring the backup of .* Restart Scient to finish\.$/u))
      .toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Cancel" })).not.toBeInTheDocument();
  });

  it("says that another backup was refused while the one that was ready still waits", async ({
    signal,
  }) => {
    using _timers = fakeTimers();
    const ready: ScientSourcesRestoreStatus = {
      state: "ready",
      backupCreatedAt: "2026-11-14T07:00:00.000Z",
      sources: 1204,
      pdfs: 980,
    };
    setup([{ state: "none" }], [ready]);
    mocks.changeLibraryRestore.mockResolvedValueOnce({ state: "preparing", done: 0, total: 0 });
    await using screen = await render(<Harness />, { router: false });
    await expect.element(screen.getByText(/is ready/u)).toBeVisible();
    expect(endingsShown(screen)).toBe(0);

    setup(
      [{ state: "none" }],
      [
        {
          ...ready,
          refused: {
            // Its own moment: a window says each ending once, by when it happened.
            failedAt: "2026-11-15T09:30:00.000Z",
            reason: "This folder is not a finished Scient Library backup.",
          },
        },
      ],
    );
    mocks.changeLibraryRestore.mockResolvedValueOnce({ state: "preparing", done: 0, total: 0 });
    await userEvent.click(screen.getByRole("button", { name: "Restore" }));
    await advanceTestClock(signal, 1_000);
    const day = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(
      new Date(ready.backupCreatedAt),
    );
    await expectEnding(
      screen,
      "The backup was not restored",
      `This folder is not a finished Scient Library backup. The backup of ${day} that was ready is still waiting.`,
    );
    await expect.element(screen.getByText(/is ready/u)).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Cancel" })).toBeVisible();
  });

  it("adds from another Library, says nothing here is changed, and says what it did and left", async ({
    signal,
  }) => {
    using _timers = fakeTimers();
    const onAdded = vi.fn();
    setup(
      [{ state: "none" }],
      [{ state: "none" }],
      [
        { state: "none" },
        { state: "running", done: 40, total: 312 },
        {
          state: "done",
          joinId: "join_1",
          finishedAt: "2026-11-15T10:00:00.000Z",
          added: 312,
          skipped: 0,
          different: 14,
          removedHere: 3,
          removedThere: 1,
          missingPdfs: 2,
          unplacedIn: ["Thesis"],
        },
      ],
    );
    await using screen = await render(<Harness onAdded={onAdded} />, { router: false });
    await vi.waitFor(() => expect(mocks.readLibraryBackupStatus).toHaveBeenCalledTimes(1));

    await userEvent.click(screen.getByRole("button", { name: "Add from" }));
    expect(mocks.organizeScientSources).toHaveBeenCalledWith(environmentId, {
      root: "/project",
      change: { action: "add-from-library", fromFolder: "/Users/ada/Backups/One" },
    });
    await expect
      .element(screen.getByText("Adding sources from the other Library: 40 of 312 done."))
      .toBeVisible();
    await advanceTestClock(signal, 1_000);
    await expectEnding(
      screen,
      "Sources added from the other Library",
      "Added 312 sources with their versions, notes, PDFs and highlights. 14 sources that both Libraries hold differ or may be the same paper and were left as they are here. 3 sources in this Library's Trash or deleted here were not brought back. 1 source removed in the other Library stays here. 2 PDFs were not in the other Library's folder and did not come. Some of them could not be put in the collection Thesis; you can file them there by hand. Recent changes lists this, with Undo.",
    );
    expect(onAdded).toHaveBeenCalledTimes(1);
    await expect.element(screen.getByText(/^Adding sources/u)).not.toBeInTheDocument();
  });

  it("says what had been added when adding stopped part way, and reads the list again", async ({
    signal,
  }) => {
    using _timers = fakeTimers();
    const onAdded = vi.fn();
    setup(
      [{ state: "none" }],
      [{ state: "none" }],
      [
        { state: "none" },
        { state: "running", done: 40, total: 312 },
        {
          state: "failed",
          failedAt: "2026-11-15T10:05:00.000Z",
          reason: "The disk is full.",
          added: 40,
        },
      ],
    );
    await using screen = await render(<Harness onAdded={onAdded} />, { router: false });
    await vi.waitFor(() => expect(mocks.readLibraryBackupStatus).toHaveBeenCalledTimes(1));
    await userEvent.click(screen.getByRole("button", { name: "Add from" }));
    await expect.element(screen.getByText(/40 of 312 done/u)).toBeVisible();
    await advanceTestClock(signal, 1_000);
    await expectEnding(
      screen,
      "Adding from the other Library stopped part way",
      "40 sources were added before it stopped: The disk is full. Recent changes lists what was added, with Undo; adding again brings the rest.",
    );
    expect(onAdded).toHaveBeenCalledTimes(1);
  });

  it("hands the ending of a backup started here to the result slot, which keeps it from Activity", async ({
    signal,
  }) => {
    using _timers = fakeTimers();
    setup([{ state: "none" }, { state: "running", done: 1, total: 4 }, done]);
    const onEnded = vi.fn((ending: LibraryCopyEnding) => ending.operationId === "op-backup");
    await using screen = await render(<Harness onEnded={onEnded} />, { router: false });
    await vi.waitFor(() => expect(mocks.readLibraryBackupStatus).toHaveBeenCalledTimes(1));
    await userEvent.click(screen.getByRole("button", { name: "Back up" }));
    await expect.element(screen.getByText(/1 of 4 files/u)).toBeVisible();
    await advanceTestClock(signal, 1_000);
    await vi.waitFor(() =>
      expect(onEnded).toHaveBeenCalledWith(
        expect.objectContaining({ operationId: "op-backup", title: "Library backed up" }),
      ),
    );
    await expect.element(screen.getByText(/1 of 4 files/u)).not.toBeInTheDocument();
    expect(endingsShown(screen)).toBe(0);
  });

  it("asks nothing where the Library is not kept", async () => {
    setup([{ state: "none" }]);
    await using _screen = await render(<Harness enabled={false} />, { router: false });
    expect(mocks.readLibraryBackupStatus).not.toHaveBeenCalled();
  });
});
