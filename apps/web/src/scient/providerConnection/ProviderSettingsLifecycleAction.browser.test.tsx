import { fakeTimers, render } from "../../../test/render";
import "../../index.css";
import { DRIVER_OPTIONS } from "../../components/settings/providerDriverMeta";
import { mSource } from "gt-react";

import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderConnectionMethod,
  type ProviderConnectionOperation,
  type ProviderRuntimeOperation,
  type ServerProvider,
} from "@t3tools/contracts";
import { useContext, useState } from "react";
import { OnboardingSignInContext } from "./onboardingSignIn";

import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vitest/browser";

const commands = vi.hoisted(() => ({ plan: vi.fn(), start: vi.fn(), connect: vi.fn() }));
const locality = vi.hoisted(() => ({ onThisDevice: true }));

vi.mock("./environmentLocality", () => ({
  useEnvironmentIsOnThisDevice: () => locality.onThisDevice,
}));

vi.mock("./useProviderLifecycleController", () => ({
  useProviderLifecycleController: (props: {
    environmentId: EnvironmentId;
    provider: ServerProvider;
  }) => {
    const onboarding = useContext(OnboardingSignInContext);
    return {
      planRuntime: commands.plan,
      startRuntime: commands.start,
      startConnection: (method: ProviderConnectionMethod) => {
        onboarding?.requested(
          { environmentId: props.environmentId, instanceId: props.provider.instanceId },
          "signin-current",
        );
        const finish = onboarding?.beginLaunch?.(props.provider, "operation");
        return commands.connect(method).then(
          (provider: ServerProvider) => {
            finish?.(provider.connection?.operation);
            return provider;
          },
          (error: unknown) => {
            finish?.(undefined);
            throw error;
          },
        );
      },
    };
  },
}));

// Only the dialog is synthetic. The actual onboarding row and shared header
// consume streamed snapshots while this dialog mounts and unmounts.
vi.mock("./ProviderConnectionDialog", () => ({
  ProviderConnectionDialog: (props: {
    readonly displayName: string;
    readonly provider: ServerProvider;
    readonly open: boolean;
    readonly onOpenChange: (open: boolean) => void;
  }) => {
    const onboarding = useContext(OnboardingSignInContext);
    return props.open ? (
      <section role="dialog" aria-label="Provider details">
        <strong>{props.displayName}</strong>
        <button
          onClick={() => {
            const finish = onboarding?.beginLaunch?.(props.provider, "accountOperation");
            commands
              .connect("account")
              .then((result: ServerProvider) => finish?.(result.connection?.accountOperation));
            props.onOpenChange(false);
          }}
        >
          Start account login
        </button>
        <button onClick={() => props.onOpenChange(false)}>Close details</button>
      </section>
    ) : null;
  },
}));

import {
  GettingStartedAgentStep,
  gettingStartedProviderCopy,
  ScientGettingStartedShell,
} from "../onboarding/ScientGettingStartedView";
import { ProviderSettingsLifecycleAction } from "./ProviderSettingsLifecycleAction";

function snapshot(): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make("codex"),
    driver: ProviderDriverKind.make("codex"),
    displayName: "Codex",
    enabled: true,
    installed: false,
    version: null,
    status: "warning",
    auth: { status: "unauthenticated", required: true },
    checkedAt: "2026-10-08T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    connection: {
      methods: ["codex_browser"],
      canDisconnect: false,
      operation: null,
      runtime: {
        source: "missing",
        supportTier: "fully_assisted",
        target: "darwin-arm64",
        actions: ["install"],
        managedVersion: null,
        previousManagedVersion: null,
        operation: null,
        message: "Install available.",
      },
    },
  };
}

function operation(patch: Partial<ProviderRuntimeOperation>): ServerProvider {
  const value = snapshot();
  return {
    ...value,
    connection: {
      ...value.connection!,
      runtime: {
        ...value.connection!.runtime!,
        operation: {
          operationId: "runtime-1",
          action: "install",
          status: "downloading",
          startedAt: "2026-10-08T00:00:00.000Z",
          finishedAt: null,
          message: "Working.",
          downloadedBytes: 42,
          totalBytes: 100,
          ...patch,
        },
      },
    },
  };
}

function ProviderHeader(props: { readonly provider: ServerProvider }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <ProviderSettingsLifecycleAction
        displayName="Codex"
        environmentId={EnvironmentId.make("local")}
        onManage={() => setOpen(true)}
        provider={props.provider}
      />
      {open ? (
        <section role="dialog" aria-label="Provider details">
          <button onClick={() => setOpen(false)}>Close details</button>
        </section>
      ) : null}
    </>
  );
}

const SURFACES = ["onboarding", "provider header"] as const;

function runtimeSurface(
  surface: (typeof SURFACES)[number],
  provider: ServerProvider,
  onContinue: () => void = () => undefined,
) {
  return surface === "onboarding" ? (
    <ScientGettingStartedShell
      canGoBack={false}
      currentStep="agent"
      journey={["agent", "preferences", "start"]}
      onBack={() => undefined}
      onSkip={() => undefined}
    >
      <GettingStartedAgentStep
        canContinue={provider.auth.status === "authenticated"}
        choices={[
          {
            driverKind: provider.driver,
            icon: () => null,
            label: "Codex",
            detail: "OpenAI · ChatGPT subscription",
            status: "Not installed",
            ready: provider.auth.status === "authenticated",
            actionable: true,
            entry: {
              instanceId: provider.instanceId,
              driverKind: provider.driver,
              displayName: "Codex",
              enabled: true,
              installed: provider.installed,
              status: provider.status,
              isDefault: true,
              isAvailable: true,
              snapshot: provider,
              models: [],
            },
          },
        ]}
        environmentId={EnvironmentId.make("local")}
        onContinue={onContinue}
        onSelect={() => undefined}
        selectedEntry={null}
      />
    </ScientGettingStartedShell>
  ) : (
    <ProviderHeader provider={provider} />
  );
}

function setup() {
  vi.clearAllMocks();
  locality.onThisDevice = true;
  commands.plan.mockResolvedValue({
    action: "install",
    target: "darwin-arm64",
    version: "0.161.0",
    downloadBytes: 100,
    sourceLabel: "Official release",
    catalogRevision: "test:1",
    message: "Ready to install.",
  });
  commands.start.mockResolvedValue(operation({ status: "preparing" }));
}

describe.each(SURFACES)("%s runtime progress", (surface) => {
  it("survives start acknowledgement, closing details and remount without another transaction", async () => {
    setup();

    await page.viewport(1280, 800);
    const view = (provider: ServerProvider) => runtimeSurface(surface, provider);
    // The host supplies the runtime snapshot directly, without navigation.
    await using first = await render(view(snapshot()), { router: false });
    await page
      .getByRole("button", {
        name: surface === "onboarding" ? "Install & sign in" : "Install Codex",
        exact: true,
      })
      .click();
    await expect.poll(() => commands.start.mock.calls.length).toBe(1);

    // Acknowledgement ends local pending; canonical snapshots own ongoing progress.
    await commands.start.mock.results[0]!.value;
    await first.rerender(view(operation({})));
    await expect.element(page.getByLabelText("Download progress 42%")).toBeVisible();
    await page.getByRole("button", { name: "Installing Codex", exact: true }).click();
    await expect.element(page.getByRole("dialog")).toBeVisible();
    await page.getByRole("button", { name: "Close details" }).click();
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();

    await first.rerender(view(operation({ downloadedBytes: 73 })));
    await expect.element(page.getByLabelText("Download progress 73%")).toBeVisible();
    const manage = first.container.querySelector<HTMLButtonElement>(
      'button[aria-label="Manage Codex"]',
    )!;
    expect(manage.textContent).not.toContain("Manage");
    expect(manage.disabled).toBe(false);

    await first.unmount();
    await using screen = await render(view(operation({ downloadedBytes: 73 })), {
      container: first.container,
      router: false,
    });
    await expect.element(page.getByLabelText("Download progress 73%")).toBeVisible();
    await page.getByRole("button", { name: "Manage Codex", exact: true }).click();
    await expect.element(page.getByRole("dialog")).toBeVisible();
    await page.getByRole("button", { name: "Close details" }).click();

    await screen.rerender(view(operation({ status: "testing" })));
    await expect.element(page.getByRole("button", { name: "Verifying Codex" })).toBeVisible();
    expect(screen.container.textContent).not.toContain("73%");
    for (const status of ["succeeded", "cancelled", "failed"] as const) {
      await screen.rerender(view(operation({ status, finishedAt: "2026-10-08T00:01:00.000Z" })));
      expect(screen.container.querySelector('[role="status"]')).toBeNull();
      expect(screen.container.textContent).not.toContain("Verifying");
    }
    expect(commands.plan).toHaveBeenCalledTimes(1);
    expect(commands.start).toHaveBeenCalledTimes(1);
  });
});

describe("row sign-in", () => {
  function signedOut(
    driver: string,
    methods: ReadonlyArray<ProviderConnectionMethod>,
    current: ProviderConnectionOperation | null = null,
  ): ServerProvider {
    return {
      ...snapshot(),
      instanceId: ProviderInstanceId.make(driver),
      driver: ProviderDriverKind.make(driver),
      displayName: "Provider",
      installed: true,
      version: "1.0.0",
      connection: { methods: [...methods], canDisconnect: false, operation: current },
    };
  }

  function waiting(patch: Partial<ProviderConnectionOperation>): ProviderConnectionOperation {
    return {
      operationId: "connect-1",
      method: "antigravity_google",
      status: "waiting_for_browser",
      startedAt: "2026-10-18T00:00:00.000Z",
      finishedAt: null,
      message: "Finish signing in.",
      ...patch,
    };
  }

  function row(provider: ServerProvider, onManage: () => void) {
    return (
      <ProviderSettingsLifecycleAction
        displayName="Provider"
        environmentId={EnvironmentId.make("local")}
        onManage={onManage}
        provider={provider}
      />
    );
  }

  it("starts Codex sign-in with one click", async () => {
    setup();
    const onManage = vi.fn();
    const method = "codex_browser";
    commands.connect.mockResolvedValue(
      signedOut("codex", [method], waiting({ method, authorizationUrlKind: "primary" })),
    );
    // Row actions delegate navigation to onManage.
    await using _screen = await render(row(signedOut("codex", [method]), onManage), {
      router: false,
    });
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect.poll(() => commands.connect.mock.calls).toEqual([[method]]);
    await commands.connect.mock.results[0]!.value;
    expect(onManage).not.toHaveBeenCalled();
  });

  it("also opens the setup view on another device, for pasting the return URL", async () => {
    setup();
    locality.onThisDevice = false;
    const onManage = vi.fn();
    commands.connect.mockResolvedValue(
      signedOut(
        "antigravity",
        ["antigravity_google"],
        waiting({ authorizationUrlKind: "primary", authorizationResponseKind: "callback_url" }),
      ),
    );
    // Row actions delegate navigation to onManage.
    await using _screen = await render(
      row(signedOut("antigravity", ["antigravity_google"]), onManage),
      {
        router: false,
      },
    );
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect.poll(() => commands.connect.mock.calls).toEqual([["antigravity_google"]]);
    await commands.connect.mock.results[0]!.value;
    expect(onManage).toHaveBeenCalledTimes(1);
  });

  it("opens the setup view when the browser sign-in shows a code to paste back", async () => {
    setup();

    const onManage = vi.fn();
    const waitingForCode = signedOut(
      "antigravity",
      ["antigravity_google"],
      waiting({
        authorizationUrlKind: "primary",
        acceptsAuthorizationCode: true,
        authorizationResponseKind: "code",
      }),
    );
    commands.connect.mockResolvedValue(waitingForCode);
    // Row actions delegate navigation to onManage.
    await using screen = await render(
      row(signedOut("antigravity", ["antigravity_google"]), onManage),
      {
        router: false,
      },
    );
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect.poll(() => commands.connect.mock.calls).toEqual([["antigravity_google"]]);
    await commands.connect.mock.results[0]!.value;
    expect(onManage).toHaveBeenCalledTimes(1);

    // Back on the row, it says what the sign-in waits for instead of spinning.
    await screen.rerender(row(waitingForCode, onManage));
    await page.getByRole("button", { name: "Enter code", exact: true }).click();
    expect(onManage).toHaveBeenCalledTimes(2);
  });
});

function finishedInstall(): ServerProvider {
  const done = operation({ status: "succeeded" });
  return {
    ...done,
    installed: true,
    connection: {
      ...done.connection!,
      runtime: { ...done.connection!.runtime!, source: "scient_managed", actions: [] },
    },
  };
}
it("starts one browser sign-in when the requested installation finishes", async () => {
  setup();
  commands.connect.mockResolvedValue(snapshot());
  const view = (p: ServerProvider) => runtimeSurface("onboarding", p);
  await using screen = await render(view(snapshot()), { router: false });
  await page.getByRole("button", { name: "Install & sign in" }).click();
  await expect.poll(() => commands.start.mock.calls.length).toBe(1);
  await screen.rerender(view(operation({})));
  expect(commands.connect).not.toHaveBeenCalled();
  await screen.rerender(view(finishedInstall()));
  await screen.rerender(view(finishedInstall()));
  await expect.poll(() => commands.connect.mock.calls).toEqual([["codex_browser"]]);
});
it("ignores other installs, failures, and late success after failure", async () => {
  setup();
  const view = (p: ServerProvider) => runtimeSurface("onboarding", p);
  await using screen = await render(view(snapshot()), { router: false });
  await page.getByRole("button", { name: "Install & sign in" }).click();
  await expect.poll(() => commands.start.mock.calls.length).toBe(1);
  await screen.rerender(view(operation({ operationId: "unrelated", status: "succeeded" })));
  await screen.rerender(view(operation({ status: "failed" })));
  await screen.rerender(view(finishedInstall()));
  expect(commands.connect).not.toHaveBeenCalled();
});
it("continues without another login if installation finds a signed-in account", async () => {
  setup();
  const next = vi.fn(),
    revealWindow = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("desktopBridge", { revealWindow });
  try {
    const view = (p: ServerProvider) => runtimeSurface("onboarding", p, next);
    await using screen = await render(view(snapshot()), { router: false });
    await page.getByRole("button", { name: "Install & sign in" }).click();
    await expect.poll(() => commands.start.mock.calls.length).toBe(1);
    using _clock = fakeTimers();
    await screen.rerender(
      view({ ...finishedInstall(), auth: { status: "authenticated", required: true } }),
    );
    await expect.element(page.getByRole("button", { name: "Continue" })).toBeVisible();
    await vi.advanceTimersByTimeAsync(1100);
    expect(next).not.toHaveBeenCalled();
    await page.getByRole("button", { name: "Continue" }).click();
    expect(next).toHaveBeenCalledTimes(1);
    expect(revealWindow).toHaveBeenCalledTimes(1);
    expect(commands.connect).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

it("only brings the initiating window forward on a matching verified request", async () => {
  setup();
  commands.connect.mockResolvedValue(snapshot());
  const next = vi.fn(),
    revealWindow = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("desktopBridge", { revealWindow });
  try {
    const view = (p: ServerProvider) => runtimeSurface("onboarding", p, next);
    await using screen = await render(view(snapshot()), { router: false });
    await page.getByRole("button", { name: "Install & sign in" }).click();
    await expect.poll(() => commands.start.mock.calls.length).toBe(1);
    const done = finishedInstall();
    await screen.rerender(view(done));
    await expect.poll(() => commands.connect.mock.calls.length).toBe(1);
    const verified = (id: string): ServerProvider => ({
      ...done,
      auth: { status: "authenticated", required: true },
      connection: {
        ...done.connection!,
        operation: {
          operationId: "connect-2",
          method: "codex_browser",
          status: "connected",
          signInRequestId: id,
          startedAt: "2026-10-18T00:00:00.000Z",
          finishedAt: "2026-10-18T00:01:00.000Z",
          message: "Connected.",
        },
      },
    });
    await screen.rerender(view(verified("signin-previous")));
    expect(revealWindow).not.toHaveBeenCalled();
    using _clock = fakeTimers();
    await screen.rerender(view(verified("signin-current")));
    await expect.element(page.getByRole("status").getByText("Connected")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Continue" })).toBeVisible();
    await vi.advanceTimersByTimeAsync(1100);
    expect(next).not.toHaveBeenCalled();
    await page.getByRole("button", { name: "Continue" }).click();
    expect(next).toHaveBeenCalledTimes(1);
    expect(revealWindow).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllGlobals();
  }
});
it("starts Claude subscription login on install and keeps its code card available", async () => {
  setup();
  commands.connect.mockResolvedValue({
    ...finishedInstall(),
    connection: {
      ...finishedInstall().connection!,
      operation: {
        status: "waiting_for_browser",
        method: "claude_subscription",
        authorizationUrlKind: "manual_fallback",
        acceptsAuthorizationCode: true,
      },
    },
  });
  const view = (p: ServerProvider) =>
    runtimeSurface("onboarding", {
      ...p,
      driver: ProviderDriverKind.make("claudeAgent"),
      connection: { ...p.connection!, methods: ["claude_subscription", "claude_console"] },
    });
  await using screen = await render(view(snapshot()), { router: false });
  await page.getByRole("button", { name: "Install & sign in" }).click();
  await expect.poll(() => commands.start.mock.calls.length).toBe(1);
  await screen.rerender(view(finishedInstall()));
  await expect.poll(() => commands.connect.mock.calls).toEqual([["claude_subscription"]]);
  await expect.element(page.getByRole("dialog", { name: "Provider details" })).toBeVisible();
  await screen.rerender(
    view({
      ...finishedInstall(),
      auth: { status: "authenticated", required: true },
      connection: {
        ...finishedInstall().connection!,
        operation: {
          status: "connected",
          method: "claude_subscription",
          operationId: "claude",
          signInRequestId: "signin-current",
          message: "Connected",
          startedAt: "2026-10-18T00:00:00.000Z",
          finishedAt: "2026-10-18T00:00:05.000Z",
        },
      },
    }),
  );
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  await page.getByRole("button", { name: "Manage Codex" }).click();
  await expect.element(page.getByRole("dialog")).toBeVisible();
});

it("opens model account choice after installing Scient Agent with no sign-in methods", async () => {
  setup();
  const view = (p: ServerProvider) =>
    runtimeSurface("onboarding", {
      ...p,
      driver: ProviderDriverKind.make("scient-agent"),
      connection: {
        ...p.connection!,
        methods: [],
        accounts: [
          {
            id: "chatgpt",
            name: "ChatGPT",
            kind: "account",
            connected: false,
            canDisconnect: false,
          },
        ],
      },
    });
  await using screen = await render(view(snapshot()), { router: false });
  await page.getByRole("button", { name: "Install Codex" }).click();
  await expect.poll(() => commands.start.mock.calls.length).toBe(1);
  await screen.rerender(view(finishedInstall()));
  await expect.element(page.getByRole("dialog", { name: "Provider details" })).toBeVisible();
  expect(commands.connect).not.toHaveBeenCalled();
});

it("keeps Manage beside the action at phone width and permits sign-in with the default browser profile", async () => {
  setup();
  commands.connect.mockResolvedValue(finishedInstall());
  const { innerWidth, innerHeight } = window;
  vi.stubGlobal("desktopBridge", {
    providerSignInBrowsers: async () => ({
      defaultChrome: true,
      profiles: [
        { directory: "Default", name: "Personal" },
        { directory: "Profile 1", name: "Work" },
      ],
    }),
  });
  try {
    await page.viewport(390, 800);
    await using screen = await render(runtimeSurface("onboarding", finishedInstall()), {
      router: false,
    });
    await expect.element(page.getByLabelText("Sign-in browser")).toHaveTextContent("Chrome");
    const signIn = page.getByRole("button", { name: "Sign in", exact: true });
    await signIn.click();
    await expect.poll(() => commands.connect.mock.calls).toEqual([["codex_browser"]]);
    await screen.rerender(
      runtimeSurface("onboarding", {
        ...finishedInstall(),
        auth: { status: "authenticated", required: true },
      }),
    );
    const status = page.getByText("Connected", { exact: true });
    await expect.element(status).toBeVisible();
    const manage = page
      .getByRole("button", { name: "Manage Codex" })
      .element()
      .getBoundingClientRect();
    const label = status.element().getBoundingClientRect();
    expect(manage.left).toBeGreaterThanOrEqual(label.right);
    expect(Math.abs(manage.top + manage.height / 2 - label.top - label.height / 2)).toBeLessThan(2);
    expect(manage.right).toBeLessThanOrEqual(window.innerWidth);
  } finally {
    vi.unstubAllGlobals();
    await page.viewport(innerWidth, innerHeight);
  }
});

function parallelSetup(scient: ServerProvider, claude: ServerProvider) {
  const providers = [
    {
      ...scient,
      driver: ProviderDriverKind.make("scient"),
      instanceId: ProviderInstanceId.make("scient"),
      displayName: "Scient",
      auth: { status: "unauthenticated", required: false },
      connection: {
        ...scient.connection!,
        methods: [],
        accounts: scient.installed
          ? [
              {
                id: "chatgpt",
                name: "ChatGPT",
                kind: "account",
                connected: false,
                canDisconnect: false,
              },
            ]
          : [],
      },
    },
    {
      ...claude,
      driver: ProviderDriverKind.make("claudeAgent"),
      instanceId: ProviderInstanceId.make("claudeAgent"),
      displayName: "Claude",
      connection: { ...claude.connection!, methods: ["claude_subscription", "claude_console"] },
    },
  ] satisfies ServerProvider[];
  return providerList(providers);
}

function providerList(providers: ServerProvider[], modelsReady = true) {
  return (
    <ScientGettingStartedShell
      canGoBack={false}
      currentStep="agent"
      journey={["agent", "preferences", "start"]}
      onBack={() => {}}
      onSkip={() => {}}
    >
      <GettingStartedAgentStep
        canContinue={false}
        environmentId={EnvironmentId.make("local")}
        selectedEntry={null}
        onSelect={() => {}}
        onContinue={() => {}}
        choices={providers.map((p) => ({
          driverKind: p.driver,
          icon: DRIVER_OPTIONS.find((d) => d.value === p.driver)!.icon,
          ...gettingStartedProviderCopy(
            DRIVER_OPTIONS.find((d) => d.value === p.driver)!,
            mSource,
          ),
          status: "",
          ready: modelsReady && p.auth.status === "authenticated",
          actionable: true,
          entry: {
            instanceId: p.instanceId,
            driverKind: p.driver,
            displayName: p.displayName ?? p.driver,
            enabled: true,
            installed: p.installed,
            status: p.status,
            isDefault: true,
            isAvailable: true,
            snapshot: p,
            models: [],
          },
        }))}
      />
    </ScientGettingStartedShell>
  );
}

it.each(["Scient", "Claude"])(
  "retains both setup cards when %s finishes installing first",
  async (first) => {
    setup();
    commands.connect.mockResolvedValue({
      connection: {
        operation: {
          status: "waiting_for_browser",
          method: "claude_subscription",
          authorizationUrlKind: "manual_fallback",
          acceptsAuthorizationCode: true,
        },
      },
    });
    await using screen = await render(parallelSetup(snapshot(), snapshot()), { router: false });
    await expect.element(page.getByText("Scient Agent", { exact: true })).toBeVisible();
    await expect
      .element(page.getByText("ScientFactory · ChatGPT, Claude & more", { exact: true }))
      .toBeVisible();
    await expect
      .element(page.getByText("Anthropic · Claude subscription", { exact: true }))
      .toBeVisible();
    await page.getByRole("button", { name: "Install Scient Agent", exact: true }).click();
    await page.getByRole("button", { name: "Install & sign in" }).click();
    await expect.poll(() => commands.start.mock.calls.length).toBe(2);
    const ready = finishedInstall();
    await screen.rerender(
      first === "Scient" ? parallelSetup(ready, snapshot()) : parallelSetup(snapshot(), ready),
    );
    const dialog = page.getByRole("dialog");
    await expect.element(dialog).toBeVisible();
    expect(dialog.element().textContent).toContain(first);
    await screen.rerender(parallelSetup(ready, ready));
    expect(commands.connect).toHaveBeenCalledTimes(first === "Claude" ? 1 : 0);
    await expect.element(dialog).toBeVisible();
    expect(dialog.element().textContent).toContain(first);
    if (first === "Claude") {
      await screen.rerender(
        parallelSetup(ready, {
          ...ready,
          auth: { required: true, status: "authenticated" },
          connection: {
            ...ready.connection!,
            operation: {
              status: "connected",
              method: "claude_subscription",
              operationId: "claude",
              signInRequestId: "signin-current",
              message: "Connected",
              startedAt: "2026-10-18T00:00:00.000Z",
              finishedAt: "2026-10-18T00:00:05.000Z",
            },
          },
        }),
      );
    } else {
      await page.getByRole("button", { name: "Close details" }).click();
    }
    await expect
      .element(dialog.getByText(first === "Claude" ? "Scient" : "Claude", { exact: true }))
      .toBeVisible();
    expect(commands.connect).toHaveBeenCalledTimes(1);
    await page.getByRole("button", { name: "Close details" }).click();
    await expect.element(dialog).not.toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "Manage Scient Agent" }))
      .toHaveTextContent("Manage");
  },
);

function browserList(codex: ServerProvider, antigravity: ServerProvider, cursor?: ServerProvider) {
  const other = (
    p: ServerProvider,
    name: "Antigravity" | "Cursor",
    method: ProviderConnectionMethod,
  ) => ({
    ...p,
    instanceId: ProviderInstanceId.make(name.toLowerCase()),
    driver: ProviderDriverKind.make(name.toLowerCase()),
    displayName: name,
    connection: { ...p.connection!, methods: [method] },
  });
  return providerList([
    codex,
    other(antigravity, "Antigravity", "antigravity_google"),
    ...(cursor ? [other(cursor, "Cursor", "cursor_browser")] : []),
  ]);
}

function login(status: ProviderConnectionOperation["status"], id = "codex-login"): ServerProvider {
  const p = finishedInstall();
  return {
    ...p,
    auth: { required: true, status: status === "connected" ? "authenticated" : "unauthenticated" },
    connection: {
      ...p.connection!,
      operation: {
        operationId: id,
        method: "codex_browser",
        status,
        signInRequestId: "signin-current",
        message: "Sign in",
        authorizationUrlKind: "primary",
        startedAt: "2026-12-14T12:00:00.000Z",
        finishedAt: null,
      },
    },
  };
}

async function installAll(count: number) {
  for (let n = 0; n < count; n++)
    await page.getByRole("button", { name: "Install & sign in" }).nth(n).click();
  await expect.poll(() => commands.start.mock.calls.length).toBe(count);
}

it.each(["connected", "cancelled", "failed"] as const)(
  "holds the second sign-in until the first is %s",
  async (status) => {
    setup();
    commands.connect
      .mockResolvedValueOnce(login("waiting_for_browser"))
      .mockResolvedValue(login("waiting_for_browser", "next"));
    await using screen = await render(browserList(snapshot(), snapshot()), { router: false });
    await installAll(2);
    await screen.rerender(browserList(finishedInstall(), finishedInstall()));
    await expect.poll(() => commands.connect.mock.calls).toEqual([["codex_browser"]]);
    await expect.element(page.getByRole("button", { name: "Sign in now" })).toBeVisible();
    await screen.rerender(browserList(login("verifying"), finishedInstall()));
    expect(commands.connect).toHaveBeenCalledTimes(1);
    await screen.rerender(browserList(login(status), finishedInstall()));
    await expect
      .poll(() => commands.connect.mock.calls)
      .toEqual([["codex_browser"], ["antigravity_google"]]);
  },
);

it("lets the user jump ahead once, and waits for both sign-ins before the third", async () => {
  setup();
  commands.connect
    .mockResolvedValueOnce(login("waiting_for_browser"))
    .mockResolvedValue(login("waiting_for_browser", "next"));
  await using screen = await render(browserList(snapshot(), snapshot(), snapshot()), {
    router: false,
  });
  await installAll(3);
  const ready = finishedInstall();
  await screen.rerender(browserList(ready, ready, ready));
  await expect.poll(() => commands.connect.mock.calls.length).toBe(1);
  await page.getByRole("button", { name: "Sign in now" }).nth(1).click();
  await expect
    .poll(() => commands.connect.mock.calls)
    .toEqual([["codex_browser"], ["cursor_browser"]]);
  await screen.rerender(
    browserList(login("connected"), ready, login("waiting_for_browser", "next")),
  );
  expect(commands.connect).toHaveBeenCalledTimes(2);
  await screen.rerender(browserList(login("connected"), ready, login("connected", "next")));
  await expect
    .poll(() => commands.connect.mock.calls)
    .toEqual([["codex_browser"], ["cursor_browser"], ["antigravity_google"]]);
});

it("continues after a start error, and ignores stale successes after leaving Connect", async () => {
  setup();
  commands.connect
    .mockRejectedValueOnce(new Error("Could not start"))
    .mockResolvedValue(login("waiting_for_browser", "active"));
  await using screen = await render(browserList(snapshot(), snapshot(), snapshot()), {
    router: false,
  });
  await installAll(3);
  const ready = finishedInstall();
  await screen.rerender(browserList(ready, ready, ready));
  await expect
    .poll(() => commands.connect.mock.calls)
    .toEqual([["codex_browser"], ["antigravity_google"]]);
  await expect.element(page.getByText("Waiting to sign in")).toBeVisible();
  await screen.rerender(<div>Next step</div>);
  await screen.rerender(browserList(ready, login("connected", "active"), ready));
  expect(commands.connect).toHaveBeenCalledTimes(2);
  await expect.element(page.getByText("Waiting to sign in")).not.toBeInTheDocument();
});

it("waits for an explicit sign-in and skips an account connected in the meantime", async () => {
  setup();
  commands.connect.mockResolvedValue(login("waiting_for_browser"));
  const ready = finishedInstall();
  await using screen = await render(browserList(ready, snapshot(), snapshot()), { router: false });
  await installAll(2);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await screen.rerender(browserList(ready, ready, ready));
  expect(commands.connect).toHaveBeenCalledTimes(1);
  await screen.rerender(browserList(login("verifying"), login("connected", "external"), ready));
  expect(commands.connect).toHaveBeenCalledTimes(1);
  await screen.rerender(browserList(login("connected"), login("connected", "external"), ready));
  await expect
    .poll(() => commands.connect.mock.calls)
    .toEqual([["codex_browser"], ["cursor_browser"]]);
});

it.each(["in flight", "awaiting a snapshot"])(
  "leaves focus with the second browser when its launch is %s",
  async (phase) => {
    setup();
    const revealWindow = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("desktopBridge", { revealWindow });
    const second = Promise.withResolvers<ServerProvider>();
    try {
      commands.connect
        .mockResolvedValueOnce(login("waiting_for_browser"))
        .mockReturnValueOnce(second.promise);
      await using screen = await render(browserList(snapshot(), snapshot()), { router: false });
      await installAll(2);
      const ready = finishedInstall();
      await screen.rerender(browserList(ready, ready));
      await page.getByRole("button", { name: "Sign in now" }).click();
      expect(commands.connect).toHaveBeenCalledTimes(2);
      if (phase === "awaiting a snapshot") second.resolve(login("waiting_for_browser", "second"));
      await screen.rerender(browserList(login("connected"), ready));
      expect(revealWindow).not.toHaveBeenCalled();
      second.resolve(login("waiting_for_browser", "second"));
      await screen.rerender(browserList(login("connected"), login("connected", "second")));
      await expect.poll(() => revealWindow.mock.calls.length).toBe(1);
    } finally {
      second.resolve(snapshot());
      vi.unstubAllGlobals();
    }
  },
);

it("keeps the queue paused after closing an account dialog until its operation settles", async () => {
  setup();
  const ready = finishedInstall();
  const account = (status: ProviderConnectionOperation["status"]) => ({
    ...ready,
    connection: {
      ...ready.connection!,
      accountOperation: login(status, "account-login").connection!.operation,
    },
  });
  commands.connect
    .mockResolvedValueOnce(account("waiting_for_browser"))
    .mockResolvedValue(login("waiting_for_browser", "second"));
  await using screen = await render(parallelSetup(snapshot(), snapshot()), { router: false });
  await page.getByRole("button", { name: "Install Scient Agent" }).click();
  await page.getByRole("button", { name: "Install & sign in" }).click();
  await screen.rerender(parallelSetup(ready, snapshot()));
  await screen.rerender(parallelSetup(ready, ready));
  await page.getByRole("button", { name: "Start account login" }).click();
  await screen.rerender(parallelSetup(ready, ready));
  expect(commands.connect.mock.calls).toEqual([["account"]]);
  await screen.rerender(parallelSetup(account("waiting_for_browser"), ready));
  expect(commands.connect.mock.calls).toEqual([["account"]]);
  await screen.rerender(parallelSetup(account("cancelled"), ready));
  await expect
    .poll(() => commands.connect.mock.calls)
    .toEqual([["account"], ["claude_subscription"]]);
});

it("drops queued method selection when auth succeeds before models arrive", async () => {
  setup();
  const ready = finishedInstall();
  const select = (p: ServerProvider): ServerProvider => ({
    ...p,
    connection: { ...p.connection!, methods: ["codex_device_code"] },
  });
  const other = (p: ServerProvider): ServerProvider => ({
    ...p,
    driver: ProviderDriverKind.make("antigravity"),
    instanceId: ProviderInstanceId.make("antigravity"),
    displayName: "Antigravity",
    connection: { ...p.connection!, methods: ["antigravity_google"] },
  });
  commands.connect.mockResolvedValue(login("waiting_for_browser", "second"));
  await using screen = await render(providerList([select(snapshot()), other(snapshot())]), {
    router: false,
  });
  await page.getByRole("button", { name: "Install Codex", exact: true }).click();
  await page.getByRole("button", { name: "Install & sign in" }).click();
  await screen.rerender(providerList([select(snapshot()), other(ready)]));
  await screen.rerender(
    providerList([select(ready), other(login("waiting_for_browser", "second"))]),
  );
  await expect.element(page.getByText("Waiting for setup")).toBeVisible();
  await screen.rerender(
    providerList([select(login("connected")), other(login("connected", "second"))], false),
  );
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
});
