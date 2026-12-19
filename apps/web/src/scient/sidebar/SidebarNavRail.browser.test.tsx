import { expect, it, vi } from "vite-plus/test";
import { commands, page, userEvent } from "vite-plus/test/browser";

import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";

import {
  selectActiveRightPanelSurface,
  selectThreadRightPanelState,
  useRightPanelStore,
} from "~/rightPanelStore";
import { act, fakeTimers, render } from "../../../test/render";
import { SidebarProvider } from "../../components/ui/sidebar";
import { APP_HOVER_DELAY_MS, AppTooltipTiming } from "../presentation/AppTooltipTiming";
import { scientPodcastSurface, scientRecordingsSurface } from "../rightPanel/surfaces";
import { SidebarNavRail } from "./SidebarNavRail";

const HIDDEN_ENTRIES_KEY = "t3code.hiddenNavigationEntries";
const navigate = vi.hoisted(() => vi.fn());

vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useNavigate: () => navigate,
}));
vi.mock("../../state/environments", async (original) => ({
  ...(await original<typeof import("../../state/environments")>()),
  usePullRequestsSupported: () => true,
  useIssuesSupported: () => true,
  usePrimaryEnvironmentId: () => null,
}));
vi.mock("../cloud/cloudConversationsAvailable", () => ({
  useCloudConversationsAvailable: () => false,
}));
vi.mock("../../components/clerk/T3ConnectSidebarSignIn", () => ({
  T3ConnectRailAccount: () => null,
}));
const accounts = vi.hoisted(() => ({ available: false }));
vi.mock("../accounts/defaultAccountsEnvironment", async () => {
  const { Atom } = await import("effect/reactivity");
  return { defaultAccountsEnvironmentIdAtom: Atom.make("remote") };
});
vi.mock("../accounts/accountsState", async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    accountsAvailability: (environmentId: string | null) =>
      Atom.make(environmentId === "remote" && accounts.available),
  };
});
const scratch = vi.hoisted(() => ({ available: false }));
vi.mock("../../hooks/useScratchProject", () => ({
  useScratchProject: () => ({
    scratchEnvironmentId: () => (scratch.available ? "local" : null),
    openScratchProject: async () => ({
      environmentId: "local",
      id: "scratch",
      workspaceRoot: "/scratch",
      title: "Scratch",
    }),
  }),
}));
vi.mock("../../state/session", async (original) => ({
  ...(await original<typeof import("../../state/session")>()),
  readPreparedConnection: () => ({}),
}));
const recorded = vi.hoisted((): unknown[] => []);
vi.mock("../analytics/client", async (original) => ({
  ...(await original<typeof import("../analytics/client")>()),
  useRecordScientAnalytics: () => (event: unknown) => recorded.push(event),
}));
vi.mock("../../hooks/useHandleNewThread", () => ({
  useNewThreadHandler: () => async () => ({ threadId: "collection-thread" }),
}));

async function renderRail(hidden: readonly string[]) {
  const previous = localStorage.getItem(HIDDEN_ENTRIES_KEY);
  localStorage.setItem(HIDDEN_ENTRIES_KEY, JSON.stringify(hidden));
  navigate.mockClear();
  const screen = await render(
    <SidebarProvider>
      <AppTooltipTiming>
        <SidebarNavRail collapsed={false} />
      </AppTooltipTiming>
    </SidebarProvider>,
  );
  return {
    async [Symbol.asyncDispose]() {
      await screen[Symbol.asyncDispose]();
      if (previous === null) localStorage.removeItem(HIDDEN_ENTRIES_KEY);
      else localStorage.setItem(HIDDEN_ENTRIES_KEY, previous);
    },
  };
}

it.each([
  { name: "Podcasts", surface: { ...scientPodcastSurface, collection: "all" } },
  { name: "Sessions", surface: scientRecordingsSurface() },
])("opens all $name in a full-width tab beside a scratch chat", async ({ name, surface }) => {
  scratch.available = true;
  await using _rail = await renderRail([]);
  const collections = page.getByRole("button", { name: "Collections" });
  const item = page.getByRole("menuitem", { name });
  {
    using _clock = fakeTimers();
    await userEvent.hover(collections);
    await act(() => vi.advanceTimersByTimeAsync(APP_HOVER_DELAY_MS));
    await expect.element(item).toBeVisible();
    // A quick click stays open in Base UI even without our pinning behavior.
    if (name === "Sessions") await act(() => vi.advanceTimersByTimeAsync(600));
  }
  if (name === "Sessions") {
    await userEvent.click(collections);
    await commands.resetPointer();
  }
  await userEvent.click(item);
  const ref = scopeThreadRef(EnvironmentId.make("local"), ThreadId.make("collection-thread"));
  await expect
    .poll(() => selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, ref))
    .toEqual(surface);
  expect(
    selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, ref).maximized,
  ).toBe(true);
  expect(navigate).not.toHaveBeenCalled();
});

it.each([true, false])("offers Accounts & secrets only when available: %s", async (available) => {
  accounts.available = available;
  await using _rail = await renderRail([]);
  await expect.element(page.getByRole("button", { name: "Extensions" })).toBeVisible();
  const button = page.getByRole("button", { name: "Accounts & secrets" });
  if (!available) {
    expect(button.query()).toBeNull();
    return;
  }
  await userEvent.click(button);
  expect(navigate).toHaveBeenCalledWith({ to: "/settings/accounts" });
});

it("keeps Sessions accessible without a scratch folder", async () => {
  scratch.available = false;
  await using _rail = await renderRail([]);
  await userEvent.click(page.getByRole("button", { name: "Collections" }));
  await userEvent.click(page.getByRole("menuitem", { name: "Sessions" }));
  expect(navigate).toHaveBeenCalledWith({ to: "/recordings" });
});

it("records each destination pressed by its stable key, never its label", async () => {
  accounts.available = true;
  recorded.length = 0;
  await using _rail = await renderRail([]);
  await userEvent.click(page.getByRole("button", { name: "Home" }));
  await userEvent.click(page.getByRole("button", { name: "Accounts & secrets" }));
  await userEvent.click(page.getByRole("button", { name: "Import conversation" }));
  expect(recorded).toEqual(
    ["home", "accounts", "import"].map((entry) => ({
      name: "sidebar.entry.opened",
      properties: { entry, sidebar: "expanded" },
    })),
  );
  expect(navigate).toHaveBeenCalledWith({ to: "/" });
});
