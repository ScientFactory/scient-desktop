// The Files surface shows the project root with no file selected. Reading "" as text fails the
// read input's validation before the request is sent, so the hook must not enable that read.
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";

const mocks = vi.hoisted(() => ({
  useProjectFileQuery: vi.fn(
    (_environmentId: unknown, _cwd: string, _relativePath: string | null, _enabled: boolean) => ({
      authoritativeData: null,
      data: null,
      error: null,
      isPending: false,
      refresh: () => {},
    }),
  ),
}));

vi.mock(import("@effect/atom-react"), async (importOriginal) => ({
  ...(await importOriginal()),
  useAtomValue: (() => AsyncResult.initial(false)) as never,
  useAtomRefresh: (() => () => {}) as never,
}));
vi.mock("~/state/projects", () => ({
  projectEnvironment: { fileChanges: vi.fn() },
}));
vi.mock("~/components/files/projectFilesQueryState", () => ({
  clearProjectFileQueryData: vi.fn(),
  getProjectFileQueryAtom: vi.fn(),
  confirmProjectFileQueryData: vi.fn(),
  setProjectFileQueryData: vi.fn(),
  useProjectFileQuery: mocks.useProjectFileQuery,
}));

import { useWorkspaceFileRefresh } from "./useWorkspaceFileRefresh";

function RefreshHost({ relativePath }: { relativePath: string | null }) {
  useWorkspaceFileRefresh({
    environmentId: EnvironmentId.make("environment-1"),
    cwd: "/workspace",
    relativePath,
    loadAsText: true,
    sourcePending: false,
    workspaceMutationId: null,
  });
  return null;
}

it("does not read the project root as a text file", async () => {
  await using _screen = await render(<RefreshHost relativePath={null} />, { router: false });
  expect(mocks.useProjectFileQuery).toHaveBeenCalled();
  for (const [, , relativePath, enabled] of mocks.useProjectFileQuery.mock.calls) {
    expect(relativePath).toBeNull();
    expect(enabled).toBe(false);
  }
});

it("still reads a selected file as text", async () => {
  mocks.useProjectFileQuery.mockClear();
  await using _screen = await render(<RefreshHost relativePath="notes/פרק 1.md" />, {
    router: false,
  });
  expect(mocks.useProjectFileQuery.mock.lastCall?.slice(2, 4)).toEqual(["notes/פרק 1.md", true]);
});
