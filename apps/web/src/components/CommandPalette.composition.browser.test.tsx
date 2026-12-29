// SCIENT-FORK: exercise the project dialog with its actual layout and backdrop.
import "~/index.css";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { DEFAULT_RESOLVED_KEYBINDINGS } from "@t3tools/shared/keybindings";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { act, render, stubGlobal } from "../../test/render";
import { CommandPalette } from "./CommandPaletteHost";
import { toastManager } from "./ui/toast";
import { openCommandPalette } from "../commandPaletteBus";
// SCIENT-FORK:START — the move-to-folder palette for the literal-folder cases below.
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { dispatchCommandPalette } from "../commandPaletteStore";
// SCIENT-FORK:END
// SCIENT-FORK: the draft store backs the resubmitted-folder case below.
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
  // SCIENT-FORK: a desktop-local primary offers the file manager when moving a thread's folder.
  localTarget: undefined as unknown,
  scientProjectsRoot: undefined as string | undefined,
  projects: [] as EnvironmentProject[],
  // SCIENT-FORK: Scient resolves the initial folder from the reply's parentPath.
  browse: vi
    .fn()
    .mockResolvedValue({ _tag: "Success", value: { parentPath: "/workspace/", entries: [] } }),
  promote: vi.fn(),
  remoteProviders: [] as ServerProvider[],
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
  scopes.scientProjectsRoot = undefined;
  scopes.denied = deniedScope;
  scopes.sourceControl = sourceControl;
  scopes.hasRemote = false;
  scopes.projects = [];
  scopes.remoteProviders = [];
  scopes.browse.mockClear();
  scopes.promote.mockReset().mockResolvedValue(createdProject);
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
// SCIENT-FORK:START — Scient's analytics view hook.
vi.mock("../scient/analytics/client", async (original) => ({
  ...(await original<typeof import("../scient/analytics/client")>()),
  useScientAnalyticsView: () => {},
}));
// SCIENT-FORK:END
vi.mock("./ProjectFavicon", async (original) => ({
  ...(await original<typeof import("./ProjectFavicon")>()),
  ProjectFavicon: () => null,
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
// SCIENT-FORK:START — Scient prepares a project before opening it.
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
// SCIENT-FORK:END
vi.mock("../hooks/useScratchProject", () => ({
  useScratchProject: () => ({
    scratchEnvironmentId: () => null,
    scratchWorkspaceRootFor: () => null,
  }),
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
    command === projectEnvironment.createFromThread
      ? scopes.promote
      : command === projectEnvironment.createNew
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
        // SCIENT-FORK: the move-to-folder picker case swaps in a desktop-local target.
        entry: { target: scopes.localTarget ?? { _tag: "PrimaryConnectionTarget" } },
        serverConfig: {
          environment: { platform: { os: "linux" }, capabilities: { projectCloneTracking: true } },
          settings: { addProjectBaseDirectory: "/workspace/" },
          newProjectsRoot: "/workspace/",
          scientProjectsRoot: scopes.scientProjectsRoot,
          scientProjectTransfers: true,
          providers: [],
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
                providers: scopes.remoteProviders,
              },
            },
          ]
        : []),
    ],
  }),
  usePrimaryEnvironmentId: () => "local",
  useEnvironmentProviders: () =>
    new Map([
      ["local", []],
      ["remote", scopes.remoteProviders],
    ]),
}));
vi.mock("../state/entities", async (original) => ({
  ...(await original<typeof import("../state/entities")>()),
  useProjects: () => scopes.projects,
  usePaletteThreadShells: () => [],
  readVisibleThreadShells: () => [],
  useHiddenThreadKeys: () => new Set(),
  useAnyEnvironmentHiding: () => false,
  useEnvironmentThreadRefs: () => [],
  useServerConfigs: () => new Map(),
  useProjectOrganizationEnvironmentIds: () => new Set(),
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

async function submitProjectAdd(source: string, input: string, draftId?: DraftId) {
  await act(() => openCommandPalette({ open: "add-project", ...(draftId && { draftId }) }));
  await page.getByText(source, { exact: true }).click();
  await page.getByRole("combobox").fill(input);
  await userEvent.keyboard("{Enter}");
}

const environmentId = EnvironmentId.make("local");
// SCIENT-FORK:START — projects for the resubmitted-folder case below.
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
// SCIENT-FORK:END

// SCIENT-FORK:START — New project and Open folder share the desktop picker.
it("opens the native folder picker at the detected Google Drive folder", async () => {
  setup();
  const driveRoot = "/Users/alex/Library/CloudStorage/GoogleDrive-Work";
  const pickFolder = vi.fn(async () => null);
  using _bridge = stubGlobal("desktopBridge", { getWslState: async () => null, pickFolder });
  await using _screen = await render(<CommandPalette>{null}</CommandPalette>);
  await act(() => openCommandPalette({ open: "add-project", projectAction: { driveRoot } }));
  await expect.poll(() => pickFolder.mock.calls.length).toBe(1);
  expect(pickFolder).toHaveBeenCalledWith(
    expect.objectContaining({ initialPath: expect.stringContaining(driveRoot) }),
  );
  expect(scopes.addProject).not.toHaveBeenCalled();
});

it("shows the local example and opens the existing folder picker without creating a project", async () => {
  setup();
  scopes.scientProjectsRoot = "/Users/yaacov/Scient Projects";
  const pickFolder = vi.fn(async () => null);
  using _bridge = stubGlobal("desktopBridge", {
    getWslState: async () => null,
    pickFolder,
  });
  await using _screen = await render(<CommandPalette>{null}</CommandPalette>);
  await act(() => openCommandPalette({ open: "add-project", projectAction: "create" }));
  const title = page.getByRole("textbox", { name: "Name your project" });
  await expect.element(title).toHaveAttribute("placeholder", "e.g. Yaacov’s Next Big Idea");
  await title.fill("My work");
  await page.getByRole("button", { name: "Change location" }).click();
  await expect.poll(() => pickFolder.mock.calls.length).toBe(1);
  pickFolder.mockClear();
  await page.getByRole("button", { name: "Open an existing folder" }).click();
  await expect.poll(() => pickFolder.mock.calls.length).toBe(1);
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect.element(title).toHaveValue("My work");
  expect(scopes.addProject).not.toHaveBeenCalled();
  expect(scopes.createNewProject).not.toHaveBeenCalled();
});
// SCIENT-FORK:END

// SCIENT-FORK:START — reuse the private palette harness to verify the transfer destination.
it("explains a transfer request on an older server without creating a project", async () => {
  setup();
  using toast = vi.spyOn(toastManager, "add");
  await using _screen = await render(<CommandPalette>{null}</CommandPalette>);
  await act(() =>
    openCommandPalette({
      open: "add-project",
      projectAction: { zipPath: "/tmp/course.zip", name: "Course" },
    }),
  );
  await vi.waitFor(() =>
    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "error",
        title: expect.stringContaining("Update Scient"),
      }),
    ),
  );
  expect(scopes.createNewProject).not.toHaveBeenCalled();
});

it("suggests a safe name for a Scratch transfer and keeps the same conversation", async () => {
  setup();
  scopes.scientProjectsRoot = "/Users/Alex/Scient Projects";
  await using _screen = await render(<CommandPalette>{null}</CommandPalette>);
  await act(() =>
    openCommandPalette({
      open: "add-project",
      projectAction: { promote: threadRef, name: "Exam/notes?" },
    }),
  );
  const title = page.getByRole("textbox", { name: "Name your project" });
  await expect.element(title).toHaveValue("Exam notes");
  await expect
    .element(page.getByRole("button", { name: "Open an existing folder" }))
    .not.toBeInTheDocument();
  await page.getByText("Study", { exact: true }).click();
  await page.getByRole("button", { name: "Create project", exact: true }).click();
  await expect.poll(() => scopes.promote.mock.calls.length).toBe(1);
  expect(scopes.promote).toHaveBeenCalledWith({
    environmentId,
    input: {
      threadId: threadRef.threadId,
      destination: { name: "Exam notes", startingPoint: "study" },
    },
  });
  expect(scopes.openDraft).not.toHaveBeenCalled();
  expect(scopes.createNewProject).not.toHaveBeenCalled();
});
// SCIENT-FORK:END

it("rejects a picked POSIX folder whose name ends in a space instead of adding its sibling", async () => {
  setup();
  scopes.projects = [
    {
      id: ProjectId.make("demo"),
      environmentId,
      title: "demo",
      workspaceRoot: "/workspace/demo",
      defaultModelSelection: null,
      scripts: [],
      createdAt: "2026-12-13T00:00:00.000Z",
      updatedAt: "2026-12-13T00:00:00.000Z",
    },
  ];
  const pickFolder = vi.fn(async () => "/workspace/demo ");
  using _bridge = stubGlobal("desktopBridge", {
    getWslState: async () => null,
    pickFolder,
  });
  await using _screen = await render(<CommandPalette>{null}</CommandPalette>);
  using toast = vi.spyOn(toastManager, "add");
  await act(() => openCommandPalette({ open: "add-project" }));
  await page.getByText("Open folder", { exact: true }).click();
  await expect.poll(() => pickFolder.mock.calls.length).toBe(1);

  await vi.waitFor(() =>
    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "error",
        description:
          "This folder's name ends in whitespace, which project paths cannot keep. Rename the folder, then choose it again.",
      }),
    ),
  );
  expect(scopes.addProject).not.toHaveBeenCalled();
  expect(scopes.openDraft).not.toHaveBeenCalled();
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
  await submitProjectAdd("Open folder", `/workspace/${first}`);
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
    await submitProjectAdd("Open folder", "/workspace/next", draftId);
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
// SCIENT-FORK:END

// SCIENT-FORK:START — moving a thread keeps a folder name's trailing whitespace instead of
// sending its sibling.
const threadRef = { environmentId, threadId: ThreadId.make("thread-moving") };

async function openMoveToFolder() {
  await act(() =>
    dispatchCommandPalette({
      _tag: "OpenWorkspaceFolder",
      target: { thread: threadRef, mode: "directory" },
    }),
  );
}

const expectLiteralFolderMove = () =>
  vi.waitFor(() =>
    expect(scopes.moveWorkspace).toHaveBeenCalledWith({
      environmentId,
      input: {
        threadId: threadRef.threadId,
        target: { type: "directory", path: "/workspace/demo " },
      },
    }),
  );

// A picker may append a separator; the move drops it and keeps the space.
it.each(["/workspace/demo ", "/workspace/demo /"])(
  "moves a thread to the picked POSIX folder %j, not its sibling",
  async (picked) => {
    setup();
    scopes.localTarget = { _tag: "BearerConnectionTarget", connectionId: "local:primary" };
    try {
      using _bridge = stubGlobal("desktopBridge", {
        getWslState: async () => null,
        pickFolder: async () => picked,
      });
      await using _screen = await render(<CommandPalette>{null}</CommandPalette>);
      await openMoveToFolder();
      await act(() =>
        (page.getByRole("button", { name: /Open in/ }).element() as HTMLButtonElement).click(),
      );

      await expectLiteralFolderMove();
      expect(scopes.moveWorkspace).toHaveBeenCalledTimes(1);
    } finally {
      scopes.localTarget = undefined;
    }
  },
);

it("moves a thread to a typed POSIX folder whose name ends in a space, not its sibling", async () => {
  setup();
  await using _screen = await render(<CommandPalette>{null}</CommandPalette>);
  await openMoveToFolder();
  await page.getByRole("combobox").fill("/workspace/demo ");
  await userEvent.keyboard("{Enter}");

  await expectLiteralFolderMove();
  expect(scopes.moveWorkspace).toHaveBeenCalledTimes(1);
});
// SCIENT-FORK:END

it("starts a grouped project's thread on the checkout whose machine has a usable provider", async () => {
  setup();
  scopes.hasRemote = true;
  scopes.remoteProviders = [
    {
      instanceId: ProviderInstanceId.make("codex"),
      driver: ProviderDriverKind.make("codex"),
      enabled: true,
      installed: true,
      version: "1.0.0",
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-12-13T00:00:00.000Z",
      models: [],
      slashCommands: [],
      skills: [],
    },
  ];
  const checkout = {
    id: ProjectId.make("demo-local"),
    environmentId,
    title: "demo",
    workspaceRoot: "/workspace/demo",
    repositoryIdentity: {
      canonicalKey: "github.com/example/demo",
      locator: {
        source: "git-remote",
        remoteName: "origin",
        remoteUrl: "https://github.com/example/demo.git",
      },
    },
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-12-13T00:00:00.000Z",
    updatedAt: "2026-12-13T00:00:00.000Z",
  } satisfies EnvironmentProject;
  const usable = {
    ...checkout,
    id: ProjectId.make("demo-remote"),
    environmentId: EnvironmentId.make("remote"),
    workspaceRoot: "/remote/demo",
  };
  scopes.projects = [checkout, usable];
  await using _screen = await render(<CommandPalette>{null}</CommandPalette>);
  await act(() => openCommandPalette({ open: "new-thread-in" }));
  await page.getByRole("option", { name: /demo/ }).click();

  await vi.waitFor(() => expect(scopes.openDraft).toHaveBeenCalledOnce());
  expect(scopes.openDraft).toHaveBeenCalledWith(scopeProjectRef(usable.environmentId, usable.id));
});
