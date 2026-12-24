import * as Atom from "effect/reactivity/Atom";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { it, expect, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { ProviderStoreShelves } from "./ProviderStorePages";

const state = vi.hoisted(() => ({
  provider: {
    driver: "codex",
    instanceId: "codex",
    enabled: true,
    installed: true,
    status: "ready",
    auth: { status: "authenticated", type: "chatgpt" },
  },
  installed: false,
}));
vi.mock("./ExtensionsPage", async (original) => ({
  ...(await original<typeof import("./ExtensionsPage")>()),
  useExtensionsEnvironment: () => ({ environmentId: "local", providers: [state.provider] }),
}));
vi.mock("../../state/query", async (original) => ({
  ...(await original<typeof import("../../state/query")>()),
  useEnvironmentQuery: () => ({ data: null }),
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));
vi.mock("./extensionsState", async (original) => ({
  ...(await original<typeof import("./extensionsState")>()),
  actOnProviderPlugin: { permissionAtom: () => Atom.make(true) },
  extensionsProviderStorePage: ({ input }: { input: { preview: boolean } }) => {
    // Codex excludes installed plugins from preview responses.
    const entry = {
      kind: "codex",
      apps: [],
      description: "Search articles",
      installed: state.installed,
      name: "papersearch",
      displayName: "Paper Search",
      id: "papersearch@demo",
    };
    return Atom.make(
      AsyncResult.success({ entries: input.preview && state.installed ? [] : [entry] }),
    );
  },
}));

it("keeps an installed Codex plugin in searches but off the home shelf", async () => {
  await using screen = await render(<ProviderStoreShelves query="paper" />);
  expect(screen.container.textContent).toContain("Paper Search");
  state.installed = true;
  await screen.rerender(<ProviderStoreShelves />);
  expect(screen.container.textContent).not.toContain("Paper Search");
  await screen.rerender(<ProviderStoreShelves query="paper" />);
  const match = screen.container.querySelector('[data-extension-row="Paper Search"]');
  expect(match?.textContent).toContain("Added");
  expect(match?.querySelector("a")?.getAttribute("href")).toContain("/item/store/codex/");
});
