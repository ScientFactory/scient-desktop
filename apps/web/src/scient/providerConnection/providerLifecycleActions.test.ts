import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ProviderRuntimePlan } from "@t3tools/contracts/providerLifecycle";
import type { ServerProvider } from "@t3tools/contracts/server";
import { describe, expect, it, vi } from "vite-plus/test";

import { updateManagedOrExternalProviderRuntime } from "./providerLifecycleActions";
import type { ProviderLifecycleController } from "./useProviderLifecycleController";

const INSTANCE_ID = ProviderInstanceId.make("codex");
const NO_UPDATE = "No Codex update is currently available.";
const provider = (patch: Partial<ServerProvider> = {}): ServerProvider => ({
  instanceId: INSTANCE_ID,
  driver: ProviderDriverKind.make("codex"),
  enabled: true,
  installed: true,
  version: "0.147.0",
  status: "warning",
  auth: { status: "unauthenticated", required: true },
  checkedAt: "2026-08-09T08:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
  connection: { methods: ["codex_browser"], canDisconnect: false, operation: null },
  ...patch,
});

const updatePlan: ProviderRuntimePlan = {
  instanceId: INSTANCE_ID,
  action: "update",
  target: "darwin-arm64",
  version: "0.148.0",
  downloadBytes: 1,
  sourceLabel: "Official OpenAI release",
  catalogRevision: "reviewed:2",
  message: "Update Codex.",
};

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
    planRuntime: vi.fn(async () => updatePlan),
    startRuntime: vi.fn(async () => provider()),
    cancelRuntime: vi.fn(async () => provider()),
    updateExternalRuntime: vi.fn(async () => provider()),
    refresh: vi.fn(async () => provider()),
    ...overrides,
  } satisfies ProviderLifecycleController;
}

describe("updateManagedOrExternalProviderRuntime", () => {
  it("routes a managed update through the reviewed runtime plan", async () => {
    const lifecycle = controller();
    const managed = provider({
      connection: {
        methods: ["codex_browser"],
        canDisconnect: false,
        operation: null,
        runtime: {
          source: "scient_managed",
          supportTier: "fully_assisted",
          target: "darwin-arm64",
          actions: ["update", "repair", "remove"],
          managedVersion: "0.147.0",
          previousManagedVersion: null,
          operation: null,
          message: "Managed Codex is ready.",
        },
      },
    });

    await updateManagedOrExternalProviderRuntime(lifecycle, managed, NO_UPDATE);

    expect(lifecycle.planRuntime).toHaveBeenCalledTimes(1);
    expect(lifecycle.planRuntime).toHaveBeenCalledWith("update");
    expect(lifecycle.startRuntime).toHaveBeenCalledTimes(1);
    expect(lifecycle.startRuntime).toHaveBeenCalledWith(updatePlan);
    expect(lifecycle.updateExternalRuntime).not.toHaveBeenCalled();
  });

  it("preserves T3's updater for an external installation", async () => {
    const lifecycle = controller();
    await updateManagedOrExternalProviderRuntime(
      lifecycle,
      provider({
        versionAdvisory: {
          status: "behind_latest",
          currentVersion: "0.147.0",
          latestVersion: "0.148.0",
          updateCommand: "npm install -g @openai/codex@latest",
          canUpdate: true,
          checkedAt: "2026-08-09T08:00:00.000Z",
          message: "Update available.",
        },
      }),
      NO_UPDATE,
    );

    expect(lifecycle.updateExternalRuntime).toHaveBeenCalledOnce();
    expect(lifecycle.planRuntime).not.toHaveBeenCalled();
  });

  it("does not run T3's updater for an active Scient-managed runtime", async () => {
    const lifecycle = controller();
    const managedWithStaleExternalAdvisory = provider({
      versionAdvisory: {
        status: "behind_latest",
        currentVersion: "0.147.0",
        latestVersion: "0.148.0",
        updateCommand: "npm install -g @openai/codex@latest",
        canUpdate: true,
        checkedAt: "2026-08-09T08:00:00.000Z",
        message: "External update available.",
      },
      connection: {
        methods: ["codex_browser"],
        canDisconnect: false,
        operation: null,
        runtime: {
          source: "scient_managed",
          supportTier: "fully_assisted",
          target: "darwin-arm64",
          actions: ["repair", "remove"],
          managedVersion: "0.147.0",
          previousManagedVersion: null,
          operation: null,
          message: "Managed Codex is ready.",
        },
      },
    });

    await expect(
      updateManagedOrExternalProviderRuntime(
        lifecycle,
        managedWithStaleExternalAdvisory,
        NO_UPDATE,
      ),
    ).rejects.toThrow(NO_UPDATE);

    expect(lifecycle.updateExternalRuntime).not.toHaveBeenCalled();
    expect(lifecycle.planRuntime).not.toHaveBeenCalled();
  });
});
