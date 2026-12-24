import { render } from "../../../test/render";
import "../../index.css";

import * as Atom from "effect/reactivity/Atom";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScientOverleafKeptCopies } from "@t3tools/contracts/scientOverleaf";
import type { RemoteOpenResolution } from "~/remoteOpen";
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
// Opening a file on the linked copy goes through the app's own new-thread path.
const threads = vi.hoisted(() => ({ handle: vi.fn() }));
vi.mock("~/hooks/useHandleNewThread", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/hooks/useHandleNewThread")>()),
  useNewThreadHandler: () => threads.handle,
}));
vi.mock("~/state/entities", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/state/entities")>()),
  readProjects: () => [{ environmentId: "local", id: "p-main", workspaceRoot: "/work/project" }],
  readThreadShell: () => null,
}));

const reveal = vi.hoisted(() => ({ config: vi.fn(), open: vi.fn() }));
vi.mock("~/state/server", async (original) => {
  const actual = await original<typeof import("~/state/server")>();
  return {
    ...actual,
    serverEnvironment: { ...actual.serverEnvironment, configValueAtom: reveal.config },
  };
});
// The file reveal runs on the server host, so it is offered only where that host is the viewer's
// machine: a resolved local-exec environment the viewer may operate.
const remote = vi.hoisted(() => ({
  resolution: { state: { mode: "local-exec" }, isResolved: true } as RemoteOpenResolution,
}));
vi.mock("~/remoteOpen", async (original) => ({
  ...(await original<typeof import("~/remoteOpen")>()),
  useRemoteOpenResolution: () => remote.resolution,
}));
vi.mock("~/state/session", async (original) => ({
  ...(await original<typeof import("~/state/session")>()),
  useEnvironmentScope: () => true,
}));
vi.mock("~/state/use-atom-command", async () => {
  const { shellEnvironment } = await import("~/state/shell");
  return {
    useAtomCommand: (command: unknown) => {
      if (command !== shellEnvironment.openInEditor) throw new Error("Unexpected command");
      return reveal.open;
    },
  };
});

const { OverleafKeptCopies } = await import("./OverleafKeptCopies");
const { resetOverleafStoreForTests } = await import("./overleafStore");
const { useRightPanelStore } = await import("~/rightPanelStore");
const { scopedThreadKey } = await import("@t3tools/client-runtime/environment");

const environmentId = EnvironmentId.make("local");

const link = (linkedHere: boolean) => ({
  connectionId: "c1",
  checkoutRoot: "/work/project",
  folder: "paper",
  projectId: "0123456789abcdef01234567",
  branch: "master" as const,
  state: "active" as const,
  completedSyncCount: 1,
  createdAt: "2026-10-24T10:00:00.000Z",
  updatedAt: "2026-10-24T10:00:00.000Z",
  linkedHere,
});

const keptCopy = {
  applyId: "a1",
  kept: "a1/retained/main.tex",
  path: "/private/kept/a1/retained/main.tex",
  relativePath: "main.tex",
  state: "kept",
  retainedAt: "2026-10-24T11:00:00.000Z",
  revision: "r1",
  keptRevision: "k1",
  currentRevision: "c1",
  unread: false,
} satisfies ScientOverleafKeptCopies["copies"][number];

function reset(linkedHere: boolean) {
  resetOverleafStoreForTests();
  // The panel store is shared by every browser test file: start each test with no open tabs.
  useRightPanelStore.setState(useRightPanelStore.getInitialState(), true);
  reveal.config.mockReturnValue(Atom.make(null));
  remote.resolution = { state: { mode: "local-exec" }, isResolved: true };
  reveal.open.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  for (const mock of Object.values(client)) mock.mockReset();
  client.listOverleafConnections.mockResolvedValue({ connections: [link(linkedHere)] });
  client.readOverleafStatus.mockRejectedValue(new Error("not needed"));
  client.listOverleafKeptCopies.mockResolvedValue({
    copies: [keptCopy],
  });
  threads.handle.mockReset().mockResolvedValue({ draftId: "draft-1", threadId: "t-linked" });
}

const copies = (cwd: string) => (
  <OverleafKeptCopies environmentId={environmentId} cwd={cwd} relativePath="paper/main.tex" />
);

describe("OverleafKeptCopies", () => {
  it("lists the linked copy's kept copies of the file, with Restore", async () => {
    reset(true);
    client.restoreOverleafKeptCopy.mockResolvedValue({ _tag: "restored", outcome: "complete" });
    await using _screen = await render(copies("/work/project"));
    await page.getByRole("button", { name: "Restore" }).click();
    await expect.element(page.getByText("Restored. The next sync sends it.")).toBeVisible();
    expect(client.restoreOverleafKeptCopy).toHaveBeenCalledWith(
      environmentId,
      expect.objectContaining({ workspaceRoot: "/work/project", kept: "a1/retained/main.tex" }),
    );
  });

  it("says when a restore wrote nothing, or needs attention, instead of restored", async () => {
    reset(true);
    client.restoreOverleafKeptCopy.mockResolvedValueOnce({ _tag: "restored", outcome: "replan" });
    await using _screen = await render(copies("/work/project"));
    await page.getByRole("button", { name: "Restore" }).click();
    await expect
      .element(
        page.getByText("The file changed while restoring, so nothing was written. Try again."),
      )
      .toBeVisible();
    await expect
      .element(page.getByText("Restored. The next sync sends it."))
      .not.toBeInTheDocument();
    client.restoreOverleafKeptCopy.mockResolvedValueOnce({
      _tag: "restored",
      outcome: "attention",
    });
    await page.getByRole("button", { name: "Restore" }).click();
    await expect
      .element(page.getByText(/^The restore needs attention: it may have stopped partway/u))
      .toBeVisible();
  });

  it("in another worktree, offers the main copy's file instead of restoring into it", async () => {
    reset(false);
    await using _screen = await render(copies("/work/project-wt"));
    await expect.element(page.getByText("Kept copies are in the main copy.")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Restore" })).not.toBeInTheDocument();
    expect(client.listOverleafKeptCopies).not.toHaveBeenCalled();

    await page.getByRole("button", { name: "Open there" }).click();
    const linkedThread = { environmentId, threadId: "t-linked" } as never;
    await expect
      .poll(() =>
        (
          useRightPanelStore.getState().byThreadKey[scopedThreadKey(linkedThread)]?.surfaces ?? []
        ).flatMap((surface) => (surface.kind === "file" ? [surface.relativePath] : [])),
      )
      .toEqual(["paper/main.tex"]);
    expect(threads.handle).toHaveBeenCalledWith(
      { environmentId, projectId: "p-main" },
      { worktreePath: null, envMode: "local" },
    );
    expect(client.restoreOverleafKeptCopy).not.toHaveBeenCalled();
  });
});
