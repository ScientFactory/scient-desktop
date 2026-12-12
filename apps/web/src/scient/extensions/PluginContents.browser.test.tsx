import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import { it, expect, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { PluginContents } from "./PluginContents";

const state = vi.hoisted(() => ({ signIn: vi.fn(), canWrite: true }));
vi.mock("./ExtensionsPage", async (original) => ({
  ...(await original<typeof import("./ExtensionsPage")>()),
  useExtensionsEnvironment: () => ({ environmentId: "local", canWrite: state.canWrite }),
}));
vi.mock("./PluginKeys", () => ({ PluginKeys: () => null }));
vi.mock("./useWindowFocusRefresh", () => ({ useWindowFocusRefresh: () => {} }));
vi.mock("./extensionActions", async (original) => ({
  ...(await original<typeof import("./extensionActions")>()),
  useProviderServerActions: () => ({
    signIn: state.signIn,
    locked: false,
    feedback: { error: null, blockedSignInUrl: null },
  }),
}));
vi.mock("../../state/query", async (original) => ({
  ...(await original<typeof import("../../state/query")>()),
  useEnvironmentQuery: () => ({
    data: { apps: [], skills: [], agents: [], commands: [], mcpServers: [{ name: "library" }] },
  }),
}));

it("only offers recovery for the installed plugin's own live server", async () => {
  const instanceId = ProviderInstanceId.make("codex");
  const pluginId = "research@store";
  const provider: ServerProvider = {
    driver: ProviderDriverKind.make("codex"),
    instanceId,
    installed: true,
    enabled: true,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-11-14T00:00:00.000Z",
    models: [],
    skills: [],
    slashCommands: [],
    version: null,
  };
  const view = (owner = pluginId, cwd?: string, canStartSignIn = true) => (
    <PluginContents
      input={{ instanceId, pluginId, ...(cwd ? { cwd } : {}) }}
      pluginName="Research"
      provider={{
        ...provider,
        mcpServers: [{ name: "library", pluginId: owner, status: "needs-auth", canStartSignIn }],
      }}
    />
  );
  await using screen = await render(view());
  await screen.getByRole("button", { name: "Sign in", exact: true }).click();
  expect(state.signIn).toHaveBeenCalledOnce();
  for (const element of [
    view("other"),
    view(pluginId, "/workspace"),
    view(pluginId, undefined, false),
    <PluginContents
      key="store"
      input={{ instanceId, entryId: pluginId }}
      provider={provider}
      pluginName="Research"
      canConnectApps={false}
    />,
  ]) {
    await screen.rerender(element);
    expect(screen.container.querySelector("button")).toBeNull();
  }
  try {
    state.canWrite = false;
    await screen.rerender(view());
    expect(screen.container.querySelector("button")).toBeNull();
  } finally {
    state.canWrite = true;
  }
});
