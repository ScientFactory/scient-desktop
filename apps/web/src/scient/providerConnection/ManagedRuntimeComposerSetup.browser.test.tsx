import "../../index.css";

import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

import { act, render as _fixtureRender, type Screen } from "../../../test/render";

import { DroidInlineSetup } from "./DroidInlineSetup";
import { PiInlineSetup } from "./PiInlineSetup";
import type { ProviderLifecycleController } from "./useProviderLifecycleController";

describe("DroidInlineSetup", () => {
  const controller = {
    startConnection: vi.fn(),
    cancelConnection: vi.fn(),
    submitAuthorizationCode: vi.fn(),
    disconnect: vi.fn(),
    signInKey: {
      environmentId: "environment-test",
      instanceId: "sign-in-test",
    } as ProviderLifecycleController["signInKey"],
    openAuthorizationPage: vi.fn(),
    planRuntime: vi.fn(),
    startRuntime: vi.fn(),
    cancelRuntime: vi.fn(),
    updateExternalRuntime: vi.fn(),
    refresh: vi.fn(),
  } as unknown as ProviderLifecycleController;

  const provider: ServerProvider = {
    instanceId: ProviderInstanceId.make("droid"),
    driver: ProviderDriverKind.make("droid"),
    displayName: "Droid",
    enabled: true,
    installed: true,
    version: "0.202.0",
    status: "warning",
    auth: { status: "unauthenticated", required: true },
    checkedAt: "2026-08-23T08:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    connection: {
      methods: ["droid_device_pairing"],
      canDisconnect: false,
      operation: null,
      runtime: {
        source: "scient_managed",
        supportTier: "fully_assisted",
        target: "darwin-arm64",
        actions: ["repair", "remove"],
        managedVersion: "0.202.0",
        previousManagedVersion: null,
        operation: null,
        message: "Managed Droid is ready.",
      },
    },
  };

  const render = async (_fixture: _Fixture, snapshot: ServerProvider, accountAction?: ReactNode) =>
    await _renderMarkup(
      _fixture,
      <DroidInlineSetup
        accountAction={accountAction}
        controller={controller}
        displayName="Droid"
        provider={snapshot}
      />,
    );

  it("keeps managed runtime recovery available without requiring account sign-in", async () => {
    await using _fixture = _createFixture();
    vi.clearAllMocks();

    const markup = await render(_fixture, {
      ...provider,
      status: "error",
      auth: { status: "unknown", required: true },
      message: "Droid CLI is installed but ACP startup failed.",
    });

    expect(markup).toContain("Droid needs repair");
    expect(markup).toContain("Repair Droid");
    expect(markup).not.toContain("Sign in with Factory");
  });

  describe("a status check that failed on a system installation", () => {
    const failed: ServerProvider = {
      ...provider,
      status: "error",
      auth: { status: "unknown" },
      message:
        "Droid CLI is installed but ACP startup failed: Droid exited with code 3 before it was ready.",
      connection: {
        ...provider.connection!,
        // No account capabilities were read, so no sign-in method is offered.
        methods: [],
        runtime: {
          ...provider.connection!.runtime!,
          source: "system",
          actions: [],
          managedVersion: null,
        },
      },
    };

    it("shows the runtime failure with its real error and a retry, not a sign-in state", async () => {
      await using _fixture = _createFixture();
      vi.clearAllMocks();

      const markup = await render(_fixture, failed);

      expect(markup).toContain("Droid couldn’t start");
      expect(markup).toContain("Droid exited with code 3 before it was ready.");
      expect(markup).toContain('role="alert"');
      expect(markup).toContain('aria-label="Check Droid again"');
      expect(markup).toContain("Try again");
      expect(markup).not.toContain("Assisted sign in unavailable");
      expect(markup).not.toContain("Sign in");
      expect(markup).not.toContain("Factory subscription");
    });
  });

  it("does not suggest a subscription sign-in when Factory rejected FACTORY_API_KEY", async () => {
    await using _fixture = _createFixture();
    vi.clearAllMocks();

    const message =
      "Factory rejected FACTORY_API_KEY: 401 Invalid API key. Correct the key in Droid's environment, then check again.";
    const markup = await render(_fixture, {
      ...provider,
      auth: { status: "unauthenticated", required: true, type: "apiKey" },
      message,
      // The key is the environment's: Scient offers no sign-in that would replace it.
      connection: { ...provider.connection!, methods: [] },
    });

    expect(markup).toContain("Factory rejected the API key");
    expect(markup).toContain("401 Invalid API key");
    expect(markup).toContain('aria-label="Check Droid again"');
    expect(markup).not.toContain("Assisted sign in unavailable");
    expect(markup).not.toContain("Sign in with Factory");
    expect(markup).not.toContain("Factory subscription");
  });

  // regression: e1a7c2e200 fix(web): keep Droid's and Pi's Connect models, one primary action per frame
  // (sole guard of the installed/probe gate on the sign-in frame's Connect models)
  it("renders the composer's models action as the connected frame's action, and quietly elsewhere", async () => {
    await using _fixture = _createFixture();
    vi.clearAllMocks();

    const renderWithModels = async (_fixture: _Fixture, snapshot: ServerProvider) =>
      await _renderMarkup(
        _fixture,
        <DroidInlineSetup
          controller={controller}
          displayName="Droid"
          modelsActions={{
            primary: <button type="button">Connect models (primary)</button>,
            secondary: <button type="button">Connect models (secondary)</button>,
          }}
          provider={snapshot}
        />,
      );
    const connected = await renderWithModels(_fixture, {
      ...provider,
      status: "ready",
      auth: { status: "authenticated", required: true, label: "Factory account" },
      models: [{ slug: "auto", name: "Auto", isCustom: false, capabilities: null }],
    });

    expect(connected.match(/data-provider-onboarding-view="assisted"/g)).toHaveLength(1);
    expect(connected).toMatch(/^<div[^>]*data-provider-onboarding-view="assisted"/);
    expect(connected).toMatch(
      /Droid is ready.*<button type="button">Connect models \(primary\)<\/button>/,
    );
    // Custom models need Droid, not a Factory account.
    expect(await renderWithModels(_fixture, provider)).toMatch(
      /Sign in with Factory.*<button type="button">Connect models \(secondary\)<\/button>/,
    );
    expect(await renderWithModels(_fixture, { ...provider, installed: false })).not.toContain(
      "Connect models",
    );
    expect(await renderWithModels(_fixture, { ...provider, probePending: true })).not.toContain(
      "Connect models",
    );
  });

  function _createFixture() {
    const stack = new AsyncDisposableStack();
    return { stack, [Symbol.asyncDispose]: () => stack.disposeAsync() };
  }
  type _Fixture = ReturnType<typeof _createFixture>;

  async function _renderMarkup(_fixture: _Fixture, ui: ReactNode): Promise<string> {
    const screen = _fixture.stack.use(await _fixtureRender(ui, { router: false }));
    return screen.container.innerHTML;
  }
});

describe("DroidInlineSetup status checks", () => {
  const refresh = vi.fn();
  const startConnection = vi.fn();
  const planRuntime = vi.fn();
  const controller = {
    startConnection,
    cancelConnection: vi.fn(),
    submitAuthorizationCode: vi.fn(),
    disconnect: vi.fn(),
    signInKey: {
      environmentId: "environment-test",
      instanceId: "sign-in-test",
    } as ProviderLifecycleController["signInKey"],
    openAuthorizationPage: vi.fn(),
    planRuntime,
    startRuntime: vi.fn(),
    cancelRuntime: vi.fn(),
    updateExternalRuntime: vi.fn(),
    refresh,
  } satisfies ProviderLifecycleController;

  const failed: ServerProvider = {
    instanceId: ProviderInstanceId.make("droid"),
    driver: ProviderDriverKind.make("droid"),
    displayName: "Droid",
    enabled: true,
    installed: true,
    version: "0.230.0",
    status: "error",
    auth: { status: "unknown" },
    message:
      "Droid CLI is installed but ACP startup failed: Droid exited with code 3 before it was ready.",
    checkedAt: "2026-10-01T08:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    connection: {
      methods: [],
      canDisconnect: false,
      operation: null,
      runtime: {
        source: "system",
        supportTier: "fully_assisted",
        target: "darwin-arm64",
        actions: [],
        managedVersion: null,
        previousManagedVersion: null,
        operation: null,
        message: "Scient is using the healthy Droid runtime already installed on this computer.",
      },
    },
  };

  async function _setupFixture0(_fixture: _Fixture) {
    refresh.mockReset();
    startConnection.mockReset();
    planRuntime.mockReset();
    _fixture.host = document.createElement("div");
    document.body.append(_fixture.host);
    _fixture.root0 = _fixture.stack.use(
      await _fixtureRender(null, { container: _fixture.host, router: false }),
    );
  }
  async function _cleanupFixture1(_fixture: _Fixture) {
    await act(async () => await _fixture.root0.unmount());
    _fixture.host.remove();
    vi.unstubAllGlobals();
  }

  const mount = async (_fixture: _Fixture, provider: ServerProvider) =>
    await act(
      async () =>
        await _fixture.root0.rerender(
          <DroidInlineSetup controller={controller} displayName="Droid" provider={provider} />,
        ),
    );
  const checkAgain = (_fixture: _Fixture) =>
    [..._fixture.host.querySelectorAll("button")].find(
      (button) => button.getAttribute("aria-label") === "Check Droid again",
    );

  it("runs one status check when a failed start is retried", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    let settle: (provider: ServerProvider) => void = () => undefined;
    refresh.mockReturnValue(new Promise<ServerProvider>((resolve) => (settle = resolve)));
    await mount(_fixture, failed);

    await act(async () => checkAgain(_fixture)!.click());
    expect(refresh).toHaveBeenCalledTimes(1);
    // Busy while the check runs: a second click cannot start another Droid session.
    expect(checkAgain(_fixture)!.disabled).toBe(true);
    expect(_fixture.host.textContent).toContain("Droid couldn’t start");

    await act(async () => settle(failed));
    expect(checkAgain(_fixture)!.disabled).toBe(false);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("checks the account once from the sign-in state, without starting a sign-in", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const signedOut: ServerProvider = {
      ...failed,
      status: "warning",
      auth: { status: "unauthenticated", required: true },
      message: "Droid is installed. Sign in with your existing Factory subscription.",
      connection: { ...failed.connection!, methods: ["droid_device_pairing"] },
    };
    refresh.mockResolvedValue(signedOut);
    await mount(_fixture, signedOut);
    expect(_fixture.host.textContent).toContain("Sign in required");

    await act(async () => checkAgain(_fixture)!.click());
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(startConnection).not.toHaveBeenCalled();
    // Still signed out: the sign-in state stays, ready for another check.
    expect(_fixture.host.textContent).toContain("Sign in required");
    expect(checkAgain(_fixture)!.disabled).toBe(false);

    // A check that could not run is not a sign-in that did not finish.
    refresh.mockRejectedValue(new Error("The provider service is unavailable. Try again."));
    await act(async () => checkAgain(_fixture)!.click());
    expect(_fixture.host.textContent).toContain("The provider service is unavailable. Try again.");
    expect(_fixture.host.textContent).toContain("Sign in required");
    expect(_fixture.host.textContent).not.toContain("Droid sign-in didn’t finish");
  });

  it("retries a Scient-managed Droid's start with one check, without a runtime download", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const managed: ServerProvider = {
      ...failed,
      connection: {
        ...failed.connection!,
        runtime: {
          ...failed.connection!.runtime!,
          source: "scient_managed",
          actions: ["repair", "remove"],
          managedVersion: "0.230.0",
        },
      },
    };
    refresh.mockResolvedValue(managed);
    await mount(_fixture, managed);
    expect(_fixture.host.textContent).toContain("Droid needs repair");

    await act(async () => checkAgain(_fixture)!.click());
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(planRuntime).not.toHaveBeenCalled();
    // Still failing: Repair stays available beside another try.
    expect(_fixture.host.textContent).toContain("Repair Droid");
    expect(checkAgain(_fixture)!.disabled).toBe(false);
  });

  function _createFixture() {
    const stack = new AsyncDisposableStack();
    const cleanup = new AsyncDisposableStack();
    return {
      host: undefined! as HTMLDivElement,
      stack,
      cleanup,
      root0: undefined! as Screen,
      async [Symbol.asyncDispose]() {
        try {
          await cleanup.disposeAsync();
        } finally {
          await stack.disposeAsync();
        }
      },
    };
  }
  type _Fixture = ReturnType<typeof _createFixture>;
});

describe("Pi composer setup", () => {
  type Runtime = NonNullable<NonNullable<ServerProvider["connection"]>["runtime"]>;

  const controller: ProviderLifecycleController = {
    planRuntime: vi.fn(),
    startRuntime: vi.fn(),
    cancelRuntime: vi.fn(),
    startConnection: vi.fn(),
    cancelConnection: vi.fn(),
    submitAuthorizationCode: vi.fn(),
    disconnect: vi.fn(),
    signInKey: {
      environmentId: "environment-test",
      instanceId: "sign-in-test",
    } as ProviderLifecycleController["signInKey"],
    openAuthorizationPage: vi.fn(),
    updateExternalRuntime: vi.fn(),
    refresh: vi.fn(),
  };

  const driver = "pi";
  const name = "Pi";

  function ready(): ServerProvider {
    return {
      instanceId: ProviderInstanceId.make(driver),
      driver: ProviderDriverKind.make(driver),
      displayName: name,
      enabled: true,
      installed: true,
      version: "1.2.3",
      status: "ready",
      auth: { status: "unknown", required: false },
      checkedAt: "2026-09-27T00:00:00.000Z",
      models: [{ slug: "a/model", name: "Model", isCustom: false, capabilities: null }],
      slashCommands: [],
      skills: [],
      connection: {
        methods: [],
        canDisconnect: false,
        operation: null,
        runtime: {
          source: "scient_managed",
          supportTier: "fully_assisted",
          target: "darwin-arm64",
          actions: ["repair", "remove"],
          managedVersion: "1.2.3",
          previousManagedVersion: null,
          operation: null,
          message: `Scient is using its private ${name} runtime.`,
        },
      },
    };
  }

  function withRuntime(provider: ServerProvider, patch: Partial<Runtime>): ServerProvider {
    return {
      ...provider,
      connection: {
        ...provider.connection!,
        runtime: { ...provider.connection!.runtime!, ...patch },
      },
    };
  }

  const base = ready();
  const render = async (_fixture: _Fixture, provider: ServerProvider) =>
    await _renderMarkup(
      _fixture,
      <PiInlineSetup
        composerController={controller}
        displayName={name}
        environmentId={EnvironmentId.make("local")}
        provider={provider}
      />,
    );
  const buttons = (markup: string) =>
    [...markup.matchAll(/<button[^>]*data-variant="([^"]+)"[^>]*>(.*?)<\/button>/g)].map(
      ([, variant, body]) => ({ variant, label: body!.replace(/<[^>]+>/g, "") }),
    );

  it("describes a system installation as ready without offering the managed runtime", async () => {
    await using _fixture = _createFixture();

    const markup = await render(
      _fixture,
      withRuntime(base, { source: "system", actions: ["install"], managedVersion: null }),
    );
    expect(markup).toContain(`${name} is ready`);
    expect(markup).toContain(`Using ${name} 1.2.3 installed on this Mac.`);
    expect(markup).not.toContain("Scient-managed");
    expect(buttons(markup)).toEqual([{ variant: "ghost-primary", label: "Connect models" }]);
  });

  // regression: c66c948db0 chore(upstream): merge t3 through 81dea7821d
  it("offers installation, or explains when this computer cannot install it", async () => {
    await using _fixture = _createFixture();

    const missing = withRuntime(
      { ...base, installed: false, version: null, status: "warning", models: [] },
      { source: "missing", actions: ["install"], managedVersion: null },
    );
    const markup = await render(_fixture, missing);
    expect(markup).toContain(`Install ${name}`);
    expect(markup).toContain(`${name} is not installed on this Mac.`);
    expect(buttons(markup)).toEqual([{ variant: "ghost-primary", label: "Install" }]);

    const unsupported = await render(_fixture, withRuntime(missing, { actions: [] }));
    expect(unsupported).toContain(`existing ${name} installation`);
    expect(buttons(unsupported)).toEqual([]);
  });

  function _createFixture() {
    const stack = new AsyncDisposableStack();
    const cleanup = new AsyncDisposableStack();
    return {
      host: undefined! as HTMLDivElement,
      stack,
      cleanup,
      root0: undefined! as Screen,
      async [Symbol.asyncDispose]() {
        try {
          await cleanup.disposeAsync();
        } finally {
          await stack.disposeAsync();
        }
      },
    };
  }
  type _Fixture = ReturnType<typeof _createFixture>;

  async function _renderMarkup(_fixture: _Fixture, ui: ReactNode): Promise<string> {
    const screen = _fixture.stack.use(await _fixtureRender(ui, { router: false }));
    return screen.container.innerHTML;
  }
});
