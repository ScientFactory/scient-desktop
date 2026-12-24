import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

import type { RightPanelSurface } from "~/rightPanelStore";
import { render } from "../../../test/render";

const throws = vi.hoisted(() => ({ workerProvider: false, documentSession: false }));

// The reviewer's two injection points: the plain editor's worker provider, and the file
// panel's document session hook, which the panel calls above every surface boundary.
vi.mock("~/components/DiffWorkerPoolProvider", () => ({
  DiffWorkerPoolProvider: ({ children }: { children?: ReactNode }) => {
    if (throws.workerProvider) throw new Error("worker provider failed");
    return children;
  },
}));
vi.mock("~/scient/markdownEditor/persistence/useMarkdownPersistenceLease", () => ({
  useMarkdownPersistenceLease: () => {
    if (throws.documentSession) throw new Error("document session failed");
    return { lease: null };
  },
}));

import { DiffWorkerPoolProvider } from "~/components/DiffWorkerPoolProvider";
import { useMarkdownPersistenceLease } from "~/scient/markdownEditor/persistence/useMarkdownPersistenceLease";
import { PanelFilesLayout } from "./PanelFilesColumn";

/** A file tab's page as the file panel draws it: its session hook, then the editor. */
function FilePage(props: { readonly path: string }) {
  useMarkdownPersistenceLease(undefined as never);
  return (
    <DiffWorkerPoolProvider>
      <p>{props.path}</p>
    </DiffWorkerPoolProvider>
  );
}

const fileTab = (path: string) =>
  ({
    id: `file:${path}`,
    kind: "file",
    relativePath: path,
    revealLine: null,
    revealRequestId: 0,
  }) as RightPanelSurface;

const workspace = (path: string) => (
  <div>
    <nav>Tabs and chat</nav>
    <PanelFilesLayout
      surface={fileTab(path)}
      environmentId={EnvironmentId.make("environment")}
      cwd="/workspace"
      projectName="Project"
      workspaceMutationId={null}
      onOpenFile={() => undefined}
      onOpenFileSource={() => undefined}
    >
      <FilePage path={path} />
    </PanelFilesLayout>
  </div>
);

// regression: an error in a plain editor or in the file panel's own hooks replaced the window.
describe("a tab's page", () => {
  it.each(["workerProvider", "documentSession"] as const)(
    "fails alone when the %s throws, and mounts again on Try again",
    async (point) => {
      const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
      throws[point] = true;
      await using screen = await render(workspace("style.css"));

      await expect
        .element(screen.getByRole("alert").getByText("Something went wrong."))
        .toBeVisible();
      await expect.element(screen.getByText("Tabs and chat")).toBeVisible();

      throws[point] = false;
      await screen.getByRole("button", { name: "Try again" }).click();
      await expect.element(screen.getByText("style.css")).toBeVisible();

      // Another tab starts without the last one's failure.
      throws[point] = true;
      await screen.rerender(workspace("notes.md"));
      await expect.element(screen.getByRole("alert")).toBeVisible();
      throws[point] = false;
      await screen.rerender(workspace("draft.md"));
      await expect.element(screen.getByText("draft.md")).toBeVisible();
      logged.mockRestore();
    },
  );
});
