import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { SidebarProvider } from "../../components/ui/sidebar";
import { TooltipProvider } from "../../components/ui/tooltip";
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
vi.mock("../../hooks/useScratchProject", () => ({
  useScratchProject: () => ({ scratchEnvironmentId: () => null }),
}));
vi.mock("../../hooks/useHandleNewThread", () => ({
  useNewThreadHandler: () => async () => null,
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
  await using _rail = await renderRail([]);
  const collections = page.getByRole("button", { name: "Collections" });
  await userEvent.hover(collections);
  // The button is named by its label, so this text is the hover label alone.
  await expect.element(page.getByText("Collections", { exact: true })).toBeVisible();
  await userEvent.click(collections);
  await userEvent.click(page.getByRole("menuitem", { name: "Sessions" }));
  // Sessions opens in a tab beside a chat, as the Library and Podcasts do.
  expect(navigate).not.toHaveBeenCalled();
});
