import * as Effect from "effect/Effect";
import {
  ACCOUNTS_PROTOCOL_14,
  AccountId,
  type AccountsSnapshot,
} from "@t3tools/contracts/scient/accounts";
import { choiceMark } from "@t3tools/shared/scientAccountIdentity";
import { RegistryContext } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { DEFAULT_UNIFIED_SETTINGS, type UnifiedSettings } from "@t3tools/contracts/settings";
import { EnvironmentId, ProjectId, ScheduledTaskId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { SCHEDULED_TASK_CHANGED_ELSEWHERE } from "@t3tools/contracts/scient/scheduledTaskRevision";
import { type ScheduledTask, ScheduledTaskError } from "@t3tools/contracts/scheduledTask";
import type { ServerProvider } from "@t3tools/contracts/server";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, render } from "../../../test/render";
import { accountsState } from "~/scient/accounts/accountsState";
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
  saveAs: vi.fn(),
  canWrite: true,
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
  state.canWrite = true;
  state.saveAs.mockReset().mockReturnValue(Effect.succeed({ task: opened }));
  vi.spyOn(accountsState.saveTask, "run").mockImplementation(state.saveAs);
  vi.spyOn(accountsState.saveTask, "permissionAtom").mockReturnValue(permitted);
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
  useAccounts: (() => ({ data: state.accounts, canWrite: state.canWrite })) as never,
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
      taskPins: pinned
        ? [{ scheduledTaskId: opened.id, accountId, anyWay: true, mark: "ada" }]
        : [],
    } as unknown as AccountsSnapshot;
  };
  const save = () => page.getByRole("button", { name: "Save task" }).click();

  it("saves the account that was chosen with the task, in one step, and says if it can't", async () => {
    setupAccount(false);
    state.saveAs.mockReturnValueOnce(
      Effect.fail(new ScheduledTaskError({ message: "Refused.", taskId: opened.id })),
    );
    await using _screen = await render(<ScheduledTasksSettings taskId={opened.id} />);
    await page.getByLabelText("Runs as").click();
    // Enter takes what was searched for, never "Any account".
    await userEvent.fill(page.getByRole("combobox", { name: "Search accounts" }), "ada");
    await userEvent.keyboard("{Enter}");
    await save();
    await vi.waitFor(() => expect(state.saveAs).toHaveBeenCalledOnce());
    // The form stays open on it, as the person filled it in.
    await expect.element(page.getByLabelText("Runs as")).toHaveTextContent("ada · Journal");
    await expect
      .element(
        page.getByText(
          "Each run can use one browser profile and one saved website login across all sites.",
        ),
      )
      .toBeVisible();
    await save();
    await expect.element(page.getByRole("button", { name: "Save task" })).not.toBeInTheDocument();
    expect(state.saveAs.mock.lastCall?.[1]?.input).toMatchObject({
      task: { id: opened.id, enabled: true, expectedRevision: opened.revision },
      accountId,
      only: false,
      was: null,
      as: choiceMark(state.accounts!.accounts[0]!),
    });
    expect(state.upsert).not.toHaveBeenCalled();
  });

  it("lets go of the account when asked, and says nothing of one left as it was", async () => {
    setupAccount(true);
    const taskOnly = await render(<ScheduledTasksSettings taskId={opened.id} />);
    await save();
    await vi.waitFor(() => expect(state.upsert).toHaveBeenCalledOnce());
    expect(state.saveAs).not.toHaveBeenCalled();
    await taskOnly.unmount();
    await using _screen = await render(<ScheduledTasksSettings taskId={opened.id} />);
    await page.getByLabelText("Runs as").click();
    await page.getByRole("option", { name: "Any account" }).click();
    await save();
    await vi.waitFor(() => expect(state.saveAs).toHaveBeenCalledOnce());
    expect(state.saveAs.mock.lastCall?.[1]?.input).toMatchObject({ accountId: null, was: "ada" });
    expect(state.upsert).toHaveBeenCalledOnce();
  });

  it("saves nothing over an account chosen elsewhere, or with one that is gone", async () => {
    setupAccount(false);
    const toasts = vi.spyOn(toastManager, "add");
    await using screen = await render(<ScheduledTasksSettings taskId={opened.id} />);
    const change = async (next: Partial<AccountsSnapshot>) => {
      state.accounts = { ...state.accounts!, ...next };
      await screen.rerender(<ScheduledTasksSettings taskId={opened.id} />);
    };
    const choose = async () => {
      await page.getByLabelText("Runs as").click();
      await page.getByRole("option", { name: "ada · Journal" }).click();
    };
    const { accounts } = state.accounts!;
    await choose();
    await change({ accounts: [] });
    await userEvent.fill(page.getByRole("textbox", { name: "Name" }), "Review issues daily");
    await expect.element(page.getByLabelText("Runs as")).toHaveTextContent("Sign-in unavailable");
    await save();
    expect(toasts).toHaveBeenLastCalledWith(
      expect.objectContaining({ title: "Could not save scheduled task" }),
    );

    await change({
      accounts,
      taskPins: [{ scheduledTaskId: opened.id, accountId, anyWay: false, mark: "noa" }],
    });
    await userEvent.fill(page.getByRole("textbox", { name: "Name" }), "Review issues weekly");
    await save();
    expect(toasts).toHaveBeenLastCalledWith(
      expect.objectContaining({ title: "This task changed elsewhere" }),
    );
    await expect
      .element(page.getByLabelText("Runs as"))
      .toHaveTextContent("ada · Only Journal · Main");

    // Found by its profile, one sign-in alone still says whose it is.
    await page.getByLabelText("Runs as").click();
    await userEvent.fill(page.getByRole("combobox", { name: "Search accounts" }), "main");
    await expect
      .element(page.getByRole("option", { name: "ada · Only Journal · Main" }))
      .toBeVisible();
    await userEvent.keyboard("{Escape}");

    // The same sign-in, someone else's by the time it is saved.
    await choose();
    const [row] = accounts;
    const details = { ...row!.details, username: "noa" } as (typeof row & {})["details"];
    await change({ accounts: [{ ...row!, details }] });
    await userEvent.fill(page.getByRole("textbox", { name: "Name" }), "Review issues again");
    toasts.mockClear();
    await save();
    expect(toasts).toHaveBeenLastCalledWith(
      expect.objectContaining({ title: "This task changed elsewhere" }),
    );

    // Accounts that can't be saved to: said, never a task saved without its account.
    await change({ accounts });
    await userEvent.fill(page.getByRole("textbox", { name: "Name" }), "Review issues");
    await choose();
    state.canWrite = false;
    await userEvent.fill(page.getByRole("textbox", { name: "Name" }), "Review all issues");
    await save();
    expect(toasts).toHaveBeenLastCalledWith(
      expect.objectContaining({ title: "Could not save scheduled task" }),
    );
    toasts.mockRestore();
    expect(state.saveAs).not.toHaveBeenCalled();
    expect(state.upsert).not.toHaveBeenCalled();
  });
});
