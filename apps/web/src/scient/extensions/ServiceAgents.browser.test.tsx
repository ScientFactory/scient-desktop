import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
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
  // Signed in with a plan, and its account connectors not reported yet.
  { ...base, driver: "claudeAgent", instanceId: "claude", accountAppsAvailable: true },
];
let recovered = false;
let readDenied = false;
let phase = "partial";
const act = vi.hoisted(() => vi.fn());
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
    providerInventory: { phase: readDenied ? "error" : phase, providers, readDenied },
  }),
}));
vi.mock("./useWindowFocusRefresh", () => ({ useWindowFocusRefresh: () => {} }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => act }));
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

it("stops waiting for an agent whose check failed on a page that scans nothing", async () => {
  phase = "unknown";
  act.mockReset().mockResolvedValue(AsyncResult.failure(Cause.fail("Claude did not answer.")));
  try {
    await using screen = await render(<ServiceAgents service={gmail} />);
    expect(screen.container.textContent).toContain("Checking…");
    await userEvent.click(screen.getByRole("button", { name: "Check again" }));
    await vi.waitFor(() => expect(screen.container.textContent).toContain("Unavailable"));
    expect(screen.container.textContent).not.toContain("Checking…");
  } finally {
    phase = "partial";
  }
});
