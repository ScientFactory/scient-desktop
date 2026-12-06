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
import { scientRecordingsSurface } from "../rightPanel/surfaces";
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
  useNewThreadHandler: () => async () => ({ threadId: "sessions-thread" }),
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

it("leaves out the rail entries hidden in navigation settings", async () => {
  await using _rail = await renderRail(["pullRequests", "issues", "usage"]);
  await expect.element(page.getByRole("button", { name: "Settings" })).toBeVisible();
  expect(page.getByRole("button", { name: "Code review" }).query()).toBeNull();
  expect(page.getByRole("button", { name: "Usage" }).query()).toBeNull();
});

it("opens issues from Code review when pull requests are hidden", async () => {
  await using _rail = await renderRail(["pullRequests"]);
  await expect.element(page.getByRole("button", { name: "Usage" })).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Code review" }));
  expect(navigate).toHaveBeenCalledWith(expect.objectContaining({ to: "/issues" }));
});

it("names Collections on hover and opens Sessions as a tab, not a page", async () => {
  scratch.available = true;
  await using _rail = await renderRail([]);
  const collections = page.getByRole("button", { name: "Collections" });
  await userEvent.hover(collections);
  // The button is named by its label, so this text is the hover label alone.
  await expect.element(page.getByText("Collections", { exact: true })).toBeVisible();
  await userEvent.click(collections);
  await userEvent.click(page.getByRole("menuitem", { name: "Sessions" }));
  // Sessions opens in a full-width tab beside a new thread, as the Library and Podcasts do.
  const ref = scopeThreadRef(EnvironmentId.make("local"), ThreadId.make("sessions-thread"));
  await expect
    .poll(() => selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, ref))
    .toEqual(scientRecordingsSurface());
  expect(
    selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, ref).maximized,
  ).toBe(true);
  expect(navigate).not.toHaveBeenCalled();
});

it("opens the Sessions page when there is no scratch folder for the tab", async () => {
  scratch.available = false;
  await using _rail = await renderRail([]);
  await userEvent.click(page.getByRole("button", { name: "Collections" }));
  await userEvent.click(page.getByRole("menuitem", { name: "Sessions" }));
  expect(navigate).toHaveBeenCalledWith({ to: "/recordings" });
});
