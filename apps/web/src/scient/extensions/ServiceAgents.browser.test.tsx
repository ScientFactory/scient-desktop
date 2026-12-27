import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { RegistryContext } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerProvider } from "@t3tools/contracts/server";
import { it, expect, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { fakeTimers, render } from "../../../test/render";
import { advanceTestClock } from "../../../test/testClock";
import { ACCOUNT_SERVICES } from "./accountServices";
import { ServiceAgents } from "./ServiceAgents";
import { useAgentCheckWaits } from "./useProviderInventory";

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

/** Gmail's agents as a page that scans nothing shows them, with its own waits. */
function OnDiscover() {
  useAgentCheckWaits({
    environmentId: "local" as EnvironmentId,
    providers: providers as unknown as ReadonlyArray<ServerProvider>,
    enabled: true,
  });
  return <ServiceAgents service={gmail} />;
}

/** The waits are kept for the session, so each test has its own. */
function discover() {
  const registry = AtomRegistry.make();
  const previous = phase;
  phase = "unknown";
  return {
    page: (
      <RegistryContext value={registry}>
        <OnDiscover />
      </RegistryContext>
    ),
    [Symbol.dispose]() {
      phase = previous;
      registry.dispose();
    },
  };
}

it("stops waiting for an agent whose check failed, and keeps its account's page in reach", async () => {
  using fixture = discover();
  act.mockReset().mockResolvedValue(AsyncResult.failure(Cause.fail("Claude did not answer.")));
  await using screen = await render(fixture.page);
  expect(screen.container.textContent).toContain("Checking…");
  await userEvent.click(screen.getByRole("button", { name: "Check again" }));
  // An agent's checks queue, so each gives up in time for the next.
  expect(act).toHaveBeenCalledWith(expect.anything(), { signal: expect.any(AbortSignal) });
  await expect.element(screen.getByText("Unavailable")).toBeVisible();
  expect(screen.container.textContent).not.toContain("Checking…");
  // Unknown is not empty: Claude's connectors may be there, or none yet.
  await expect.element(screen.getByRole("button", { name: "Manage on claude.ai" })).toBeVisible();
});

it("ends each wait at its time, also after a check that answered without the missing part", async ({
  signal,
}) => {
  using fixture = discover();
  // Codex answers like this while its first server listing is still missing.
  act.mockReset().mockResolvedValue(AsyncResult.success({ providers: [] }));
  using _timers = fakeTimers();
  await using screen = await render(fixture.page);
  const text = () => screen.container.textContent;
  await advanceTestClock(signal, 39_999);
  expect(text()).toContain("Checking…");
  await advanceTestClock(signal, 1);
  expect(text()).toContain("Unavailable");
  expect(text()).not.toContain("Checking…");

  await userEvent.click(screen.getByRole("button", { name: "Check again" }));
  // The click is a real event: the page repaints on its own time, and waiting for that moves
  // the test's clock by a poll or two. The exact end of a wait is checked above.
  await expect.element(screen.getByText("Checking…")).toBeVisible();
  await advanceTestClock(signal, 30_000);
  expect(act).toHaveBeenCalled();
  expect(text()).toContain("Checking…");
  await advanceTestClock(signal, 10_000);
  expect(text()).toContain("Unavailable");
  expect(text()).not.toContain("Checking…");
});
