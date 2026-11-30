// A literature watch owns its scheduled task: the Automations panel opens the watch, never the
// generic editor. Upstream's permission cases stay in ThreadAutomationsPanel.permissions.browser.test.tsx.
import { EnvironmentId, ThreadId, ScheduledTaskId, type ScheduledTask } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({
  openWatch: vi.fn(),
  primary: null as string | null,
  tasks: [] as ReadonlyArray<unknown>,
}));
vi.mock(import("../../state/session"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentScope: () => true,
  readEnvironmentScope: () => true,
}));
vi.mock(import("@effect/atom-react"), async (importOriginal) => ({
  ...(await importOriginal()),
  useAtomValue: (() => true) as never,
}));
vi.mock(import("@tanstack/react-router"), async (importOriginal) => ({
  ...(await importOriginal()),
  useNavigate: () => vi.fn(),
}));
vi.mock(import("../../state/query"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentQuery: (() => ({ data: { tasks: state.tasks }, error: null })) as never,
}));
vi.mock(import("../../state/environments"), async (importOriginal) => ({
  ...(await importOriginal()),
  usePrimaryEnvironmentId: (() => state.primary) as never,
}));
vi.mock(import("../../scient/sources/useOpenWholeLibrary"), () => ({
  useOpenWholeLibrary: () => state.openWatch,
}));

import { act, render } from "../../../test/render";
import { ThreadAutomationsPanel } from "./ThreadAutomationsPanel";

const environmentId = EnvironmentId.make("remote");
const threadId = ThreadId.make("thread");
const task = {
  id: ScheduledTaskId.make("task"),
  threadId,
  title: "Daily review",
  enabled: true,
  schedule: { type: "interval", everyMs: 60000 },
  lastRunStatus: "never",
} as ScheduledTask;

it.each([true, false])(
  "offers Open watch, never Edit, for a watch's task (Library here: %s)",
  async (libraryHere) => {
    state.openWatch.mockReset();
    state.primary = libraryHere ? environmentId : EnvironmentId.make("laptop");
    state.tasks = [
      task,
      { ...task, id: ScheduledTaskId.make("scheduled-task:watch-replay"), title: "Replay" },
    ];
    await using screen = await render(
      <ThreadAutomationsPanel environmentId={environmentId} threadId={threadId} />,
    );
    const byLabel = (label: string) =>
      screen.container.querySelector<HTMLElement>(`[aria-label="${label}"]`);
    expect(byLabel("Edit Daily review")).not.toBeNull();
    expect(byLabel("Edit Replay")).toBeNull();
    if (!libraryHere) {
      expect(byLabel("Open watch")).toBeNull();
      return;
    }
    await act(async () => byLabel("Open watch")!.click());
    expect(state.openWatch).toHaveBeenCalledWith("watch-replay");
  },
);
