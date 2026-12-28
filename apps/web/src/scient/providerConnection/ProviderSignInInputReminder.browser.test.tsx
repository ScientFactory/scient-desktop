import { useContext } from "react";
import { OnboardingSignInContext, bindOnboardingSignIn } from "./onboardingSignIn";
import { act, render } from "../../../test/render";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ProviderConnectionOperation } from "@t3tools/contracts/providerLifecycle";
import type { ServerProvider } from "@t3tools/contracts/server";
import { expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({
  providers: new Map<string, ReadonlyArray<unknown>>(),
  environments: [] as ReadonlyArray<unknown>,
}));

vi.mock("../../state/environments", () => ({
  useEnvironmentProviders: () => state.providers,
  useEnvironments: () => ({ environments: state.environments }),
}));
// The real dialog needs the server; this one is a setup view of the instance, as the real one is.
vi.mock("./ProviderConnectionDialog", async () => {
  // vi.mock factories run before the file's static imports, so this one imports its own.
  const { useProviderSignInSurface } = await import("./providerSignInOpenings");
  return {
    ProviderConnectionDialog: (props: {
      readonly environmentId: EnvironmentId;
      readonly provider: ServerProvider;
      readonly displayName: string;
    }) => {
      useProviderSignInSurface({
        environmentId: props.environmentId,
        instanceId: props.provider.instanceId,
      });
      const onboarding = useContext(OnboardingSignInContext);
      return (
        <div>
          Setup dialog for {props.displayName}
          {onboarding ? <span>{onboarding.chromeProfile}</span> : null}
        </div>
      );
    },
  };
});

import { toastManager } from "../../components/ui/toast";
import { ProviderSignInInputReminder } from "./ProviderSignInInputReminder";
import { resetProviderSignInForTests, startProviderSignIn } from "./providerSignInFlow";
import { useProviderSignInSurface } from "./providerSignInOpenings";

const environmentId = EnvironmentId.make("remote");
const instanceId = ProviderInstanceId.make("antigravity");

/** Holds a sign-in request for the instance, as a start this window sent. */
function holdRequest(): Promise<string> {
  const { promise, resolve } = Promise.withResolvers<string>();
  void startProviderSignIn({
    key: { environmentId, instanceId },
    providerName: "Antigravity",
    previousOperationId: null,
    start: (signInRequestId) => {
      resolve(signInRequestId);
      // The start reply never arrives, so the request stays held.
      return Promise.withResolvers<never>().promise;
    },
    operationOf: () => null,
  });
  return promise;
}

function waitingForCode(signInRequestId: string | undefined): ServerProvider {
  const operation: ProviderConnectionOperation = {
    operationId: "connect-1",
    method: "antigravity_google",
    status: "waiting_for_browser",
    startedAt: "2026-12-09T00:00:00.000Z",
    finishedAt: null,
    message: "Finish signing in.",
    acceptsAuthorizationCode: true,
    authorizationResponseKind: "code",
    ...(signInRequestId ? { signInRequestId } : {}),
  };
  return {
    instanceId,
    driver: ProviderDriverKind.make("antigravity"),
    displayName: "Antigravity",
    enabled: true,
    installed: true,
    version: "1.5.27",
    status: "warning",
    auth: { status: "unauthenticated", required: true },
    checkedAt: "2026-12-09T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    connection: { methods: ["antigravity_google"], canDisconnect: false, operation },
  };
}

function SetupView() {
  useProviderSignInSurface({ environmentId, instanceId });
  return null;
}

function reminder(provider: ServerProvider, setupOpen = false) {
  state.providers = new Map([[environmentId, [provider]]]);
  state.environments = [{ environmentId, entry: { target: { _tag: "RemoteConnectionTarget" } } }];
  return (
    <>
      {setupOpen ? <SetupView /> : null}
      <ProviderSignInInputReminder />
    </>
  );
}

it("offers the code entry for this window's sign-in until a setup view shows it", async () => {
  using _requests = { [Symbol.dispose]: () => resetProviderSignInForTests() };
  using add = vi.spyOn(toastManager, "add");
  using close = vi.spyOn(toastManager, "close");
  const provider = waitingForCode(await holdRequest());

  // Another view of the instance is on screen: it shows the code itself.
  // The reminder observes sign-in state independently of the current route.
  await using screen = await render(reminder(provider, true), { router: false });
  expect(add).not.toHaveBeenCalled();

  // The view closed while the sign-in still waits.
  await screen.rerender(reminder(provider));
  await vi.waitFor(() => expect(add).toHaveBeenCalledTimes(1));
  const toast = add.mock.calls[0]![0];
  expect(toast.title).toBe("Antigravity sign-in is waiting for a code");
  expect(toast.timeout).toBe(0);

  // Its action opens the setup dialog, which takes over from the toast.
  const openSetup = toast.actionProps?.onClick;
  if (typeof openSetup !== "function") throw new Error("The reminder has no action.");
  await act(async () => (openSetup as () => void)());
  await expect.element(screen.getByText("Setup dialog for Antigravity")).toBeVisible();
  expect(close).toHaveBeenCalled();
  expect(add).toHaveBeenCalledTimes(1);
});

it("leaves alone a sign-in this window did not start", async () => {
  using _requests = { [Symbol.dispose]: () => resetProviderSignInForTests() };
  using add = vi.spyOn(toastManager, "add");
  // The reminder observes sign-in state independently of the current route.
  await using _screen = await render(reminder(waitingForCode(undefined)), { router: false });
  expect(add).not.toHaveBeenCalled();
});

it("restores the matching onboarding context when Enter code reopens a dialog", async () => {
  using _requests = { [Symbol.dispose]: () => resetProviderSignInForTests() };
  using add = vi.spyOn(toastManager, "add");
  const id = await holdRequest();
  using _binding = {
    [Symbol.dispose]: bindOnboardingSignIn(id, {
      chromeProfile: "Profile 2",
      requested: vi.fn(),
      installed: vi.fn(),
    }),
  };
  await using screen = await render(reminder(waitingForCode(id)), { router: false });
  await vi.waitFor(() => expect(add).toHaveBeenCalledTimes(1));
  const show = add.mock.calls[0]![0].actionProps?.onClick;
  if (typeof show !== "function") throw new Error("Missing reminder action");
  await act(async () => (show as () => void)());
  await expect.element(screen.getByText("Profile 2")).toBeVisible();
});
