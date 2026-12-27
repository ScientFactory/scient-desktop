import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { act, render } from "../../test/render";
import { openCommandPalette } from "../commandPaletteBus";
import { useCommandPaletteStore } from "../commandPaletteStore";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { allEnvironmentProjectSnapshotsReadyAtom } from "../state/shell";
import type { Project } from "../types";
import { CommandPalette } from "./CommandPaletteHost";

import "~/index.css";

const projects: Project[] = Array.from({ length: 18 }, (_, i) => ({
  id: ProjectId.make(String(i)),
  environmentId: EnvironmentId.make("local"),
  title: `Project ${i + 1}`,
  workspaceRoot: `/workspace/project-${i + 1}`,
  repositoryIdentity: null,
  defaultModelSelection: null,
  createdAt: "2026-03-01T00:00:00.000Z",
  updatedAt: "2026-03-01T00:00:00.000Z",
  scripts: [],
}));

vi.mock("../state/entities", async (original) => ({
  ...(await original<typeof import("../state/entities")>()),
  useProjects: () => projects,
}));

const startScratchThread = vi.fn(async () => undefined);
vi.mock("../hooks/useScratchProject", () => ({
  useScratchProject: () => ({
    scratchEnvironmentId: () => "local",
    scratchWorkspaceRootFor: () => "/scratch",
    startScratchThread,
  }),
}));

it("keeps Add project and No project below the scrolling list while a snapshot is missing", async () => {
  useCommandPaletteStore.setState(useCommandPaletteStore.getInitialState(), true);
  await using _screen = await render(<CommandPalette>{null}</CommandPalette>);
  expect(appAtomRegistry.get(allEnvironmentProjectSnapshotsReadyAtom)).toBe(false);
  await act(() => openCommandPalette({ open: "new-thread-in" }));
  const project = page.getByRole("option", { name: /Project [0-9]/ }).first();
  const add = page.getByRole("option", { name: /Add project/ });
  const scratchRow = page.getByRole("option", { name: /No project/ });
  await expect.element(project).toBeVisible();
  await expect.element(add).toBeVisible();
  await expect.element(scratchRow).toBeVisible();
  const list = project.element().closest('[data-slot="command-list"]');
  expect(list).not.toBeNull();
  expect(list).not.toContainElement(add.element());
  expect(list).not.toContainElement(scratchRow.element());
  expect(add.element().getBoundingClientRect().bottom).toBeLessThanOrEqual(
    scratchRow.element().getBoundingClientRect().top,
  );
  await scratchRow.click();
  expect(startScratchThread).toHaveBeenCalledWith("local");
});
