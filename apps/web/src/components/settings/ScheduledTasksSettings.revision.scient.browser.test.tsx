import * as Effect from "effect/Effect";
import { RegistryContext } from "@effect/atom-react";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import {
  ACCOUNTS_PROTOCOL_14,
  AccountId,
  type AccountsSnapshot,
  DEFAULT_UNIFIED_SETTINGS,
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  SCHEDULED_TASK_CHANGED_ELSEWHERE,
  type ScheduledTask,
  ScheduledTaskError,
  ScheduledTaskId,
  type ServerProvider,
  type UnifiedSettings,
} from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, render } from "../../../test/render";
import { toastManager } from "../ui/toast";
import { ScheduledTasksSettings } from "./ScheduledTasksSettings";

const environmentId = EnvironmentId.make("laptop");
const projectId = ProjectId.make("project");
const selection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" };
const opened: ScheduledTask = {
  id: ScheduledTaskId.make("nightly"),
  title: "Review issues",
  prompt: "Review open issues",
  enabled: true,
  schedule: { type: "interval", everyMs: 60 * 60_000 },
  projectId,
  threadId: null,
  sendMode: "queue",
  workspaceStrategy: { type: "root" },
  modelSelection: selection,
  runtimeMode: "full-access",
  interactionMode: "default",
  createdBy: "user",
  creationSource: "web",
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  nextRunAt: "2026-12-01T01:00:00.000Z",
  lastRunAt: null,
  lastRunStatus: "never",
  lastRunError: null,
  runCount: 0,
  revision: "settings-1",
};
// Paused in another window after this one opened the task.
const paused: ScheduledTask = {
  ...opened,
  enabled: false,
  nextRunAt: null,
  updatedAt: "2026-12-01T00:10:00.000Z",
  revision: "settings-2",
};

const state = vi.hoisted(() => ({
  providers: null as unknown as Atom.Writable<ReadonlyArray<ServerProvider>>,
  settings: null as unknown as UnifiedSettings,
  upsert: vi.fn(),
  accounts: undefined as AccountsSnapshot | undefined,
  pinTask: vi.fn(),
}));
const permitted = Atom.make(true);
const taskList = Atom.make<AsyncResult.AsyncResult<{ readonly tasks: ScheduledTask[] }>>(
  AsyncResult.success({ tasks: [opened] }),
);

function setup() {
  state.settings = { ...DEFAULT_UNIFIED_SETTINGS, defaultModelSelection: selection };
  state.providers = Atom.make<ReadonlyArray<ServerProvider>>([
    {
      instanceId: selection.instanceId,
      driver: ProviderDriverKind.make("codex"),
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-12-01T00:00:00.000Z",
      models: [{ slug: selection.model, name: "GPT-5.4", isCustom: false, capabilities: null }],
      skills: [],
      slashCommands: [],
    },
  ]);
  state.upsert.mockReset().mockReturnValue(Effect.succeed({ task: opened }));
  state.accounts = undefined;
  state.pinTask.mockReset().mockResolvedValue({ ok: true });
}

function environment() {
  return {
    environmentId,
    label: "Laptop",
    entry: { target: { _tag: "PrimaryConnectionTarget" } },
    connection: { phase: "connected" },
    serverConfig: { environment: { platform: "linux", capabilities: { oneTimeSchedules: true } } },
  };
}

vi.mock(import("~/scient/accounts/useAccounts"), async (original) => ({
  ...(await original()),
  useAccounts: (() => ({ data: state.accounts, canWrite: true })) as never,
  useAccountCommand: (() => state.pinTask) as never,
}));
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
    providersIgnoringCheckedAtAtom: (() => state.providers) as never,
    serverEnvironment: {
      ...actual.serverEnvironment,
      scheduledTasksLive: (() => taskList) as never,
      upsertScheduledTask: {
        ...actual.serverEnvironment.upsertScheduledTask,
        run: state.upsert,
        permissionAtom: () => permitted,
      },
    },
  };
});
vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  useEnvironment: (() => environment()) as never,
}));
vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useProjects: (() => [{ id: projectId, environmentId, title: "Project" }]) as never,
}));
vi.mock(import("../../hooks/useSettings"), async (original) => ({
  ...(await original()),
  useEnvironmentSettings: (() => state.settings) as never,
}));

const lastInput = () => state.upsert.mock.lastCall?.[1]?.input;

describe("ScheduledTasksSettings: edits of a task changed elsewhere", () => {
  it("shows a pause made elsewhere, keeps the new name, and saves only after review", async () => {
    setup();
    const toasts = vi.spyOn(toastManager, "add");
    const registry = AtomRegistry.make();
    using _registry = { [Symbol.dispose]: () => registry.dispose() };
    await using _screen = await render(
      <RegistryContext.Provider value={registry}>
        <ScheduledTasksSettings taskId={opened.id} />
      </RegistryContext.Provider>,
    );
    await userEvent.fill(page.getByRole("textbox", { name: "Name" }), "Review issues daily");
    await expect.element(page.getByRole("switch", { name: "Enabled" })).toBeChecked();

    await act(() => registry.set(taskList, AsyncResult.success({ tasks: [paused] })));
    await page.getByRole("button", { name: "Save task" }).click();

    // Nothing is saved over the pause: the form shows it, with the new name kept.
    await expect.element(page.getByRole("switch", { name: "Enabled" })).not.toBeChecked();
    await expect
      .element(page.getByRole("textbox", { name: "Name" }))
      .toHaveValue("Review issues daily");
    expect(state.upsert).not.toHaveBeenCalled();
    expect(toasts).toHaveBeenCalledWith(
      expect.objectContaining({ type: "warning", title: "This task changed elsewhere" }),
    );

    await page.getByRole("button", { name: "Save task" }).click();
    await vi.waitFor(() => expect(state.upsert).toHaveBeenCalledOnce());
    expect(lastInput()).toEqual(
      expect.objectContaining({
        id: opened.id,
        title: "Review issues daily",
        enabled: false,
        expectedRevision: paused.revision,
      }),
    );
    toasts.mockRestore();
  });

  it("sends the revision it opened on and keeps the form open when the server refuses", async () => {
    setup();
    state.upsert.mockReturnValue(
      Effect.fail(
        new ScheduledTaskError({
          message: "This task changed after you opened it.",
          taskId: opened.id,
          reason: SCHEDULED_TASK_CHANGED_ELSEWHERE,
        }),
      ),
    );
    const toasts = vi.spyOn(toastManager, "add");
    await using _screen = await render(<ScheduledTasksSettings taskId={opened.id} />);
    await userEvent.fill(page.getByRole("textbox", { name: "Name" }), "Review issues daily");
    await page.getByRole("button", { name: "Save task" }).click();

    await vi.waitFor(() => expect(state.upsert).toHaveBeenCalledOnce());
    expect(lastInput()).toEqual(
      expect.objectContaining({ expectedRevision: opened.revision, enabled: true }),
    );
    await vi.waitFor(() =>
      expect(toasts).toHaveBeenCalledWith(
        expect.objectContaining({ type: "warning", title: "This task just changed elsewhere" }),
      ),
    );
    // The edit stays open with what the user typed.
    await expect
      .element(page.getByRole("textbox", { name: "Name" }))
      .toHaveValue("Review issues daily");
    toasts.mockRestore();
  });
});

describe("ScheduledTasksSettings: the account a task runs as", () => {
  const accountId = AccountId.make("acc_journal0");
  const setupAccount = (pinned: boolean) => {
    setup();
    state.accounts = {
      accountsProtocol: ACCOUNTS_PROTOCOL_14,
      accounts: [
        {
          accountId,
          name: "Journal",
          details: { kind: "website", sites: ["https://journal.example.com"], username: "ada" },
        },
      ],
      taskPins: pinned ? [{ scheduledTaskId: opened.id, accountId, anyWay: true }] : [],
    } as unknown as AccountsSnapshot;
  };
  const save = () => page.getByRole("button", { name: "Save task" }).click();

  /** What each save asked for, in order, with the account set in between. */
  const steps = () => {
    const done: unknown[] = [];
    state.upsert.mockImplementation((_, { input }) => {
      done.push([input.enabled, input.expectedRevision]);
      const revision = `settings-${done.length + 1}`;
      return Effect.succeed({ task: { ...opened, enabled: input.enabled, revision } });
    });
    state.pinTask.mockImplementation(async (input) => {
      done.push(input.accountId);
      return { ok: true };
    });
    return done;
  };

  it("keeps the task paused until it runs as the account that was chosen", async () => {
    setupAccount(false);
    const done = steps();
    state.pinTask.mockImplementationOnce(async () => {
      done.push("refused");
      return { ok: false, message: "Not now." };
    });
    const registry = AtomRegistry.make();
    using _registry = { [Symbol.dispose]: () => registry.dispose() };
    await using _screen = await render(
      <RegistryContext.Provider value={registry}>
        <ScheduledTasksSettings taskId={opened.id} />
      </RegistryContext.Provider>,
    );
    await page.getByLabelText("Runs as").click();
    await page.getByRole("option", { name: "ada · Journal" }).click();
    await save();
    await vi.waitFor(() => expect(done).toEqual([[false, "settings-1"], "refused"]));
    // The form stays open on it, as the person filled it in.
    await expect.element(page.getByLabelText("Runs as")).toHaveTextContent("ada · Journal");
    await expect.element(page.getByRole("switch", { name: "Enabled" })).toBeChecked();
    await act(() =>
      registry.set(
        taskList,
        AsyncResult.success({ tasks: [{ ...opened, enabled: false, revision: "settings-2" }] }),
      ),
    );
    await save();
    await expect.element(page.getByRole("button", { name: "Save task" })).not.toBeInTheDocument();
    expect(done.slice(2)).toEqual([[false, "settings-2"], accountId, [true, "settings-4"]]);
  });

  it("changes neither the task nor its account when the save is refused", async () => {
    setupAccount(true);
    state.upsert.mockReturnValue(
      Effect.fail(new ScheduledTaskError({ message: "Refused.", taskId: opened.id })),
    );
    await using _screen = await render(<ScheduledTasksSettings taskId={opened.id} />);
    await page.getByLabelText("Runs as").click();
    await page.getByRole("option", { name: "Any account" }).click();
    await save();
    await vi.waitFor(() => expect(state.upsert).toHaveBeenCalledOnce());
    expect(state.pinTask).not.toHaveBeenCalled();
    const done = steps();
    await save();
    await vi.waitFor(() =>
      expect(done).toEqual([[false, "settings-1"], null, [true, "settings-2"]]),
    );
  });
});
