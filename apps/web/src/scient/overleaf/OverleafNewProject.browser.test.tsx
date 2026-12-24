import { act, render } from "../../../test/render";
import "../../index.css";

import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScientOverleafSyncResult } from "@t3tools/contracts/scientOverleaf";
import { mSource } from "gt-react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vitest/browser";

const client = vi.hoisted(() => ({
  readOverleafRemoteState: vi.fn(),
  readOverleafToken: vi.fn(),
  saveOverleafToken: vi.fn(),
  connectOverleaf: vi.fn(),
  syncOverleaf: vi.fn(),
  listOverleafConnections: vi.fn(),
  readOverleafStatus: vi.fn(),
  previewOverleaf: vi.fn(),
  removeOverleafToken: vi.fn(),
  listOverleafKeptCopies: vi.fn(),
  restoreOverleafKeptCopy: vi.fn(),
  disconnectOverleaf: vi.fn(),
  cancelOverleafSync: vi.fn(),
  listOverleafUndoableSends: vi.fn(),
  undoOverleafSend: vi.fn(),
}));
vi.mock("./client", () => ({ ...client, overleafRequestId: () => "request-1" }));
const project = vi.hoisted(() => ({ createProjectForOverleaf: vi.fn() }));
vi.mock("./createProjectForOverleaf", () => project);
const openNewThread = vi.hoisted(() => vi.fn());
vi.mock("~/hooks/useHandleNewThread", () => ({ useNewThreadHandler: () => openNewThread }));
const projection = vi.hoisted(() => ({ waitForProjectProjection: vi.fn() }));
vi.mock("~/lib/projectProjection", () => projection);
const toastAdd = vi.hoisted(() => vi.fn());
vi.mock("~/components/ui/toast", async (original) => ({
  ...(await original<typeof import("~/components/ui/toast")>()),
  toastManager: { add: toastAdd, close: vi.fn(), update: vi.fn() },
}));

const { OverleafNewProjectDialogHost, overleafAddProjectItem } =
  await import("./OverleafNewProject");
const { resetOverleafStoreForTests } = await import("./overleafStore");

const environmentId = EnvironmentId.make("local");
const projectRef = scopeProjectRef(environmentId, ProjectId.make("p1"));
const ID = "0123456789abcdef01234567";
const ROOT = "/home/me/Projects/Thesis";

const summary = {
  connectionId: "c1",
  checkoutRoot: ROOT,
  folder: "paper",
  projectId: ID,
  branch: "master" as const,
  state: "active" as const,
  completedSyncCount: 0,
  createdAt: "2026-10-24T10:00:00.000Z",
  updatedAt: "2026-10-24T10:00:00.000Z",
};

const firstSync: ScientOverleafSyncResult = {
  _tag: "synced",
  settled: null,
  review: {
    reviewId: "r1",
    digest: "d1",
    remoteTree: "a".repeat(40),
    upToDate: false,
    needsDecision: false,
    incoming: [
      { kind: "added", path: "main.tex" },
      { kind: "added", path: "refs.bib" },
    ],
    outgoing: [],
    conflicts: [],
    warnings: [{ kind: "first-sync" }],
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
  publication: { _tag: "none" },
  retried: false,
  activity: [],
  linkedElsewhere: false,
};

function reset(tokenSaved: boolean) {
  resetOverleafStoreForTests();
  for (const mock of [
    ...Object.values(client),
    project.createProjectForOverleaf,
    openNewThread,
    projection.waitForProjectProjection,
    toastAdd,
  ]) {
    mock.mockReset();
  }
  client.readOverleafToken.mockResolvedValue({ saved: tokenSaved });
  client.saveOverleafToken.mockResolvedValue({ saved: true });
  client.listOverleafConnections.mockResolvedValue({ connections: [] });
  client.syncOverleaf.mockResolvedValue(firstSync);
  project.createProjectForOverleaf.mockResolvedValue({
    projectRef,
    cwd: ROOT,
    created: true,
    ready: true,
  });
  openNewThread.mockResolvedValue(null);
  projection.waitForProjectProjection.mockResolvedValue(true);
}

/** Chooses Add project ▸ Overleaf project, as the palette does. */
async function chooseOverleafProject() {
  const item = overleafAddProjectItem(
    {
      environmentId,
      location: "~/Projects/",
      isPrimary: true,
    },
    mSource,
  );
  expect(item.title).toBe("Overleaf project");
  expect(item.value).toBe("action:add-project:local:overleaf");
  // The palette closes when the entry runs: the dialog stands on its own.
  expect(item.keepOpen).toBeUndefined();
  await act(() => item.run());
}

describe("Add project ▸ Overleaf project", () => {
  it("makes the Scient project, then brings the paper in as a subfolder and syncs it", async () => {
    reset(false);
    client.connectOverleaf.mockResolvedValue({ _tag: "done", connection: summary });
    await using _screen = await render(<OverleafNewProjectDialogHost />);
    await chooseOverleafProject();

    await expect.element(page.getByRole("dialog", { name: "Add Overleaf project" })).toBeVisible();
    await expect.element(page.getByLabelText("Paper folder")).toBeVisible();
    await expect.element(page.getByLabelText("Paper folder")).toHaveValue("");
    await expect.element(page.getByText("Goes in")).not.toBeInTheDocument();
    await page.getByLabelText("Project name").fill("Thesis");
    await expect.element(page.getByLabelText("Paper folder")).toHaveValue("Thesis");
    await expect.element(page.getByText("~/Projects/Thesis/Thesis", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Change…" }).click();
    await expect.element(page.getByLabelText("Location")).toHaveValue("~/Projects/");
    // An explicitly edited folder name survives later changes to the project name.
    await page.getByLabelText("Paper folder").fill("paper");
    await page.getByLabelText("Project name").fill("Renamed");
    await expect.element(page.getByLabelText("Paper folder")).toHaveValue("paper");
    await page.getByLabelText("Project name").fill("Thesis");
    await expect.element(page.getByText("~/Projects/Thesis/paper")).toBeVisible();
    // Linking a whole folder makes no sense for a project that doesn't exist yet.
    await expect
      .element(page.getByRole("radio", { name: "Bring it in as a new folder" }))
      .not.toBeInTheDocument();

    await page.getByLabelText("Overleaf project").fill(`https://www.overleaf.com/project/${ID}`);
    await page.getByLabelText("Project name").fill("Thesis");
    await page.getByLabelText("Overleaf Git token").fill("olp_secret");
    await page.getByRole("button", { name: "Add", exact: true }).click();

    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    expect(toastAdd).toHaveBeenCalledWith(
      expect.objectContaining({ type: "success", title: "2 files came in" }),
    );
    expect(project.createProjectForOverleaf).toHaveBeenCalledExactlyOnceWith({
      environmentId,
      root: "~/Projects/Thesis",
    });
    // The paper goes in a subfolder of the new project, never at its top.
    expect(client.connectOverleaf).toHaveBeenCalledExactlyOnceWith(environmentId, {
      workspaceRoot: ROOT,
      folder: "paper",
      create: true,
      project: ID,
      requestId: "request-1",
    });
    expect(client.syncOverleaf).toHaveBeenCalledExactlyOnceWith(environmentId, {
      workspaceRoot: ROOT,
      connectionId: "c1",
      requestId: "request-1",
    });
    // A token Overleaf would refuse is saved before anything is made.
    expect(client.saveOverleafToken.mock.invocationCallOrder[0]).toBeLessThan(
      project.createProjectForOverleaf.mock.invocationCallOrder[0]!,
    );
    expect(project.createProjectForOverleaf.mock.invocationCallOrder[0]).toBeLessThan(
      client.connectOverleaf.mock.invocationCallOrder[0]!,
    );

    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    // The successful first sync lands in the new project without another click.
    expect(openNewThread).toHaveBeenCalledExactlyOnceWith(projectRef);
  });
});
