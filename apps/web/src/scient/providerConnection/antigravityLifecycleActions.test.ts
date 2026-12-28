import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ProviderRuntimePlan } from "@t3tools/contracts/providerLifecycle";
import type { ServerProvider } from "@t3tools/contracts/server";
import { describe, expect, it, vi } from "vite-plus/test";

import { startAntigravitySignIn, updateAntigravityRuntime } from "./antigravityLifecycleActions";
import { hasManagedProviderUpdate } from "./providerLifecycleActions";
import type { ProviderLifecycleController } from "./useProviderLifecycleController";

const INSTANCE_ID = ProviderInstanceId.make("antigravity");
const provider = (patch: Partial<ServerProvider> = {}): ServerProvider => ({
  instanceId: INSTANCE_ID,
  driver: ProviderDriverKind.make("antigravity"),
  enabled: true,
  installed: true,
  version: "1.1.17",
  status: "warning",
  auth: { status: "unauthenticated", required: true },
  checkedAt: "2026-08-22T08:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
  connection: { methods: ["antigravity_google"], canDisconnect: false, operation: null },
  ...patch,
});

function controller(overrides: Partial<ProviderLifecycleController> = {}) {
  return {
    startConnection: vi.fn(async () => provider()),
    cancelConnection: vi.fn(async () => provider()),
    submitAuthorizationCode: vi.fn(async () => provider()),
    disconnect: vi.fn(async () => provider()),
    signInKey: {
      environmentId: "environment-test",
      instanceId: "sign-in-test",
    } as ProviderLifecycleController["signInKey"],
    openAuthorizationPage: vi.fn(async () => undefined),
    planRuntime: vi.fn(async () => {
      throw new Error("unsupported");
    }),
    startRuntime: vi.fn(async () => provider()),
    cancelRuntime: vi.fn(async () => provider()),
    updateExternalRuntime: vi.fn(async () => provider()),
    refresh: vi.fn(async () => provider()),
    ...overrides,
  } as unknown as ProviderLifecycleController;
}

describe("Antigravity lifecycle actions", () => {
  it("starts the advertised credential method", async () => {
    const current = provider({
      connection: { methods: ["antigravity_credentials"], canDisconnect: false, operation: null },
    });
    const lifecycle = controller({ startConnection: vi.fn(async () => current) });
    await startAntigravitySignIn(lifecycle, current);
    expect(lifecycle.startConnection).toHaveBeenCalledWith("antigravity_credentials");
  });

  it("prefers a reviewed managed update over an external update", async () => {
    const current = provider({
      connection: {
        methods: ["antigravity_google"],
        canDisconnect: false,
        operation: null,
        runtime: {
          source: "scient_managed",
          supportTier: "fully_assisted",
          target: "darwin-arm64",
          actions: ["update", "repair", "remove"],
          managedVersion: "1.1.16",
          previousManagedVersion: null,
          operation: null,
          message: "Update available.",
        },
      },
    });
    const plan: ProviderRuntimePlan = {
      instanceId: INSTANCE_ID,
      action: "update" as const,
      target: "darwin-arm64",
      version: "1.1.17",
      downloadBytes: 49_401_949,
      sourceLabel: "Official Google Antigravity CLI release",
      catalogRevision: "google-antigravity-cli:1.1.17:test",
      message: "Update reviewed release.",
    };
    const lifecycle = controller({
      planRuntime: vi.fn(async () => plan),
      startRuntime: vi.fn(async () => provider()),
    });

    expect(hasManagedProviderUpdate(current)).toBe(true);
    await updateAntigravityRuntime(lifecycle, current);
    expect(lifecycle.startRuntime).toHaveBeenCalledWith(plan);
    expect(lifecycle.updateExternalRuntime).not.toHaveBeenCalled();
  });

  it("rejects update when no update is available", async () => {
    const lifecycle = controller();
    const current = provider();
    await expect(updateAntigravityRuntime(lifecycle, current)).rejects.toThrow(
      "No reviewed Antigravity update is currently available.",
    );
  });
});
