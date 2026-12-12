import { render } from "../../../test/render";
import "../../index.css";

import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderConnectionMethod,
  type ProviderConnectionOperation,
  type ProviderRuntimeOperation,
  type ServerProvider,
} from "@t3tools/contracts";
import { useState } from "react";

import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vitest/browser";

const commands = vi.hoisted(() => ({ plan: vi.fn(), start: vi.fn(), connect: vi.fn() }));
const locality = vi.hoisted(() => ({ onThisDevice: true }));

vi.mock("./environmentLocality", () => ({
  useEnvironmentIsOnThisDevice: () => locality.onThisDevice,
}));

vi.mock("./useProviderLifecycleController", () => ({
  useProviderLifecycleController: () => ({
    planRuntime: commands.plan,
    startRuntime: commands.start,
    startConnection: commands.connect,
  }),
}));

// Only the dialog is synthetic. The actual onboarding row and shared header
// consume streamed snapshots while this dialog mounts and unmounts.
vi.mock("./ProviderConnectionDialog", () => ({
  ProviderConnectionDialog: (props: {
    readonly open: boolean;
    readonly onOpenChange: (open: boolean) => void;
  }) =>
    props.open ? (
      <section role="dialog" aria-label="Provider details">
        <button onClick={() => props.onOpenChange(false)}>Close details</button>
      </section>
    ) : null,
}));

import {
  GettingStartedAgentStep,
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

function runtimeSurface(surface: (typeof SURFACES)[number], provider: ServerProvider) {
  return surface === "onboarding" ? (
    <ScientGettingStartedShell
      canGoBack={false}
      currentStep="agent"
      journey={["agent", "preferences", "start"]}
      onBack={() => undefined}
      onSkip={() => undefined}
    >
      <GettingStartedAgentStep
        canContinue={false}
        choices={[
          {
            driverKind: provider.driver,
            icon: () => null,
            label: "Codex",
            detail: "OpenAI · ChatGPT subscription",
            status: "Not installed",
            ready: false,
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
        onContinue={() => undefined}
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
    await page.getByRole("button", { name: "Install Codex", exact: true }).click();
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
