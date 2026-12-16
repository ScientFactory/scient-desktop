import "~/index.css";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { useLocation } from "@tanstack/react-router";
import { Atom, AtomRegistry, AsyncResult } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";
import { ExtensionVisit } from "./extensionHistory";
import { CategoryPage, DiscoverPage } from "./DiscoverPages";
import { ProviderStorePage, ProviderStoreShelves } from "./ProviderStorePages";

const provider = (driver: string) => ({
  driver,
  instanceId: driver,
  installed: true,
  enabled: true,
  status: "ready",
  auth: { status: "authenticated", type: "chatgpt" },
  pluginHomes: { claude: "claude-home", codex: "codex-home" },
});
const scient = {
  ...provider("scient"),
  version: "0.1.3",
  usesClaudePlugins: true,
  usesCodexPlugins: true,
  usesCodexRemotePlugins: true,
};
const loading = Atom.make(false).pipe(Atom.keepAlive);
const ranking = Atom.make("old").pipe(Atom.keepAlive);
const initial = {
  reader: scient,
  marketplace: "openai-curated-remote",
  legacy: false,
  home: false,
  paging: false,
  empty: false,
  stale: false,
  catalogError: "",
};
let state = { ...initial };
function storeFixture() {
  const previous = state;
  state = { ...initial };
  const registry = AtomRegistry.make();
  return {
    registry,
    [Symbol.dispose]() {
      registry.dispose();
      state = previous;
    },
  };
}
vi.mock("./ExtensionsPage", async (original) => ({
  ...(await original<typeof import("./ExtensionsPage")>()),
  ExtensionsPage: ({ children }: { children: React.ReactNode }) => children,
  useExtensionsEnvironment: () => ({
    environmentId: "local",
    canWrite: true,
    catalogError: state.catalogError,
    catalog: useAtomValue(loading)
      ? null
      : {
          sections: state.home
            ? [
                {
                  category: "communication",
                  title: "Communication",
                  total: 4,
                  entries: ["one", "two", "three", "demo"].map((name) => ({
                    name,
                    title: name,
                    description: name,
                    remotes: [],
                    installable: false,
                  })),
                },
              ]
            : [],
        },
    providers: [
      provider("claudeAgent"),
      provider("codex"),
      provider("antigravity"),
      state.reader,
    ].map((agent) => (state.legacy ? { ...agent, pluginHomes: undefined } : agent)),
  }),
}));
vi.mock("../../state/query", async (original) => ({
  ...(await original<typeof import("../../state/query")>()),
  useEnvironmentQuery: () => ({ data: { entries: [], icons: {} } }),
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: () => vi.fn().mockResolvedValue({ _tag: "Success" }),
}));
vi.mock("./AccountServicePages", () => ({
  accountServicesFor: () =>
    state.home
      ? [
          { id: "gmail", name: "Gmail", stores: { antigravity: "gmail@official" } },
          {
            id: "calendar",
            name: "Calendar",
            stores: { antigravity: "calendar@official" },
            categoryPageOnly: ["communication"],
          },
        ]
      : [],
  AccountServiceItem: () => null,
}));
// A cached continuation keeps its response until the caller refreshes it.
const continuation = Atom.make(() =>
  AsyncResult.success(
    state.stale
      ? { entries: [], message: "Refresh to continue" }
      : {
          entries: [
            {
              kind: "shared",
              name: "second",
              displayName: "Second",
              apps: [],
              installed: false,
              id: "second@shared",
            },
          ],
        },
  ),
).pipe(Atom.keepAlive);
vi.mock("./extensionsState", async (original) => ({
  ...(await original<typeof import("./extensionsState")>()),
  extensionsDiscoverPage: () => Atom.make(null),
  actOnProviderPlugin: { permissionAtom: () => Atom.make(true) },
  extensionsProviderStorePage: ({
    input: { instanceId, cursor },
  }: {
    input: { instanceId: string; cursor?: string };
  }) => {
    if (state.empty) return Atom.make(AsyncResult.success({ entries: [] }));
    const kind = instanceId === "claudeAgent" ? "shared" : instanceId;
    const entry = {
      kind,
      name: "demo",
      displayName: "Demo",
      apps: [],
      installed: false,
      id: "demo@" + (kind === "codex" ? state.marketplace : kind),
    };
    if (state.paging && instanceId === "claudeAgent") {
      if (cursor === "second") return continuation;
      const name = cursor ?? "first";
      return Atom.make((get) =>
        AsyncResult.success({
          entries: [{ ...entry, name, displayName: name, id: name + "@shared" }],
          nextCursor: cursor ? undefined : get(ranking),
        }),
      );
    }
    const entries = state.home
      ? instanceId === "codex"
        ? [{ ...entry, id: "one@remote", name: "one", displayName: "One" }, entry]
        : instanceId === "antigravity"
          ? ["gmail", "calendar"].map((name) => ({
              ...entry,
              id: name + "@official",
              name,
              displayName: name,
            }))
          : []
      : instanceId === "scient"
        ? []
        : [entry];
    return Atom.make(AsyncResult.success({ entries }));
  },
}));

it("names each store separately from the agents that can use its displayed plugins", async () => {
  using _fixture = storeFixture();
  await using screen = await render(<ProviderStoreShelves />);
  const labels = () =>
    Array.from(screen.container.querySelectorAll("section"), (section) => [
      section.querySelector("h2")?.textContent,
      Array.from(
        section.querySelectorAll('[aria-label="Works with"] > span'),
        (tag) => tag.textContent,
      ),
    ]);
  const codex = ["Codex Store", ["Codex", "Scient Agent (some plugins)"]];
  expect(labels()).toEqual([
    ["Claude Code Marketplace", ["Claude", "Scient Agent"]],
    codex,
    ["Antigravity Marketplace", ["Antigravity"]],
  ]);
  expect(screen.container.querySelector('a[href$="/store/codex"]')).toBeTruthy();
  await screen.rerender(<ProviderStorePage instanceId="codex" />);
  expect(labels()).toEqual([codex]);

  for (const reader of [
    { ...scient, enabled: false },
    { ...scient, version: "0.1.2", usesCodexRemotePlugins: false },
    { ...scient, pluginHomes: { claude: "other", codex: "other" } },
  ]) {
    state.reader = reader;
    await screen.rerender(<ProviderStoreShelves />);
    expect(labels()).toEqual([
      ["Claude Code Marketplace", ["Claude"]],
      ["Codex Store", ["Codex"]],
      ["Antigravity Marketplace", ["Antigravity"]],
    ]);
  }
  state.reader = scient;
  state.marketplace = "openai-bundled";
  await screen.rerender(<ProviderStoreShelves query="demo" />);
  expect(labels()[1]).toEqual(["Codex Store", ["Codex"]]);
});

it("uses the same home fallback as plugin rows and distinguishes a directory from its remote shelf", async () => {
  using _fixture = storeFixture();
  state.legacy = true;
  state.reader = { ...scient, usesCodexRemotePlugins: false };
  await using screen = await render(<ProviderStorePage instanceId="codex" />);
  const readers = () => screen.container.querySelector('[aria-label="Works with"]')?.textContent;
  expect(readers()).toContain("Scient Agent (some plugins)");
  await screen.rerender(<ProviderStoreShelves />);
  const groups = screen.container.querySelectorAll('[aria-label="Works with"]');
  expect(groups[0]?.textContent).toContain("Scient Agent");
  expect(groups[1]?.textContent).toBe("Codex");
  await screen.rerender(<ProviderStorePage instanceId="claudeAgent" />);
  expect(readers()).toContain("Scient Agent");
  await screen.rerender(<ProviderStorePage instanceId="antigravity" />);
  expect(readers()).toBe("Antigravity");
});

it("keeps a category twin in the first marketplace and labels only the remaining rows", async () => {
  await using screen = await render(<CategoryPage category="code" />);
  expect(screen.container.querySelectorAll('[data-extension-row="Demo"]')).toHaveLength(1);
  const groups = screen.container.querySelectorAll('[aria-label="Works with"]');
  expect(groups).toHaveLength(1);
  expect(groups[0]?.textContent).toBe("ClaudeScient Agent");
});

it("keeps a marketplace suggestion when its catalog entry fell beyond the visible grid", async () => {
  using _fixture = storeFixture();
  state.home = true;
  await using screen = await render(<DiscoverPage kind="plugins" />);
  // One service and four connectors fill two rows, leaving Demo below the cut.
  const links = Array.from(
    screen.container.querySelectorAll('a[href*="/item/store/codex/"]'),
    (link) => link.getAttribute("href"),
  );
  expect(links).toHaveLength(1);
  expect(links[0]).toContain("demo");
  const ag = screen.container.querySelectorAll('a[href*="/item/store/antigravity/"]');
  expect(ag).toHaveLength(1);
  expect(ag[0]?.getAttribute("href")).toContain("calendar");
  const empty = screen.container.querySelector('a[href$="/store/claudeAgent"]')?.closest("section");
  expect(empty?.querySelector('[aria-label="Works with"]')?.textContent).toBe("ClaudeScient Agent");
});

it("waits for the home rows before showing suggestions that could duplicate them", async () => {
  using _fixture = storeFixture();
  state.home = true;
  const { registry } = _fixture;
  await act(() => registry.set(loading, true));
  await using screen = await render(
    <RegistryContext value={registry}>
      <DiscoverPage kind="plugins" />
    </RegistryContext>,
  );
  expect(screen.container.querySelectorAll('a[href*="/item/store/"]')).toHaveLength(0);
  await act(() => registry.set(loading, false));
  expect(screen.container.querySelectorAll('a[href*="/item/store/"]')).toHaveLength(2);
});

it("follows a refreshed first page's new cursor for already expanded results", async () => {
  using _fixture = storeFixture();
  state.paging = true;
  const { registry } = _fixture;
  await using screen = await render(
    <RegistryContext value={registry}>
      <ProviderStorePage instanceId="claudeAgent" />
    </RegistryContext>,
  );
  await userEvent.click(screen.getByRole("button", { name: "Load more" }));
  expect(screen.container.querySelector('[data-extension-row="old"]')).toBeTruthy();
  await act(() => registry.set(ranking, "new"));
  expect(screen.container.querySelector('[data-extension-row="old"]')).toBeNull();
  expect(screen.container.querySelector('[data-extension-row="new"]')).toBeTruthy();
});

it("refreshes a failed continuation even when the first page keeps the same cursor", async () => {
  using fixture = storeFixture();
  state.paging = true;
  state.stale = true;
  await act(() => fixture.registry.set(ranking, "second"));
  await using screen = await render(
    <RegistryContext value={fixture.registry}>
      <ProviderStorePage instanceId="claudeAgent" />
    </RegistryContext>,
  );
  await userEvent.click(screen.getByRole("button", { name: "Load more" }));
  expect(screen.container.textContent).toContain("Refresh to continue");
  state.stale = false;
  await userEvent.click(screen.getByRole("button", { name: "Refresh", exact: true }));
  await expect
    .poll(() => screen.container.querySelector('[data-extension-row="Second"]'))
    .toBeTruthy();
  expect(screen.container.textContent).not.toContain("Refresh to continue");
});

it("shows marketplace suggestions if the home catalog fails", async () => {
  using fixture = storeFixture();
  state.home = true;
  state.catalogError = "Catalog unavailable";
  await act(() => fixture.registry.set(loading, true));
  await using screen = await render(
    <RegistryContext value={fixture.registry}>
      <DiscoverPage kind="plugins" />
    </RegistryContext>,
  );
  expect(screen.container.textContent).toContain("Catalog unavailable");
  expect(screen.container.querySelectorAll('a[href*="/item/store/"]')).toHaveLength(4);
});

function StoreVisit() {
  const item = useLocation({ select: (location) => location.pathname.includes("/item/") });
  return (
    <ExtensionVisit environmentId="local">
      {item ? <div>Plugin detail</div> : <ProviderStorePage instanceId="claudeAgent" />}
    </ExtensionVisit>
  );
}

it("restores expanded store results using the current ranking after Back", async () => {
  using fixture = storeFixture();
  state.paging = true;
  await using screen = await render(
    <RegistryContext value={fixture.registry}>
      <StoreVisit />
    </RegistryContext>,
    { router: "/settings/extensions/store/claudeAgent" },
  );
  await userEvent.click(screen.getByRole("button", { name: "Load more" }));
  await userEvent.click(screen.getByRole("link", { name: "old", exact: true }));
  await vi.waitFor(() => expect(screen.container.textContent).toContain("Plugin detail"));
  await act(() => fixture.registry.set(ranking, "new"));
  screen.router!.history.back();
  await vi.waitFor(() =>
    expect(screen.container.querySelector('[data-extension-row="first"]')).toBeTruthy(),
  );
  expect(screen.container.querySelector('[data-extension-row="new"]')).toBeTruthy();
  expect(screen.container.querySelector('[data-extension-row="old"]')).toBeNull();
});

it("only reports an empty search after all sources have no matches", async () => {
  using fixture = storeFixture();
  state.empty = true;
  await using screen = await render(
    <RegistryContext.Provider value={fixture.registry}>
      <DiscoverPage kind="plugins" />
    </RegistryContext.Provider>,
  );
  const search = screen.getByRole("searchbox");
  await userEvent.fill(search, "zz-no-results");
  await expect.element(screen.getByText("No matching plugins.")).toBeVisible();
  await userEvent.clear(search);
  state.empty = false;
  await userEvent.fill(search, "demo");
  await expect
    .poll(() => screen.container.querySelectorAll('[data-extension-row="Demo"]').length)
    .toBeGreaterThan(0);
  expect(screen.container.innerText).not.toContain("No matching plugins.");
  expect(screen.container.textContent).not.toContain("No more matches.");
});
