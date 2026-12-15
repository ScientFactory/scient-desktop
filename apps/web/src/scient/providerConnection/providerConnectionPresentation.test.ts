import { mSource } from "gt-react";
import { describe, expect, it } from "vite-plus/test";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderConnectionOperation,
  type ServerProvider,
} from "@t3tools/contracts";

import {
  activeProviderRuntimeUpdateOperation,
  canManageProviderLifecycle,
  composerNamesProviderToReconnect,
  hasActiveProviderRuntimeOperation,
  isActiveProviderConnectionOperation,
  isActiveProviderRuntimeOperation,
  isProviderAccountConnected,
  isProviderAccountPresentedAsConnected,
  isProviderRuntimePresentedAsInstalled,
  isSafeProviderAuthorizationUrl,
  isUserFacingRuntimeFailure,
  needsManagedRuntimeRecovery,
  preferredProviderConnectionMethod,
  providerConnectionInputNeeded,
  providerConnectionPresentation,
  runtimeDownloadPercent,
  shouldShowProviderLifecycleSetupInComposer,
} from "./providerConnectionPresentation";

const provider: ServerProvider = {
  instanceId: ProviderInstanceId.make("codex"),
  driver: ProviderDriverKind.make("codex"),
  enabled: true,
  installed: true,
  version: "0.147.0",
  status: "warning",
  auth: { status: "unauthenticated", required: true },
  checkedAt: "2026-08-09T00:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
  connection: {
    methods: ["codex_browser", "codex_device_code"],
    canDisconnect: false,
    operation: null,
  },
};

describe("providerConnectionPresentation", () => {
  it("distinguishes disconnected, connecting, and connected states", () => {
    expect(providerConnectionPresentation(provider, mSource).kind).toBe("not-connected");
    expect(
      providerConnectionPresentation(
        {
          ...provider,
          connection: {
            ...provider.connection!,
            operation: {
              operationId: "connect-1",
              method: "codex_browser",
              status: "waiting_for_browser",
              startedAt: "2026-08-09T00:00:00.000Z",
              finishedAt: null,
              message: "Waiting",
              authorizationUrl: "https://auth.openai.com/",
            },
          },
        },
        mSource,
      ).kind,
    ).toBe("connecting");
    expect(
      providerConnectionPresentation(
        {
          ...provider,
          status: "ready",
          auth: { status: "authenticated", required: true },
        },
        mSource,
      ).kind,
    ).toBe("connected");
  });

  it("does not ask for sign-in when the provider declares it unnecessary", () => {
    expect(
      providerConnectionPresentation(
        {
          ...provider,
          auth: { status: "unauthenticated", required: false },
        },
        mSource,
      ).kind,
    ).toBe("not-required");
  });

  it("surfaces managed runtime setup before authentication", () => {
    const missing: ServerProvider = {
      ...provider,
      installed: false,
      version: null,
      connection: {
        ...provider.connection!,
        runtime: {
          source: "missing",
          supportTier: "fully_assisted",
          target: "darwin-arm64",
          actions: ["install"],
          managedVersion: null,
          previousManagedVersion: null,
          operation: null,
          message: "Scient can install Codex privately.",
        },
      },
    };
    expect(providerConnectionPresentation(missing, mSource).kind).toBe("not-installed");
    expect(canManageProviderLifecycle(missing)).toBe(true);
    expect(
      providerConnectionPresentation(
        {
          ...missing,
          connection: {
            ...missing.connection!,
            runtime: {
              ...missing.connection!.runtime!,
              operation: {
                operationId: "runtime-1",
                action: "install",
                status: "downloading",
                startedAt: "2026-08-09T00:00:00.000Z",
                finishedAt: null,
                message: "Downloading",
                downloadedBytes: 10,
                totalBytes: 100,
              },
            },
          },
        },
        mSource,
      ).kind,
    ).toBe("setting-up");
  });

  it("hands a settled managed install to account setup before the next probe catches up", () => {
    const settledManagedRuntime: ServerProvider = {
      ...provider,
      installed: false,
      connection: {
        ...provider.connection!,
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
    };

    expect(isProviderRuntimePresentedAsInstalled(settledManagedRuntime)).toBe(true);
    expect(providerConnectionPresentation(settledManagedRuntime, mSource).kind).toBe(
      "not-connected",
    );
  });

  it("keeps runtime activity separate from the connected account state", () => {
    const repairing: ServerProvider = {
      ...provider,
      auth: { status: "authenticated", required: true, label: "Google account" },
      connection: {
        ...provider.connection!,
        runtime: {
          source: "scient_managed",
          supportTier: "fully_assisted",
          target: "darwin-arm64",
          actions: ["repair", "remove"],
          managedVersion: "1.1.17",
          previousManagedVersion: null,
          operation: {
            operationId: "runtime-repair-1",
            action: "repair",
            status: "verifying",
            startedAt: "2026-08-09T00:00:00.000Z",
            finishedAt: null,
            message: "Verifying Antigravity.",
          },
          message: "Managed Antigravity is ready.",
        },
      },
    };

    expect(providerConnectionPresentation(repairing, mSource).kind).toBe("setting-up");
    expect(hasActiveProviderRuntimeOperation(repairing)).toBe(true);
    expect(isProviderAccountConnected(repairing)).toBe(true);
    expect(isProviderAccountPresentedAsConnected(repairing)).toBe(true);

    // A change that waits for running work has touched nothing yet.
    const waiting: ServerProvider = {
      ...repairing,
      connection: {
        ...repairing.connection!,
        runtime: {
          ...repairing.connection!.runtime!,
          operation: {
            ...repairing.connection!.runtime!.operation!,
            action: "update",
            status: "activating",
            waitingForIdle: true,
          },
        },
      },
    };
    expect(providerConnectionPresentation(waiting, mSource).kind).toBe("connected");
    expect(hasActiveProviderRuntimeOperation(waiting)).toBe(false);
    expect(isProviderAccountPresentedAsConnected(waiting)).toBe(true);

    const missingRuntime = {
      ...repairing,
      installed: false,
      connection: {
        ...repairing.connection!,
        runtime: {
          ...repairing.connection!.runtime!,
          source: "missing" as const,
          operation: null,
        },
      },
    };
    expect(isProviderAccountPresentedAsConnected(missingRuntime)).toBe(false);
  });

  it("keeps a selected provider in the composer while its managed runtime updates", () => {
    const updating: ServerProvider = {
      ...provider,
      status: "ready",
      auth: { status: "authenticated", required: true },
      connection: {
        ...provider.connection!,
        runtime: {
          source: "scient_managed",
          supportTier: "fully_assisted",
          target: "darwin-arm64",
          actions: ["repair", "remove"],
          managedVersion: "0.149.1",
          previousManagedVersion: null,
          operation: {
            operationId: "runtime-update-1",
            action: "update",
            status: "downloading",
            startedAt: "2026-08-29T00:00:00.000Z",
            finishedAt: null,
            message: "Updating Codex.",
          },
          message: "Managed Codex is updating.",
        },
      },
    };

    expect(providerConnectionPresentation(updating, mSource).kind).toBe("setting-up");
    expect(activeProviderRuntimeUpdateOperation(updating.connection?.runtime)?.action).toBe(
      "update",
    );
    expect(shouldShowProviderLifecycleSetupInComposer(updating)).toBe(false);

    const installing = {
      ...updating,
      connection: {
        ...updating.connection!,
        runtime: {
          ...updating.connection!.runtime!,
          operation: {
            ...updating.connection!.runtime!.operation!,
            action: "install" as const,
          },
        },
      },
    };
    expect(activeProviderRuntimeUpdateOperation(installing.connection.runtime)).toBeNull();
    expect(shouldShowProviderLifecycleSetupInComposer(installing)).toBe(true);
  });

  it("keeps changes Scient starts on its own out of updates and failures, but shows progress", () => {
    const operation = {
      operationId: "runtime-1",
      action: "update" as const,
      status: "downloading" as const,
      startedAt: "2026-11-13T00:00:00.000Z",
      finishedAt: null,
      message: "Downloading.",
      downloadedBytes: 64,
      totalBytes: 100,
    };
    const runtime = {
      source: "scient_managed" as const,
      supportTier: "fully_assisted" as const,
      target: "darwin-arm64",
      actions: [],
      managedVersion: "0.1.5",
      previousManagedVersion: null,
      message: "Ready.",
    };
    expect(activeProviderRuntimeUpdateOperation({ ...runtime, operation })).toBe(operation);
    expect(
      activeProviderRuntimeUpdateOperation({
        ...runtime,
        operation: { ...operation, background: true },
      }),
    ).toBeNull();
    expect(runtimeDownloadPercent({ ...operation, background: true })).toBe(64);
    const failed = { ...operation, status: "failed" as const, finishedAt: operation.startedAt };
    expect(isUserFacingRuntimeFailure(failed)).toBe(true);
    expect(isUserFacingRuntimeFailure({ ...failed, background: true })).toBe(false);
  });

  it("classifies lifecycle operations from their terminal states", () => {
    const connection = {
      operationId: "connect-1",
      method: "codex_browser" as const,
      status: "waiting_for_browser" as const,
      startedAt: "2026-08-09T00:00:00.000Z",
      finishedAt: null,
      message: "Waiting",
    };
    const runtime = {
      operationId: "runtime-1",
      action: "remove" as const,
      status: "removing" as const,
      startedAt: "2026-08-09T00:00:00.000Z",
      finishedAt: null,
      message: "Removing",
    };

    expect(isActiveProviderConnectionOperation(connection)).toBe(true);
    expect(isActiveProviderConnectionOperation({ ...connection, status: "connected" })).toBe(false);
    expect(isActiveProviderConnectionOperation({ ...connection, status: "failed" })).toBe(false);
    expect(isActiveProviderConnectionOperation({ ...connection, status: "cancelled" })).toBe(false);
    expect(isActiveProviderRuntimeOperation(runtime)).toBe(true);
    expect(isActiveProviderRuntimeOperation({ ...runtime, status: "succeeded" })).toBe(false);
    expect(isActiveProviderRuntimeOperation({ ...runtime, status: "failed" })).toBe(false);
    expect(isActiveProviderRuntimeOperation({ ...runtime, status: "cancelled" })).toBe(false);
  });

  it("routes a broken managed executable to repair instead of account sign-in", () => {
    const managedRuntime = {
      source: "scient_managed" as const,
      supportTier: "fully_assisted" as const,
      target: "win32-arm64",
      actions: ["repair", "remove"] as const,
      managedVersion: "2.1.170",
      previousManagedVersion: null,
      operation: null,
      message: "Scient is using an app-private, verified Claude runtime.",
    };
    expect(
      needsManagedRuntimeRecovery({
        ...provider,
        driver: ProviderDriverKind.make("cursor"),
        status: "error",
        auth: { status: "unknown", required: true },
        message: "Cursor SDK model discovery failed.",
        connection: { ...provider.connection!, runtime: managedRuntime },
      }),
    ).toBe(false);
    expect(
      needsManagedRuntimeRecovery({
        ...provider,
        driver: ProviderDriverKind.make("claudeAgent"),
        status: "error",
        auth: { status: "unknown", required: true },
        message: "Claude is installed but failed to run.",
        connection: { ...provider.connection!, runtime: managedRuntime },
      }),
    ).toBe(true);
    expect(
      needsManagedRuntimeRecovery({
        ...provider,
        status: "error",
        auth: { status: "unauthenticated", required: true },
        message: "Codex CLI is not authenticated.",
        connection: { ...provider.connection!, runtime: managedRuntime },
      }),
    ).toBe(false);
    expect(
      needsManagedRuntimeRecovery({
        ...provider,
        driver: ProviderDriverKind.make("claudeAgent"),
        status: "ready",
        auth: { status: "authenticated", required: true },
        models: [
          {
            slug: "claude-fable-5",
            name: "Claude Fable 5",
            isCustom: false,
            capabilities: null,
          },
        ],
        connection: {
          ...provider.connection!,
          runtime: {
            ...managedRuntime,
            operation: {
              operationId: "failed-update",
              action: "update",
              status: "failed",
              startedAt: "2026-08-09T00:00:00.000Z",
              finishedAt: "2026-08-09T00:00:01.000Z",
              message: "The update failed; the previous version is still active.",
            },
          },
        },
      }),
    ).toBe(false);
  });

  it("prefers browser login and only permits HTTPS authorization URLs", () => {
    expect(preferredProviderConnectionMethod(provider)).toBe("codex_browser");
    expect(isSafeProviderAuthorizationUrl("https://auth.openai.com/device")).toBe(true);
    expect(isSafeProviderAuthorizationUrl("http://auth.openai.com/device")).toBe(false);
    expect(isSafeProviderAuthorizationUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeProviderAuthorizationUrl("not a URL")).toBe(false);
  });

  it("prefers a Claude subscription before the console fallback", () => {
    expect(
      preferredProviderConnectionMethod({
        ...provider,
        driver: ProviderDriverKind.make("claudeAgent"),
        connection: {
          ...provider.connection!,
          methods: ["claude_console", "claude_subscription"],
        },
      }),
    ).toBe("claude_subscription");
  });
});

describe("composerNamesProviderToReconnect", () => {
  const connected: ServerProvider = {
    ...provider,
    status: "ready",
    auth: { status: "authenticated", required: true },
  };

  it("names a signed-out provider a new chat chose, but not one Scient picked on its own", () => {
    expect(
      composerNamesProviderToReconnect(provider, { lockedToProvider: false, requested: true }),
    ).toBe(true);
    expect(
      composerNamesProviderToReconnect(provider, { lockedToProvider: false, requested: false }),
    ).toBe(false);
    expect(
      composerNamesProviderToReconnect(connected, { lockedToProvider: true, requested: true }),
    ).toBe(false);
  });
});

describe("providerConnectionInputNeeded", () => {
  const waiting = (patch: Partial<ProviderConnectionOperation>): ProviderConnectionOperation => ({
    operationId: "connect-1",
    method: "antigravity_google",
    status: "waiting_for_browser",
    startedAt: "2026-12-09T00:00:00.000Z",
    finishedAt: null,
    message: "Finish signing in.",
    ...patch,
  });

  it("asks for a pasted code, a shown device code, or nothing", () => {
    const code = waiting({ acceptsAuthorizationCode: true, authorizationResponseKind: "code" });
    expect(providerConnectionInputNeeded(code, true)).toBe("code");
    expect(
      providerConnectionInputNeeded(
        waiting({ status: "waiting_for_device_code", userCode: "ABCD-1234" }),
        true,
      ),
    ).toBe("device-code");
    // A plain browser sign-in finishes on its own.
    expect(providerConnectionInputNeeded(waiting({}), true)).toBeNull();
    // Only verifying or finished: nothing left to type.
    expect(providerConnectionInputNeeded({ ...code, status: "verifying" }, true)).toBeNull();
    expect(providerConnectionInputNeeded({ ...code, status: "cancelled" }, true)).toBeNull();
  });

  it("asks for the redirect URL only on a device the local return cannot reach", () => {
    const redirect = waiting({
      acceptsAuthorizationCode: true,
      authorizationResponseKind: "callback_url",
    });
    expect(providerConnectionInputNeeded(redirect, true)).toBeNull();
    expect(providerConnectionInputNeeded(redirect, false)).toBe("code");
  });
});
