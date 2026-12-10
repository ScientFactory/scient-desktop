import { render } from "../../../test/render";
import "../../index.css";

import {
  EnvironmentId,
  ThreadId,
  type ScientOverleafStatus,
  type ScientOverleafSyncResult,
} from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vitest/browser";

const client = vi.hoisted(() => ({
  readOverleafRemoteState: vi.fn(),
  readOverleafToken: vi.fn(),
  saveOverleafToken: vi.fn(),
  removeOverleafToken: vi.fn(),
  connectOverleaf: vi.fn(),
  syncOverleaf: vi.fn(),
  previewOverleaf: vi.fn(),
  listOverleafConnections: vi.fn(),
  readOverleafStatus: vi.fn(),
  listOverleafKeptCopies: vi.fn(),
  restoreOverleafKeptCopy: vi.fn(),
  disconnectOverleaf: vi.fn(),
  cancelOverleafSync: vi.fn(),
  listOverleafUndoableSends: vi.fn(),
  undoOverleafSend: vi.fn(),
}));
vi.mock("./client", () => ({ ...client, overleafRequestId: () => "request-1" }));

// This window's document editors: their saves refresh the chip. The server, not
// the chip, asks every window to save the folder's editors before a sync.
const editors = vi.hoisted(() => ({
  entries: [] as Array<{
    environmentId: string;
    cwd: string;
    relativePath: string;
    pending: boolean;
    attention: boolean;
  }>,
  flushTarget: vi.fn(),
  listeners: new Set<() => void>(),
}));
vi.mock("~/scient/markdownEditor/persistence/markdownPersistenceRegistry", () => ({
  markdownPersistenceRegistry: {
    getSnapshot: () => editors.entries,
    subscribe: (listener: () => void) => {
      editors.listeners.add(listener);
      return () => editors.listeners.delete(listener);
    },
    flushTarget: editors.flushTarget,
  },
}));
const toasts = vi.hoisted(() => ({ add: vi.fn(() => "toast"), close: vi.fn() }));
vi.mock("~/components/ui/toast", () => ({ toastManager: toasts }));

const { OverleafFileChip } = await import("./OverleafFileChip");
const {
  beginOverleafPreview,
  finishOverleafPreview,
  readOverleafWorkspace,
  resetOverleafStoreForTests,
  setOverleafFileDecision,
} = await import("./overleafStore");

const environmentId = EnvironmentId.make("local");
const threadRef = { environmentId, threadId: ThreadId.make("thread-1") };
const ID = "0123456789abcdef01234567";

const connection = (linkedHere: boolean) => ({
  connectionId: "c1",
  checkoutRoot: "/work/project",
  folder: "paper",
  projectId: ID,
  branch: "master" as const,
  state: "active" as const,
  completedSyncCount: 2,
  createdAt: "2026-10-24T10:00:00.000Z",
  updatedAt: "2026-10-24T10:00:00.000Z",
  linkedHere,
});

function status(): ScientOverleafStatus {
  const { linkedHere: _linkedHere, ...summary } = connection(true);
  return {
    connection: summary,
    availability: "ready",
    reasons: [],
    local: { _tag: "read", changed: 1, deleted: 0, added: 0 },
    markerPaths: [],
    revision: 1,
    unresolvedSends: 0,
    keptCopies: 0,
    busy: false,
    linkedElsewhere: false,
  };
}

const sent: ScientOverleafSyncResult = {
  _tag: "synced",
  settled: null,
  review: {
    reviewId: "r1",
    digest: "d1",
    remoteTree: "a".repeat(40),
    upToDate: false,
    needsDecision: false,
    incoming: [{ kind: "modified", path: "refs.bib" }],
    outgoing: [{ kind: "modified", path: "main.tex" }],
    conflicts: [],
    warnings: [],
    unresolvedMarkers: [],
    heldWithMarked: [],
    released: [],
    collisions: [],
    selectedAdditions: [],
    additions: [],
    localOnly: [],
  },
  outcome: "complete",
  interrupted: 0,
  markerPaths: [],
  publication: { _tag: "accepted", attemptNumber: 1 },
  retried: false,
  activity: [],
  linkedElsewhere: false,
};

function reset() {
  resetOverleafStoreForTests();
  for (const mock of Object.values(client)) mock.mockReset();
  toasts.add.mockClear();
  editors.entries = [];
  editors.flushTarget.mockReset().mockResolvedValue(true);
  client.listOverleafConnections.mockResolvedValue({ connections: [connection(true)] });
  client.readOverleafStatus.mockResolvedValue(status());
  client.syncOverleaf.mockResolvedValue(sent);
}

const chip = (relativePath = "paper/main.tex") => (
  <OverleafFileChip
    environmentId={environmentId}
    cwd="/work/project"
    relativePath={relativePath}
    threadRef={threadRef}
  />
);

describe("OverleafFileChip", () => {
  it("syncs with one click in the header; the server saves every window's open editors", async () => {
    reset();
    editors.entries = [
      {
        environmentId,
        cwd: "/work/project",
        relativePath: "paper/main.tex",
        pending: true,
        attention: false,
      },
      {
        environmentId,
        cwd: "/work/project",
        relativePath: "notes/todo.md",
        pending: true,
        attention: false,
      },
    ];
    await using _screen = await render(chip());
    await page.getByRole("button", { name: "Sync with Overleaf", exact: true }).click();

    await expect.poll(() => client.syncOverleaf.mock.calls.length).toBe(1);
    // One shared path: the server asks every window, this one included, to save.
    expect(editors.flushTarget).not.toHaveBeenCalled();
    expect(client.syncOverleaf).toHaveBeenCalledWith(environmentId, {
      workspaceRoot: "/work/project",
      connectionId: "c1",
      requestId: "request-1",
    });
    await expect.poll(() => toasts.add.mock.calls.length).toBe(1);
    expect(toasts.add.mock.calls[0]).toEqual([
      expect.objectContaining({
        type: "success",
        title: "1 file came in, 1 was sent",
        actionProps: expect.objectContaining({ children: "See changes" }),
      }),
    ]);
  });

  it("undoes the last send: shows what it puts back, then what it did and the sync", async () => {
    reset();
    client.listOverleafUndoableSends.mockResolvedValue({
      sends: [
        {
          attemptNumber: 4,
          recordedAt: "2026-10-24T12:00:00.000Z",
          changes: [
            { kind: "modified", path: "main.tex" },
            { kind: "added", path: "notes.tex" },
          ],
        },
      ],
    });
    client.undoOverleafSend.mockResolvedValue({
      _tag: "undone",
      restored: ["main.tex"],
      removed: [],
      recreated: [],
      skipped: [{ path: "notes.tex", reason: "changed" }],
      outcome: "complete",
      sync: { ...sent, review: { ...sent.review, incoming: [] } },
    });
    await using _screen = await render(chip());
    await page.getByRole("button", { name: "Overleaf: Edits to send" }).click();
    await page.getByRole("menuitem", { name: "Undo last send…" }).click();
    await expect.element(page.getByText("Undo send #4")).toBeVisible();
    await expect.element(page.getByText("Restore", { exact: true })).toBeVisible();
    await expect.element(page.getByText("Remove", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect.element(page.getByText("Undo complete")).toBeVisible();
    await expect.element(page.getByText("Left as it is: notes.tex (edited since).")).toBeVisible();
    await expect.element(page.getByText("1 file was sent.")).toBeVisible();
    expect(client.undoOverleafSend).toHaveBeenCalledExactlyOnceWith(environmentId, {
      workspaceRoot: "/work/project",
      connectionId: "c1",
      requestId: "request-1",
      attemptNumber: 4,
    });
    // The undo's sync is recorded like any other.
    expect(
      readOverleafWorkspace(environmentId, "/work/project").lastSync.get("c1")?.result,
    ).toEqual(expect.objectContaining({ _tag: "synced" }));
  });

  it("undo carries the pending file decisions, so a file kept here stays here", async () => {
    reset();
    client.listOverleafUndoableSends.mockResolvedValue({
      sends: [
        {
          attemptNumber: 4,
          recordedAt: "2026-10-24T12:00:00.000Z",
          changes: [{ kind: "modified", path: "main.tex" }],
        },
      ],
    });
    client.undoOverleafSend.mockResolvedValue({
      _tag: "undone",
      restored: ["main.tex"],
      removed: [],
      recreated: [],
      skipped: [],
      outcome: "complete",
      sync: sent,
    });
    // The review shown offers private.tex, and it is kept only on this computer.
    finishOverleafPreview(environmentId, "c1", beginOverleafPreview(environmentId, "c1"), {
      _tag: "review",
      review: {
        ...sent.review,
        additions: [{ path: "private.tex", size: 1, selected: true, skippedBecause: null }],
      },
    });
    setOverleafFileDecision(environmentId, "c1", "private.tex", "keep");
    await using _screen = await render(chip());
    await page.getByRole("button", { name: "Overleaf: Edits to send" }).click();
    await page.getByRole("menuitem", { name: "Undo last send…" }).click();
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    expect(toasts.add).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "success",
        title: "Undo complete",
        description: expect.stringContaining("Put back an earlier version locally: main.tex."),
      }),
    );
    expect(client.undoOverleafSend).toHaveBeenCalledExactlyOnceWith(
      environmentId,
      expect.objectContaining({ attemptNumber: 4, files: { keepOnlyHere: ["private.tex"] } }),
    );
  });

  it("Sync now carries the link's pending file decisions, and clears them once it applies", async () => {
    reset();
    await using _screen = await render(chip());
    await expect
      .element(page.getByRole("button", { name: "Overleaf: Edits to send" }))
      .toBeVisible();
    // Decisions made in the Overleaf tab on the review it read.
    finishOverleafPreview(environmentId, "c1", beginOverleafPreview(environmentId, "c1"), {
      _tag: "review",
      review: {
        ...sent.review,
        additions: [
          { path: "draft.tex", size: 1, selected: true, skippedBecause: null },
          { path: "main.aux", size: 1, selected: false, skippedBecause: "build-output" },
        ],
      },
    });
    setOverleafFileDecision(environmentId, "c1", "draft.tex", "keep");
    setOverleafFileDecision(environmentId, "c1", "main.aux", "send");
    await page.getByRole("button", { name: "Overleaf: Edits to send" }).click();
    await page.getByRole("menuitem", { name: "Sync now" }).click();
    await expect.poll(() => client.syncOverleaf.mock.calls.length).toBe(1);
    expect(client.syncOverleaf.mock.calls[0]![1]).toMatchObject({
      files: { keepOnlyHere: ["draft.tex"], send: ["main.aux"] },
    });
    await expect
      .poll(() => readOverleafWorkspace(environmentId, "/work/project").fileDecisions.has("c1"))
      .toBe(false);
  });
});
