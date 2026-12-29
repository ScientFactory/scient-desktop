import "../../index.css";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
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

async function renderDetail(liveProvider: ServerProvider) {
  return render(
    <ProviderInstanceDetail
      codexCliSwitch={{ notice: null, switchBack: null }}
      environmentId={environmentId}
      instanceId={liveProvider.instanceId}
      instance={{ driver: liveProvider.driver, enabled: liveProvider.enabled }}
      driverOption={providerClients.get(liveProvider.driver)}
      provider={liveProvider}
      readOnly={false}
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
