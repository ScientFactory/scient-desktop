import "@fontsource-variable/inter";
import "~/index.css";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { observeWorkspaceInteraction } from "../desktop/workspaceReadiness";
import { ChatHeader } from "./ChatHeader";

const menu = vi.hoisted(() => ({
  running: false,
  changes: new EventTarget(),
  run: vi.fn<(id: string) => Promise<void>>(),
}));
vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: () => true,
  readEnvironmentScope: () => true,
}));
vi.mock(import("../../state/entities"), async (original) => {
  const { useSyncExternalStore } = await import("react");
  const { makeThreadFixture } = await import("../../test-fixtures");
  const idle = makeThreadFixture();
  const running = makeThreadFixture();
  return {
    ...(await original()),
    useQuietThreadShell: () => {
      const active = useSyncExternalStore(
        (notify) => {
          menu.changes.addEventListener("change", notify);
          return () => menu.changes.removeEventListener("change", notify);
        },
        () => menu.running,
      );
      return active ? running : idle;
    },
  };
});
vi.mock(import("~/hooks/useThreadActionMenu"), () => ({
  useThreadActionMenu: () => ({
    openMenu: vi.fn(),
    closeMenu: vi.fn(),
    readMenu: () => ({
      canToggleUnread: true,
      run: menu.run,
      items: [
        { id: "move-workspace", label: "Move to project", disabled: menu.running },
        { id: "turn-into-project", label: "Turn into project", disabled: menu.running },
      ],
    }),
  }),
}));

it("reports only the restored project's interactive breadcrumb after an update", async () => {
  const environmentId = EnvironmentId.make("environment");
  const projectId = ProjectId.make("restored");
  const header = (onNewThreadInProject?: () => void) => (
    <ChatHeader
      activeThreadEnvironmentId={environmentId}
      activeThreadId={ThreadId.make("draft")}
      activeThreadTitle="New thread"
      isServerThread={false}
      activeProject={{
        environmentId,
        id: projectId,
        title: "Course notes",
        workspaceRoot: "/workspace/course",
        repositoryIdentity: null,
        defaultModelSelection: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        scripts: [],
      }}
      originTitle={null}
      originDescription={null}
      onOpenOrigin={() => {}}
      onNewThreadInProject={onNewThreadInProject}
      rightPanelOpen={false}
    />
  );
  const start = vi.fn();
  await using screen = await render(header(start));
  const control = screen.getByRole("button", { name: "New thread in Course notes" });
  await expect.element(control).toBeVisible();
  expect(observeWorkspaceInteraction(document, projectId).projectControlsVisible).toBe(true);
  expect(observeWorkspaceInteraction(document, "other").projectControlsVisible).toBe(false);
  await control.click();
  expect(start).toHaveBeenCalledOnce();
  await screen.rerender(header());
  expect(observeWorkspaceInteraction(document, projectId).projectControlsVisible).toBe(false);
});

it("tracks running state and prevents duplicate project actions during conversion", async () => {
  const environmentId = EnvironmentId.make("environment");
  const pending = Promise.withResolvers<void>();
  menu.run.mockReturnValue(pending.promise);
  await using screen = await render(
    <ChatHeader
      activeThreadEnvironmentId={environmentId}
      activeThreadId={ThreadId.make("thread")}
      activeThreadTitle="Course notes"
      isServerThread
      activeProject={{
        environmentId,
        id: ProjectId.make("scratch"),
        isScratch: true,
        title: "Scratch",
        workspaceRoot: "/workspace/scratch",
        repositoryIdentity: null,
        defaultModelSelection: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        scripts: [],
      }}
      originTitle={null}
      originDescription={null}
      onOpenOrigin={() => {}}
      rightPanelOpen={false}
    />,
  );
  const convert = screen.getByRole("button", { name: "Turn into project" });
  const move = screen.getByRole("button", { name: "Move to project" });
  await expect.element(convert).toBeEnabled();
  menu.running = true;
  menu.changes.dispatchEvent(new Event("change"));
  await expect.element(convert).toBeDisabled();
  await expect.element(move).toBeDisabled();
  menu.running = false;
  menu.changes.dispatchEvent(new Event("change"));
  await expect.element(convert).toBeEnabled();
  await convert.click();
  await expect.element(convert).toBeDisabled();
  await expect.element(move).toBeDisabled();
  expect(menu.run).toHaveBeenCalledExactlyOnceWith("turn-into-project");
  pending.resolve();
  await expect.element(move).toBeEnabled();
  await expect.element(convert).toBeEnabled();
});
