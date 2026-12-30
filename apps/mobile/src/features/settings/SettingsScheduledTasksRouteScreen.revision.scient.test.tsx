import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  EnvironmentId,
  ProjectId,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { SCHEDULED_TASK_CHANGED_ELSEWHERE } from "@t3tools/contracts/scient/scheduledTaskRevision";
import { type ScheduledTask, ScheduledTaskError } from "@t3tools/contracts/scheduledTask";
import * as Cause from "effect/Cause";
import * as Atom from "effect/reactivity/Atom";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const { Children, mocks } = vi.hoisted(() => ({
  Children: ({ children }: { children?: ReactNode }) => children,
  mocks: {
    upsert: vi.fn(),
    alert: vi.fn(),
  },
}));
vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  View: Children,
  TextInput: () => null,
  Pressable: ({ children, onPress }: { children?: ReactNode; onPress: () => void }) => (
    <button onClick={onPress}>{children}</button>
  ),
}));
vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ isFocused: () => false }),
  usePreventRemove: () => {},
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("@expo/ui/community/datetime-picker", () => ({ DateTimePicker: () => null }));
vi.mock("../../components/ui/Dialog", () => ({ alert: mocks.alert }));
vi.mock("../../components/ui/AppText", () => ({ AppText: Children }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/EnvironmentMachineSymbol", () => ({
  EnvironmentMachineSymbol: () => null,
  ENVIRONMENT_MACHINE_SYMBOLS: {},
}));
vi.mock("../../components/ui/Menu", () => ({
  Menu: ({
    actions,
    onPressAction,
  }: {
    actions: readonly { id: string; title: string }[];
    onPressAction: (event: { nativeEvent: { event: string } }) => void;
  }) =>
    actions.map(({ id, title }) => (
      <button key={id} onClick={() => onPressAction({ nativeEvent: { event: id } })}>
        Select {title}
      </button>
    )),
}));
vi.mock("../../components/ui/ScreenScrollView", () => ({ ScreenScrollView: Children }));
vi.mock("./components/SettingsScreen", () => ({ SettingsScreen: Children }));
vi.mock("./components/SettingsSection", () => ({ SettingsSection: Children }));
vi.mock("./components/SettingsEnvironmentFilterHeader", () => ({
  useSettingsEnvironmentMenu: () => null,
}));
vi.mock("./components/ScheduledTaskPromptField", () => ({ ScheduledTaskPromptField: () => null }));
vi.mock("../layout/workspace/useSelectWorkspaceDetail", () => ({
  useSelectWorkspaceDetail: () => vi.fn(),
}));
vi.mock("../../state/threads", () => ({ threadFamilies: {} }));
vi.mock("../../lib/copyTextWithHaptic", () => ({ tryCopyTextWithHaptic: vi.fn() }));
vi.mock("../voice-input/useVoiceInputController", () => ({
  useVoiceInputController: () => ({ blocksSubmission: false }),
}));
vi.mock("../../components/ui/Button", () => ({
  Button: ({ label, onPress }: { label: string; onPress: () => void }) => (
    <button onClick={onPress}>{label}</button>
  ),
}));
vi.mock("../../components/ui/SegmentedControl", () => ({
  SegmentedControl: ({
    options,
    onSelect,
  }: {
    options: readonly { value: string; label: string }[];
    onSelect: (value: string) => void;
  }) =>
    options.map(({ value, label }) => (
      <button key={value} onClick={() => onSelect(value)}>
        {label}
      </button>
    )),
}));
vi.mock("../../components/ui/ThemedSwitch", () => ({
  ThemedSwitch: ({
    value,
    onValueChange,
  }: {
    value: boolean;
    onValueChange: (value: boolean) => void;
  }) => <button onClick={() => onValueChange(!value)}>Toggle enabled</button>,
}));
vi.mock("../../state/entities", () => ({
  useProjects: () => [{ environmentId: "environment", id: "project", title: "Project" }],
  useServerConfigs: () => new Map(),
  useEnvironmentServerConfig: () => null,
  useQuietThreadShell: () => null,
}));
vi.mock("./settings-environment-filter", () => ({
  useSettingsEnvironmentFilter: () => ({
    selectedTargets: [{ environmentId: "environment", label: "Environment" }],
    availableTargets: [{ environmentId: "environment", label: "Environment" }],
    selectedProjectKey: null,
    projectGroups: [],
  }),
}));
vi.mock("../../lib/modelOptions", () => ({
  buildModelOptions: () => [],
  resolveDefaultableModelSelection: () => null,
  resolveNewTaskModelSelection: () => null,
}));
vi.mock("../../state/session", () => ({
  readEnvironmentScope: () => true,
  usePreparedConnection: () => ({ _tag: "None" }),
}));
vi.mock("../../state/server", () => ({
  serverEnvironment: {
    scheduledTasksLive: () => ({}),
    upsertScheduledTask: { permissionAtom: () => Atom.make(true) },
  },
}));
// A live update must notify the form even when React memoizes its parent.
const liveTasks = Atom.make<ReadonlyArray<ScheduledTask>>([]);
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: () => ({ data: { tasks: useAtomValue(liveTasks), threads: [] } }),
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => mocks.upsert }));
vi.mock("../../state/queries", () => ({
  usePaginatedBranches: () => ({ refs: [], data: null, error: null }),
}));

import { appAtomRegistry } from "../../state/atom-registry";
import { editDraft } from "./scheduledTaskDraft";
import { rebaseMobileScheduledTaskDraft } from "@t3tools/client-runtime/scheduled-task-draft-rebase";
import {
  scheduledTaskEditorSessionAtom,
  startScheduledTaskEditor,
} from "./scheduled-task-editor-state";
import { SettingsScheduledTaskEditRouteScreen } from "./SettingsScheduledTasksRouteScreen";

const opened: ScheduledTask = {
  id: ScheduledTaskId.make("task"),
  title: "Task",
  prompt: "Prompt",
  enabled: true,
  schedule: { type: "fixed_time", timeOfDay: "05:00" },
  projectId: ProjectId.make("project"),
  threadId: null,
  sendMode: "queue",
  workspaceStrategy: { type: "root" },
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "model" },
  runtimeMode: "full-access",
  interactionMode: "default",
  createdBy: "user",
  creationSource: "mobile",
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  nextRunAt: "2026-12-02T05:00:00.000Z",
  lastRunAt: null,
  lastRunStatus: "never",
  lastRunError: null,
  runCount: 0,
  revision: "settings-1",
};
// Paused on another device after this one opened the task.
const paused: ScheduledTask = {
  ...opened,
  enabled: false,
  nextRunAt: null,
  updatedAt: "2026-12-01T00:10:00.000Z",
  revision: "settings-2",
};

let root: Root;
let container: HTMLDivElement;
const renderScreen = () =>
  act(() =>
    root.render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <SettingsScheduledTaskEditRouteScreen />
      </RegistryContext.Provider>,
    ),
  );
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  root = createRoot(container);
  mocks.alert.mockReset();
  mocks.upsert.mockReset();
  mocks.upsert.mockResolvedValue({ _tag: "Success", value: { task: paused } });
  appAtomRegistry.set(liveTasks, [opened]);
  startScheduledTaskEditor({
    environmentId: EnvironmentId.make("environment"),
    environmentLabel: "Environment",
    draft: editDraft(opened),
  });
  renderScreen();
});
afterEach(() => {
  act(() => root.unmount());
  appAtomRegistry.set(scheduledTaskEditorSessionAtom, null);
});
function button(label: string) {
  const element = Array.from(container.querySelectorAll("button")).find(
    (candidate) => candidate.textContent === label,
  );
  if (!element) throw new Error(`Missing button: ${label}`);
  return element;
}
const editing = () => appAtomRegistry.get(scheduledTaskEditorSessionAtom)?.current?.draft;

describe("scheduled task edits of a task changed elsewhere", () => {
  it("keeps a thread bound by the first run while the checkout path was edited", () => {
    const initial = editDraft(opened);
    const latest = editDraft({ ...opened, title: "Updated", threadId: ThreadId.make("first-run") });
    const { draft: merged } = rebaseMobileScheduledTaskDraft(
      {
        base: initial,
        draft: { ...initial, workspace: "existing_worktree", checkoutPath: "/my checkout" },
      },
      latest,
    );
    expect(merged.threadId).toBe(latest.threadId);
    expect(merged.title).toBe("Updated");
    expect(merged.checkoutPath).toBe("/my checkout");
  });

  it("shows a pause made elsewhere, keeps the user's schedule, and saves only after review", async () => {
    act(() => button("Interval").click());
    act(() => appAtomRegistry.set(liveTasks, [paused]));

    await act(async () => button("Save changes").click());
    expect(mocks.upsert).not.toHaveBeenCalled();
    expect(mocks.alert).toHaveBeenCalledExactlyOnceWith(
      "This task changed elsewhere",
      expect.any(String),
    );
    expect(editing()).toEqual(
      expect.objectContaining({
        task: paused,
        enabled: false,
        schedule: expect.objectContaining({ mode: "interval" }),
      }),
    );

    await act(async () => button("Save changes").click());
    expect(mocks.upsert).toHaveBeenCalledExactlyOnceWith({
      environmentId: "environment",
      input: expect.objectContaining({
        id: "task",
        enabled: false,
        schedule: { type: "interval", everyMs: 15 * 60_000 },
        expectedRevision: paused.revision,
      }),
    });
  });

  it("uses its own save as the reviewed revision when another screen covers the editor", async () => {
    act(() => button("Toggle enabled").click());
    await act(async () => button("Save changes").click());
    act(() => appAtomRegistry.set(liveTasks, [paused]));
    act(() => button("Interval").click());
    await act(async () => button("Save changes").click());

    expect(mocks.alert).not.toHaveBeenCalled();
    expect(mocks.upsert).toHaveBeenCalledTimes(2);
    expect(mocks.upsert).toHaveBeenLastCalledWith({
      environmentId: "environment",
      input: expect.objectContaining({ id: opened.id, expectedRevision: paused.revision }),
    });
  });

  it("sends the revision it opened on and reports a save refused for a change elsewhere", async () => {
    mocks.upsert.mockResolvedValue({
      _tag: "Failure",
      cause: Cause.fail(
        new ScheduledTaskError({
          message: "This task changed after you opened it.",
          taskId: opened.id,
          reason: SCHEDULED_TASK_CHANGED_ELSEWHERE,
        }),
      ),
    });
    act(() => button("Interval").click());
    await act(async () => button("Save changes").click());
    expect(mocks.upsert).toHaveBeenCalledExactlyOnceWith({
      environmentId: "environment",
      input: expect.objectContaining({ expectedRevision: opened.revision, enabled: true }),
    });
    expect(mocks.alert).toHaveBeenCalledExactlyOnceWith(
      "This task just changed elsewhere",
      expect.any(String),
    );
    // The edit stays open, unsaved.
    expect(editing()?.schedule.mode).toBe("interval");
  });
});
