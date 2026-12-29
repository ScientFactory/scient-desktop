import "../../index.css";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ProviderRuntimeSummary } from "@t3tools/contracts/providerLifecycle";
import type { ServerProvider } from "@t3tools/contracts/server";
import { userEvent } from "vite-plus/test/browser";
import { describe, expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { ProviderInstanceDetail } from "./ProviderInstanceDetail";
import { providerClients } from "./providerDriverMeta";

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

async function renderDetail(
  liveProvider: ServerProvider,
  options: { binaryPath?: string; readOnly?: boolean } = {},
) {
  return render(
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
      account={() => null}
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
    />,
    {
      container: Object.assign(document.createElement("div"), {
        className: "min-h-screen bg-background text-foreground",
      }),
    },
  );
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
    const { page } = await import("vite-plus/test/browser");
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
