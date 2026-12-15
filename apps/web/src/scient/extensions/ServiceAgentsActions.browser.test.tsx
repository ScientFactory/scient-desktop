import "~/index.css";
import { page } from "vite-plus/test/browser";
import * as Cause from "effect/Cause";
import { AsyncResult, Atom } from "effect/reactivity";
import { createContext, useContext } from "react";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { resetProviderSignInOpeningsForTests } from "../providerConnection/providerSignInOpenings";
import { ACCOUNT_SERVICES, type AccountService } from "./accountServices";
import { AccountServiceDetailPage } from "./AccountServicePages";
import { ProviderStoreDetailPage } from "./ProviderStorePages";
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
const confirmSwitch = vi.fn();
vi.mock("../../localApi", async (orig) => ({
  ...(await orig<typeof import("../../localApi")>()),
  ensureLocalApi: () => ({ dialogs: { confirm: confirmSwitch } }),
}));
const manage = vi.fn(() => true);
vi.mock("../../state/session", async (orig) => ({
  ...(await orig<typeof import("../../state/session")>()),
  useEnvironmentScope: () => manage(),
}));
vi.mock("./ExtensionsPage", async (orig) => ({
  ...(await orig<typeof import("./ExtensionsPage")>()),
  ExtensionsPage: ({ children }: { children: import("react").ReactNode }) => children,
  useExtensionsEnvironment: () => ({
    environmentId: "local",
    canWrite: true,
    providers: useContext(Current),
    providerInventory: { phase: "ready", providers, readDenied: false },
  }),
}));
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
    useEnvironmentQuery: () => useAtomValue(entry),
  };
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

it("follows the live Codex setup from missing to signed in, despite a retained inventory", async () => {
  act
    .mockReset()
    .mockResolvedValueOnce(AsyncResult.success({ action: "install", catalogRevision: "v1" }))
    .mockResolvedValueOnce(AsyncResult.success({ providers: [missing] }));
  await using screen = await render(captureWith(missing), { container: narrow() });
  expect(screen.container.textContent).not.toContain("Add to Codex");
  expect(screen.container.textContent).toContain("Requires Codex");
  expect(screen.container.textContent).not.toMatch(/Open Providers|desktop app/);
  expect(screen.container.firstElementChild!.getBoundingClientRect().height).toBeLessThanOrEqual(
    64,
  );
  await screen.getByRole("button", { name: "Install Codex" }).click();
  expect(act.mock.calls.map(([request]) => request.input)).toEqual([
    { instanceId: "codex", action: "install" },
    { instanceId: "codex", action: "install", catalogRevision: "v1" },
  ]);
  await screen.rerender(captureWith(signedOut));
  expect(screen.getByRole("button", { name: "Sign in with ChatGPT" }).query()).toBeTruthy();
  await screen.getByRole("button", { name: "More options" }).click();
  act.mockResolvedValueOnce(AsyncResult.success({ providers: [codex] }));
  await page.getByRole("menuitem", { name: "Use device code" }).click();
  expect(act.mock.calls[2]?.[0].input).toEqual({
    instanceId: "codex",
    method: "codex_device_code",
    signInRequestId: expect.any(String),
  });
  await screen.rerender(captureWith(codex));
  expect(screen.getByRole("button", { name: "Add to Codex" }).query()).toBeTruthy();
  await screen.rerender(captureWith(signedOut));
  expect(screen.container.textContent).not.toContain("Add to Codex");
});

it("requires confirmation before switching from an API key and targets only the chosen instance", async () => {
  act.mockReset().mockResolvedValue(AsyncResult.success({ providers: [apiKey] }));
  confirmSwitch.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  await using screen = await render(captureWith(apiKey), { container: narrow() });
  const signIn = screen.getByRole("button", { name: "Sign in with ChatGPT" });
  expect(screen.container.textContent).not.toContain("Add to Codex");
  await signIn.click();
  expect(confirmSwitch).toHaveBeenCalledTimes(1);
  expect(act).not.toHaveBeenCalled();
  await signIn.click();
  expect(act).toHaveBeenCalledTimes(1);
  expect(act.mock.calls[0]?.[0]).toMatchObject({
    environmentId: "local",
    input: { instanceId: "codex", method: "codex_browser", mode: "reauthenticate" },
  });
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
  await using screen = await render(captureWith({ ...missing, connection: undefined }));
  expect(screen.container.textContent).toContain("Assisted installation is not available");
  expect(screen.getByRole("button", { name: "Install Codex" }).query()).toBeNull();
  manage.mockReturnValue(false);
  try {
    await screen.rerender(captureWith(signedOut));
    expect(screen.container.textContent).not.toContain("Sign in with ChatGPT");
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
  expect(screen.getByRole("button", { name: "Install Codex" }).query()).toBeTruthy();
  await screen.rerender(detail("latex"));
  expect(screen.getByText("Codex only", { exact: true }).query()).toBeTruthy();
  await screen.rerender(
    <Current value={[signedOut]}>
      <ProviderStoreDetailPage instanceId="codex" entryId="example@openai-curated" />
    </Current>,
  );
  expect(screen.getByText("Works with").query()).toBeTruthy();
  expect(screen.getByText("Codex and Scient Agent", { exact: true }).query()).toBeTruthy();
  expect(screen.getByRole("button", { name: "Sign in with ChatGPT" }).query()).toBeTruthy();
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

it("offers device sign-in directly when the browser method is unavailable", async () => {
  const provider = {
    ...signedOut,
    connection: { ...signedOut.connection, methods: ["codex_device_code"] },
  };
  await using screen = await render(captureWith(provider));
  expect(screen.getByRole("button", { name: "Sign in with device code" }).query()).toBeTruthy();
  expect(screen.container.textContent).not.toContain("Sign in with ChatGPT");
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
  expect(screen.container.textContent).not.toMatch(/Requires Codex|Install Codex/);
  await screen.rerender(captureWith({ ...missing, enabled: false }));
  expect(screen.container.textContent).toContain("Requires Codex");
  expect(screen.container.querySelector("button")).toBeNull();
});

it("keeps the setup row aligned through every Codex install stage and cancels the active operation", async () => {
  act.mockReset().mockResolvedValue(AsyncResult.success({ providers: [missing] }));
  await using screen = await render(captureWith(missing), { container: narrow() });
  await document.fonts.ready;
  const card = () => screen.container.firstElementChild!.getBoundingClientRect();
  const initial = card();
  const stages = ["preparing", "downloading", "verifying", "installing", "testing", "activating"];
  for (const status of stages) {
    await screen.rerender(
      captureWith({
        ...missing,
        probePending: status === "testing",
        connection: {
          ...missing.connection,
          runtime: {
            ...missing.connection.runtime,
            actions: [],
            source: status === "activating" ? "scient_managed" : "none",
            operation: { action: "install", status, operationId: "codex-install" },
          },
        },
      }),
    );
    expect(card().height, status).toBe(initial.height);
    const progress = screen.getByRole("status").element().getBoundingClientRect();
    const cancel = screen
      .getByRole("button", { name: "Cancel Codex installation" })
      .element()
      .getBoundingClientRect();
    expect(
      Math.abs((progress.top + progress.bottom - cancel.top - cancel.bottom) / 2),
    ).toBeLessThan(1);
    expect(cancel.right).toBeLessThanOrEqual(card().right);
    expect(screen.container.textContent).not.toContain("Assisted installation");
  }
  await screen.getByRole("button", { name: "Cancel Codex installation" }).click();
  expect(act).toHaveBeenCalledTimes(1);
  expect(act.mock.calls[0]?.[0].input).toEqual({
    instanceId: "codex",
    operationId: "codex-install",
  });
  await screen.rerender(captureWith(missing));
  expect(screen.getByRole("button", { name: "Install Codex" }).query()).toBeTruthy();
  expect(card().height).toBe(initial.height);
});

const signInUrl = "https://example.test/codex";
function duringSignIn(status: string, device = false) {
  const waiting = status.startsWith("waiting");
  return captureWith({
    ...signedOut,
    probePending: status === "verifying",
    connection: {
      ...signedOut.connection,
      operation: {
        operationId: "sign-in-1",
        status,
        method: device ? "codex_device_code" : "codex_browser",
        ...(waiting ? { authorizationUrl: signInUrl, authorizationUrlKind: "primary" } : {}),
        ...(device ? { userCode: "DEMO-1234" } : {}),
      },
    },
  });
}

it("keeps the same row through the browser handoff, reopening and verification", async () => {
  const open = vi.fn(async (_url: string) => {}).mockRejectedValueOnce(new Error("blocked"));
  resetProviderSignInOpeningsForTests(open);
  try {
    await using screen = await render(captureWith(signedOut), { container: narrow() });
    await document.fonts.ready;
    const card = () => screen.container.firstElementChild!.getBoundingClientRect();
    const initial = card();
    expect(initial.height).toBe(58);
    const start = Promise.withResolvers<unknown>();
    act.mockReset().mockReturnValueOnce(start.promise);
    await screen.getByRole("button", { name: "Sign in with ChatGPT" }).click();
    expect(screen.container.textContent).toContain("Opening…");
    expect(card().height).toBe(initial.height);
    start.resolve(AsyncResult.success({ providers: [signedOut] }));
    const aligned = () => {
      expect(card().height).toBe(initial.height);
      const cancel = screen
        .getByRole("button", { name: "Cancel Codex sign-in" })
        .element()
        .getBoundingClientRect();
      expect(
        Math.abs((cancel.top + cancel.bottom - initial.top - initial.bottom) / 2),
      ).toBeLessThan(1);
      expect(cancel.right).toBeLessThanOrEqual(card().right);
    };
    await screen.rerender(duringSignIn("starting"));
    aligned();
    await screen.rerender(duringSignIn("waiting_for_browser"));
    aligned();
    expect(open).not.toHaveBeenCalled();
    await screen.getByRole("button", { name: "Open sign-in page" }).click();
    expect(open).toHaveBeenCalledWith(signInUrl);
    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent(
        "Scient could not open the sign-in page in your browser. Try opening it again.",
      );
    aligned();
    await screen.getByRole("button", { name: "Open sign-in page" }).click();
    aligned();
    await screen.getByRole("button", { name: "Finish signing in" }).click();
    expect(open).toHaveBeenCalledTimes(3);
    await screen.rerender(duringSignIn("verifying"));
    aligned();
    expect(screen.container.textContent).toContain("Checking…");
    await screen.rerender(captureWith(codex));
    expect(screen.getByRole("button", { name: "Add to Codex" }).query()).toBeTruthy();
  } finally {
    resetProviderSignInOpeningsForTests();
  }
});

it("keeps device sign-in compact and cancels the exact operation", async () => {
  act.mockReset().mockResolvedValue(AsyncResult.success({ providers: [signedOut] }));
  await using screen = await render(captureWith(signedOut), { container: narrow() });
  const height = () => screen.container.firstElementChild!.getBoundingClientRect().height;
  const initial = height();
  await screen.rerender(duringSignIn("waiting_for_device_code", true));
  expect(height()).toBe(initial);
  expect(
    screen.getByRole("button", { name: "Copy Codex device code" }).element().textContent,
  ).toContain("DEMO-1234");
  expect(screen.getByRole("button", { name: "Open sign-in page" }).query()).toBeTruthy();
  await screen.getByRole("button", { name: "Cancel Codex sign-in" }).click();
  expect(act.mock.calls[0]?.[0].input).toEqual({ instanceId: "codex", operationId: "sign-in-1" });
  await screen.rerender(duringSignIn("cancelled"));
  expect(screen.getByRole("button", { name: "Sign in with ChatGPT" }).query()).toBeTruthy();
  expect(height()).toBe(initial);
});
