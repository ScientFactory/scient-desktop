import { render } from "../../../test/render";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ProviderConnectionOperation } from "@t3tools/contracts/providerLifecycle";
import type { ServerProvider } from "@t3tools/contracts/server";

import { expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({
  providers: [] as ReadonlyArray<unknown>,
  claim: vi.fn(),
}));

// The provider snapshots the app already holds, and the server's claim command.
vi.mock("@effect/atom-react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@effect/atom-react")>()),
  useAtomValue: () => state.providers,
}));
vi.mock("./providerSignInCommands", () => ({ claimProviderSignInPage: {} }));
vi.mock("../../state/server", () => ({ serverEnvironment: { providersValueAtom: () => ({}) } }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => state.claim }));

import { ProviderSignInPageCoordinator } from "./ProviderSignInPageCoordinator";
import { resetProviderSignInForTests, startProviderSignIn } from "./providerSignInFlow";

const environmentId = EnvironmentId.make("local");
const instanceId = ProviderInstanceId.make("antigravity");
const url = "https://accounts.google.com/o/oauth2/v2/auth?client_id=synthetic-test";

function waiting(signInRequestId: string): ProviderConnectionOperation {
  return {
    operationId: "connect-1",
    method: "antigravity_google",
    status: "waiting_for_browser",
    startedAt: "2026-10-19T00:00:00.000Z",
    finishedAt: null,
    message: "Finish signing in.",
    authorizationUrl: url,
    authorizationUrlKind: "primary",
    signInRequestId,
  };
}

it("claims and opens a page already waiting when it mounts, with no further snapshot", async () => {
  using _requests = { [Symbol.dispose]: () => resetProviderSignInForTests() };
  const open = vi.fn(async () => undefined);
  resetProviderSignInForTests({ open });
  // This client holds an id whose start reply was lost.
  const id = await new Promise<string>((received) => {
    void startProviderSignIn({
      key: { environmentId, instanceId },
      providerName: "Antigravity",
      previousOperationId: null,
      start: (signInRequestId) => {
        received(signInRequestId);
        return new Promise<never>(() => undefined);
      },
      operationOf: () => null,
    });
  });
  state.providers = [
    {
      instanceId,
      driver: ProviderDriverKind.make("antigravity"),
      displayName: "Antigravity",
      enabled: true,
      installed: true,
      version: "1.1.17",
      status: "warning",
      auth: { status: "unauthenticated", required: true },
      checkedAt: "2026-10-19T00:00:00.000Z",
      models: [],
      slashCommands: [],
      skills: [],
      connection: { methods: ["antigravity_google"], canDisconnect: false, operation: waiting(id) },
    } satisfies ServerProvider,
  ];
  state.claim.mockResolvedValue({
    _tag: "Success",
    value: { granted: true, authorizationUrl: url },
  });

  // This app-level coordinator runs independently of the route.
  await using _screen = await render(<ProviderSignInPageCoordinator />, { router: false });

  await vi.waitFor(() => expect(open).toHaveBeenCalledTimes(1));
  expect(open).toHaveBeenCalledWith(url);
  expect(state.claim).toHaveBeenCalledTimes(1);
  expect(state.claim.mock.calls[0]![0]).toMatchObject({
    environmentId,
    input: { instanceId, operationId: "connect-1", signInRequestId: id },
  });
});
