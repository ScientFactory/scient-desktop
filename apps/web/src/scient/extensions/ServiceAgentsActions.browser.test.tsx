import "~/index.css";
import * as Cause from "effect/Cause";
import { AsyncResult, Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { ACCOUNT_SERVICES, type AccountService } from "./accountServices";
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
const providers = [
  {
    ...base,
    driver: "codex",
    instanceId: "codex",
    displayName: "Codex",
    auth: { status: "authenticated", type: "chatgpt" },
  },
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
    installed: false,
    kind: "antigravity",
    id: "kit@antigravity",
    displayName: "Kit",
    includes: [],
  },
}));
vi.mock("./ExtensionsPage", async (orig) => ({
  ...(await orig<typeof import("./ExtensionsPage")>()),
  useExtensionsEnvironment: () => ({
    environmentId: "local",
    canWrite: true,
    providers,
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
