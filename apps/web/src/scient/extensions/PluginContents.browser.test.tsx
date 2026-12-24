import "~/index.css";
import { page } from "vite-plus/test/browser";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { it, expect, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { PluginContents } from "./PluginContents";

const state = vi.hoisted(() => ({
  inspect: vi.fn(),
  skill: false,
  signIn: vi.fn(),
  canWrite: true,
}));
vi.mock("./ExtensionsPage", async (original) => ({
  ...(await original<typeof import("./ExtensionsPage")>()),
  useExtensionsEnvironment: () => ({ environmentId: "local", canWrite: state.canWrite }),
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => state.inspect }));
vi.mock("../skills/composerSkills", () => ({ useTryComposerSkill: () => undefined }));
vi.mock("./AddLocalConnectorDialog", () => ({
  AddLocalConnectorDialog: ({ inspectedSkill }: { inspectedSkill: { kind: string } }) => (
    <span>Review {inspectedSkill.kind}</span>
  ),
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
    data: {
      instructions: "Check tables",
      apps: [],
      skills: state.skill
        ? [
            {
              name: "tables",
              id: "model",
              path: "/demo/SKILL.md",
              documentAvailable: true,
              description: "Check tables",
            },
          ]
        : [],
      agents: [],
      commands: [],
      mcpServers: [{ name: "library" }],
    },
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

it("only inspects the Antigravity skill after an explicit request and opens review before copying", async () => {
  state.skill = true;
  state.inspect.mockResolvedValue({ _tag: "Success", value: { kind: "skills" } });
  const instanceId = ProviderInstanceId.make("antigravity");
  const provider = {
    driver: ProviderDriverKind.make("antigravity"),
    instanceId,
    skills: [],
  } as unknown as ServerProvider;
  try {
    await using screen = await render(
      <PluginContents
        input={{ instanceId, pluginId: "demo" }}
        pluginName="Demo"
        provider={provider}
      />,
    );
    await screen.getByRole("button", { name: /Check tables/ }).click();
    await page.getByRole("button", { name: /More for/ }).click();
    expect(state.inspect).not.toHaveBeenCalled();
    await page.getByText("Add to my skills…").click();
    await expect.element(screen.getByText("Review skills")).toBeVisible();
    expect(state.inspect).toHaveBeenCalledExactlyOnceWith({
      environmentId: "local",
      input: { source: { type: "path", path: "/demo/SKILL.md" } },
    });
  } finally {
    state.skill = false;
  }
});
