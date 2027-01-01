import "~/index.css";
import { EnvironmentId, ProviderThreadId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { PluginSignInError } from "@t3tools/contracts/scient/pluginSignIn";
import * as Cause from "effect/Cause";
import * as Atom from "effect/reactivity/Atom";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { AppAtomRegistryProvider, appAtomRegistry } from "../../rpc/atomRegistry";
import { sameHostEnvironmentIdsAtom } from "../sameHost";
import { PluginSignInAction } from "./PluginSignInAction";

const environmentId = EnvironmentId.make("synthetic-local");
const threadId = ThreadId.make("thread-plugin");
const providerThreadId = ProviderThreadId.make("provider-thread-plugin");
const pluginSignIn = { attemptId: "attempt-1", plugin: "gmail", displayName: "Gmail" };
const SIGN_IN_PAGE = "https://accounts.google.com/o/oauth2/v2/auth?state=synthetic";

const fixture = vi.hoisted(() => ({
  open: vi.fn(),
}));

vi.mock("./pluginSignInCommands", () => ({
  pluginSignInOpenCommand: { permissionAtom: () => Atom.make(true) },
}));
vi.mock("../sameHost", () => ({
  sameHostEnvironmentIdsAtom: Atom.make<ReadonlySet<string>>(new Set(["synthetic-local"])),
}));
vi.mock("../../state/entities", () => ({
  useQuietThreadVisibleTurnItems: () => [],
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: () => fixture.open,
}));
vi.mock("../extensions/openAuthorizationPage", () => ({
  openAuthorizationPage: async (requestUrl: () => Promise<string | null>) => {
    const url = await requestUrl();
    if (url === null) return { outcome: "not-started" };
    return { outcome: "opened" };
  },
}));

const sameHost = sameHostEnvironmentIdsAtom as Atom.Writable<ReadonlySet<string>>;

/** Resets the shared fixture when the test ends. */
function setup() {
  return {
    [Symbol.dispose]: () => {
      fixture.open.mockReset();
      appAtomRegistry.set(sameHost, new Set(["synthetic-local"]));
    },
  };
}

const action = (overrides: Partial<typeof pluginSignIn & { signedIn: boolean }> = {}) => (
  <AppAtomRegistryProvider>
    <PluginSignInAction
      environmentId={environmentId}
      threadId={threadId}
      providerThreadId={providerThreadId}
      pluginSignIn={{ ...pluginSignIn, ...overrides }}
    />
  </AppAtomRegistryProvider>
);

it("opens the page on a click, then takes the user's word that they signed in", async () => {
  using _fixture = setup();
  fixture.open.mockResolvedValue({ _tag: "Success", value: { authorizationUrl: SIGN_IN_PAGE } });
  await using _screen = await render(action());
  await page.getByRole("button", { name: "Sign in to Gmail" }).click();
  expect(fixture.open).toHaveBeenCalledWith({
    environmentId,
    input: { threadId, providerThreadId, attemptId: "attempt-1" },
  });
  await page.getByRole("button", { name: "I've signed in" }).click();
  await expect.element(page.getByText("Signed in")).toBeVisible();
});

it("asks for a new attempt once the agent's sign-in has ended", async () => {
  using _fixture = setup();
  fixture.open.mockResolvedValue({
    _tag: "Failure",
    cause: Cause.fail(new PluginSignInError({ reason: "expired", detail: "ended" })),
  });
  await using _screen = await render(action());
  await page.getByRole("button", { name: "Sign in to Gmail" }).click();
  await expect.element(page.getByText("Ask the agent to try again")).toBeVisible();
});

it("never offers the page to a client on another computer", async () => {
  using _fixture = setup();
  appAtomRegistry.set(sameHost, new Set());
  await using _screen = await render(action());
  await expect
    .element(page.getByText("Sign in on the computer that runs this agent"))
    .toBeVisible();
  expect(fixture.open).not.toHaveBeenCalled();
});
