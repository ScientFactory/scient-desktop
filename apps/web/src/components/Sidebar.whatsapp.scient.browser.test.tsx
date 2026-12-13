import { DEFAULT_CLIENT_SETTINGS, EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import type { WhatsAppTalkStatus } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render";
import { makeThreadFixture } from "../test-fixtures";
import { useHandleNewThread } from "../hooks/useHandleNewThread";
import { __setClientSettingsForTests, getClientSettings } from "../hooks/useSettings";
import { useThreadRouteTarget } from "../hooks/useThreadRouteTarget";
import { useProjects, useQuietThreadShells } from "../state/entities";
import { useUiStateStore } from "../uiStateStore";
import type { Project } from "../types";
import Sidebar from "./Sidebar";
import { SidebarProvider } from "./ui/sidebar";

const mocks = vi.hoisted(() => ({
  status: null as WhatsAppTalkStatus | null,
  refresh: vi.fn(),
}));

vi.mock("../state/entities", { spy: true });
vi.mock("../hooks/useHandleNewThread", { spy: true });
vi.mock("../hooks/useThreadRouteTarget", { spy: true });
vi.mock("../commandPaletteBus", () => ({
  openCommandPalette: vi.fn(),
  isCommandPaletteOpen: () => false,
}));
vi.mock("./sidebar/SidebarChrome", () => ({
  SidebarChromeHeader: () => null,
  SidebarChromeFooter: () => null,
}));
vi.mock("../scient/extensions/whatsAppTalkState", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../scient/extensions/whatsAppTalkState")>()),
  useWhatsAppTalkStatus: (environmentId: EnvironmentId | null) => ({
    talk: environmentId ? mocks.status : null,
    refresh: mocks.refresh,
  }),
}));

const environmentId = EnvironmentId.make("local");

function project(id: string, title: string): Project {
  return {
    id: ProjectId.make(id),
    environmentId,
    title,
    workspaceRoot: `/projects/${id}`,
    repositoryIdentity: null,
    defaultModelSelection: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    scripts: [],
  };
}

const whatsapp = project("whatsapp", "WhatsApp");
const thesis = project("thesis", "Thesis");
const thread = (id: string, title: string, projectId: ProjectId, updatedAt: string) =>
  makeThreadFixture({
    environmentId,
    id: ThreadId.make(id),
    projectId,
    title,
    updatedAt,
  });
const threads = [
  thread("home", "Scient", whatsapp.id, "2026-12-12T09:00:00.000Z"),
  thread("lab", "Lab group", whatsapp.id, "2026-12-13T09:00:00.000Z"),
  thread("journal", "Journal club", whatsapp.id, "2026-12-13T08:00:00.000Z"),
  thread("ana", "Ana", whatsapp.id, "2026-12-13T10:00:00.000Z"),
  thread("review", "Literature review", whatsapp.id, "2026-12-13T11:00:00.000Z"),
  thread("methods", "Methods", thesis.id, "2026-12-13T12:00:00.000Z"),
];
const status: WhatsAppTalkStatus = {
  enabled: true,
  homeProjectId: whatsapp.id,
  conversations: [
    { threadId: ThreadId.make("home"), name: "Scient", kind: "home", chat: "home@g.us" },
    { threadId: ThreadId.make("lab"), name: "Lab group", kind: "group", chat: "lab@g.us" },
    { threadId: ThreadId.make("journal"), name: "Journal club", kind: "group", chat: "j@g.us" },
    { threadId: ThreadId.make("ana"), name: "Ana", kind: "direct", chat: "ana@s.whatsapp.net" },
  ],
  threadIds: [],
  notify: true,
  threads: [],
  chats: [],
};

async function showSidebar(scope: readonly Project[]) {
  const stack = new AsyncDisposableStack();
  const previousSettings = getClientSettings();
  stack.defer(() => __setClientSettingsForTests(previousSettings));
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
  const previousScope = useUiStateStore.getState().sidebarProjectScopeKeys;
  useUiStateStore
    .getState()
    .setSidebarProjectScopeKeys(scope.map((p) => `local:${p.workspaceRoot}`));
  stack.defer(() => useUiStateStore.getState().setSidebarProjectScopeKeys(previousScope));
  vi.mocked(useProjects).mockReturnValue([whatsapp, thesis]);
  vi.mocked(useQuietThreadShells).mockReturnValue(threads);
  vi.mocked(useThreadRouteTarget).mockReturnValue(null);
  vi.mocked(useHandleNewThread).mockReturnValue({
    activeDraftThread: null,
    activeThread: null,
    defaultProjectRef: null,
    defaultProjectFallbackReady: true,
    handleNewThread: vi.fn(),
    routeDraftId: null,
    routeThreadRef: null,
  });
  stack.defer(() => {
    vi.mocked(useProjects).mockReset();
    vi.mocked(useQuietThreadShells).mockReset();
    vi.mocked(useThreadRouteTarget).mockReset();
    vi.mocked(useHandleNewThread).mockReset();
  });
  stack.use(
    await render(
      <SidebarProvider>
        <div className="flex h-[640px] w-72 min-w-0 flex-col overflow-hidden">
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </div>
      </SidebarProvider>,
    ),
  );
  return stack;
}

const listed = () =>
  [...document.querySelectorAll("[data-testid=whatsapp-sidebar] > *")].map((row) =>
    row.textContent?.trim(),
  );

describe("WhatsApp project sidebar", () => {
  it("groups the WhatsApp project's chats with home pinned first", async () => {
    mocks.status = status;
    mocks.refresh.mockClear();
    await using _sidebar = await showSidebar([whatsapp]);
    await expect.poll(() => document.querySelector("[data-testid=whatsapp-sidebar]")).toBeTruthy();
    const rows = listed();
    const at = (text: string) => rows.findIndex((row) => row?.includes(text));
    expect(at("Scient")).toBe(0);
    expect(at("Groups")).toBeLessThan(at("Lab group"));
    expect(at("Lab group")).toBeLessThan(at("Journal club"));
    expect(at("Journal club")).toBeLessThan(at("Direct"));
    expect(at("Direct")).toBeLessThan(at("Ana"));
    expect(at("Other threads")).toBeLessThan(at("Literature review"));
    expect(rows.some((row) => row?.includes("Methods"))).toBe(false);
    // A thread the status does not name asks the server once whether it is a new chat.
    await expect.poll(() => mocks.refresh.mock.calls.length).toBe(1);
  });

  it("keeps the normal sidebar for other projects and when Talk is off", async () => {
    mocks.status = status;
    {
      await using _sidebar = await showSidebar([thesis]);
      await expect.poll(() => document.body.textContent).toContain("Methods");
      expect(document.querySelector("[data-testid=whatsapp-sidebar]")).toBeNull();
    }
    mocks.status = { ...status, enabled: false };
    await using _sidebar = await showSidebar([whatsapp]);
    await expect.poll(() => document.body.textContent).toContain("Lab group");
    expect(document.querySelector("[data-testid=whatsapp-sidebar]")).toBeNull();
  });
});
