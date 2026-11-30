import "../../index.css";

import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { act, render as _fixtureRender, type Screen } from "../../../test/render";
import { PiIcon } from "../../components/Icons";

import { DroidInlineSetup } from "./DroidInlineSetup";
import { ManagedRuntimeComposerSetup } from "./ManagedRuntimeComposerSetup";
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

  it("offers the capability-advertised Factory pairing action", async () => {
    await using _fixture = _createFixture();
    vi.clearAllMocks();

    const markup = await render(_fixture, provider);

    expect(markup).toContain("Sign in required");
    expect(markup).toContain("Sign in with Factory");
    expect(markup).toContain("Scient never sees your password");
    expect(markup).toContain("border-transparent");
    expect(markup).toContain("text-primary");
    expect(markup).not.toContain("text-primary-foreground");
  });

  it("offers a quiet Check again beside sign-in, for a sign-in finished outside Scient", async () => {
    await using _fixture = _createFixture();
    vi.clearAllMocks();

    const view = document.createElement("div");
    view.innerHTML = await render(_fixture, provider);
    const buttons = [...view.querySelectorAll("button")];

    expect(buttons.map((button) => button.textContent?.trim())).toEqual([
      "Check again",
      "Sign in with Factory",
    ]);
    expect(buttons[0]!.getAttribute("aria-label")).toBe("Check Droid again");
    expect(buttons[0]!.dataset.variant).toBe("ghost-muted");
    // Sign in stays the frame's one primary action.
    expect(buttons[1]!.dataset.variant).toBe("ghost-primary");

    // Also after a sign-in attempt that did not finish here.
    view.innerHTML = await render(_fixture, {
      ...provider,
      connection: {
        ...provider.connection!,
        operation: {
          operationId: "droid-pairing",
          method: "droid_device_pairing",
          status: "failed",
          startedAt: "2026-08-23T08:00:00.000Z",
          finishedAt: "2026-08-23T08:01:00.000Z",
          message: "The sign-in window was closed.",
        },
      },
    });
    expect(view.textContent).toContain("Droid sign-in didn’t finish");
    expect(view.querySelector('button[aria-label="Check Droid again"]')).not.toBeNull();
  });

  it("represents Droid's provider-opened browser flow without inventing a URL or code", async () => {
    await using _fixture = _createFixture();
    vi.clearAllMocks();

    const markup = await render(_fixture, {
      ...provider,
      connection: {
        ...provider.connection!,
        operation: {
          operationId: "droid-pairing",
          method: "droid_device_pairing",
          status: "waiting_for_browser",
          startedAt: "2026-08-23T08:00:00.000Z",
          finishedAt: null,
          message: "Finish signing in securely in your browser.",
        },
      },
    });

    expect(markup).toContain("Finish sign in");
    expect(markup).toContain("browser opened by Droid");
    expect(markup).toContain("Cancel sign in");
    expect(markup).not.toContain("Reopen");
    expect(markup).not.toContain("authorization code");
  });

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

    it("offers the installation's own update beside the retry", async () => {
      await using _fixture = _createFixture();
      vi.clearAllMocks();

      const markup = await render(_fixture, {
        ...failed,
        version: "0.202.0",
        versionAdvisory: {
          status: "behind_latest",
          currentVersion: "0.202.0",
          latestVersion: "0.230.0",
          updateCommand: "droid update",
          canUpdate: true,
          canInstallVersion: false,
          checkedAt: failed.checkedAt,
          message: "Droid 0.230.0 is available.",
        },
      });

      expect(markup).toContain("Droid couldn’t start");
      expect(markup).toContain('aria-label="Update Droid"');
      expect(markup).toContain('aria-label="Check Droid again"');
    });

    it("offers a retry before Repair when a Scient-managed Droid did not start", async () => {
      await using _fixture = _createFixture();
      vi.clearAllMocks();

      const view = document.createElement("div");
      view.innerHTML = await render(_fixture, {
        ...failed,
        connection: {
          ...failed.connection!,
          runtime: {
            ...failed.connection!.runtime!,
            source: "scient_managed",
            actions: ["repair", "remove"],
            managedVersion: "0.202.0",
          },
        },
      });
      const buttons = [...view.querySelectorAll("button")].filter(
        (button) => !button.closest("details"),
      );

      expect(view.textContent).toContain("Droid needs repair");
      // The reason is shown: a start that failed once may not need a download.
      expect(view.textContent).toContain("Droid exited with code 3 before it was ready.");
      expect(buttons.map((button) => button.textContent?.trim())).toEqual([
        "Try again",
        "Repair Droid",
      ]);
      expect(buttons[0]!.getAttribute("aria-label")).toBe("Check Droid again");
      expect(buttons[0]!.dataset.variant).toBe("ghost-muted");
      expect(buttons[1]!.dataset.variant).toBe("ghost-primary");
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

  it("shows account actions only for a connected snapshot", async () => {
    await using _fixture = _createFixture();
    vi.clearAllMocks();

    const markup = await render(
      _fixture,
      {
        ...provider,
        status: "ready",
        auth: { status: "authenticated", required: true, label: "Factory account" },
        models: [
          {
            slug: "auto",
            name: "Auto",
            isCustom: false,
            capabilities: null,
          },
        ],
      },
      <button type="button">Sign out</button>,
    );

    expect(markup).toContain("Droid is ready");
    expect(markup).toContain("Factory account");
    expect(markup).toContain("Sign out");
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

  it("says when the check itself could not run", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    refresh.mockRejectedValue(new Error("The provider service is unavailable. Try again."));
    await mount(_fixture, failed);

    await act(async () => checkAgain(_fixture)!.click());
    expect(_fixture.host.textContent).toContain("The provider service is unavailable. Try again.");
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

describe("managed runtime onboarding", () => {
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

  function snapshot(models: boolean): ServerProvider {
    return {
      instanceId: ProviderInstanceId.make("pi"),
      driver: ProviderDriverKind.make("pi"),
      displayName: "Pi",
      enabled: true,
      installed: true,
      version: "1.2.3",
      status: models ? "ready" : "warning",
      auth: { status: "unknown", required: false },
      checkedAt: "2026-09-27T00:00:00.000Z",
      models: models
        ? [{ slug: "a/model", name: "Model", isCustom: false, capabilities: null }]
        : [],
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
          message: "Scient is using its private Pi runtime.",
        },
      },
    };
  }

  /** The provider onboarding popover body (ProviderOnboardingPicker). */
  function OnboardingPopover(props: { readonly children: ReactNode }) {
    return (
      <div
        className="dropdown-glass model-picker-surface relative flex h-screen max-h-86.5 w-screen max-w-80 overflow-hidden rounded-lg"
        data-model-picker-content="true"
      >
        <aside className="w-11 shrink-0 bg-muted/30 p-1" />
        <section
          className="flex min-w-0 flex-1 flex-col border-l border-border/70 bg-muted/40"
          data-test-container="true"
        >
          {props.children}
        </section>
      </div>
    );
  }

  async function _cleanupFixture0(_fixture: _Fixture) {
    await _fixture.root0?.unmount();
    _fixture.host?.remove();
    _fixture.root0 = undefined;
    _fixture.host = undefined;
  }

  const CONTAINERS = [["onboarding popover", OnboardingPopover]] as const;
  const SIGNED_OUT = {
    id: "openai-codex",
    name: "ChatGPT",
    kind: "account",
    connected: false,
    canDisconnect: false,
  } as const;
  const STATES = [
    ["ready", true, "is ready", undefined],
    ["no models", false, "Connect a model provider", undefined],
    ["signed-out account", true, "ChatGPT is signed out", SIGNED_OUT],
  ] as const;

  describe.each(CONTAINERS)("Pi in the %s", (_label, Container) => {
    it.each(STATES)(
      "renders the %s state as one centered frame with a visible action",
      async (_state, models, expectedTitle, signedOutAccount) => {
        await using _fixture = _createFixture();
        _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

        // A desktop viewport, where the composer's popovers render at full size.
        const previousViewport = { width: innerWidth, height: innerHeight };
        _fixture.stack.defer(() => page.viewport(previousViewport.width, previousViewport.height));
        await page.viewport(1280, 720);
        _fixture.host = document.createElement("div");
        document.body.append(_fixture.host);
        _fixture.root0 = _fixture.stack.use(
          await _fixtureRender(null, { container: _fixture.host, router: false }),
        );
        await _fixture.root0.rerender(
          <Container>
            <ManagedRuntimeComposerSetup
              controller={controller}
              displayName="Pi"
              environmentId={EnvironmentId.make("local")}
              icon={PiIcon}
              modelSetupHint="Add a custom model."
              provider={snapshot(models)}
              signedOutAccount={signedOutAccount}
            />
          </Container>,
        );
        await expect.poll(() => _fixture.host!.querySelector("button")).toBeTruthy();

        const container = _fixture.host.querySelector<HTMLElement>("[data-test-container=true]")!;
        const frames = container.querySelectorAll<HTMLElement>("[data-provider-onboarding-view]");
        expect(frames).toHaveLength(1);
        expect(container.children).toHaveLength(1);
        expect(container.textContent).toContain(expectedTitle);

        // The frame fills the container, so a flex-row overlay cannot squeeze it.
        const box = container.getBoundingClientRect();
        expect(Math.round(frames[0]!.getBoundingClientRect().width)).toBe(container.clientWidth);
        expect(container.scrollWidth).toBeLessThanOrEqual(container.clientWidth);
        expect(container.scrollHeight).toBeLessThanOrEqual(container.clientHeight);

        const buttons = [...container.querySelectorAll("button")];
        expect(buttons.map((button) => button.textContent?.trim())).toEqual(["Connect models"]);
        const button = buttons[0]!.getBoundingClientRect();
        expect(button.width).toBeGreaterThan(0);
        // Sized to its label like the reference actions, not a stretched bar.
        expect(button.width).toBeLessThan(box.width * 0.6);
        expect(button.left).toBeGreaterThanOrEqual(box.left);
        expect(button.right).toBeLessThanOrEqual(box.right);
        expect(button.top).toBeGreaterThanOrEqual(box.top);
        expect(button.bottom).toBeLessThanOrEqual(box.bottom);

        const center = (rect: DOMRect) => rect.left + rect.width / 2;
        const title = container.querySelector("[data-assisted-setup-title]")!;
        expect(Math.abs(center(button) - center(box))).toBeLessThan(2);
        expect(Math.abs(center(title.getBoundingClientRect()) - center(box))).toBeLessThan(2);
      },
    );
  });

  function _createFixture() {
    const stack = new AsyncDisposableStack();
    const cleanup = new AsyncDisposableStack();
    return {
      host: undefined! as HTMLDivElement | undefined,
      stack,
      cleanup,
      root0: undefined! as Screen | undefined,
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
  const frames = (markup: string) => markup.match(/data-provider-onboarding-view="assisted"/g);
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

  it("puts Connect models inside the frame when no model is available", async () => {
    await using _fixture = _createFixture();

    const markup = await render(_fixture, {
      ...base,
      status: "warning",
      models: [],
      message: "No models.",
    });
    expect(frames(markup)).toHaveLength(1);
    expect(markup).toContain("Connect a model provider");
    expect(markup).toContain("/login in Pi");
    expect(buttons(markup)).toEqual([{ variant: "ghost-primary", label: "Connect models" }]);
  });

  it("reports a model discovery failure with its server message", async () => {
    await using _fixture = _createFixture();

    const markup = await render(
      _fixture,
      withRuntime(
        { ...base, status: "error", models: [], message: `${name} RPC timed out.` },
        { source: "system", actions: [], managedVersion: null },
      ),
    );
    expect(markup).toContain(`Could not load ${name} models`);
    expect(markup).toContain(`${name} RPC timed out.`);
    expect(markup).toContain('role="alert"');
    expect(buttons(markup)).toEqual([{ variant: "ghost-primary", label: "Connect models" }]);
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
