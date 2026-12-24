import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { describe, expect, it } from "vite-plus/test";

import { buildEnableProviderPatch } from "./providerEnablement";

const codex = {
  driver: ProviderDriverKind.make("codex"),
  instanceId: ProviderInstanceId.make("codex"),
} satisfies Pick<ServerProvider, "driver" | "instanceId">;

describe("buildEnableProviderPatch", () => {
  it("enables an existing instance and removes a conflicting legacy flag", () => {
    const patch = buildEnableProviderPatch(
      {
        providerInstances: {
          [codex.instanceId]: {
            driver: codex.driver,
            enabled: false,
            config: { enabled: false, binaryPath: "/opt/codex" },
          },
        },
      },
      codex,
    );

    expect(patch?.providerInstances?.[codex.instanceId]).toEqual({
      driver: codex.driver,
      enabled: true,
      config: { binaryPath: "/opt/codex" },
    });
  });

  it("enables an unconfigured default instance through the instance envelope", () => {
    const patch = buildEnableProviderPatch(DEFAULT_SERVER_SETTINGS, codex);

    expect(patch?.providerInstances?.[codex.instanceId]).toEqual({
      driver: codex.driver,
      enabled: true,
    });
    expect(patch).not.toHaveProperty("providers");
  });

  it("does not invent configuration for an unknown custom instance", () => {
    expect(
      buildEnableProviderPatch(DEFAULT_SERVER_SETTINGS, {
        driver: codex.driver,
        instanceId: ProviderInstanceId.make("codex-work"),
      }),
    ).toBeNull();
  });
});
