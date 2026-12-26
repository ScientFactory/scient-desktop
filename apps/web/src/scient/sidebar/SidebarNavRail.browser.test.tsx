import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { SidebarProvider } from "../../components/ui/sidebar";
import { AppTooltipTiming } from "../presentation/AppTooltipTiming";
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

it("opens the year recap from the rail", async () => {
  await using _rail = await renderRail([]);
  await userEvent.click(page.getByRole("button", { name: "Wrapped 2026" }));
  expect(navigate).toHaveBeenCalledWith({ to: "/wrapped" });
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
