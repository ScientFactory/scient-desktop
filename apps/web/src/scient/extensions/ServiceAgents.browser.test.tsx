import { Atom } from "effect/reactivity";
import { it, expect, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { ACCOUNT_SERVICES } from "./accountServices";
import { ServiceAgents } from "./ServiceAgents";

const gmail = ACCOUNT_SERVICES.find((service) => service.id === "gmail")!;
const base = {
  enabled: true,
  installed: true,
  status: "ready",
  auth: { status: "authenticated", type: "chatgpt" },
};
const providers = [
  { ...base, driver: "antigravity", instanceId: "agy" },
  {
    ...base,
    driver: "codex",
    instanceId: "work",
    plugins: [
      {
        name: "gmail",
        id: "gmail@demo",
        enabled: true,
        apps: [{ id: gmail.chatgptAppId, name: "Gmail", connected: true }],
      },
    ],
  },
];
let recovered = false;
let readDenied = false;
const entry = Atom.make(() =>
  recovered
    ? { data: { installed: true, kind: "antigravity", includes: [] } }
    : { data: null, error: "Unavailable" },
);
vi.mock("./ExtensionsPage", async (orig) => ({
  ...(await orig<typeof import("./ExtensionsPage")>()),
  useExtensionsEnvironment: () => ({
    environmentId: "local",
    canWrite: true,
    providers,
    providerInventory: { phase: readDenied ? "error" : "partial", providers, readDenied },
  }),
}));
vi.mock("./useWindowFocusRefresh", () => ({ useWindowFocusRefresh: () => {} }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));
vi.mock("./extensionsState", async (orig) => ({
  ...(await orig<typeof import("./extensionsState")>()),
  extensionsProviderStoreEntry: () => entry,
}));
vi.mock("../../state/query", async (orig) => {
  const { useAtomValue } = await import("@effect/atom-react");
  return {
    ...(await orig<typeof import("../../state/query")>()),
    useEnvironmentQuery: () => useAtomValue(entry),
  };
});

it("does not retry a scan the connection cannot run", async () => {
  try {
    readDenied = true;
    await using screen = await render(<ServiceAgents service={gmail} />);
    expect(screen.container.textContent).toContain("Connected");
    expect(screen.container.textContent).not.toContain("Check again");
  } finally {
    readDenied = false;
  }
});

it("recovers from the store even when the agent has not reported plugins", async () => {
  recovered = false;
  await using screen = await render(<ServiceAgents service={gmail} />);
  const retry = screen.getByRole("button", { name: "Retry" });
  recovered = true;
  await userEvent.click(retry);
  await vi.waitFor(() => expect(screen.container.textContent).toContain("Added"));
  expect(screen.container.textContent).not.toContain("Retry");
});

it("links the installed plugin on its service page without losing the account status", async () => {
  await using screen = await render(<ServiceAgents service={gmail} showPluginLink />);
  const link = screen.container.querySelector('a[href*="/item/provider/work/plugin/"]');
  expect(decodeURIComponent(link?.getAttribute("href") ?? "")).toContain("/plugin/gmail@demo");
  expect(link?.textContent).toBe("Manage plugin");
  expect(screen.container.textContent).toContain("Through its ChatGPT account");
});
