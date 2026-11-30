// A literature watch owns its scheduled task, so a link to it never opens the generic editor.
// Upstream's cases stay in ScheduledTasksSettings.browser.test.tsx.
import * as Effect from "effect/Effect";
import { AsyncResult, Atom } from "effect/reactivity";
import {
  DEFAULT_UNIFIED_SETTINGS,
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  type ServerProvider,
  ScheduledTaskId,
  ThreadId,
  type ScheduledTask,
} from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { initializeI18n } from "~/i18n/initializeI18n";
import { render } from "../../../test/render";
import { ScheduledTasksSettings } from "./ScheduledTasksSettings";

const environmentId = EnvironmentId.make("laptop");
const otherEnvironmentId = EnvironmentId.make("secondary");
const projectId = ProjectId.make("project");
const task: ScheduledTask = {
  id: ScheduledTaskId.make("nightly"),
  title: "Review issues",
  prompt: "Review open issues",
  enabled: true,
  schedule: { type: "interval", everyMs: 60_000 },
  projectId,
  threadId: ThreadId.make("older-thread"),
  workspaceStrategy: { type: "root" },
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
  runtimeMode: "full-access",
  interactionMode: "default",
  createdBy: "user",
  creationSource: "web",
  createdAt: "2026-09-17T00:00:00.000Z",
  updatedAt: "2026-09-17T00:00:00.000Z",
  nextRunAt: null,
  lastRunAt: null,
  lastRunStatus: "never",
  lastRunError: null,
  runCount: 0,
};
const watchTask: ScheduledTask = {
  ...task,
  id: ScheduledTaskId.make("scheduled-task:watch-replay"),
  title: "Replay watch",
};

const threadFamilyRead = {
  snapshotSequence: 1,
  threads: [
    {
      id: task.threadId,
      title: "Fix login bug",
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.5" },
    },
  ],
};

const state = vi.hoisted(() => ({
  tasks: [] as ScheduledTask[],
  primary: null as string | null,
  openWatch: vi.fn(),
}));
const providers = Atom.make<ReadonlyArray<ServerProvider>>([]);
const permitted = Atom.make(true);
const taskList = Atom.make<AsyncResult.AsyncResult<unknown>>(AsyncResult.initial());

function environment() {
  return {
    environmentId,
    label: "Laptop",
    entry: { target: { _tag: "PrimaryConnectionTarget" } },
    connection: { phase: "connected" },
    serverConfig: {
      environment: { platform: "linux", capabilities: { oneTimeSchedules: true } },
    },
  };
}

vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  readEnvironmentScope: () => true,
}));
vi.mock(import("./SettingsScopeContext"), async (original) => ({
  ...(await original()),
  useSettingsScope: (() => ({
    scope: { kind: "all", label: "All", members: [], environmentIds: [environmentId] },
    environments: [environment()],
    connectedEnvironments: [environment()],
    environment: environment(),
    target: null,
    targets: [],
  })) as never,
}));
vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      providersValueAtom: (() => providers) as never,
      scheduledTasksLive: (() => taskList) as never,
      upsertScheduledTask: {
        ...actual.serverEnvironment.upsertScheduledTask,
        run: (() => Effect.succeed({ id: task.id })) as never,
        permissionAtom: (() => permitted) as never,
      },
    },
  };
});
vi.mock(import("../../state/threads"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    threadFamilies: { ...actual.threadFamilies, familyAtom: (() => threadFamilyRead) as never },
  };
});
vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: ((request: unknown) => ({
    data: request === null || request === threadFamilyRead ? request : { tasks: state.tasks },
    error: null,
    isPending: false,
    refresh: vi.fn(),
  })) as never,
}));
vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  useEnvironment: (() => environment()) as never,
  usePrimaryEnvironmentId: (() => state.primary) as never,
}));
vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useProjects: (() => [{ id: projectId, environmentId, title: "Project" }]) as never,
}));
vi.mock(import("../../hooks/useSettings"), async (original) => ({
  ...(await original()),
  useEnvironmentSettings: (() => DEFAULT_UNIFIED_SETTINGS) as never,
}));
vi.mock(import("../../scient/sources/useOpenWholeLibrary"), () => ({
  useOpenWholeLibrary: () => state.openWatch,
}));

describe("ScheduledTasksSettings and literature watches", () => {
  it.each([true, false])(
    "never opens a linked watch's task in the editor, but opens a regular one (Library here: %s)",
    async (libraryHere) => {
      initializeI18n(() => {});
      state.tasks = [task, watchTask];
      state.primary = libraryHere ? environmentId : otherEnvironmentId;
      state.openWatch.mockReset();
      await using screen = await render(<ScheduledTasksSettings taskId={watchTask.id} />);
      await expect.element(screen.getByText("Replay watch")).toBeVisible();
      if (libraryHere) {
        await vi.waitFor(() => expect(state.openWatch).toHaveBeenCalledWith("watch-replay"));
      } else expect(state.openWatch).not.toHaveBeenCalled();
      expect(page.getByRole("dialog").query()).toBeNull();

      await screen.rerender(<ScheduledTasksSettings taskId={task.id} />);
      await expect
        .element(page.getByRole("dialog").getByRole("textbox", { name: "Name" }))
        .toHaveValue("Review issues");
    },
  );
});
