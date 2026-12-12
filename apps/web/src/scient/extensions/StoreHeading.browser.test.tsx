import { Atom, AsyncResult } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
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
const state = { reader: scient, marketplace: "openai-curated-remote" };
vi.mock("./ExtensionsPage", async (original) => ({
  ...(await original<typeof import("./ExtensionsPage")>()),
  ExtensionsPage: ({ children }: { children: React.ReactNode }) => children,
  useExtensionsEnvironment: () => ({
    environmentId: "local",
    providers: [provider("claudeAgent"), provider("codex"), provider("antigravity"), state.reader],
  }),
}));
vi.mock("../../state/query", async (original) => ({
  ...(await original<typeof import("../../state/query")>()),
  useEnvironmentQuery: () => ({ data: null }),
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));
vi.mock("./extensionsState", async (original) => ({
  ...(await original<typeof import("./extensionsState")>()),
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
    return Atom.make(AsyncResult.success({ entries: instanceId === "scient" ? [] : [entry] }));
  },
}));

it("names each store separately from the agents that can use its displayed plugins", async () => {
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
