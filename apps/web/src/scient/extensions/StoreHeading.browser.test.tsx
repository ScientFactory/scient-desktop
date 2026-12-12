import { Atom, AsyncResult } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { CategoryPage, DiscoverPage } from "./DiscoverPages";
import { ProviderStorePage, ProviderStoreShelves } from "./ProviderStorePages";

const provider = (driver: string) => ({
  driver,
  instanceId: driver,
  installed: true,
  enabled: true,
  status: "ready",
  pluginHomes: { claude: "claude-home", codex: "codex-home" },
});
const scient = {
  ...provider("scient"),
  version: "0.1.3",
  usesClaudePlugins: true,
  usesCodexPlugins: true,
  usesCodexRemotePlugins: true,
};
function storeFixture() {
  const previous = state;
  state = { reader: scient, marketplace: "openai-curated-remote", legacy: false, home: false };
  return {
    [Symbol.dispose]() {
      state = previous;
    },
  };
}
let state = { reader: scient, marketplace: "openai-curated-remote", legacy: false, home: false };
vi.mock("./ExtensionsPage", async (original) => ({
  ...(await original<typeof import("./ExtensionsPage")>()),
  ExtensionsPage: ({ children }: { children: React.ReactNode }) => children,
  useExtensionsEnvironment: () => ({
    environmentId: "local",
    catalog: {
      sections: state.home
        ? [
            {
              category: "communication",
              title: "Communication",
              total: 5,
              entries: ["one", "two", "three", "four", "demo"].map((name) => ({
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
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));
vi.mock("./AccountServicePages", () => ({
  accountServicesFor: () => [],
  AccountServiceItem: () => null,
}));
vi.mock("./extensionsState", async (original) => ({
  ...(await original<typeof import("./extensionsState")>()),
  extensionsDiscoverPage: () => Atom.make(null),
  actOnProviderPlugin: { permissionAtom: () => Atom.make(true) },
  extensionsProviderStorePage: ({ input: { instanceId } }: { input: { instanceId: string } }) => {
    const kind = instanceId === "claudeAgent" ? "shared" : instanceId;
    const entry = {
      kind,
      name: "demo",
      displayName: "Demo",
      apps: [],
      installed: false,
      id: "demo@" + (kind === "codex" ? state.marketplace : kind),
    };
    const entries = state.home
      ? instanceId === "codex"
        ? [{ ...entry, id: "one@remote", name: "one", displayName: "One" }, entry]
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
  // Five candidates fill two complete rows. Only the fifth belongs on the shelf.
  const links = Array.from(
    screen.container.querySelectorAll('a[href*="/item/store/codex/"]'),
    (link) => link.getAttribute("href"),
  );
  expect(links).toHaveLength(1);
  expect(links[0]).toContain("demo");
  expect(screen.container.querySelector('a[href$="/store/antigravity"]')).toBeTruthy();
});
