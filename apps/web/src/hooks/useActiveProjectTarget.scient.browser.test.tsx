// The active project's name that file search and pickers show: the scratch project's stored
// English title follows the interface language, a renamed project keeps its own name.
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render";
import { useActiveProjectTarget } from "./useActiveProjectTarget";

const project = vi.hoisted(() => ({ current: { title: "No project", hasCustomTitle: false } }));

vi.mock("~/state/entities", () => ({
  useProjects: () => [
    {
      id: "project-1",
      environmentId: "env-1",
      workspaceRoot: "/projects/scratch",
      isScratch: true,
      ...project.current,
    },
  ],
}));
vi.mock("./useHandleNewThread", () => ({
  useHandleNewThread: () => ({
    activeThread: { id: "thread-1", environmentId: "env-1", projectId: "project-1" },
    activeDraftThread: null,
  }),
}));

function ProjectName() {
  return <span data-testid="name">{useActiveProjectTarget()?.projectName}</span>;
}

it.each([
  [{ title: "No project", hasCustomTitle: false }, "ללא פרויקט"],
  [{ title: "Thesis", hasCustomTitle: true }, "Thesis"],
])(
  "names the scratch project in the interface language unless renamed (%o)",
  async (stored, shown) => {
    project.current = stored;
    await using screen = await render(<ProjectName />, { locale: "he" });
    await expect.poll(() => screen.getByTestId("name").element().textContent).toBe(shown);
  },
);
