import type { ProviderVersionAdvisory } from "@t3tools/client-runtime/provider-update";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ProviderRuntimeOperation } from "@t3tools/contracts/providerLifecycle";
import type { ServerProvider } from "@t3tools/contracts/server";
import { mSource } from "gt-react";
import { describe, expect, it } from "vite-plus/test";

import {
  providerSettingsLifecyclePresentation as presentLifecycle,
  managedVersionAdvisory,
} from "./providerSettingsLifecyclePresentation";

const providerSettingsLifecyclePresentation = (
  snapshot: ServerProvider | undefined,
  displayName: string,
  options: { readonly startingHere?: boolean } = {},
) => presentLifecycle(snapshot, displayName, { ...options, resolve: mSource });

describe("provider settings version action ownership", () => {
  const advisory: ProviderVersionAdvisory = {
    title: "Compatibility warning",
    detail: "Use the supported version.",
    updateCommand: "synthetic-provider update",
    emphasis: "strong",
    targetVersion: "2.0.0",
  };

  it("keeps managed-copy guidance while removing external installation authority", () => {
    const managed = managedVersionAdvisory(advisory, true);
    expect(managed).toEqual({ ...advisory, updateCommand: null, targetVersion: null });
    expect(advisory.updateCommand).toBe("synthetic-provider update");
    expect(managedVersionAdvisory(null, true)).toBeNull();
    expect(managedVersionAdvisory(advisory, false)).toBe(advisory);
    expect(managedVersionAdvisory(null, false)).toBeNull();
  });
});

const provider = (patch: Partial<ServerProvider> = {}): ServerProvider => ({
  instanceId: ProviderInstanceId.make("codex"),
  driver: ProviderDriverKind.make("codex"),
  displayName: "Codex",
  enabled: true,
  installed: false,
  version: null,
  status: "warning",
  auth: { status: "unauthenticated", required: true },
  checkedAt: "2026-08-09T08:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
  connection: { methods: ["codex_browser"], canDisconnect: false, operation: null },
  ...patch,
});

function presentingOperation(patch: Partial<ProviderRuntimeOperation>) {
  return providerSettingsLifecyclePresentation(
    provider({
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
          message: "Working.",
          operation: {
            operationId: "runtime-1",
            action: "install",
            status: "downloading",
            startedAt: "2026-09-04T00:00:00.000Z",
            finishedAt: null,
            message: "Working.",
            ...patch,
          },
        },
      },
    }),
    "Codex",
  );
}

describe("provider settings lifecycle presentation", () => {
  it("does not advertise installation without an explicit runtime capability", () => {
    expect(providerSettingsLifecyclePresentation(provider(), "Codex")).toMatchObject({
      kind: "not-installed",
      actionLabel: "Manage",
      actionKind: "manage",
      runtimeAction: null,
    });
  });

  // Disabled and probe-pending providers resolve before any driver-specific branch.
  // regression: 22f5ecd732 fix(providers): suppress provisional lifecycle actions
  it.each([["codex", "Codex"]] as const)(
    "suppresses provisional lifecycle actions while %s is being checked",
    (driver, displayName) => {
      expect(
        providerSettingsLifecyclePresentation(
          provider({
            driver: ProviderDriverKind.make(driver),
            displayName,
            probePending: true,
            connection: {
              methods: [],
              canDisconnect: false,
              operation: null,
              runtime: {
                source: "system",
                supportTier: "fully_assisted",
                target: "darwin-arm64",
                actions: ["install"],
                managedVersion: null,
                previousManagedVersion: null,
                operation: null,
                message: "System runtime detected.",
              },
            },
          }),
          displayName,
        ),
      ).toEqual({
        kind: "checking",
        statusLabel: null,
        detail: null,
        actionKind: null,
        actionLabel: null,
        runtimeAction: null,
        busy: true,
      });
    },
  );

  it("asks only for sign-in when the optional CLI beside a bundled SDK is missing", () => {
    expect(
      providerSettingsLifecyclePresentation(
        provider({
          instanceId: ProviderInstanceId.make("cursor"),
          driver: ProviderDriverKind.make("cursor"),
          installed: true,
          connection: {
            methods: ["cursor_browser"],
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
        }),
        "Grok Build",
      ),
    ).toMatchObject({ kind: "sign-in-required", actionLabel: "Sign in" });
  });

  it("prioritizes a server-advertised managed update", () => {
    expect(
      providerSettingsLifecyclePresentation(
        provider({
          installed: true,
          status: "ready",
          auth: { status: "authenticated", required: true, label: "ChatGPT" },
          models: [{ slug: "gpt-5", name: "GPT-5", isCustom: false, capabilities: null }],
          connection: {
            methods: ["codex_browser"],
            canDisconnect: true,
            operation: null,
            runtime: {
              source: "scient_managed",
              supportTier: "fully_assisted",
              target: "darwin-arm64",
              actions: ["update", "repair", "remove"],
              managedVersion: "0.147.0",
              previousManagedVersion: null,
              operation: null,
              message: "Update available.",
            },
          },
        }),
        "Codex",
      ),
    ).toMatchObject({
      kind: "attention",
      actionLabel: "Update",
      actionKind: "runtime",
      runtimeAction: "update",
    });
  });

  it("keeps external updates distinct from managed runtime plans", () => {
    expect(
      providerSettingsLifecyclePresentation(
        provider({
          installed: true,
          status: "ready",
          auth: { status: "authenticated", required: true, label: "ChatGPT" },
          models: [{ slug: "gpt-5", name: "GPT-5", isCustom: false, capabilities: null }],
          versionAdvisory: {
            status: "behind_latest",
            currentVersion: "0.147.0",
            latestVersion: "0.148.0",
            updateCommand: "npm update -g @openai/codex",
            canUpdate: true,
            checkedAt: "2026-08-23T08:00:00.000Z",
            message: "Update available.",
          },
        }),
        "Codex",
      ),
    ).toMatchObject({
      actionLabel: "Update",
      actionKind: "external-update",
      runtimeAction: null,
    });
  });

  it("never offers the external updater for an active Scient-managed runtime", () => {
    expect(
      providerSettingsLifecyclePresentation(
        provider({
          installed: true,
          status: "ready",
          auth: { status: "authenticated", required: true, label: "ChatGPT" },
          models: [{ slug: "gpt-5", name: "GPT-5", isCustom: false, capabilities: null }],
          versionAdvisory: {
            status: "behind_latest",
            currentVersion: "0.147.0",
            latestVersion: "0.148.0",
            updateCommand: "npm update -g @openai/codex",
            canUpdate: true,
            checkedAt: "2026-08-23T08:00:00.000Z",
            message: "External update available.",
          },
          connection: {
            methods: ["codex_browser"],
            canDisconnect: true,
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
        }),
        "Codex",
      ),
    ).toMatchObject({ kind: "ready", actionKind: "manage", actionLabel: "Manage" });
  });

  it("routes a broken managed runtime to repair before account setup", () => {
    expect(
      providerSettingsLifecyclePresentation(
        provider({
          installed: true,
          status: "error",
          auth: { status: "unknown", required: true },
          message: "Codex could not start.",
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
              message: "Managed Codex needs repair.",
            },
          },
        }),
        "Codex",
      ),
    ).toMatchObject({
      kind: "attention",
      statusLabel: "Runtime needs repair",
      actionKind: "runtime",
      runtimeAction: "repair",
    });
  });

  describe("when system Codex stands in for the private copy", () => {
    const standingIn = (
      runtimePatch: Partial<NonNullable<NonNullable<ServerProvider["connection"]>["runtime"]>>,
    ) =>
      provider({
        installed: true,
        version: "0.155.1",
        status: "ready",
        auth: { status: "authenticated", required: true, label: "ChatGPT" },
        models: [{ slug: "gpt-5", name: "GPT-5", isCustom: false, capabilities: null }],
        connection: {
          methods: ["codex_browser"],
          canDisconnect: true,
          operation: null,
          runtime: {
            source: "system",
            supportTier: "fully_assisted",
            target: "darwin-arm64",
            actions: ["repair", "remove"],
            managedVersion: "0.157.0",
            previousManagedVersion: null,
            operation: null,
            message: "Scient is using healthy PATH Codex because the private copy failed.",
            ...runtimePatch,
          },
        },
      });

    it("says so and offers repair instead of calling the provider ready", () => {
      expect(providerSettingsLifecyclePresentation(standingIn({}), "Codex")).toMatchObject({
        kind: "attention",
        statusLabel: "Using system Codex",
        detail: "Scient is using healthy PATH Codex because the private copy failed.",
        actionKind: "runtime",
        runtimeAction: "repair",
      });
    });

    it("does not claim a fallback when the private copy cannot be repaired", () => {
      expect(
        providerSettingsLifecyclePresentation(standingIn({ actions: [] }), "Codex"),
      ).toMatchObject({ kind: "ready", actionKind: "manage" });
    });
  });

  describe("with an installed version this release does not support", () => {
    const unsupported = (actions: ReadonlyArray<"install">) =>
      provider({
        installed: true,
        version: "0.155.1",
        status: "ready",
        auth: { status: "authenticated", required: true, label: "ChatGPT" },
        models: [{ slug: "gpt-5", name: "GPT-5", isCustom: false, capabilities: null }],
        compatibilityAdvisory: {
          status: "unsupported",
          message: "This provider version is outside the supported range. Use >=0.156.0.",
          recommendedVersion: null,
          recommendedRange: ">=0.156.0",
        },
        connection: {
          methods: ["codex_browser"],
          canDisconnect: true,
          operation: null,
          runtime: {
            source: "system",
            supportTier: "fully_assisted",
            target: "darwin-arm64",
            actions: [...actions],
            managedVersion: null,
            previousManagedVersion: null,
            operation: null,
            message: "Scient is using the healthy Codex runtime already installed.",
          },
        },
      });

    it("offers Scient's verified runtime as the remedy", () => {
      expect(
        providerSettingsLifecyclePresentation(unsupported(["install"]), "Codex"),
      ).toMatchObject({
        kind: "attention",
        statusLabel: "Unsupported version",
        actionKind: "runtime",
        runtimeAction: "install",
      });
    });

    it("keeps management when Scient cannot install a replacement", () => {
      expect(providerSettingsLifecyclePresentation(unsupported([]), "Codex")).toMatchObject({
        kind: "ready",
        actionKind: "manage",
      });
    });
  });

  // One row per guard: upper clamp, zero total, non-finite.
  it.each([
    // regression: 4f8a2ef99e fix(providers): install and update directly with quiet settings progress
    [42, 100, 42],
    [110, 100, 100],
    [42, 0, undefined],
    [NaN, 100, undefined],
  ])(
    "reports only meaningful download bytes (%s / %s)",
    (downloadedBytes, totalBytes, expected) => {
      const presentation = presentingOperation({ downloadedBytes, totalBytes });
      expect(presentation.downloadPercent).toBe(expected);
      expect(presentation.busy).toBe(true);
      expect(presentation.actionLabel).toBe("Installing");
    },
  );

  it("does not retry a failed runtime action the server no longer advertises", () => {
    expect(
      providerSettingsLifecyclePresentation(
        provider({
          installed: true,
          connection: {
            methods: ["codex_browser"],
            canDisconnect: false,
            operation: null,
            runtime: {
              source: "system",
              supportTier: "fully_assisted",
              target: "darwin-arm64",
              actions: [],
              managedVersion: null,
              previousManagedVersion: null,
              message: "System runtime is active.",
              operation: {
                operationId: "runtime-2",
                action: "repair",
                status: "failed",
                startedAt: "2026-08-09T08:00:00.000Z",
                finishedAt: "2026-08-09T08:01:00.000Z",
                message: "Repair is unavailable.",
              },
            },
          },
        }),
        "Codex",
      ),
    ).toMatchObject({
      kind: "failed",
      actionKind: "manage",
      runtimeAction: null,
    });
  });

  it("does not retry failed sign-in after the server withdraws every sign-in method", () => {
    expect(
      providerSettingsLifecyclePresentation(
        provider({
          installed: true,
          connection: {
            methods: [],
            canDisconnect: false,
            operation: {
              operationId: "connection-1",
              method: "codex_browser",
              status: "failed",
              startedAt: "2026-08-09T08:00:00.000Z",
              finishedAt: "2026-08-09T08:01:00.000Z",
              message: "Sign-in method is no longer available.",
            },
          },
        }),
        "Codex",
      ),
    ).toMatchObject({
      kind: "failed",
      actionKind: "manage",
      actionLabel: "Manage",
    });
  });

  it("does not let a stale sign-in operation override confirmed readiness", () => {
    expect(
      providerSettingsLifecyclePresentation(
        provider({
          installed: true,
          status: "ready",
          auth: { status: "authenticated", label: "Google account" },
          models: [
            {
              slug: "gemini-3.7-flash",
              name: "Gemini 3.7 Flash",
              isCustom: false,
              capabilities: null,
            },
          ],
          connection: {
            methods: ["antigravity_google"],
            canDisconnect: true,
            operation: {
              operationId: "stale-sign-in",
              method: "antigravity_google",
              status: "waiting_for_browser",
              startedAt: "2026-08-22T08:00:00.000Z",
              finishedAt: null,
              message: "Finish Google sign-in.",
            },
          },
        }),
        "Antigravity",
      ),
    ).toMatchObject({ kind: "ready", statusLabel: "Ready", actionLabel: "Manage" });
  });
});

describe("a sign-in this client just started", () => {
  const signedOut = provider({
    installed: true,
    version: "1.1.17",
    auth: { status: "unauthenticated", required: true },
    status: "warning",
    models: [],
    connection: {
      methods: ["antigravity_google"],
      canDisconnect: false,
      operation: null,
      startingMessage: "Antigravity can take up to a minute to start.",
    },
  });

  it("replaces an earlier failure while the retry starts", () => {
    const failed = {
      ...signedOut,
      connection: {
        ...signedOut.connection!,
        operation: {
          operationId: "connect-1",
          method: "antigravity_google" as const,
          status: "failed" as const,
          startedAt: "2026-10-18T00:00:00.000Z",
          finishedAt: "2026-10-18T00:01:00.000Z",
          message: "Antigravity authenticated, but could not initialize a session or load models.",
          failedAfterSignIn: true,
        },
      },
    };
    expect(providerSettingsLifecyclePresentation(failed, "Antigravity")).toMatchObject({
      kind: "failed",
      statusLabel: "Setup failed",
      actionLabel: "Retry",
      // The row's hover text is the user's sentence, not the server's.
      detail: "Signed in, but Antigravity couldn’t start. Try again.",
    });
    expect(
      providerSettingsLifecyclePresentation(failed, "Antigravity", { startingHere: true })
        .statusLabel,
    ).toBe("Starting");
  });
});
