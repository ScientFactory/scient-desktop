import { ManagedInstallContext } from "./onboardingSignIn";
import { useInstallSignIn } from "./ProviderSettingsLifecycleAction";
import { render as _fixtureRender, type Screen, act } from "../../../test/render";
import { type ReactNode } from "react";

import {
  EnvironmentId,
  ProviderConnectionError,
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderManagedRuntimeAction,
  type ProviderRuntimePlan,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import type { ComponentProps, ReactElement } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  ProviderRuntimeSection,
  resolveProviderRuntimeForPresentation,
} from "./ProviderRuntimeSection";

async function _setupFixture0(_fixture: _Fixture) {
  await undefined;
}

async function mount(_fixture: _Fixture, node: ReactNode) {
  if (!_fixture.root0) {
    _fixture.host = document.createElement("div");
    document.body.append(_fixture.host);
    _fixture.root0 = _fixture.stack.use(
      await _fixtureRender(null, { container: _fixture.host, router: false }),
    );
  }
  await act(async () => await _fixture.root0!.rerender(node));
  return _fixture.host;
}
async function _cleanupFixture1(_fixture: _Fixture) {
  if (_fixture.root0) await act(async () => await _fixture.root0!.unmount());
  _fixture.host?.remove();
  _fixture.root0 = undefined;
  vi.unstubAllGlobals();
}

const login = vi.hoisted(() => vi.fn());
vi.mock("./environmentLocality", () => ({ useEnvironmentIsOnThisDevice: () => true }));
vi.mock("./useProviderLifecycleController", () => ({
  useProviderLifecycleController: () => ({ startConnection: login }),
}));
const atoms = vi.hoisted(() => ({
  plan: Symbol("planProviderRuntime"),
  start: Symbol("startProviderRuntime"),
  cancel: Symbol("cancelProviderRuntime"),
}));

const commands = vi.hoisted(() => ({
  plan: vi.fn(),
  start: vi.fn(),
  cancel: vi.fn(),
}));

vi.mock("../../state/server", () => ({
  serverEnvironment: {
    planProviderRuntime: atoms.plan,
    startProviderRuntime: atoms.start,
    cancelProviderRuntime: atoms.cancel,
  },
}));

vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (atom: symbol) =>
    atom === atoms.plan ? commands.plan : atom === atoms.start ? commands.start : commands.cancel,
}));

vi.mock("../../components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children: ReactNode }) => children,
  TooltipTrigger: ({ render }: { render: ReactElement }) => render,
  TooltipPopup: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

const environmentId = EnvironmentId.make("local");
const instanceId = ProviderInstanceId.make("antigravity");

const provider: ServerProvider = {
  instanceId,
  driver: ProviderDriverKind.make("antigravity"),
  enabled: true,
  installed: false,
  version: null,
  status: "error",
  auth: { status: "unknown", required: true },
  checkedAt: "2026-08-22T12:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
  connection: {
    methods: ["antigravity_google"],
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
      message: "Scient can install Antigravity.",
    },
  },
};

async function renderSection(
  _fixture: _Fixture,
  props: ComponentProps<typeof ProviderRuntimeSection>,
) {
  return await mount(_fixture, <ProviderRuntimeSection {...props} />);
}
function serialize(element: HTMLElement) {
  return element.innerHTML;
}
function findActionButton(node: HTMLElement, label: string) {
  return [...node.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
    button.textContent?.endsWith(label),
  );
}

describe("ProviderRuntimeSection", () => {
  it("offers the shared removal command for a Scient-owned registry installation", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);
    await _setupFixture2(_fixture);

    const registryProvider: ServerProvider = {
      ...provider,
      driver: ProviderDriverKind.make("acpRegistry"),
      installed: true,
      connection: {
        ...provider.connection!,
        runtime: {
          ...provider.connection!.runtime!,
          source: "registry",
          target: "registry:example:/owned/example",
          actions: ["remove"],
          managedVersion: "1.2.3",
        },
      },
    };
    commands.plan.mockResolvedValue({
      _tag: "Success",
      value: {
        instanceId,
        action: "remove",
        target: "registry:example:/owned/example",
        version: "1.2.3",
        downloadBytes: null,
        sourceLabel: "Scient-owned ACP Registry installation",
        catalogRevision: "owned-installation:1",
        message: "Remove this owned registry installation.",
      },
    });
    commands.start.mockResolvedValue({ _tag: "Success", value: { providers: [provider] } });
    const props = {
      environmentId,
      provider: registryProvider,
      displayName: "Registry Agent",
      initialAction: "remove" as const,
    };

    await renderSection(_fixture, props);
    await vi.waitFor(() =>
      expect(commands.plan).toHaveBeenCalledWith({
        environmentId,
        input: { instanceId, action: "remove" },
      }),
    );
    expect(commands.start).not.toHaveBeenCalled();

    const plan = await renderSection(_fixture, props);
    expect(serialize(plan)).toContain("Remove Registry Agent?");
    const remove = findActionButton(plan, "Remove");
    expect(remove).toBeDefined();
    if (!remove || typeof remove.click !== "function")
      throw new Error("Expected registry removal action");
    await act(() => remove.click());
    await vi.waitFor(() =>
      expect(commands.start).toHaveBeenCalledWith({
        environmentId,
        input: { instanceId, action: "remove", catalogRevision: "owned-installation:1" },
      }),
    );
  });

  async function _setupFixture2(_fixture: _Fixture) {
    commands.start
      .mockReset()
      .mockImplementation(
        async ({ input }: { input: { action: ProviderManagedRuntimeAction } }) => ({
          _tag: "Success",
          value: {
            providers: [
              {
                ...provider,
                connection: {
                  ...provider.connection!,
                  runtime: {
                    ...provider.connection!.runtime!,
                    operation: {
                      operationId: "runtime-active",
                      action: input.action,
                      status: "preparing",
                      startedAt: provider.checkedAt,
                      finishedAt: null,
                      message: "Preparing the provider runtime operation.",
                    },
                  },
                },
              },
            ],
          },
        }),
      );
    commands.cancel.mockReset();
    commands.plan
      .mockReset()
      .mockImplementation(
        async ({ input }: { input: { action: ProviderManagedRuntimeAction } }) => ({
          _tag: "Success",
          value: {
            instanceId,
            action: input.action,
            target: "darwin-arm64",
            version: "1.1.17",
            downloadBytes: 42,
            sourceLabel: "Official Google Antigravity CLI release",
            catalogRevision: "reviewed:1",
            message: "Install the reviewed Antigravity release.",
          },
        }),
      );
  }

  it.each(["install", "update", "repair"] as const)(
    "starts %s once after preflight for an explicit action entry point",
    async (action) => {
      await using _fixture = _createFixture();
      _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
      await _setupFixture0(_fixture);
      await _setupFixture2(_fixture);

      const actionableProvider = {
        ...provider,
        connection: {
          ...provider.connection!,
          runtime: {
            ...provider.connection!.runtime!,
            actions: [action],
          },
        },
      };

      await renderSection(_fixture, {
        environmentId,
        provider: actionableProvider,
        displayName: "Antigravity",
        initialAction: action,
      });

      await vi.waitFor(() => expect(commands.start).toHaveBeenCalledTimes(1));

      expect(commands.plan).toHaveBeenCalledTimes(1);
      expect(commands.plan).toHaveBeenCalledWith({
        environmentId,
        input: { instanceId, action },
      });
      expect(commands.start).toHaveBeenCalledWith({
        environmentId,
        input: {
          instanceId,
          action,
          catalogRevision: "reviewed:1",
        },
      });

      const markup = serialize(
        await renderSection(_fixture, {
          environmentId,
          provider: actionableProvider,
          displayName: "Antigravity",
          initialAction: action,
        }),
      );
      expect(markup).toContain("Preparing the provider runtime operation.");
      expect(markup).not.toContain("Review Antigravity setup");
      expect(markup).not.toContain(">Back<");
      expect(commands.plan).toHaveBeenCalledTimes(1);
      expect(commands.start).toHaveBeenCalledTimes(1);
    },
  );

  it.each([false, true])("opening the runtime card is passive (compact=%s)", async (compact) => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);
    await _setupFixture2(_fixture);

    const markup = serialize(
      await renderSection(_fixture, {
        compact,
        environmentId,
        provider,
        displayName: "Antigravity",
      }),
    );
    expect(markup).toContain(">Install</button>");
    expect(commands.plan).not.toHaveBeenCalled();
    expect(commands.start).not.toHaveBeenCalled();
  });

  it.each([
    [false, "install"],
    [true, "update"],
  ] as const)(
    "starts %s card action %s from one click, after preflight completes",
    async (compact, action) => {
      await using _fixture = _createFixture();
      _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
      await _setupFixture0(_fixture);
      await _setupFixture2(_fixture);

      const actionableProvider = {
        ...provider,
        connection: {
          ...provider.connection!,
          runtime: {
            ...provider.connection!.runtime!,
            actions: [action],
          },
        },
      };
      const props = {
        compact,
        environmentId,
        provider: actionableProvider,
        displayName: "Antigravity",
      };
      const planResult = {
        _tag: "Success",
        value: {
          instanceId,
          action,
          target: "darwin-arm64",
          version: "1.1.17",
          downloadBytes: 42,
          sourceLabel: "Official release",
          catalogRevision: "fresh:2",
          message: "Ready",
        },
      };
      let finishPlan!: (result: typeof planResult) => void;
      commands.plan.mockReturnValue(
        new Promise<typeof planResult>((resolve) => {
          finishPlan = resolve;
        }),
      );

      const button = findActionButton(
        await renderSection(_fixture, props),
        action === "install" ? "Install" : "Update",
      );
      expect(button).toBeDefined();
      await act(() => button!.click());
      expect(commands.plan).toHaveBeenCalledTimes(1);
      expect(commands.start).not.toHaveBeenCalled();

      expect(
        findActionButton(
          await renderSection(_fixture, props),
          action === "install" ? "Install" : "Update",
        )?.disabled,
      ).toBe(true);
      finishPlan(planResult);
      await vi.waitFor(() =>
        expect(commands.start).toHaveBeenCalledWith({
          environmentId,
          input: {
            instanceId,
            action,
            catalogRevision: "fresh:2",
          },
        }),
      );
      expect(commands.start).toHaveBeenCalledTimes(1);
    },
  );

  // regression: 2d693058ea fix(providers): install managed runtimes without version confirmation
  describe("Codex one-click managed selection", () => {
    const driver = "codex";
    const name = "Codex";
    const id = ProviderInstanceId.make(driver);
    const systemProvider = {
      ...provider,
      instanceId: id,
      driver: ProviderDriverKind.make(driver),
      installed: true,
      connection: {
        ...provider.connection!,
        runtime: {
          ...provider.connection!.runtime!,
          source: "system" as const,
          actions: ["install" as const],
        },
      },
    };
    const props = { compact: true, environmentId, provider: systemProvider, displayName: name };
    const render = async (_fixture: _Fixture) => {
      return await renderSection(_fixture, props);
    };
    const click = async (_fixture: _Fixture) => {
      const button = findActionButton(await render(_fixture), "Use Scient-managed");
      expect(button).toBeDefined();
      await act(() => button!.click());
    };
    const plan = (systemVersion: string | null, olderThanSystem: boolean) => ({
      instanceId: id,
      action: "install" as const,
      target: "darwin-arm64",
      version: "1.2.0",
      downloadBytes: null,
      sourceLabel: "Official release",
      catalogRevision: "reviewed:1",
      message: "Private copy installation.",
      systemVersion,
      olderThanSystem,
    });
    it("starts browser sign-in once after Use Scient-managed finishes on this device", async () => {
      await using fixtureState = _createFixture();
      fixtureState.cleanup.defer(() => _cleanupFixture1(fixtureState));
      await _setupFixture0(fixtureState);
      await _setupFixture2(fixtureState);
      const view = (status: "downloading" | "succeeded" | null): ServerProvider => ({
        ...systemProvider,
        auth: { status: "unauthenticated", required: true },
        connection: {
          ...systemProvider.connection,
          methods: ["codex_browser", "codex_device_code"],
          runtime: {
            ...systemProvider.connection.runtime,
            source: status === "succeeded" ? "scient_managed" : "system",
            operation: status
              ? {
                  operationId: "managed-switch",
                  action: "install",
                  status,
                  startedAt: "2026-08-22T12:00:00.000Z",
                  finishedAt: status === "succeeded" ? "2026-08-22T12:00:02.000Z" : null,
                  message: "Working",
                }
              : null,
          },
        },
      });
      function Host({ snapshot }: { snapshot: ServerProvider }) {
        const track = useInstallSignIn({ ...props, provider: snapshot, onManage: () => {} });
        return (
          <ManagedInstallContext.Provider value={track}>
            <ProviderRuntimeSection {...props} provider={snapshot} />
          </ManagedInstallContext.Provider>
        );
      }
      commands.plan.mockResolvedValue({ _tag: "Success", value: plan("1.0.0", false) });
      commands.start.mockResolvedValue({
        _tag: "Success",
        value: { providers: [view("downloading")] },
      });
      login.mockResolvedValue(view("succeeded"));
      const host = await mount(fixtureState, <Host snapshot={view(null)} />);
      await act(async () => {
        findActionButton(host, "Use Scient-managed")!.click();
      });
      await vi.waitFor(() => expect(commands.start).toHaveBeenCalledTimes(1));
      await mount(fixtureState, <Host snapshot={view("downloading")} />);
      expect(login).not.toHaveBeenCalled();
      await mount(fixtureState, <Host snapshot={view("succeeded")} />);
      await mount(fixtureState, <Host snapshot={view("succeeded")} />);
      expect(login.mock.calls).toEqual([["codex_browser"]]);
    });
    // The web never reads the plan's version comparison. The older and unknown
    // rows are the two cases that used to ask for confirmation.
    it.each([
      ["older", "1.3.0", true],
      ["unknown", null, false],
    ] as const)(
      "starts when the managed version is %s without another decision",
      async (_case, version, older) => {
        await using _fixture = _createFixture();
        _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
        await _setupFixture0(_fixture);
        await _setupFixture2(_fixture);

        const reviewed = plan(version, older);
        commands.plan.mockResolvedValue({ _tag: "Success", value: reviewed });
        expect(commands.plan).not.toHaveBeenCalled();
        await click(_fixture);
        await vi.waitFor(() =>
          expect(commands.start).toHaveBeenCalledExactlyOnceWith({
            environmentId,
            input: {
              instanceId: id,
              action: "install",
              catalogRevision: reviewed.catalogRevision,
            },
          }),
        );
        const markup = serialize(await render(_fixture));
        expect(markup).not.toContain(">Back</button>");
        expect(markup).not.toContain("Private copy installation.");
        expect(markup).toContain("text-primary");
      },
    );
    it("refreshes a stale plan once and starts the current managed release", async () => {
      await using _fixture = _createFixture();
      _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
      await _setupFixture0(_fixture);
      await _setupFixture2(_fixture);

      commands.plan
        .mockResolvedValueOnce({ _tag: "Success", value: plan("1.1.0", false) })
        .mockResolvedValueOnce({
          _tag: "Success",
          value: { ...plan("1.3.0", true), catalogRevision: "reviewed:2" },
        });
      commands.start.mockResolvedValueOnce({
        _tag: "Failure",
        cause: Cause.fail(
          new ProviderConnectionError({
            provider: systemProvider.driver,
            instanceId: id,
            reason: "runtime_plan_stale",
            message: "Plan changed.",
          }),
        ),
      });
      await click(_fixture);
      await vi.waitFor(() => expect(commands.start).toHaveBeenCalledTimes(2));
      expect(commands.plan).toHaveBeenCalledTimes(2);
      expect(commands.start.mock.calls[1]![0].input.catalogRevision).toBe("reviewed:2");
      expect(serialize(await render(_fixture))).not.toContain(">Back</button>");
    });
    const staleResult = () => ({
      _tag: "Failure",
      cause: Cause.fail(
        new ProviderConnectionError({
          provider: systemProvider.driver,
          instanceId: id,
          reason: "runtime_plan_stale",
          message: "Plan changed.",
        }),
      ),
    });
    it("stops after a second stale plan instead of reopening confirmation", async () => {
      await using _fixture = _createFixture();
      _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
      await _setupFixture0(_fixture);
      await _setupFixture2(_fixture);

      commands.plan.mockResolvedValue({ _tag: "Success", value: plan(null, false) });
      commands.start.mockResolvedValue(staleResult());
      await click(_fixture);
      await vi.waitFor(() => expect(commands.start).toHaveBeenCalledTimes(2));
      expect(commands.plan).toHaveBeenCalledTimes(2);
      const markup = serialize(await render(_fixture));
      expect(markup).toContain("Plan changed.");
      expect(markup).not.toContain(">Back</button>");
    });
    it("reports a failed refresh without dispatching another start", async () => {
      await using _fixture = _createFixture();
      _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
      await _setupFixture0(_fixture);
      await _setupFixture2(_fixture);

      commands.plan
        .mockResolvedValueOnce({ _tag: "Success", value: plan(null, false) })
        .mockResolvedValueOnce({
          _tag: "Failure",
          cause: Cause.fail(new Error("Catalog unavailable.")),
        });
      commands.start.mockResolvedValueOnce(staleResult());
      await click(_fixture);
      await vi.waitFor(() => expect(commands.plan).toHaveBeenCalledTimes(2));
      expect(commands.start).toHaveBeenCalledTimes(1);
      expect(serialize(await render(_fixture))).toContain("Catalog unavailable.");
    });
    it("ignores another click while the preflight is pending", async () => {
      await using _fixture = _createFixture();
      _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
      await _setupFixture0(_fixture);
      await _setupFixture2(_fixture);

      let finish!: (value: { _tag: "Success"; value: ProviderRuntimePlan }) => void;
      commands.plan.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      );
      await click(_fixture);
      await click(_fixture);
      expect(commands.plan).toHaveBeenCalledTimes(1);
      finish({ _tag: "Success", value: plan("1.3.0", true) });
      await vi.waitFor(() => expect(commands.start).toHaveBeenCalledTimes(1));
    });
  });

  it.each([
    ["install", "plan"],
    ["update", "start"],
  ] as const)("shows %s %s failures without automatically retrying", async (action, stage) => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);
    await _setupFixture2(_fixture);

    commands[stage].mockResolvedValue({
      _tag: "Failure",
      cause: Cause.fail(
        new ProviderConnectionError({
          provider: provider.driver,
          instanceId,
          reason: "connection_failed",
          message: "The provider service is unavailable. Try again.",
        }),
      ),
    });
    const actionableProvider = {
      ...provider,
      connection: {
        ...provider.connection!,
        runtime: {
          ...provider.connection!.runtime!,
          actions: [action],
        },
      },
    };
    const props = {
      compact: true,
      environmentId,
      provider: actionableProvider,
      displayName: "Antigravity",
      initialAction: action,
    };

    await renderSection(_fixture, props);
    await vi.waitFor(async () => {
      const markup = serialize(await renderSection(_fixture, props));
      expect(markup).toContain('role="alert"');
      expect(markup).toContain("The provider service is unavailable. Try again.");
    });
    expect(commands.plan).toHaveBeenCalledTimes(1);
    expect(commands.start).toHaveBeenCalledTimes(stage === "plan" ? 0 : 1);
  });

  it("drops an install-plan failure superseded by an active runtime operation", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);
    await _setupFixture2(_fixture);

    let settlePlan:
      | ((result: {
          readonly _tag: "Failure";
          readonly cause: Cause.Cause<ProviderConnectionError>;
        }) => void)
      | undefined;
    commands.plan.mockImplementation(
      () =>
        new Promise((resolve) => {
          settlePlan = resolve;
        }),
    );
    const droidProvider: ServerProvider = {
      ...provider,
      instanceId: ProviderInstanceId.make("droid"),
      driver: ProviderDriverKind.make("droid"),
      displayName: "Droid",
    };

    await renderSection(_fixture, {
      compact: true,
      environmentId,
      provider: droidProvider,
      displayName: "Droid",
      initialAction: "install",
    });
    await vi.waitFor(() => expect(commands.plan).toHaveBeenCalledTimes(1));

    const installingDroidProvider: ServerProvider = {
      ...droidProvider,
      connection: {
        ...droidProvider.connection!,
        runtime: {
          ...droidProvider.connection!.runtime!,
          // The actions list can briefly lag behind the canonical operation.
          // Once installation is active, it still supersedes an older plan.
          actions: ["install"],
          operation: {
            operationId: "droid-install-active",
            action: "install",
            status: "activating",
            startedAt: "2026-08-25T12:00:00.000Z",
            finishedAt: null,
            message: "Activating the verified Droid runtime.",
          },
        },
      },
    };

    await renderSection(_fixture, {
      compact: true,
      environmentId,
      provider: installingDroidProvider,
      displayName: "Droid",
    });

    settlePlan?.({
      _tag: "Failure",
      cause: Cause.fail(
        new ProviderConnectionError({
          provider: ProviderDriverKind.make("droid"),
          instanceId: ProviderInstanceId.make("droid"),
          reason: "invalid_runtime_action",
          message: "The install action is not available for this Droid runtime.",
        }),
      ),
    });
    await Promise.resolve();

    const markup = serialize(
      await renderSection(_fixture, {
        compact: true,
        environmentId,
        provider: installingDroidProvider,
        displayName: "Droid",
      }),
    );

    expect(markup).toContain("Activating the verified Droid runtime");
    expect(markup).toContain(">Cancel<");
    expect(markup).not.toContain("install action is not available");
  });

  it("does not request an initial plan while a runtime operation is active", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);
    await _setupFixture2(_fixture);

    const installingProvider: ServerProvider = {
      ...provider,
      connection: {
        ...provider.connection!,
        runtime: {
          ...provider.connection!.runtime!,
          operation: {
            operationId: "install-active",
            action: "install",
            status: "activating",
            startedAt: "2026-08-25T12:00:00.000Z",
            finishedAt: null,
            message: "Activating the verified Antigravity runtime.",
          },
        },
      },
    };

    const markup = serialize(
      await renderSection(_fixture, {
        compact: true,
        environmentId,
        provider: installingProvider,
        displayName: "Antigravity",
        initialAction: "install",
      }),
    );
    await Promise.resolve();

    expect(markup).toContain("Activating the verified Antigravity runtime");
    expect(commands.plan).not.toHaveBeenCalled();
  });

  it("closes a prepared plan when a newer runtime no longer offers its action", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);
    await _setupFixture2(_fixture);

    const onPlanOpenChange = vi.fn();
    const removableProvider = {
      ...provider,
      connection: {
        ...provider.connection!,
        runtime: {
          ...provider.connection!.runtime!,
          actions: ["remove" as const],
        },
      },
    };

    await renderSection(_fixture, {
      compact: true,
      environmentId,
      provider: removableProvider,
      displayName: "Antigravity",
      initialAction: "remove",
      onPlanOpenChange,
    });
    await vi.waitFor(() => expect(commands.plan).toHaveBeenCalledTimes(1));

    expect(
      serialize(
        await renderSection(_fixture, {
          compact: true,
          environmentId,
          provider: removableProvider,
          displayName: "Antigravity",
          initialAction: "remove",
          onPlanOpenChange,
        }),
      ),
    ).toContain("Remove Antigravity?");
    expect(commands.start).not.toHaveBeenCalled();

    const managedProvider: ServerProvider = {
      ...provider,
      installed: true,
      version: "1.1.17",
      status: "ready",
      connection: {
        ...provider.connection!,
        runtime: {
          ...provider.connection!.runtime!,
          source: "scient_managed",
          actions: ["repair"],
          managedVersion: "1.1.17",
        },
      },
    };

    const markup = serialize(
      await renderSection(_fixture, {
        compact: true,
        environmentId,
        provider: managedProvider,
        displayName: "Antigravity",
        onPlanOpenChange,
      }),
    );

    expect(markup).toContain("Managed by Scient");
    expect(markup).not.toContain("Remove Antigravity?");
    expect(onPlanOpenChange).toHaveBeenLastCalledWith(false);
  });

  it("drops stale local removal progress once the server reports the runtime missing", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);
    await _setupFixture2(_fixture);

    const localRuntime = {
      ...provider.connection!.runtime!,
      source: "scient_managed" as const,
      actions: ["repair", "remove"] as const,
      managedVersion: "1.1.17",
      operation: {
        operationId: "remove-active",
        action: "remove" as const,
        status: "removing" as const,
        startedAt: "2026-08-23T12:00:00.000Z",
        finishedAt: null,
        message: "Removing Scient's private provider runtime.",
      },
    };
    const serverRuntime = {
      ...provider.connection!.runtime!,
      source: "missing" as const,
      actions: ["install"] as const,
      managedVersion: null,
      operation: null,
    };

    expect(resolveProviderRuntimeForPresentation(serverRuntime, localRuntime)).toBe(serverRuntime);
  });

  it("keeps optimistic install progress while the streamed server snapshot catches up", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);
    await _setupFixture2(_fixture);

    const localRuntime = {
      ...provider.connection!.runtime!,
      operation: {
        operationId: "install-active",
        action: "install" as const,
        status: "preparing" as const,
        startedAt: "2026-08-23T12:00:00.000Z",
        finishedAt: null,
        message: "Preparing the provider runtime operation.",
      },
    };

    expect(resolveProviderRuntimeForPresentation(provider.connection!.runtime, localRuntime)).toBe(
      localRuntime,
    );
  });

  it("drops stale local install progress once the server reports a managed runtime", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);
    await _setupFixture2(_fixture);

    const localRuntime = {
      ...provider.connection!.runtime!,
      source: "missing" as const,
      operation: {
        operationId: "install-active",
        action: "install" as const,
        status: "activating" as const,
        startedAt: "2026-08-23T12:00:00.000Z",
        finishedAt: null,
        message: "Activating the verified provider runtime.",
      },
    };
    const serverRuntime = {
      ...provider.connection!.runtime!,
      source: "scient_managed" as const,
      actions: ["repair", "remove"] as const,
      managedVersion: "1.1.17",
      operation: null,
    };

    expect(resolveProviderRuntimeForPresentation(serverRuntime, localRuntime)).toBe(serverRuntime);
  });

  it("reports repair success only after the matching streamed operation succeeds", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);
    await _setupFixture2(_fixture);

    const onActionSucceeded = vi.fn();
    const repairableProvider: ServerProvider = {
      ...provider,
      installed: true,
      version: "1.1.17",
      connection: {
        ...provider.connection!,
        runtime: {
          ...provider.connection!.runtime!,
          source: "scient_managed",
          actions: ["repair", "remove"],
          managedVersion: "1.1.17",
        },
      },
    };
    commands.plan.mockResolvedValue({
      _tag: "Success",
      value: {
        instanceId,
        action: "repair",
        target: "darwin-arm64",
        version: "1.1.17",
        downloadBytes: 42,
        sourceLabel: "Official Google Antigravity CLI release",
        catalogRevision: "reviewed:repair-1",
        message: "Repair the managed Antigravity release.",
      },
    });
    commands.start.mockResolvedValue({
      _tag: "Success",
      value: {
        providers: [
          {
            ...provider,
            connection: {
              ...provider.connection!,
              runtime: {
                ...provider.connection!.runtime!,
                operation: {
                  operationId: "repair-active",
                  action: "repair",
                  status: "preparing",
                  startedAt: "2026-08-22T12:00:00.000Z",
                  finishedAt: null,
                  message: "Preparing the provider runtime operation.",
                },
              },
            },
          },
        ],
      },
    });

    await renderSection(_fixture, {
      environmentId,
      provider: repairableProvider,
      displayName: "Antigravity",
      initialAction: "repair",
      onActionSucceeded,
    });

    await vi.waitFor(() => {
      expect(commands.start).toHaveBeenCalledWith({
        environmentId,
        input: {
          instanceId,
          action: "repair",
          catalogRevision: "reviewed:repair-1",
        },
      });
    });

    expect(onActionSucceeded).not.toHaveBeenCalled();

    const otherRepairProvider: ServerProvider = {
      ...provider,
      connection: {
        ...provider.connection!,
        runtime: {
          ...provider.connection!.runtime!,
          operation: {
            operationId: "other-repair",
            action: "repair",
            status: "succeeded",
            startedAt: "2026-08-22T12:00:00.000Z",
            finishedAt: "2026-08-22T12:00:05.000Z",
            message: "Another provider runtime operation completed.",
          },
        },
      },
    };

    await renderSection(_fixture, {
      environmentId,
      provider: otherRepairProvider,
      displayName: "Antigravity",
      initialAction: "repair",
      onActionSucceeded,
    });

    expect(onActionSucceeded).not.toHaveBeenCalled();

    const repairedProvider: ServerProvider = {
      ...provider,
      connection: {
        ...provider.connection!,
        runtime: {
          ...provider.connection!.runtime!,
          operation: {
            operationId: "repair-active",
            action: "repair",
            status: "succeeded",
            startedAt: "2026-08-22T12:00:00.000Z",
            finishedAt: "2026-08-22T12:00:05.000Z",
            message: "The provider runtime was repaired and verified successfully.",
          },
        },
      },
    };

    await renderSection(_fixture, {
      environmentId,
      provider: repairedProvider,
      displayName: "Antigravity",
      initialAction: "repair",
      onActionSucceeded,
    });

    expect(onActionSucceeded).toHaveBeenCalledTimes(1);
    expect(onActionSucceeded).toHaveBeenCalledWith("repair");

    await renderSection(_fixture, {
      environmentId,
      provider: repairedProvider,
      displayName: "Antigravity",
      initialAction: "repair",
      onActionSucceeded,
    });

    expect(onActionSucceeded).toHaveBeenCalledTimes(1);
  });

  it("ignores a stale successful repair that this section did not start", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);
    await _setupFixture2(_fixture);

    const onActionSucceeded = vi.fn();
    const repairedProvider: ServerProvider = {
      ...provider,
      connection: {
        ...provider.connection!,
        runtime: {
          ...provider.connection!.runtime!,
          operation: {
            operationId: "stale-repair",
            action: "repair",
            status: "succeeded",
            startedAt: "2026-08-22T12:00:00.000Z",
            finishedAt: "2026-08-22T12:00:05.000Z",
            message: "The provider runtime was repaired and verified successfully.",
          },
        },
      },
    };

    await renderSection(_fixture, {
      environmentId,
      provider: repairedProvider,
      displayName: "Antigravity",
      onActionSucceeded,
    });

    expect(onActionSucceeded).not.toHaveBeenCalled();
  });

  it("warns that a selected managed runtime missing its executable needs repair, even for Cursor", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);
    await _setupFixture2(_fixture);

    const runtime = {
      source: "scient_managed" as const,
      supportTier: "fully_assisted" as const,
      target: "darwin-arm64",
      actions: ["repair", "remove"] as const,
      managedVersion: "2026.01.02-abcdef1",
      previousManagedVersion: null,
      operation: null,
      message: "Scient is using an app-private, verified Cursor CLI runtime.",
    };
    const cursorProvider = (healthy?: false): ServerProvider => ({
      ...provider,
      instanceId: ProviderInstanceId.make("cursor"),
      driver: ProviderDriverKind.make("cursor"),
      installed: true,
      status: "ready",
      auth: { status: "authenticated", required: true },
      connection: {
        methods: ["cursor_browser"],
        canDisconnect: true,
        operation: null,
        runtime:
          healthy === false
            ? {
                ...runtime,
                healthy,
                message:
                  "Scient-managed Cursor CLI 2026.01.02-abcdef1 needs repair: its executable is missing.",
              }
            : runtime,
      },
    });

    const intact = serialize(
      await renderSection(_fixture, {
        environmentId,
        provider: cursorProvider(),
        displayName: "Cursor CLI",
      }),
    );
    expect(intact).toContain("text-success");
    expect(intact).not.toContain("text-warning");
    expect(intact).not.toContain("verified Cursor CLI runtime");

    const damaged = await renderSection(_fixture, {
      environmentId,
      provider: cursorProvider(false),
      displayName: "Cursor CLI",
    });
    const markup = serialize(damaged);
    expect(markup).toContain(
      "Scient-managed Cursor CLI 2026.01.02-abcdef1 needs repair: its executable is missing.",
    );
    expect(markup).toContain("text-warning");
    expect(markup).not.toContain("text-success");
    expect(findActionButton(damaged, "Repair")).toBeDefined();
  });

  it("prefers a missing managed executable's repair diagnosis over Claude's generic failure", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);
    await _setupFixture2(_fixture);

    const repairMessage = "Scient-managed Claude 2.1.170 needs repair: its executable is missing.";
    const markup = serialize(
      await renderSection(_fixture, {
        environmentId,
        displayName: "Claude",
        provider: {
          ...provider,
          instanceId: ProviderInstanceId.make("claudeAgent"),
          driver: ProviderDriverKind.make("claudeAgent"),
          installed: false,
          status: "error",
          auth: { status: "unknown", required: true },
          message: "Claude Agent CLI (`claude`) is not installed or not on PATH.",
          connection: {
            methods: ["claude_subscription"],
            canDisconnect: false,
            operation: null,
            runtime: {
              source: "scient_managed",
              supportTier: "fully_assisted",
              target: "darwin-arm64",
              actions: ["repair", "remove"],
              managedVersion: "2.1.170",
              previousManagedVersion: null,
              operation: null,
              message: repairMessage,
              healthy: false,
            },
          },
        },
      }),
    );
    expect(markup).toContain(repairMessage);
    expect(markup).not.toContain("not on PATH");
    expect(markup).toContain("text-warning");
  });

  it("returns to the current runtime state after setup is cancelled", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);
    await _setupFixture2(_fixture);

    const cancelledProvider: ServerProvider = {
      ...provider,
      driver: ProviderDriverKind.make("claudeAgent"),
      installed: true,
      version: "2.1.170",
      status: "ready",
      connection: {
        methods: ["claude_subscription"],
        canDisconnect: true,
        operation: null,
        runtime: {
          source: "system",
          supportTier: "fully_assisted",
          target: "darwin-arm64",
          actions: ["install"],
          managedVersion: null,
          previousManagedVersion: null,
          operation: {
            operationId: "install-cancelled",
            action: "install",
            status: "cancelled",
            startedAt: "2026-08-22T12:00:00.000Z",
            finishedAt: "2026-08-22T12:00:05.000Z",
            message:
              "Provider runtime setup cancelled. The previous working runtime was preserved.",
          },
          message: "Using a compatible system Claude runtime.",
        },
      },
    };

    const markup = serialize(
      await renderSection(_fixture, {
        compact: true,
        environmentId,
        provider: cancelledProvider,
        displayName: "Claude",
      }),
    );

    expect(markup).toContain("System installation");
    expect(markup).toContain('aria-label="Use Scient-managed Claude"');
    expect(markup).not.toContain("Provider runtime setup cancelled");
    expect(markup).not.toContain("previous working runtime");

    const restartedProvider: ServerProvider = {
      ...cancelledProvider,
      connection: {
        ...cancelledProvider.connection!,
        runtime: {
          ...cancelledProvider.connection!.runtime!,
          operation: null,
          pendingRecovery: {
            requestId: "requested-before-restart",
            action: "install",
            nextRetryAt: "2026-11-16T12:05:00.000Z",
          },
        },
      },
    };
    const clearedProvider: ServerProvider = {
      ...restartedProvider,
      connection: {
        ...restartedProvider.connection!,
        runtime: { ...restartedProvider.connection!.runtime!, pendingRecovery: null },
      },
    };
    commands.cancel.mockResolvedValue({ _tag: "Success", value: { providers: [clearedProvider] } });
    const host = await renderSection(_fixture, {
      compact: true,
      environmentId,
      provider: restartedProvider,
      displayName: "Claude",
    });
    expect(host.textContent).toContain("Scient will retry this requested install after");
    expect(host.querySelector('[role="progressbar"]')).toBeNull();
    expect(host.querySelector('[aria-label="Cancel Claude install retry"]')).not.toBeNull();
    const cancelRetry = findActionButton(host, "Cancel retry");
    expect(cancelRetry).toBeDefined();
    await act(() => cancelRetry!.click());
    await vi.waitFor(() => {
      expect(commands.cancel).toHaveBeenCalledWith({
        environmentId,
        input: { instanceId, requestId: "requested-before-restart" },
      });
      expect(host.textContent).not.toContain("Cancel retry");
    });
    expect(host.textContent).toContain("System installation");
    expect(commands.start).not.toHaveBeenCalled();
  });
});

function _createFixture() {
  const stack = new AsyncDisposableStack();
  const cleanup = new AsyncDisposableStack();
  return {
    host: undefined! as HTMLDivElement,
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
