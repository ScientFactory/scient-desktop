import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { DEFAULT_RESOLVED_KEYBINDINGS } from "@t3tools/shared/keybindings";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { act, render, stubGlobal } from "../../test/render";
import { CommandPalette } from "./CommandPalette";
import { openCommandPalette } from "../commandPaletteBus";
import { DraftId, useComposerDraftStore } from "../composerDraftStore";
import { primaryServerKeybindingsAtom } from "../state/server";
import { filesystemEnvironment } from "../state/filesystem";
import { projectEnvironment } from "../state/projects";
import { sourceControlEnvironment } from "../state/sourceControl";

const createdProject = {
  _tag: "Success",
  value: { projectId: "project-created", workspaceRoot: "/workspace/new-project" },
} as const;

const scopes = vi.hoisted(() => ({
  denied: undefined as string | undefined,
  sourceControl: undefined as unknown,
  isBrowsePending: false,
  lookupRepository: vi.fn(),
  hasRemote: false,
  // SCIENT-FORK: Scient resolves the initial folder from the reply's parentPath.
  browse: vi
    .fn()
    .mockResolvedValue({ _tag: "Success", value: { parentPath: "/workspace/", entries: [] } }),
  moveWorkspace: vi.fn().mockResolvedValue({ _tag: "Success" }),
  createNewProject: vi.fn<() => Promise<typeof createdProject>>(),
  openDraft: vi.fn<(projectRef?: ReturnType<typeof scopeProjectRef>) => Promise<void>>(),
  addProject:
    vi.fn<
      (command?: {
        readonly environmentId: EnvironmentId;
        readonly input: { readonly projectId: ProjectId; readonly workspaceRoot: string };
      }) => Promise<{ _tag: "Success"; value: Partial<EnvironmentProject> }>
    >(),
  waitForProject: vi.fn<() => Promise<EnvironmentProject | undefined>>(),
}));
const setup = (deniedScope?: string, sourceControl?: unknown, isBrowsePending = false) => {
  scopes.denied = deniedScope;
  scopes.sourceControl = sourceControl;
  scopes.hasRemote = false;
  scopes.browse.mockClear();
  scopes.moveWorkspace.mockClear();
  scopes.createNewProject.mockReset().mockResolvedValue(createdProject);
  scopes.openDraft.mockReset().mockResolvedValue(undefined);
  scopes.addProject.mockReset().mockResolvedValue({
    _tag: "Success",
    value: { id: ProjectId.make("project-cloned") },
  });
  scopes.isBrowsePending = isBrowsePending;
  scopes.waitForProject.mockReset().mockResolvedValue(undefined);
};

vi.mock("@effect/atom-react", async (original) => ({
  ...(await original<typeof import("@effect/atom-react")>()),
  useAtomValue: (atom: unknown) =>
    atom === primaryServerKeybindingsAtom ? DEFAULT_RESOLVED_KEYBINDINGS : [],
}));
vi.mock("../scient/analytics/client", async (original) => ({
  ...(await original<typeof import("../scient/analytics/client")>()),
  useScientAnalyticsView: () => {},
}));
vi.mock("../hooks/useTheme", () => ({
  useRenderedAppearance: () => "light",
  useTheme: () => ({ theme: "t3-chat", resolvedTheme: "light", appearanceMode: "light" }),
}));
vi.mock("../hooks/useCustomThemes", () => ({ useCustomThemes: () => [] }));
vi.mock("../hooks/useEnvironmentTheme", () => ({ useEnvironmentThemeDefinitions: () => [] }));
vi.mock("../hooks/useSettings", async (original) => ({
  ...(await original<typeof import("../hooks/useSettings")>()),
  useClientSettings: () => DEFAULT_CLIENT_SETTINGS,
  useUpdateEnvironmentSettings: () => () => undefined,
}));
vi.mock("../hooks/useScientProjectInitialization", () => ({
  useScientProjectInitialization: () => ({
    initializeWithFeedback: () => {},
    inspection: null,
    prepareForOpening: async ({ root }: { readonly root: string }) => ({ root, initialize: false }),
    resolveDecision: () => {},
  }),
}));
vi.mock("../lib/preloadProjectChat", () => ({ preloadProjectChat: async () => {} }));
vi.mock("../lib/projectProjection", () => ({ waitForProjectProjection: async () => true }));
vi.mock("../hooks/useScratchProject", () => ({
  useScratchProject: () => ({ scratchEnvironmentId: () => null }),
}));
vi.mock("../hooks/useHandleNewThread", () => ({
  useHandleNewThread: () => ({
    activeDraftThread: null,
    activeThread: null,
    defaultProjectRef: null,
    handleNewThread: scopes.openDraft,
  }),
  useNewThreadHandler: () => async () => undefined,
}));
vi.mock("../hooks/useOpenPanelPullRequestUrl", () => ({ useOpenPanelPullRequestUrl: () => null }));
vi.mock("../connection/useDesktopLocalBootstraps", () => ({ useDesktopLocalBootstraps: () => [] }));
vi.mock("../state/use-atom-command", () => ({
  // The add-project destination step starts a clone and follows its project id.
  useAtomCommand: (command: unknown) =>
    command === projectEnvironment.createNew
      ? scopes.createNewProject
      : command === projectEnvironment.create
        ? scopes.addProject
        : command === projectEnvironment.moveThreadWorkspace
          ? scopes.moveWorkspace
          : async () => ({ _tag: "Success", value: { projectId: "project-cloned" } }),
}));
vi.mock("../state/use-atom-query-runner", () => ({
  // Doubles as the add-project folder scan, which finds nothing to track.
  useAtomQueryRunner: (family: unknown) =>
    family === sourceControlEnvironment.repository ? scopes.lookupRepository : scopes.browse,
}));
vi.mock("../state/environments", async (original) => ({
  ...(await original<typeof import("../state/environments")>()),
  useEnvironments: () => ({
    environments: [
      {
        environmentId: "local",
        label: "Local",
        connection: { phase: "connected" },
        entry: { target: { _tag: "PrimaryConnectionTarget" } },
        serverConfig: {
          environment: { platform: { os: "linux" }, capabilities: { projectCloneTracking: true } },
          settings: { addProjectBaseDirectory: "/workspace/" },
          newProjectsRoot: "/workspace/",
        },
      },
      ...(scopes.hasRemote
        ? [
            {
              environmentId: "remote",
              label: "Build machine",
              connection: { phase: "connected" },
              entry: { target: { _tag: "BearerConnectionTarget", connectionId: "saved:remote" } },
              serverConfig: {
                environment: { platform: { os: "linux" }, capabilities: {} },
                settings: { addProjectBaseDirectory: "/remote/" },
              },
            },
          ]
        : []),
    ],
  }),
  usePrimaryEnvironmentId: () => "local",
  useEnvironmentProviders: () => new Map(),
}));
vi.mock("../state/entities", async (original) => ({
  ...(await original<typeof import("../state/entities")>()),
  useProjects: () => [],
  useThreadShells: () => [],
  useVisibleThreadShells: () => [],
  useHiddenThreadKeys: () => new Set(),
  useAnyEnvironmentHiding: () => false,
  useEnvironmentThreadRefs: () => [],
  useServerConfigs: () => new Map(),
  waitForProject: scopes.waitForProject,
}));
vi.mock("../state/queries", async (original) => ({
  ...(await original<typeof import("../state/queries")>()),
  useThreadSearch: (_environmentIds: unknown, query: string) => ({
    matches: [],
    query,
    isPending: false,
    isSettled: true,
    failed: false,
  }),
}));
vi.mock("../state/session", async (original) => ({
  ...(await original<typeof import("../state/session")>()),
  useEnvironmentScope: (_environmentId: unknown, scope: string) => scope !== scopes.denied,
  readEnvironmentScope: () => true,
}));
vi.mock("../state/filesystem", async (original) => ({
  ...(await original<typeof import("../state/filesystem")>()),
  useFilesystemReadAccess: () => ({ canReadFiles: true, isPending: false, error: null }),
}));
vi.mock("../state/query", async (original) => ({
  ...(await original<typeof import("../state/query")>()),
  useEnvironmentQuery: (atom: unknown) => {
    const remoteBrowse = (partialPath: string) =>
      filesystemEnvironment.browse({
        environmentId: EnvironmentId.make("remote"),
        input: { partialPath },
      });
    const data =
      scopes.hasRemote && atom === remoteBrowse("/remote/")
        ? { parentPath: "/remote", entries: [{ name: "app", fullPath: "/remote/app" }] }
        : scopes.hasRemote && atom === remoteBrowse("/remote/app/")
          ? { parentPath: "/remote/app", entries: [] }
          : scopes.sourceControl;
    return { data, isLoading: false, isPending: scopes.isBrowsePending };
  },
}));
vi.mock("./settings/useAvailableSettingsSearchItems", () => ({
  useAvailableSettingsSearchItems: () => [],
}));

// The real palette and Base UI input must agree that confirming composition is typing.
describe.each(["repository", "folder", "destination"] as const)("add-project %s", (step) => {
  it.each([
    { isComposing: true, keyCode: 13 },
    { isComposing: false, keyCode: 229 },
  ])("keeps Enter in the input during composition: %j", async (composition) => {
    setup();
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);
    await act(() => openCommandPalette({ open: "add-project" }));
    await page.getByText(step === "folder" ? "Local folder" : "Git URL", { exact: true }).click();
    const input = () => page.getByRole("combobox");
    if (step === "destination") {
      await input().fill("https://example.com/team/project.git");
      await userEvent.keyboard("{Enter}");
    }
    const value = step === "repository" ? "https://example.com/team/計画.git" : "/workspace/計画";
    await input().fill(value);
    const event = new KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
      ...composition,
    });
    await act(() => input().element().dispatchEvent(event));
    expect(event.defaultPrevented).toBe(false);
    await expect.element(input()).toHaveValue(value);
    if (step === "repository") {
      await userEvent.keyboard("{Enter}");
      await expect.element(input()).toHaveValue("/workspace/計画");
    }
  });
});

async function submitProjectAdd(source: string, input: string, draftId?: DraftId) {
  await act(() => openCommandPalette({ open: "add-project", ...(draftId && { draftId }) }));
  await page.getByText(source, { exact: true }).click();
  await page.getByRole("combobox").fill(input);
  await userEvent.keyboard("{Enter}");
}

const environmentId = EnvironmentId.make("local");
async function startLateProjectAdd(source: string, input: string, draftId?: DraftId) {
  const finished = Promise.withResolvers<void>();
  const created = Promise.withResolvers<typeof createdProject>();
  scopes.createNewProject.mockReturnValue(created.promise);
  scopes.openDraft.mockReturnValue(finished.promise);
  scopes.addProject.mockImplementation(async () => {
    await finished.promise;
    return { _tag: "Success", value: project("added") };
  });
  await submitProjectAdd(source, input, draftId);
  if (source === "Local folder") {
    await expect.poll(() => scopes.addProject.mock.calls.length).toBe(1);
  }
  return async () => {
    await act(async () => {
      created.resolve(createdProject);
      finished.resolve();
      await finished.promise;
    });
    expect(source === "New project" ? scopes.openDraft : scopes.addProject).toHaveBeenCalledOnce();
  };
}

const project = (name: string): EnvironmentProject => ({
  id: ProjectId.make(name),
  environmentId,
  title: name,
  workspaceRoot: `/workspace/${name}`,
  repositoryIdentity: null,
  defaultModelSelection: null,
  createdAt: "2026-03-01T00:00:00.000Z",
  updatedAt: "2026-03-01T00:00:00.000Z",
  scripts: [],
});

it.each([
  {
    submits: ["next", "right"],
    replies: [
      ["next", 0],
      ["right", 1],
    ],
    opens: "right",
  },
] as const)("opens only the newest folder when replies arrive %j", async (row) => {
  setup();
  const pending = new Map<string, PromiseWithResolvers<void>>();
  scopes.addProject.mockImplementation(async (command) => {
    if (!command) throw new Error("Missing create command");
    const reply = Promise.withResolvers<void>();
    pending.set(command.input.workspaceRoot, reply);
    await reply.promise;
    return { _tag: "Success", value: { id: command.input.projectId } };
  });
  await using _screen = await render(<CommandPalette>{null}</CommandPalette>);
  const [first, ...rest] = row.submits;
  await submitProjectAdd("Local folder", `/workspace/${first}`);
  for (const name of rest) {
    await page.getByRole("combobox").fill(`/workspace/${name}`);
    await userEvent.keyboard("{Enter}");
  }
  for (const [name, opens] of row.replies) {
    await act(async () => {
      const reply = pending.get(`/workspace/${name}`);
      reply?.resolve();
      await reply?.promise;
    });
    expect(scopes.openDraft).toHaveBeenCalledTimes(opens);
  }
  const creates = scopes.addProject.mock.calls.map(([command]) => command);
  expect(creates.map((command) => [command?.environmentId, command?.input.workspaceRoot])).toEqual([
    [environmentId, "/workspace/next"],
    [environmentId, "/workspace/right"],
  ]);
  const opened = creates.find(
    (command) => command?.input.workspaceRoot === `/workspace/${row.opens}`,
  );
  expect(scopes.openDraft).toHaveBeenLastCalledWith(
    expect.objectContaining({ environmentId, projectId: opened?.input.projectId }),
    // SCIENT-FORK: Scient passes the opening's navigation claim.
    expect.anything(),
  );
});

// SCIENT-FORK:START — the same reuse applies when the add picks a draft's project.
it.each([
  { replies: ["next", "right"], picked: ["next", "next"] },
  { replies: ["right", "next"], picked: ["original", "next"] },
] as const)("picks the resubmitted folder for the draft when replies arrive %j", async (row) => {
  setup();
  const draftId = DraftId.make("draft-adding-resubmitted");
  const store = useComposerDraftStore.getState();
  store.setProjectDraftThreadId(
    scopeProjectRef(environmentId, ProjectId.make("original")),
    draftId,
  );
  store.setPrompt(draftId, "Keep this draft");
  const pending = new Map<string, PromiseWithResolvers<void>>();
  scopes.addProject.mockImplementation(async (command) => {
    if (!command) throw new Error("Missing create command");
    const reply = Promise.withResolvers<void>();
    pending.set(command.input.workspaceRoot, reply);
    await reply.promise;
    return { _tag: "Success", value: project(command.input.workspaceRoot.split("/").at(-1)!) };
  });
  try {
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);
    await submitProjectAdd("Local folder", "/workspace/next", draftId);
    for (const name of ["right", "next"]) {
      await page.getByRole("combobox").fill(`/workspace/${name}`);
      await userEvent.keyboard("{Enter}");
    }
    for (const [index, name] of row.replies.entries()) {
      await act(async () => {
        const reply = pending.get(`/workspace/${name}`);
        reply?.resolve();
        await reply?.promise;
      });
      expect(store.getDraftSession(draftId)?.projectId).toBe(row.picked[index]);
    }
    expect(scopes.addProject).toHaveBeenCalledTimes(2);
  } finally {
    store.clearDraftThread(draftId);
  }
});

it("keeps the view the user went back to when a folder add finishes late", async () => {
  setup();
  await using _screen = await render(<CommandPalette>{null}</CommandPalette>);
  const finish = await startLateProjectAdd("Local folder", "/workspace/existing");
  await page.getByRole("combobox").fill("");
  await userEvent.keyboard("{Backspace}");
  await expect.element(page.getByText("Git URL", { exact: true })).toBeVisible();

  await finish();
  expect(page.getByTestId("command-palette").element()).toHaveAttribute("data-open");
  expect(page.getByText("Git URL", { exact: true }).element()).toBeVisible();
});

// SCIENT-FORK:END

it("keeps a reopened palette open after a late folder pick", async () => {
  setup();
  const picked = Promise.withResolvers<string>();
  const pickFolder = vi.fn(() => picked.promise);
  using _bridge = stubGlobal("desktopBridge", {
    getWslState: async () => null,
    pickFolder,
  });
  await using _screen = await render(<CommandPalette>{null}</CommandPalette>);
  await act(() => openCommandPalette({ open: "add-project" }));
  await page.getByText("Local folder", { exact: true }).click();
  const search = page.getByRole("combobox");
  page
    .getByRole("button", { name: /^Open in / })
    .element()
    .focus();
  await userEvent.keyboard("{Enter}");
  expect(pickFolder).toHaveBeenCalledOnce();
  await userEvent.keyboard("{Escape}");
  await expect.element(search).not.toBeInTheDocument();
  await act(() => openCommandPalette());
  await search.fill("another search");

  await act(async () => {
    picked.resolve("/workspace/picked");
    await picked.promise;
  });
  expect(scopes.addProject).not.toHaveBeenCalled();
  expect(scopes.openDraft).not.toHaveBeenCalled();
  expect(page.getByTestId("command-palette").element()).toHaveAttribute("data-open");
  expect(search.element()).toHaveValue("another search");
});
