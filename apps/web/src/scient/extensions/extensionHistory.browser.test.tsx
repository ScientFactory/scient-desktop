import { createContext, startTransition, useContext, type ReactNode } from "react";
import { it, vi, expect } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Link,
  RouterProvider,
  useLocation,
} from "@tanstack/react-router";
import { render } from "../../../test/render";
import { AllServersPage } from "./DiscoverPages";
import { BackToList } from "./ExtensionsPage";
import { ExtensionVisit } from "./extensionHistory";

const HideFirst = createContext(false);
vi.mock("./ExtensionsPage", async (orig) => {
  const actual = await orig<typeof import("./ExtensionsPage")>();
  return {
    ...actual,
    useExtensionsEnvironment: () => ({ environmentId: "local" }),
    ExtensionsPage: ({ children }: { children: ReactNode }) => (
      <div data-settings-page-scroll="" style={{ height: 410, overflowY: "auto" }}>
        <ExtensionVisit environmentId="local">{children}</ExtensionVisit>
      </div>
    ),
  };
});
vi.mock("./extensionsState", async (orig) => ({
  ...(await orig<typeof import("./extensionsState")>()),
  extensionsDiscoverPage: ({ input }: { input: unknown }) => input,
}));
vi.mock("../../state/query", async (orig) => ({
  ...(await orig<typeof import("../../state/query")>()),
  useEnvironmentQuery: (input: { query?: string; cursor?: string }) => ({
    data: {
      entries: Array.from({ length: 10 }, (_, i) => ({
        name: (input.query || "Index") + " " + (i + (input.cursor ? 11 : 1)),
      })).slice(useContext(HideFirst) ? 1 : 0),
      nextCursor: input.cursor ? undefined : "second",
    },
  }),
}));
vi.mock("./ExtensionItems", () => ({
  EntryItem: ({ entry }: { entry: { name: string } }) => (
    <li style={{ height: 56 }} data-extension-row={entry.name}>
      <Link to="/settings/extensions/item/server/$" params={{ _splat: entry.name }}>
        {entry.name}
      </Link>
    </li>
  ),
}));
function Harness() {
  const path = useLocation({ select: (l) => l.pathname });
  return path.includes("/item/") ? (
    <ExtensionVisit environmentId="local">
      <BackToList fallback="/settings/extensions" fallbackLabel="Discover" />
    </ExtensionVisit>
  ) : (
    <AllServersPage />
  );
}
it("restores explicit search, extra results, scroll and focus", async () => {
  await using screen = await render(<Harness />, { router: "/settings/extensions/registry" });
  // Electron renders links using the public hash URL, while router locations are internal.
  screen.router!.history.createHref = (href: string) => "/index.html#" + href;
  const input = () => screen.container.querySelector("input")!;
  await userEvent.fill(input(), "Paper");
  await vi.waitFor(() => expect(screen.container.textContent).toContain("Paper 1"));
  const search = input();
  screen.router!.history.push("/settings/extensions/registry?kind=plugins");
  await vi.waitFor(() => expect(screen.router!.state.location.searchStr).toBe("?kind=plugins"));
  expect(input()).toBe(search);
  expect(search.value).toBe("Paper");
  await userEvent.click(screen.container.querySelector("li button")!);
  const link = () =>
    [...screen.container.querySelectorAll("a")].find((a) => a.textContent === "Paper 19");

  const scroller = () => screen.container.querySelector("[data-settings-page-scroll]")!;
  expect(link()?.getAttribute("href")).toContain("/index.html#/settings/");
  link()!.scrollIntoView({ block: "center" });
  const top = scroller().scrollTop;
  expect(top).toBeGreaterThan(0);
  await userEvent.click(link()!);
  const back = () => screen.container.querySelector("button");
  await vi.waitFor(() => expect(back()?.textContent).toContain("All MCP servers"));
  await userEvent.click(back()!);
  const restored = async () =>
    vi.waitFor(() => {
      expect(input()?.value).toBe("Paper");
      expect(link()).toBe(document.activeElement);
      expect(scroller().scrollTop).toBe(top);
    });
  await restored();
  screen.router!.history.forward();
  await vi.waitFor(() => expect(back()?.textContent).toContain("All MCP servers"));
  // Leave the restored list while the router still reports the item as its last resolved page.
  await vi.waitFor(() =>
    expect(screen.router!.state.resolvedLocation?.pathname).toContain("/item/"),
  );
  const pending = Promise.withResolvers<void>();
  startTransition(async () => {
    screen.router!.history.back();
    await pending.promise;
  });
  try {
    await restored();
    screen.router!.history.push("/settings/general");
  } finally {
    pending.resolve();
  }
  await vi.waitFor(() => expect(input()?.value).toBe(""));
  screen.router!.history.back();
  await vi.waitFor(() => expect(input()?.value).toBe("Paper"));
  expect(link()).toBeDefined();
  expect(link()).not.toBe(document.activeElement);
  screen.router!.history.push("/settings/extensions/registry?kind=plugins");
  await vi.waitFor(() => expect(input()?.value).toBe(""));
  expect(link()).toBeUndefined();
});

it("uses the fallback for an item opened directly", async () => {
  await using screen = await render(<Harness />, {
    router: "/settings/extensions/item/server/direct",
  });
  expect(screen.container.querySelector("a")?.textContent).toContain("Discover");
});

it("finds a late row after falling back to its neighbor, until the user takes over", async () => {
  const list = (hide: boolean) => (
    <HideFirst value={hide}>
      <Harness />
    </HideFirst>
  );
  await using screen = await render(list(false), { router: "/settings/extensions/registry" });
  const first = () => screen.container.querySelector<HTMLAnchorElement>("[data-extension-row] a")!;
  for (const cancel of [false, true]) {
    await userEvent.click(first());
    await vi.waitFor(() => expect(screen.container.querySelector("input")).toBeNull());
    await screen.rerender(list(true));
    screen.router!.history.back();
    await vi.waitFor(() => expect(document.activeElement?.textContent).toBe("Index 2"), {
      timeout: 4000,
    });
    const input = screen.container.querySelector("input")!;
    if (cancel) await userEvent.click(input);
    await screen.rerender(list(false));
    await vi.waitFor(() => expect(first()?.textContent).toBe("Index 1"));
    expect(document.activeElement).toBe(cancel ? input : first());
  }
});

it("keeps the list as the parent while an item route is loading", async () => {
  const root = createRootRoute();
  const list = createRoute({
    getParentRoute: () => root,
    path: "/settings/extensions/all",
    component: AllServersPage,
  });
  const pending = Promise.withResolvers<void>();
  const item = createRoute({
    getParentRoute: () => root,
    path: "/settings/extensions/item/server/$",
    loader: () => pending.promise,
    component: () => (
      <ExtensionVisit environmentId="local">
        <BackToList fallback="/settings/extensions/installed" fallbackLabel="Installed" />
      </ExtensionVisit>
    ),
  });
  const router = createRouter({
    routeTree: root.addChildren([list, item]),
    history: createMemoryHistory({ initialEntries: ["/settings/extensions/all"] }),
    defaultPreload: "intent",
  });
  await router.load();
  await using screen = await render(<RouterProvider router={router} />, { router: false });
  const row = () => screen.container.querySelector<HTMLAnchorElement>("[data-extension-row] a")!;
  await vi.waitFor(() => expect(row()).toBeTruthy());
  await userEvent.click(row());
  await vi.waitFor(() => expect(router.state.isLoading).toBe(true));
  pending.resolve();
  await vi.waitFor(() => expect(row()).toBeNull());
  expect(screen.container.querySelector("button")?.textContent).toBe("All MCP servers");
  await userEvent.click(screen.getByRole("button", { name: "All MCP servers" }));
  await vi.waitFor(() => expect(router.state.location.state.__TSR_index).toBe(0));
  await vi.waitFor(() => expect(document.activeElement).toBe(row()));
});
