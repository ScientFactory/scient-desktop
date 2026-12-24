import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { ComponentProps } from "react";
import { describe, expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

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
  );
}

describe("ProviderInstanceCard", () => {
  it("shows the account email by default and lets the user hide and reveal it", async () => {
    await using screen = await renderCard(
      provider({ auth: { status: "authenticated", email: "developer@example.com" } }),
      "editor",
    );
    expect(screen.container.textContent).toContain("Authenticated as");
    expect(screen.container.textContent).toContain("developer@example.com");

    const toggle = screen.container.querySelector<HTMLButtonElement>(
      'button[aria-label="Toggle account email visibility"]',
    )!;
    await userEvent.click(toggle);
    expect(screen.container.textContent).not.toContain("developer@example.com");

    await userEvent.click(toggle);
    expect(toggle.textContent).toBe("developer@example.com");
  });

  it("offers connection setup only for a provider this build can run", async () => {
    const retired = ProviderDriverKind.make("grok");
    const manage = { onManageConnection: () => undefined };
    const hasManage = (container: HTMLElement) =>
      [...container.querySelectorAll("button")].some((button) =>
        button.textContent?.includes("Manage"),
      );

    await using available = await renderCard(provider({ enabled: false }), "editor", manage);
    expect(hasManage(available.container)).toBe(true);

    await using unavailable = await renderCard(
      provider({
        instanceId: ProviderInstanceId.make("grok"),
        driver: retired,
        enabled: false,
        availability: "unavailable",
        unavailableReason: "Synthetic retirement notice",
      }),
      "editor",
      manage,
    );
    expect(unavailable.container.textContent).toContain("Synthetic retirement notice");
    expect(hasManage(unavailable.container)).toBe(false);
  });
});
