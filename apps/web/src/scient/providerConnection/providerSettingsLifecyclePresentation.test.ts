import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderRuntimeOperation,
  type ServerProvider,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  providerSettingsLifecyclePresentation,
  managedVersionAdvisory,
  type ProviderSettingsVersionAdvisory,
} from "./providerSettingsLifecyclePresentation";

describe("provider settings version action ownership", () => {
  const advisory: ProviderSettingsVersionAdvisory = {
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
  it("offers Pi management without claiming an authenticated account", () => {
    const pi = provider({
      driver: ProviderDriverKind.make("pi"),
      instanceId: ProviderInstanceId.make("pi"),
      installed: true,
      status: "ready",
      auth: { status: "unknown" },
      models: [{ slug: "local/test", name: "Test", isCustom: false, capabilities: null }],
      connection: { methods: [], canDisconnect: false, operation: null },
    });
    expect(providerSettingsLifecyclePresentation(pi, "Pi")).toMatchObject({
      statusLabel: "Models available",
      actionKind: "manage",
      actionLabel: "Manage",
    });
    expect(
      providerSettingsLifecyclePresentation({ ...pi, models: [], status: "warning" }, "Pi"),
    ).toMatchObject({ statusLabel: "Configure Pi", actionKind: "manage" });
  });
  it("offers installation when Codex is missing", () => {
    expect(
      providerSettingsLifecyclePresentation(
        provider({
          connection: {
            methods: ["codex_browser"],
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
        "Codex",
      ),
    ).toMatchObject({
      kind: "not-installed",
      statusLabel: "Not installed",
      actionLabel: "Install",
      actionKind: "runtime",
      runtimeAction: "install",
    });
  });

  it("does not advertise installation without an explicit runtime capability", () => {
    expect(providerSettingsLifecyclePresentation(provider(), "Codex")).toMatchObject({
      kind: "not-installed",
      actionLabel: "Manage",
      actionKind: "manage",
      runtimeAction: null,
    });
  });

  // Disabled and probe-pending providers resolve before any driver-specific branch.
  it.each([["codex", "Codex"]] as const)(
    "routes disabled %s through its management card",
    (driver, displayName) => {
      expect(
        providerSettingsLifecyclePresentation(
          provider({
            driver: ProviderDriverKind.make(driver),
            displayName,
            enabled: false,
          }),
          displayName,
        ),
      ).toMatchObject({
        kind: "disabled",
        actionLabel: "Manage",
        actionKind: "manage",
      });
    },
  );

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

  it("offers installation when runtime discovery is missing even if readiness is stale", () => {
    expect(
      providerSettingsLifecyclePresentation(
        provider({
          installed: true,
          status: "ready",
          auth: { status: "authenticated", label: "ChatGPT" },
          connection: {
            methods: ["codex_browser"],
            canDisconnect: true,
            operation: null,
            runtime: {
              source: "missing",
              supportTier: "fully_assisted",
              target: "darwin-arm64",
              actions: ["install"],
              managedVersion: null,
              previousManagedVersion: "0.147.0",
              operation: null,
              message: "Install available.",
            },
          },
        }),
        "Codex",
      ),
    ).toMatchObject({ kind: "not-installed", actionLabel: "Install" });
  });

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

  it("offers sign in after installation", () => {
    expect(
      providerSettingsLifecyclePresentation(provider({ installed: true }), "Codex"),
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

    it("prefers a newer private release, which re-runs the capability check", () => {
      expect(
        providerSettingsLifecyclePresentation(
          standingIn({ actions: ["update", "repair", "remove"] }),
          "Codex",
        ),
      ).toMatchObject({ actionLabel: "Update", runtimeAction: "update" });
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

  it("uses concise Factory subscription guidance for Droid pairing", () => {
    expect(
      providerSettingsLifecyclePresentation(
        provider({
          driver: ProviderDriverKind.make("droid"),
          displayName: "Droid",
          installed: true,
          connection: {
            methods: ["droid_device_pairing"],
            canDisconnect: false,
            operation: null,
          },
        }),
        "Droid",
      ),
    ).toMatchObject({
      kind: "sign-in-required",
      detail: "Sign in with your existing Factory subscription.",
      actionLabel: "Sign in",
    });
  });

  it("reports managed installation progress without claiming readiness", () => {
    expect(
      providerSettingsLifecyclePresentation(
        provider({
          connection: {
            methods: ["codex_browser"],
            canDisconnect: false,
            operation: null,
            runtime: {
              source: "missing",
              supportTier: "fully_assisted",
              target: "darwin-arm64",
              actions: ["install"],
              managedVersion: null,
              previousManagedVersion: null,
              message: "Installing.",
              operation: {
                operationId: "runtime-1",
                action: "install",
                status: "installing",
                startedAt: "2026-08-09T08:00:00.000Z",
                finishedAt: null,
                message: "Installing Codex.",
              },
            },
          },
        }),
        "Codex",
      ),
    ).toMatchObject({
      kind: "installing",
      statusLabel: "Installing",
      actionLabel: "Installing",
      actionKind: "continue",
      runtimeAction: null,
      busy: true,
    });
  });

  // regression: 4f8a2ef99e fix(providers): install and update directly with quiet settings progress
  // The label is a lookup by action; one action proves it holds across stages.
  it.each([["install", "Installing"]] as const)(
    "uses one concise action label throughout %s",
    (action, label) => {
      for (const status of ["preparing", "downloading", "installing", "activating"] as const) {
        expect(presentingOperation({ action, status })).toMatchObject({
          actionLabel: label,
          statusLabel: label,
          runtimeAction: null,
          busy: true,
        });
      }
    },
  );

  it.each(["verifying", "testing"] as const)(
    "shows Verifying for %s, not a leftover download percentage",
    (status) => {
      const presentation = presentingOperation({ status, downloadedBytes: 100, totalBytes: 100 });
      expect(presentation).toMatchObject({ actionLabel: "Verifying", busy: true });
      expect(presentation.downloadPercent).toBeUndefined();
    },
  );

  // One row per guard: floor, upper clamp, missing either side, zero total, non-finite.
  it.each([
    // regression: 4f8a2ef99e fix(providers): install and update directly with quiet settings progress
    [0, 100, 0],
    [42, 100, 42],
    [999, 1000, 99],
    [110, 100, 100],
    [undefined, 100, undefined],
    [42, undefined, undefined],
    [42, 0, undefined],
    [NaN, 100, undefined],
    [42, Infinity, undefined],
  ])(
    "reports only meaningful download bytes (%s / %s)",
    (downloadedBytes, totalBytes, expected) => {
      const presentation = presentingOperation({
        ...(downloadedBytes !== undefined ? { downloadedBytes } : {}),
        ...(totalBytes !== undefined ? { totalBytes } : {}),
      });
      expect(presentation.downloadPercent).toBe(expected);
      expect(presentation.busy).toBe(true);
      expect(presentation.actionLabel).toBe("Installing");
    },
  );

  // An active non-download stage and a finished operation take the two other paths.
  it.each(["preparing", "succeeded"] as const)(
    "never treats download bytes as overall progress during %s",
    (status) => {
      expect(
        presentingOperation({ status, downloadedBytes: 100, totalBytes: 100 }).downloadPercent,
      ).toBeUndefined();
    },
  );

  it("says a staged runtime is waiting for running turns instead of claiming progress", () => {
    expect(
      presentingOperation({
        status: "activating",
        waitingForIdle: true,
        message: "Ready. Waiting for running Codex turns to finish before switching.",
      }),
    ).toMatchObject({
      kind: "installing",
      statusLabel: "Waiting",
      actionLabel: "Waiting",
      detail: "Ready. Waiting for running Codex turns to finish before switching.",
      busy: true,
    });
  });

  it("keeps an installation failure distinct from a missing runtime", () => {
    expect(
      providerSettingsLifecyclePresentation(
        provider({
          connection: {
            methods: ["codex_browser"],
            canDisconnect: false,
            operation: null,
            runtime: {
              source: "missing",
              supportTier: "fully_assisted",
              target: "darwin-arm64",
              actions: ["install"],
              managedVersion: null,
              previousManagedVersion: null,
              message: "Install available.",
              operation: {
                operationId: "runtime-1",
                action: "install",
                status: "failed",
                startedAt: "2026-08-09T08:00:00.000Z",
                finishedAt: "2026-08-09T08:01:00.000Z",
                message: "Verification failed.",
              },
            },
          },
        }),
        "Codex",
      ),
    ).toMatchObject({
      kind: "failed",
      statusLabel: "Setup failed",
      detail: "Verification failed.",
      actionLabel: "Failed",
      actionKind: "manage",
      runtimeAction: null,
    });
  });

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

  it("shows an authenticated provider as ready and manageable", () => {
    expect(
      providerSettingsLifecyclePresentation(
        provider({
          installed: true,
          status: "ready",
          auth: { status: "authenticated", label: "ChatGPT" },
          models: [
            {
              slug: "gpt-5",
              name: "GPT-5",
              isCustom: false,
              capabilities: null,
            },
          ],
        }),
        "Codex",
      ),
    ).toMatchObject({ kind: "ready", statusLabel: "Ready", actionLabel: "Manage" });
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

  it("does not call a connected provider ready until it has a usable model", () => {
    expect(
      providerSettingsLifecyclePresentation(
        provider({
          installed: true,
          auth: { status: "authenticated", label: "Claude subscription" },
          message: "Claude is signed in, but model discovery failed.",
        }),
        "Claude",
      ),
    ).toMatchObject({
      kind: "attention",
      statusLabel: "Needs attention",
      detail: "Claude is signed in, but model discovery failed.",
    });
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

  it("reads as the server's starting state before the server reports it", () => {
    expect(
      providerSettingsLifecyclePresentation(signedOut, "Antigravity", { startingHere: true }),
    ).toMatchObject({
      kind: "signing-in",
      statusLabel: "Starting",
      detail: "Antigravity can take up to a minute to start.",
      busy: true,
    });
    expect(providerSettingsLifecyclePresentation(signedOut, "Antigravity").statusLabel).toBe(
      "Sign-in required",
    );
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
