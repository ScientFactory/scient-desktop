import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";

import {
  selectActiveRightPanelSurface,
  selectThreadRightPanelState,
  useRightPanelStore,
} from "~/rightPanelStore";
import { render } from "../../../test/render";
import { SidebarProvider } from "../../components/ui/sidebar";
import { TooltipProvider } from "../../components/ui/tooltip";
import { scientPodcastSurface } from "../rightPanel/surfaces";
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
vi.mock("../../hooks/useHandleNewThread", () => ({
  useNewThreadHandler: () => async () => ({ threadId: "collection-thread" }),
}));

async function renderRail(hidden: readonly string[]) {
  const previous = localStorage.getItem(HIDDEN_ENTRIES_KEY);
  localStorage.setItem(HIDDEN_ENTRIES_KEY, JSON.stringify(hidden));
  navigate.mockClear();
  const screen = await render(
    <SidebarProvider>
      <TooltipProvider>
        <SidebarNavRail collapsed={false} />
      </TooltipProvider>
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

it("opens every project's podcasts in a full-width tab beside a new scratch chat", async () => {
  scratch.available = true;
  await using _rail = await renderRail([]);
  const collections = page.getByRole("button", { name: "Collections" });
  await userEvent.hover(collections);
  // The button is named by its label, so this text is the hover label alone.
  await expect.element(page.getByText("Collections", { exact: true })).toBeVisible();
  await userEvent.click(collections);
  await userEvent.click(page.getByRole("menuitem", { name: "Podcasts" }));
  const ref = scopeThreadRef(EnvironmentId.make("local"), ThreadId.make("collection-thread"));
  await expect
    .poll(() => selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, ref))
    .toEqual({ ...scientPodcastSurface, collection: "all" });
  expect(
    selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, ref).maximized,
  ).toBe(true);
  expect(navigate).not.toHaveBeenCalled();
});

it("keeps Sessions as its own page", async () => {
  scratch.available = true;
  await using _rail = await renderRail([]);
  await userEvent.click(page.getByRole("button", { name: "Sessions" }));
  expect(navigate).toHaveBeenCalledWith({ to: "/recordings" });
});
