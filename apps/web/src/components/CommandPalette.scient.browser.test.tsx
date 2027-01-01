import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { DEFAULT_RESOLVED_KEYBINDINGS } from "@t3tools/shared/keybindings";
import { DEFAULT_CLIENT_SETTINGS, DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { act, render } from "../../test/render";
import { CommandPalette } from "./CommandPaletteHost";
import { openCommandPalette } from "../commandPaletteBus";
import { primaryServerKeybindingsAtom } from "../state/server";

import "~/index.css";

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
vi.mock("../hooks/useScratchProject", () => ({
  useScratchProject: () => ({ scratchEnvironmentId: () => null }),
}));
vi.mock("../hooks/useNewProject", () => ({ useNewProject: () => async () => undefined }));
vi.mock("../hooks/useHandleNewThread", () => ({
  useHandleNewThread: () => ({
    activeDraftThread: null,
    activeThread: null,
    defaultProjectRef: null,
    handleNewThread: async () => undefined,
  }),
  useNewThreadHandler: () => async () => undefined,
}));
vi.mock("../hooks/useOpenPanelPullRequestUrl", () => ({ useOpenPanelPullRequestUrl: () => null }));
vi.mock("../connection/useDesktopLocalBootstraps", () => ({ useDesktopLocalBootstraps: () => [] }));
const dispatch = vi.hoisted(() =>
  vi.fn(async () => ({
    _tag: "Success",
    value: { projectId: "cloned" },
  })),
);
vi.mock("../state/use-atom-command", () => ({
  useAtomCommand: () => dispatch,
}));
vi.mock("../state/use-atom-query-runner", () => ({
  useAtomQueryRunner: () => async () => ({
    _tag: "Success",
    value: { parentPath: "/workspace/", entries: [] },
  }),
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
          settings: { ...DEFAULT_SERVER_SETTINGS, addProjectBaseDirectory: "/workspace/" },
        },
      },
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
  waitForProject: async () => undefined,
}));
vi.mock("../state/queries", async (original) => ({
  ...(await original<typeof import("../state/queries")>()),
  useThreadSearch: (_environmentIds: unknown, query: string) => ({
    matches: [],
    query,
    isPending: false,
  }),
}));
vi.mock("../state/session", async (original) => ({
  ...(await original<typeof import("../state/session")>()),
  useEnvironmentScope: () => true,
  readEnvironmentScope: () => true,
}));
vi.mock("../state/filesystem", async (original) => ({
  ...(await original<typeof import("../state/filesystem")>()),
  useFilesystemReadAccess: () => ({ canReadFiles: true, isPending: false, error: null }),
}));
const discovery = vi.hoisted(() => ({ requests: 0, atom: { sourceControlDiscovery: true } }));
vi.mock("../state/sourceControl", async (original) => {
  const actual = await original<typeof import("../state/sourceControl")>();
  return {
    ...actual,
    sourceControlEnvironment: {
      ...actual.sourceControlEnvironment,
      discovery: () => {
        discovery.requests += 1;
        return discovery.atom;
      },
    },
  };
});
vi.mock("../state/query", async (original) => ({
  ...(await original<typeof import("../state/query")>()),
  useEnvironmentQuery: (atom: unknown) =>
    atom === discovery.atom
      ? { data: null, isPending: true, isLoading: true }
      : { data: undefined, isLoading: false },
}));
vi.mock("./settings/useAvailableSettingsSearchItems", () => ({
  useAvailableSettingsSearchItems: () => [],
}));

it("keeps Backspace in the clone path and exposes the Back button to the keyboard", async () => {
  await using _screen = await render(<CommandPalette>{null}</CommandPalette>);
  await act(() => openCommandPalette({ open: "add-project" }));
  await page.getByText("Git URL", { exact: true }).click();
  const input = page.getByRole("combobox");
  await input.fill("https://example.com/team/project.git");
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByText("Create & Clone")).toBeVisible();
  await input.fill("/");
  await userEvent.keyboard("{Backspace}{Backspace}{Backspace}");
  await expect.element(input).toHaveValue("");
  await expect.element(page.getByText("Select where to clone")).toBeVisible();
  await expect.element(page.getByText("Repository", { exact: true })).toBeVisible();

  const back = page.getByRole("button", { name: "Back", exact: true });
  await expect.element(back).toBeVisible();
  await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
  await expect.element(back).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByText("Git URL", { exact: true })).toBeVisible();
  await expect.element(input).toHaveFocus();
});

it("waits for a fresh Enter before cloning into the proposed folder", async () => {
  await using _screen = await render(<CommandPalette>{null}</CommandPalette>);
  await act(() => openCommandPalette({ open: "add-project" }));
  await page.getByText("Git URL", { exact: true }).click();
  const input = page.getByRole("combobox");
  await input.fill("https://example.com/team/project.git");
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByText("Create & Clone")).toBeVisible();
  await expect.element(input).toHaveFocus();
  dispatch.mockClear();
  for (const flags of [{ isComposing: true }, { repeat: true }]) {
    await act(() => {
      input
        .element()
        .dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...flags }),
        );
    });
    expect(dispatch).not.toHaveBeenCalled();
  }
  await input.fill("/workspace/edited");
  await userEvent.keyboard("{Enter}");
  expect(dispatch).toHaveBeenCalledTimes(1);
  expect(dispatch).toHaveBeenCalledWith(
    expect.objectContaining({
      input: expect.objectContaining({
        destinationPath: "/workspace/edited",
        remoteUrl: "https://example.com/team/project.git",
      }),
    }),
  );
});
