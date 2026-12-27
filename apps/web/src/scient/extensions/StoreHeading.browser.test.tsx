import "~/index.css";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";
import { ProviderStorePage, ProviderStoreShelves } from "./ProviderStorePages";
import { CategoryPage, DiscoverPage } from "./DiscoverPages";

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
  search: false,
  emptyRegistryPage: false,
  telegram: false,
  /** A registry package that asks for a variable. */
  setup: false,
};
/** What adding that package leaves behind: the list follows it as it follows a real inventory. */
const connectors = Atom.make<ReadonlyArray<unknown>>([]);
const inventoryOf = (added: ReadonlyArray<unknown>) =>
  state.setup ? { connectors: added, plugins: [] } : undefined;
/** The connector a later search answer names on that package. */
const installedAs = Atom.make<string | undefined>(undefined);
/** A search for that package: rows follow the atom as they follow a real answer. */
function useSetupAnswer(scope: string | undefined) {
  const installedConnectorId = useAtomValue(installedAs);
  return scope === "registry"
    ? [
        {
          name: "io.example/notes",
          title: "Notes",
          categories: [],
          remotes: [],
          installable: true,
          localPackage: { environment: [{ name: "NOTES_TOKEN" }] },
          installedConnectorId,
        },
      ]
    : [];
}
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
    inventory: inventoryOf(useAtomValue(connectors)),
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
  useEnvironmentQuery: (input: { scope?: string } | null) => ({
    data: {
      ...(state.emptyRegistryPage && input?.scope === "registry" ? { nextCursor: "next" } : {}),
      icons: {},
      entries: state.setup
        ? useSetupAnswer(input?.scope)
        : state.telegram && input?.scope === "curated"
          ? ["scient.curated/telegram", "example.com/telegram"].map((name) => ({
              name,
              title: "Telegram",
              description: "Telegram",
              categories: ["communication"],
              remotes: [],
            }))
          : state.search && input?.scope && !(state.emptyRegistryPage && input.scope === "registry")
            ? (input.scope === "curated"
                ? ["Subject pick", "Citations", "Demo papers"]
                : ["Citations", ...Array.from({ length: 9 }, (_, index) => `Public ${index}`)]
              ).map((name) => ({
                name,
                title: name,
                description: name === "Subject pick" ? "" : "Demo",
                categories: [],
                remotes: [],
              }))
            : [],
    },
  }),
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: () => vi.fn().mockResolvedValue({ _tag: "Success" }),
}));
// The form's own steps are its tests'. Here its field stands for the step it has reached.
vi.mock("./AddConnectorDialog", () => ({
  AddConnectorDialog: ({ entry }: { entry: { title: string } }) => (
    <div role="dialog" aria-label={`Add ${entry.title}`}>
      <input aria-label="Step reached" />
    </div>
  ),
}));
vi.mock("./AccountServicePages", async (original) => {
  const real = await original<typeof import("./AccountServicePages")>();
  return {
    accountServicesFor: (...args: Parameters<typeof real.accountServicesFor>) =>
      state.telegram
        ? real.accountServicesFor(...args)
        : state.home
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
    AccountServiceItem: ({ service }: { service: { id: string } }) =>
      state.telegram ? <li>{service.id} options</li> : null,
  };
});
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
  extensionsDiscoverPage: ({ input }: { input: unknown }) => input,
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

it("lists ranked picks, then agents' stores, then a few public servers", async () => {
  using _fixture = storeFixture();
  state.search = true;
  await using screen = await render(<DiscoverPage kind="plugins" />);
  await userEvent.fill(screen.getByRole("searchbox", { name: "Search plugins" }), "demo");
  const rows = () =>
    [...screen.container.querySelectorAll("[data-extension-row]")].map((row) =>
      row.getAttribute("data-extension-row"),
    );
  await expect.poll(rows).toEqual([
    // The pick named for the search leads the one that only mentions it.
    "Demo papers",
    "Citations",
    // Found by its subject, not its words.
    "Subject pick",
    // One per store.
    "Demo",
    "Demo",
    "Demo",
    // A pick the registry also lists is not repeated.
    ...Array.from({ length: 6 }, (_, index) => `Public ${index}`),
  ]);
  const links = [...screen.container.querySelectorAll("h2 a")].map((link) =>
    link.getAttribute("href"),
  );
  // Each section opens in full with the same search.
  expect(links).toHaveLength(4);
  expect(links.every((href) => href?.includes("q=demo"))).toBe(true);
  expect(links.at(-1)).toContain("/settings/extensions/all");
});

it("still opens the registry when only its first page has nothing to show", async () => {
  using _fixture = storeFixture();
  state.search = true;
  state.emptyRegistryPage = true;
  await using screen = await render(<DiscoverPage kind="plugins" />);
  await userEvent.fill(screen.getByRole("searchbox", { name: "Search plugins" }), "demo");
  await expect
    .poll(() => screen.container.textContent)
    .toContain("Open the registry for more matches.");
  expect(screen.container.querySelector('a[href*="/settings/extensions/all"]')).toBeTruthy();
});

it("keeps a found package's setup form at its step while its row becomes its connector's", async () => {
  using fixture = storeFixture();
  state.setup = true;
  state.empty = true;
  const page = (
    <RegistryContext value={fixture.registry}>
      <DiscoverPage kind="plugins" />
    </RegistryContext>
  );
  await using screen = await render(page);
  await userEvent.fill(screen.getByRole("searchbox", { name: "Search plugins" }), "notes");
  await screen.getByRole("button", { name: "Connect Notes" }).click();
  const step = screen.getByRole("dialog", { name: "Add Notes" }).getByRole("textbox");
  await userEvent.fill(step, "checking");
  const rows = () => screen.container.querySelectorAll('[data-extension-row="Notes"]');
  // The list shows the new connector first, beside the package it came from.
  await act(() =>
    fixture.registry.set(connectors, [
      {
        connectorId: "con_notes0001",
        displayName: "Notes",
        serverName: "notes",
        url: "local:notes",
        auth: { type: "none" },
        status: "connected",
        enabled: true,
      },
    ]),
  );
  await expect.poll(() => rows().length).toBe(2);
  // Then the search names that connector on the package, and only the connector's row is left.
  await act(() => fixture.registry.set(installedAs, "con_notes0001"));
  await expect.poll(() => rows().length).toBe(1);
  expect(
    screen.container.querySelector<HTMLInputElement>('[aria-label="Step reached"]')?.value,
  ).toBe("checking");
});

it("shows Telegram once with both options and keeps an unrelated namesake", async () => {
  using fixture = storeFixture();
  state.telegram = true;
  state.empty = true;
  await using screen = await render(
    <RegistryContext value={fixture.registry}>
      <DiscoverPage kind="plugins" />
    </RegistryContext>,
  );
  await userEvent.fill(screen.getByRole("searchbox", { name: "Search plugins" }), "telegram");
  await expect.poll(() => screen.container.textContent).toContain("telegram options");
  const matches = screen.container.querySelector('ul[aria-label="Search results"]')!;
  expect(matches.children).toHaveLength(2);
  expect(matches.querySelector('a[href*="example.com"]')).toBeTruthy();
  expect(matches.querySelector('a[href*="scient.curated"]')).toBeNull();
});
