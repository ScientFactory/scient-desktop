import "../../index.css";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ProviderRuntimeSummary } from "@t3tools/contracts/providerLifecycle";
import type { ProviderInstallState } from "@t3tools/contracts/providerSetup";
import type { ServerProvider } from "@t3tools/contracts/server";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { ProviderInstanceDetail } from "./ProviderInstanceDetail";
import { providerClients } from "./providerDriverMeta";

import { ProviderSetupSection } from "./ProviderSetupSection";

import { RegistryProvider } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { serverEnvironment } from "../../state/server";

const environmentId = EnvironmentId.make("local");

const driver = ProviderDriverKind.make("codex");

function provider(overrides: Partial<ServerProvider>): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make("codex"),
    driver,
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-08-27T12:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    ...overrides,
  };
}

function detail(
  liveProvider: ServerProvider,
  installation?: Partial<ProviderInstallState>,
  options: { binaryPath?: string; readOnly?: boolean } = {},
) {
  const target = { environmentId, input: { instanceId: liveProvider.instanceId } };
  const content = (
    <ProviderInstanceDetail
      codexCliSwitch={{ notice: null, switchBack: null }}
      environmentId={environmentId}
      instanceId={liveProvider.instanceId}
      instance={{
        driver: liveProvider.driver,
        enabled: liveProvider.enabled,
        config: options.binaryPath ? { binaryPath: options.binaryPath } : undefined,
      }}
      driverOption={providerClients.get(liveProvider.driver)}
      provider={liveProvider}
      readOnly={options.readOnly ?? false}
      canWriteSettings
      projectOverride={undefined}
      secretSources={[]}
      account={() =>
        liveProvider.setup ? (
          <ProviderSetupSection
            environmentId={environmentId}
            environmentLabel="Test Mac"
            instanceId={liveProvider.instanceId}
            provider={liveProvider}
            displayName={liveProvider.displayName ?? liveProvider.driver}
            enabled
            readOnly={options.readOnly ?? false}
            managedRuntime={liveProvider.driver === "antigravity"}
          />
        ) : null
      }
      managedRuntime={null}
      isUpdateDispatching={false}
      onUpdate={async () => true}
      onRemove={undefined}
      programActions={[]}
      onRunUpdate={undefined}
      onAcceptUrlAuth={undefined}
      hiddenModels={[]}
      favoriteModels={[]}
      modelOrder={[]}
      onHiddenModelsChange={async () => true}
      onFavoriteModelsChange={() => undefined}
      onToggleFavorite={() => undefined}
      onModelOrderChange={() => undefined}
    />
  );
  return liveProvider.setup ? (
    <RegistryProvider
      initialValues={[
        [
          serverEnvironment.providerAuthState(target),
          AsyncResult.success({
            ...target.input,
            phase: "idle",
            authorizationUrl: null,
            expiresAt: null,
            flowId: null,
            message: null,
          }),
        ],
        [
          serverEnvironment.providerInstallState(target),
          AsyncResult.success({
            driver: liveProvider.driver,
            phase: "idle",
            operationId: null,
            downloadedBytes: 0,
            totalBytes: null,
            version: "1.6.5",
            installedVersion: liveProvider.version,
            canRemove: liveProvider.installed,
            ...installation,
            message: null,
          }),
        ],
      ]}
    >
      {content}
    </RegistryProvider>
  ) : (
    content
  );
}
async function renderDetail(liveProvider: ServerProvider, options?: Parameters<typeof detail>[2]) {
  return render(detail(liveProvider, undefined, options), {
    container: Object.assign(document.createElement("div"), {
      className: "min-h-screen bg-background text-foreground",
    }),
  });
}

it("keeps Agent model freshness visible beside its saved models", async () => {
  const captures = import.meta.env.VITE_SCIENT_MODEL_FRESHNESS_CAPTURES;
  const agent = provider({
    driver: ProviderDriverKind.make("scient"),
    instanceId: ProviderInstanceId.make("scient"),
    modelFreshness: { lastSuccessAt: "2026-12-22T12:00:00.000Z", pending: false, error: null },
  });
  await using screen = await renderDetail(agent);
  expect(screen.container.textContent).toContain("Last refreshed:");
  if (captures) {
    await page.viewport(1000, 850);
    for (const theme of ["light", "dark"]) {
      document.documentElement.classList.toggle("dark", theme === "dark");
      await page.screenshot({ path: `${captures}/model-freshness-${theme}.png` });
    }
    document.documentElement.classList.remove("dark");
  }
});

it.each(["pending", "failed"] as const)("retains last success while %s", async (state) => {
  await using screen = await renderDetail(
    provider({
      driver: ProviderDriverKind.make("scient"),
      instanceId: ProviderInstanceId.make("scient"),
      modelFreshness: {
        lastSuccessAt: "2026-12-22T12:00:00.000Z",
        pending: state === "pending",
        error: state === "failed" ? "Synthetic remote failure" : null,
      },
    }),
  );
  expect(screen.container.textContent).toContain("Last refreshed:");
  expect(screen.container.querySelector("p p")).toBeNull();
  expect(screen.container.textContent).toContain(
    state === "pending" ? "Refreshing models…" : "Could not refresh models.",
  );
});

it.each([false, true])(
  "distinguishes model refresh capability %s from an empty timestamp",
  async (supported) => {
    await using screen = await renderDetail(
      provider({
        driver: ProviderDriverKind.make("scient"),
        instanceId: ProviderInstanceId.make("scient"),
        modelFreshness: { supported, lastSuccessAt: null, pending: false, error: null },
      }),
    );
    expect(screen.container.textContent?.includes("Update Scient Agent to enable it.")).toBe(
      !supported,
    );
    expect(screen.container.textContent).not.toContain("Could not refresh models.");
  },
);

it("only promises a saved list when models are retained", async () => {
  await using screen = await renderDetail(
    provider({
      driver: ProviderDriverKind.make("scient"),
      instanceId: ProviderInstanceId.make("scient"),
      models: [{ slug: "native/saved", name: "Saved", isCustom: false, capabilities: null }],
      modelFreshness: { lastSuccessAt: null, pending: false, error: "Synthetic failure" },
    }),
  );
  expect(screen.container.textContent).toContain("The saved list is still available.");
  expect(screen.container.querySelector("p p")).toBeNull();
});

describe("ProviderInstanceDetail", () => {
  function uninstalled(
    driver: ServerProvider["driver"],
    runtime: Partial<ProviderRuntimeSummary> = {},
  ) {
    return provider({
      driver,
      instanceId: ProviderInstanceId.make(driver),
      installed: false,
      version: null,
      status: "error",
      auth: { status: "unknown" },
      connection: {
        methods: [],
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
          ...runtime,
        },
      },
    });
  }

  it.each(providerClients.definitions.map(({ driverKind }) => driverKind))(
    "shows the offered install without a launch warning for %s",
    async (driver) => {
      await using screen = await renderDetail(uninstalled(driver));
      const header = screen.container.querySelector("header");
      expect(header?.textContent).toContain("Not installed");
      expect(header?.textContent).toContain("Install");
      expect(screen.container.querySelector('[role="alert"]')).toBeNull();
    },
  );

  it("uses the latest probe for a removed system command and keeps managed failures visible", async () => {
    const agent = ProviderDriverKind.make("scient");
    await using removed = await renderDetail(uninstalled(agent, { source: "system" }));
    expect(removed.container.querySelector('[role="alert"]')).toBeNull();
    await using broken = await renderDetail(
      uninstalled(agent, { source: "scient_managed", actions: ["repair"] }),
    );
    expect(broken.container.querySelector('[role="alert"]')).not.toBeNull();
  });

  it("leaves installation guidance to the setup row when no build is offered", async () => {
    await using screen = await renderDetail({
      ...uninstalled(ProviderDriverKind.make("antigravity"), { actions: [] }),
      setup: { canAuthenticate: true, canInstall: false },
    });
    expect(screen.container.querySelector('[role="alert"]')).toBeNull();
  });

  it("distinguishes an unprepared ACP agent from a missing runner", async () => {
    const agent = provider({
      driver: ProviderDriverKind.make("acpRegistry"),
      instanceId: ProviderInstanceId.make("acpRegistry_example"),
      installed: false,
      status: "warning",
      auth: { status: "unknown" },
      setup: { canInstall: false, canAuthenticate: false },
      message: "Agent has not been prepared.",
    });
    await using pending = await renderDetail(agent);
    expect(pending.container.querySelector('[role="alert"]')).toBeNull();
    await using broken = await renderDetail({
      ...agent,
      status: "error",
      message: "Runner unavailable.",
    });
    expect(broken.container.querySelector('[role="alert"]')).not.toBeNull();
  });

  it("keeps manual installation help quiet and flags a broken custom command", async () => {
    const pi = uninstalled(ProviderDriverKind.make("pi"), {
      actions: [],
      supportTier: "manual_or_advanced_only",
    });
    await using manual = await renderDetail(pi, { readOnly: true });
    expect(manual.container.querySelector('[aria-label="Copy install command"]')).not.toBeNull();
    expect(manual.container.querySelector('[role="alert"]')).toBeNull();
    await using readOnly = await renderDetail(uninstalled(pi.driver), { readOnly: true });
    expect(readOnly.container.querySelector('[aria-label="Copy install command"]')).not.toBeNull();
    await using custom = await renderDetail(pi, { binaryPath: "/missing/pi" });
    const warning = custom.container.querySelector('[role="alert"]');
    expect(warning?.textContent).toContain("Can't start /missing/pi");
    expect(warning?.textContent).toContain("Edit command");
  });

  it("shows the account email by default and lets the user hide and reveal it", async () => {
    await using screen = await renderDetail(
      provider({ auth: { status: "authenticated", email: "developer@example.com" } }),
    );
    expect(screen.container.textContent).toContain("Signed in");
    expect(screen.container.textContent).toContain("developer@example.com");

    const toggle = screen.container.querySelector<HTMLButtonElement>(
      'button[aria-label="Toggle account email visibility"]',
    )!;
    await userEvent.click(toggle);
    await expect.poll(() => screen.container.textContent).not.toContain("developer@example.com");

    await userEvent.click(toggle);
    expect(toggle.textContent).toBe("developer@example.com");
  });

  it("offers connection setup only for a provider this build can run", async () => {
    const retired = ProviderDriverKind.make("grok");
    const hasManage = (container: HTMLElement) =>
      [...container.querySelectorAll("button")].some((button) =>
        button.textContent?.includes("Manage"),
      );

    await using available = await renderDetail(provider({ enabled: false }));
    expect(hasManage(available.container)).toBe(true);

    await using unavailable = await renderDetail(
      provider({
        instanceId: ProviderInstanceId.make("grok"),
        driver: retired,
        enabled: false,
        availability: "unavailable",
        unavailableReason: "Synthetic retirement notice",
      }),
    );
    expect(unavailable.container.textContent).toContain("Synthetic retirement notice");
    expect(hasManage(unavailable.container)).toBe(false);
  });
});

function withSetup(scene: "claude" | "update" | "current"): ServerProvider {
  const missing = scene === "claude";
  const driver = missing ? "claudeAgent" : "antigravity";
  const version = missing ? null : scene === "update" ? "1.6.4" : "1.6.5";
  return provider({
    driver: ProviderDriverKind.make(driver),
    instanceId: ProviderInstanceId.make(driver),
    displayName: missing ? "Claude" : "Antigravity",
    installed: !missing,
    version,
    setup: { canInstall: true, canAuthenticate: true },
    status: scene === "current" ? "ready" : "warning",
    auth:
      scene === "current"
        ? { status: "authenticated", email: "researcher@example.org", canLogout: true }
        : { status: "unauthenticated", required: true },
    connection: {
      methods: missing ? ["claude_subscription"] : ["antigravity_google"],
      operation: null,
      canDisconnect: !missing,
      runtime: {
        source: missing ? "missing" : "scient_managed",
        supportTier: "fully_assisted",
        target: "darwin-arm64",
        actions: missing
          ? ["install"]
          : scene === "update"
            ? ["update", "repair", "remove"]
            : ["repair", "remove"],
        managedVersion: version,
        previousManagedVersion: null,
        availableManagedVersion: scene === "update" ? "1.6.5" : null,
        operation: null,
        message: "Test runtime.",
      },
    },
  });
}
it("offers a single assisted sign-in and withdraws the update when the new snapshot arrives", async () => {
  const before = withSetup("update");

  await using screen = await renderDetail(before);
  const actions = () => [...screen.container.querySelectorAll("button")].map((b) => b.textContent);
  expect(actions().filter((s) => s?.includes("Update"))).toEqual(["Update to 1.6.5"]);
  expect(actions().filter((s) => s === "Sign in")).toHaveLength(1);
  expect(screen.container.querySelector("header")?.textContent).toContain("Sign in");
  await screen.rerender(detail(withSetup("current")));
  expect(actions().some((s) => s?.includes("Update"))).toBe(false);
  expect(screen.container.textContent).toContain("v1.6.5");
  expect(screen.container.querySelector("header")?.textContent).toContain("researcher@example.org");
  expect(screen.container.querySelector("details")?.open).toBe(false);
  await userEvent.click(page.getByRole("button", { name: "Manage account" }));
  await expect.element(page.getByRole("menuitem", { name: "Sign out" })).toBeEnabled();
  await userEvent.keyboard("{Escape}");
  await userEvent.click(page.getByRole("button", { name: "More actions for Antigravity" }));
  await expect.element(page.getByRole("menuitem", { name: "Repair Antigravity" })).toBeEnabled();
  await expect
    .element(page.getByRole("menuitem", { name: "Remove downloaded runtime" }))
    .toBeEnabled();
});
it.each([
  { state: "fresh", installation: undefined },
  {
    state: "removed executable",
    installation: {
      phase: "succeeded" as const,
      installedVersion: "2.1.0",
      operationId: "removed",
    },
  },
])("shows a single Claude Install button with a $state vendor record", async ({ installation }) => {
  await using screen = await render(detail(withSetup("claude"), installation));
  const installs = () =>
    [...screen.container.querySelectorAll("button")].filter((b) =>
      b.textContent?.startsWith("Install"),
    );
  expect(installs()).toHaveLength(1);
  expect(screen.container.querySelector("header")?.contains(installs()[0]!)).toBe(true);
  expect(screen.container.textContent).toContain("Managed by Scient");
  const selector = page.getByRole("combobox", { name: "Installation" });
  if (installation) {
    // The vendor reports success and offers no installer. Managed install must still work.
    await expect.element(selector).not.toBeInTheDocument();
    expect(installs()[0]!.disabled).toBe(false);
    return;
  }
  await userEvent.click(selector);
  await userEvent.click(page.getByRole("option", { name: "System installation" }));
  expect(screen.container.textContent).toContain("shell profile");
  expect(installs()).toHaveLength(1);
  expect(screen.container.querySelector("header")?.contains(installs()[0]!)).toBe(true);
});

it.each(["update", "claude"] as const)(
  "shows only the managed supervisor during %s",
  async (scene) => {
    const initial = withSetup(scene);
    const active: ServerProvider = {
      ...initial,
      connection: {
        ...initial.connection!,
        runtime: {
          ...initial.connection!.runtime!,
          operation: {
            operationId: "managed",
            action: scene === "claude" ? "install" : "update",
            status: "downloading",
            startedAt: "2026-12-29T00:00:00.000Z",
            finishedAt: null,
            message: "Downloading the verified release.",
            downloadedBytes: 42,
            totalBytes: 100,
          },
        },
      },
    };
    await using screen = await render(
      detail(
        active,
        scene === "update"
          ? {
              phase: "downloading",
              operationId: "native-download",
              downloadedBytes: 42,
              totalBytes: 100,
            }
          : {},
      ),
    );
    const buttons = [...screen.container.querySelectorAll("button")];
    const cancel = buttons.filter((b) => b.textContent?.includes("Cancel"));
    expect(cancel).toHaveLength(1);
    expect(cancel[0]?.disabled).toBe(false);
    expect(buttons.some((b) => b.textContent?.startsWith("Install"))).toBe(false);
    expect(screen.container.textContent).not.toContain("shell profile");
    expect(screen.container.querySelectorAll('[role="progressbar"]')).toHaveLength(1);
  },
);

it("offers repair in place of sign-in when the selected executable is missing", async () => {
  const initial = withSetup("update");
  await using screen = await renderDetail({
    ...initial,
    installed: false,
    version: null,
    connection: {
      ...initial.connection!,
      runtime: {
        ...initial.connection!.runtime!,
        healthy: false,
        message: "Missing executable.",
      },
    },
  });
  const actions = [...screen.container.querySelectorAll("button")].map((b) => b.textContent);
  expect(actions.filter((label) => label === "Repair")).toHaveLength(1);
  expect(actions).not.toContain("Sign in");
  expect(actions).not.toContain("Update to 1.6.5");
});

it.each([true, false])(
  "gives native provider accounts one action in the header (signed in %s)",
  async (signedIn) => {
    await using screen = await renderDetail(
      provider({
        driver: ProviderDriverKind.make("githubCopilot"),
        instanceId: ProviderInstanceId.make("githubCopilot"),
        displayName: "GitHub Copilot",
        status: signedIn ? "ready" : "warning",
        setup: { canInstall: false, canAuthenticate: true },
        auth: signedIn
          ? { status: "authenticated", email: "researcher@example.org", canLogout: true }
          : { status: "unauthenticated", required: true },
      }),
    );
    const buttons = [...screen.container.querySelectorAll("button")].filter((button) =>
      ["Account", "Manage", "Sign in"].includes(button.textContent?.trim() ?? ""),
    );
    expect(buttons.map((button) => button.textContent)).toEqual([signedIn ? "Account" : "Sign in"]);
    expect(screen.container.querySelector("header")?.contains(buttons[0]!)).toBe(true);
  },
);

it("only prompts for a command when the user configured one during first install", async () => {
  const initial = withSetup("claude");
  const missing = {
    ...initial,
    driver: ProviderDriverKind.make("pi"),
    instanceId: ProviderInstanceId.make("pi"),
    displayName: "Pi",
    setup: { canInstall: false, canAuthenticate: false },
    connection: { ...initial.connection!, methods: [] },
  };
  await using screen = await renderDetail(missing);
  expect(screen.container.querySelector("header")?.textContent).toContain("Install");
  expect(screen.container.textContent).not.toContain("Can't start");
  expect(screen.container.querySelector("details")?.open).toBe(false);
  await screen.rerender(detail(missing, undefined, { binaryPath: "/example/missing-pi" }));
  expect(screen.container.textContent).toContain("/example/missing-pi");
  const launch = screen.container.querySelector("details")!;
  expect(launch.open).toBe(true);
  // A background probe can detect the corrected command while the user is still editing.
  const installed = { ...missing, installed: true };
  await screen.rerender(detail(installed, undefined, { binaryPath: "/example/pi" }));
  expect(launch.open).toBe(true);
  launch.open = false;
  await screen.rerender(
    detail({ ...installed, version: "1.2.3" }, undefined, { binaryPath: "/example/pi" }),
  );
  expect(launch.open).toBe(false);
});
