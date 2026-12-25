import "../../index.css";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { ComponentProps } from "react";
import { expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { ProviderInstanceCard } from "./ProviderInstanceCard";
import { getDriverOption } from "./providerDriverMeta";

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

async function renderCard(
  liveProvider: ServerProvider,
  mode: ComponentProps<typeof ProviderInstanceCard>["mode"],
  overrides: Partial<ComponentProps<typeof ProviderInstanceCard>> = {},
) {
  return render(
    <ProviderInstanceCard
      environmentId={environmentId}
      instanceId={liveProvider.instanceId}
      instance={{ driver: liveProvider.driver }}
      driverOption={getDriverOption(liveProvider.driver)}
      liveProvider={liveProvider}
      mode={mode}
      onUpdate={async () => true}
      hiddenModels={[]}
      favoriteModels={[]}
      modelOrder={[]}
      onHiddenModelsChange={() => undefined}
      onFavoriteModelsChange={() => undefined}
      onToggleFavorite={() => undefined}
      onModelOrderChange={() => undefined}
      {...overrides}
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
  await using screen = await renderCard(agent, "editor");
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
  await using screen = await renderCard(
    provider({
      driver: ProviderDriverKind.make("scient"),
      instanceId: ProviderInstanceId.make("scient"),
      modelFreshness: {
        lastSuccessAt: "2026-12-22T12:00:00.000Z",
        pending: state === "pending",
        error: state === "failed" ? "Synthetic remote failure" : null,
      },
    }),
    "editor",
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
    await using screen = await renderCard(
      provider({
        driver: ProviderDriverKind.make("scient"),
        instanceId: ProviderInstanceId.make("scient"),
        modelFreshness: { supported, lastSuccessAt: null, pending: false, error: null },
      }),
      "editor",
    );
    expect(screen.container.textContent?.includes("Update Scient Agent to enable it.")).toBe(
      !supported,
    );
    expect(screen.container.textContent).not.toContain("Could not refresh models.");
  },
);

it("only promises a saved list when models are retained", async () => {
  await using screen = await renderCard(
    provider({
      driver: ProviderDriverKind.make("scient"),
      instanceId: ProviderInstanceId.make("scient"),
      models: [{ slug: "native/saved", name: "Saved", isCustom: false, capabilities: null }],
      modelFreshness: { lastSuccessAt: null, pending: false, error: "Synthetic failure" },
    }),
    "editor",
  );
  expect(screen.container.textContent).toContain("The saved list is still available.");
  expect(screen.container.querySelector("p p")).toBeNull();
});
