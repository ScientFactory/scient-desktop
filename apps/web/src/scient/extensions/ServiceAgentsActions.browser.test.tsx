import "~/index.css";
import * as Cause from "effect/Cause";
import { AsyncResult, Atom } from "effect/reactivity";
import { createContext, useContext } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { ACCOUNT_SERVICES, type AccountService } from "./accountServices";
import { AccountServiceDetailPage } from "./AccountServicePages";
import { ProviderStoreDetailPage, ProviderStorePage } from "./ProviderStorePages";
import { ServiceAgents } from "./ServiceAgents";

const capture = ACCOUNT_SERVICES.find((service) => service.id === "capture")!;
const telegram = ACCOUNT_SERVICES.find((service) => service.id === "telegram")!;
const base = {
  enabled: true,
  installed: true,
  status: "ready",
  auth: { status: "authenticated" },
  plugins: [],
};
const codex = {
  ...base,
  driver: "codex",
  instanceId: "codex",
  displayName: "Codex",
  auth: { status: "authenticated", type: "chatgpt" },
  connection: {
    methods: ["codex_browser", "codex_device_code"],
    operation: null,
    canDisconnect: false,
    runtime: { actions: ["install"], target: "win32-x64", operation: null, source: "none" },
  },
};
const providers = [
  codex,
  {
    ...base,
    driver: "claudeAgent",
    instanceId: "claude",
    // A named instance, as people name a second Claude home.
    displayName: "Claude (research)",
    pluginHomes: { claude: "/h/claude" },
  },
  { ...base, driver: "antigravity", instanceId: "agy" },
  {
    ...base,
    driver: "scient",
    instanceId: "scient",
    displayName: "Scient Agent",
    version: "0.1.3",
    usesClaudePlugins: true,
    pluginHomes: { claude: "/h/claude" },
  },
];
const SharedListing = createContext(false);
const NeedsUpdate = createContext(false);
const entry = Atom.make(() => ({
  data: {
    icons: {},
    installed: false,
    kind: "antigravity",
    id: "kit@antigravity",
    displayName: "Kit",
    includes: [],
  },
}));
const Current = createContext<readonly unknown[]>(providers);
const Retained = createContext<readonly unknown[] | null>(null);
const manage = vi.fn(() => true);
vi.mock("../../state/session", async (orig) => ({
  ...(await orig<typeof import("../../state/session")>()),
  useEnvironmentScope: () => manage(),
}));
vi.mock("./ExtensionsPage", async (orig) => ({
  ...(await orig<typeof import("./ExtensionsPage")>()),
  ExtensionsPage: ({ children }: { children: import("react").ReactNode }) => children,
  useExtensionsEnvironment: () => {
    const current = useContext(Current);
    return {
      environmentId: "local",
      canWrite: true,
      providers: current,
      providerInventory: {
        phase: "ready",
        providers: useContext(Retained) ?? current,
        readDenied: false,
      },
    };
  },
}));
vi.mock("./PluginContents", () => ({ PluginContents: () => null }));
vi.mock("./useWindowFocusRefresh", () => ({ useWindowFocusRefresh: () => {} }));
const act = vi.fn();
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => act }));
vi.mock("./extensionsState", async (orig) => ({
  ...(await orig<typeof import("./extensionsState")>()),
  actOnProviderPlugin: { permissionAtom: () => Atom.make(true) },
  extensionsProviderStoreEntry: () => entry,
}));
vi.mock("../../state/query", async (orig) => {
  const { useAtomValue } = await import("@effect/atom-react");
  return {
    ...(await orig<typeof import("../../state/query")>()),
    useEnvironmentQuery: () => {
      const value = useAtomValue(entry);
      const shared = useContext(SharedListing);
      const update = useContext(NeedsUpdate);
      if (shared)
        return { data: { ...value.data, kind: "shared", id: "kit@claude-plugins-official" } };
      return update
        ? { data: { ...value.data, storeUnavailable: true, storeUnavailableStep: "update" } }
        : value;
    },
  };
});

const sharedListing = (agent: unknown) => (
  <Current value={[providers[1], agent]}>
    <SharedListing value>
      <ProviderStoreDetailPage instanceId="claude" entryId="kit@claude-plugins-official" />
    </SharedListing>
  </Current>
);

it("names only agents that can load the Claude listing from this home", async () => {
  await using screen = await render(sharedListing({ ...providers[3], version: "0.1.2" }));
  expect(screen.getByText("This version").query()).toBeTruthy();
  const claude = screen.getByRole("button", { name: "Works with: Claude (research)", exact: true });
  expect(claude.query()).toBeTruthy();
  await screen.rerender(sharedListing({ ...providers[3], enabled: false }));
  expect(claude.query()).toBeTruthy();
  await screen.rerender(sharedListing(providers[3]));
  expect(
    screen.getByRole("button", { name: "Works with: Claude (research) and Scient Agent" }).query(),
  ).toBeTruthy();
  await screen.rerender(sharedListing({ ...providers[3], pluginHomes: { claude: "/other" } }));
  expect(claude.query()).toBeTruthy();
});

it("keeps the agent details for the Antigravity listing", async () => {
  await using screen = await render(
    <Current value={[{ ...providers[2], displayName: "Antigravity (work)" }]}>
      <ProviderStoreDetailPage instanceId="agy" entryId="kit@antigravity" />
    </Current>,
  );
  expect(screen.getByText("This version").query()).toBeTruthy();
  await screen.getByRole("button", { name: "Works with: Antigravity only" }).click();
  await expect.element(page.getByRole("dialog").getByText("Antigravity (work)")).toBeVisible();
});

/** A plugin page's card at a 360px window: the page's side padding leaves 312px. */
function narrow() {
  const container = document.createElement("div");
  container.style.width = "312px";
  document.body.append(container);
  return container;
}

const rowOf = (screen: { container: HTMLElement }, name: string) =>
  [...screen.container.querySelectorAll<HTMLElement>(".divide-y > *")].find((row) =>
    row.textContent?.startsWith(name),
  )!;

it("offers one Add for Claude Code and the Scient Agent reading its home", async () => {
  await using screen = await render(<ServiceAgents service={telegram} />);
  const adds = [...screen.container.querySelectorAll("button")].filter(
    (button) => button.textContent === "Add to Claude Code",
  );
  expect(adds).toHaveLength(1);
  expect(rowOf(screen, "Claude").contains(adds[0]!)).toBe(true);
  const scient = rowOf(screen, "Scient Agent").textContent;
  expect(scient).toContain("Shares plugins with Claude Code");
  expect(scient).toContain("Not added");
});

it("leaves the page's own Add out of its rows and fits them in a 360px window", async () => {
  const kit: AccountService = {
    id: "store:antigravity:kit@antigravity",
    name: "Kit",
    tagline: "",
    description: "",
    categories: [],
    stores: { claude: "kit@claude-plugins-official", antigravity: "kit@antigravity" },
  };
  await using screen = await render(
    <ServiceAgents
      service={kit}
      primary={{ instanceId: "agy", kind: "antigravity", id: "kit@antigravity" }}
    />,
    { container: narrow() },
  );
  const labels = [...screen.container.querySelectorAll("button")].map((item) => item.textContent);
  expect(labels.filter((label) => label?.includes("Add to"))).toEqual(["Add to Claude Code"]);
  expect(rowOf(screen, "Antigravity").textContent).toContain("Not added");
  for (const row of screen.container.querySelectorAll<HTMLElement>(".divide-y > *")) {
    const name = row.querySelector<HTMLElement>(".font-medium")!;
    expect(name.scrollWidth, name.textContent ?? "").toBeLessThanOrEqual(name.clientWidth);
    const edge = row.getBoundingClientRect().right;
    for (const control of row.querySelectorAll("button"))
      expect(control.getBoundingClientRect().right).toBeLessThanOrEqual(edge);
  }
});

it("unlocks Capture and asks to check Installed if the Codex install never answers", async () => {
  const deadline = new AbortController();
  using timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
  act
    .mockReset()
    .mockResolvedValue(AsyncResult.success({ providers: [] }))
    .mockImplementationOnce(
      (_, options?: { signal?: AbortSignal }) =>
        new Promise((resolve) => {
          options?.signal?.addEventListener("abort", () =>
            resolve(AsyncResult.failure(Cause.interrupt())),
          );
        }),
    );
  await using screen = await render(<ServiceAgents service={capture} />, { container: narrow() });
  const add = screen.getByRole("button", { name: "Add to Codex" });
  await add.click();
  await expect.element(screen.getByRole("button", { name: "Adding…" })).toBeDisabled();
  expect(timeout).toHaveBeenCalledWith(180_000);
  deadline.abort();
  await expect.element(add).toBeEnabled();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("Codex didn’t confirm the install. Check Installed before trying again.");
  const row = rowOf(screen, "Codex");
  expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth);
  expect(
    act.mock.calls.filter(([request]) => request.input.action.type === "install"),
  ).toHaveLength(1);
});

const captureWith = (...current: readonly unknown[]) => (
  <Current value={current}>
    <ServiceAgents service={capture} />
  </Current>
);
const apiKey = { ...codex, auth: { status: "authenticated", type: "apiKey" } };
const signedOut = { ...codex, status: "error", auth: { status: "unauthenticated" } };
const missing = { ...codex, installed: false, auth: { status: "unknown" } };

function setupTarget(screen: { container: HTMLElement }, instanceId: string) {
  const target = [...screen.container.querySelectorAll<HTMLAnchorElement>("a[href]")]
    .map((link) => new URL(link.href))
    .find((url) => url.searchParams.get("instanceId") === instanceId);
  expect(target?.pathname).toBe("/settings/providers");
  expect(target?.searchParams.get("machine")).toBe("local");
}

it("links to the selected Codex and waits for setup in Providers before offering Add", async () => {
  act.mockReset();
  const work = { instanceId: "work", displayName: "Work" };
  await using screen = await render(captureWith({ ...missing, ...work }), { container: narrow() });
  const height = rowOf(screen, "Work").offsetHeight;
  for (const provider of [missing, signedOut, apiKey]) {
    await screen.rerender(captureWith({ ...provider, ...work }));
    setupTarget(screen, "work");
    expect(screen.container.textContent).toContain(
      provider.installed ? "Sign in with ChatGPT" : "Not installed",
    );
    expect(screen.container.querySelector("button")).toBeNull();
    expect(rowOf(screen, "Work").offsetHeight).toBe(height);
    expect(rowOf(screen, "Work").scrollWidth).toBeLessThanOrEqual(
      rowOf(screen, "Work").clientWidth,
    );
  }
  await screen.getByRole("link", { name: "Set up Work" }).click();
  expect(screen.router?.state.location.pathname).toBe("/settings/providers");
  expect(act).not.toHaveBeenCalled();
  await screen.rerender(
    <Retained value={[{ ...missing, ...work }]}>{captureWith({ ...codex, ...work })}</Retained>,
  );
  expect(screen.getByRole("button", { name: "Add to Codex" }).query()).toBeTruthy();
  expect(screen.container.textContent).not.toContain("Set up");
});

it("offers only compatible setup choices when no agent is ready", async () => {
  const agents = [
    missing,
    ...providers.slice(1).map((provider) => ({ ...provider, installed: false })),
  ];
  const show = (id: string) => (
    <Current value={agents}>
      <AccountServiceDetailPage serviceId={id} />
    </Current>
  );
  await using screen = await render(show("boltz"));
  for (const id of ["codex", "claude", "scient"]) setupTarget(screen, id);
  expect(screen.container.textContent).not.toContain("Antigravity");
  await screen.rerender(show("capture"));
  setupTarget(screen, "codex");
  expect(screen.container.querySelectorAll('a[href*="/settings/providers"]')).toHaveLength(1);
});

it("names Codex when there is no Codex instance to target", async () => {
  await using screen = await render(captureWith(providers[3]));
  const link = screen.getByRole("link", { name: "Set up Codex" }).element() as HTMLAnchorElement;
  const target = new URL(link.href);
  expect(target.pathname).toBe("/settings/providers");
  expect(target.searchParams.get("machine")).toBe("local");
  expect(target.searchParams.has("instanceId")).toBe(false);
});

it("keeps provider sign-in in Providers and app connections in Extensions", async () => {
  const gmail = ACCOUNT_SERVICES.find((service) => service.id === "gmail")!;
  await using screen = await render(
    <Current value={[signedOut, providers[1], { ...providers[3], connection: { accounts: [] } }]}>
      <ServiceAgents service={gmail} />
    </Current>,
  );
  for (const id of ["codex", "claude", "scient"]) setupTarget(screen, id);
  await screen.rerender(
    <Current
      value={[
        { ...codex, mcpServers: [] },
        { ...providers[1], accountAppsAvailable: true, mcpServers: [] },
      ]}
    >
      <ServiceAgents service={gmail} />
    </Current>,
  );
  expect(screen.getByRole("button", { name: "Connect in ChatGPT" }).query()).toBeTruthy();
  expect(screen.getByRole("button", { name: "Connect on claude.ai" }).query()).toBeTruthy();
});

it("sends an outdated Antigravity to its settings without starting the update", async () => {
  act.mockReset();
  const gmail = ACCOUNT_SERVICES.find((service) => service.id === "gmail")!;
  await using screen = await render(
    <Current value={[providers[2]]}>
      <NeedsUpdate value>
        <ServiceAgents service={gmail} />
      </NeedsUpdate>
    </Current>,
  );
  setupTarget(screen, "agy");
  expect(screen.container.textContent).toContain("Update Antigravity to add its plugins");
  await screen.getByRole("link", { name: "Set up Antigravity" }).click();
  expect(act).not.toHaveBeenCalled();
});

it("links unavailable store pages and listings to their own provider", async () => {
  for (const provider of [
    missing,
    { ...providers[1]!, installed: false },
    { ...providers[2]!, installed: false },
  ]) {
    const instanceId = provider.instanceId;
    await using screen = await render(
      <Current value={[provider]}>
        <ProviderStorePage instanceId={instanceId} />
      </Current>,
    );
    setupTarget(screen, instanceId);
    await screen.rerender(
      <Current value={[provider]}>
        <ProviderStoreDetailPage instanceId={instanceId} entryId="kit@store" />
      </Current>,
    );
    setupTarget(screen, instanceId);
    expect(screen.container.textContent).toContain("Works with");
    expect(screen.container.querySelector("button")).toBeNull();
  }
});

it("uses an existing ChatGPT account without switching the API key", async () => {
  act.mockReset().mockResolvedValue(AsyncResult.success({ providers: [] }));
  const pluginHomes = { codex: "/shared" };
  await using screen = await render(
    captureWith(
      {
        ...base,
        driver: "scient",
        instanceId: "scient",
        displayName: "Scient Agent",
        usesCodexPlugins: true,
        usesCodexRemotePlugins: true,
        pluginHomes,
      },
      { ...apiKey, pluginHomes },
      { ...codex, instanceId: "work", displayName: "Work", pluginHomes },
    ),
  );
  expect(rowOf(screen, "Work").textContent).toContain("Add to Codex");
  expect(rowOf(screen, "Scient Agent").textContent).not.toContain("Add to Codex");
  expect(screen.container.textContent).not.toContain("Sign in with ChatGPT");
  await screen.getByRole("button", { name: "Add to Codex" }).click();
  expect(act.mock.calls[0]?.[0]).toEqual({
    environmentId: "local",
    input: {
      instanceId: "work",
      action: { type: "install", entryId: "capture@openai-curated-remote" },
    },
  });
});

it("does not offer unavailable setup actions or attempt an install without permission", async () => {
  await using screen = await render(captureWith(missing));
  setupTarget(screen, "codex");
  manage.mockReturnValue(false);
  try {
    await screen.rerender(captureWith(signedOut));
    expect(screen.container.querySelector("a")).toBeNull();
    expect(screen.container.textContent).toContain("This connection cannot manage agents.");
  } finally {
    manage.mockReturnValue(true);
  }
});

it("shows compatibility on curated and saved store pages before Codex can read the store", async () => {
  const detail = (serviceId: string) => (
    <Current value={[missing]}>
      <AccountServiceDetailPage serviceId={serviceId} />
    </Current>
  );
  await using screen = await render(detail("zotero"), { container: narrow() });
  expect(screen.getByText("Works with").query()).toBeTruthy();
  expect(screen.getByText("Codex and Scient Agent", { exact: true }).query()).toBeTruthy();
  setupTarget(screen, "codex");
  await screen.rerender(detail("latex"));
  expect(screen.getByText("Codex only", { exact: true }).query()).toBeTruthy();
  await screen.rerender(
    <Current value={[signedOut]}>
      <ProviderStoreDetailPage instanceId="codex" entryId="example@openai-curated" />
    </Current>,
  );
  expect(screen.getByText("Works with").query()).toBeTruthy();
  expect(screen.getByText("Codex and Scient Agent", { exact: true }).query()).toBeTruthy();
  setupTarget(screen, "codex");
  expect(screen.container.textContent).not.toContain("Add to Codex");
});

it("shows Added after Codex confirms a plugin and leaves no setup or add action", async () => {
  await using screen = await render(
    captureWith({
      ...codex,
      plugins: [{ id: "capture@openai-curated-remote", name: "capture", enabled: true }],
    }),
  );
  expect(rowOf(screen, "Codex").textContent).toContain("Added");
  expect(screen.container.textContent).not.toMatch(
    /Add to Codex|Install Codex|Sign in with ChatGPT/,
  );
});

it("keeps a shared local copy visible without prompting to replace the current sign-in", async () => {
  const pluginHomes = { codex: "/shared" };
  const agent = {
    ...base,
    driver: "scient",
    instanceId: "scient",
    displayName: "Scient Agent",
    pluginHomes,
    usesCodexPlugins: true,
    usesCodexRemotePlugins: true,
  };
  const plugin = { id: "capture@openai-curated-remote", name: "capture", enabled: true };
  const local = { ...apiKey, pluginHomes, plugins: [plugin] };
  await using screen = await render(captureWith(local, agent));
  for (const name of ["Codex", "Scient Agent"])
    expect(rowOf(screen, name).textContent).toContain("Added");
  expect(screen.container.textContent).not.toContain("Sign in with ChatGPT");
  await screen.rerender(
    captureWith({ ...signedOut, pluginHomes, plugins: [{ ...plugin, enabled: false }] }, agent),
  );
  for (const name of ["Codex", "Scient Agent"])
    expect(rowOf(screen, name).textContent).toContain("Turned off");
  await screen.rerender(
    <Current value={[local]}>
      <ProviderStoreDetailPage instanceId="codex" entryId={plugin.id} />
    </Current>,
  );
  expect(screen.getByRole("link", { name: "Manage plugin" }).query()).toBeTruthy();
  expect(screen.container.textContent).not.toContain("Sign in with ChatGPT");
});

it("leaves working alternatives alone and never offers to enable a disabled Codex", async () => {
  const message = ACCOUNT_SERVICES.find((service) => service.id === "imessage")!;
  await using screen = await render(
    <Current value={[missing, providers[1]]}>
      <ServiceAgents service={message} />
    </Current>,
  );
  expect(screen.container.textContent).toContain("Add to Claude Code");
  expect(screen.container.querySelector('a[href*="/settings/providers"]')).toBeNull();
  await screen.rerender(captureWith({ ...missing, enabled: false }));
  expect(screen.container.textContent).toContain("Turned off");
  expect(screen.container.querySelector("button")).toBeNull();
});
