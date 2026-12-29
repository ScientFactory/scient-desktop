import { describe, expect, it } from "vite-plus/test";
import { mSource } from "gt-react";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";

import { isProviderUpdateCandidate } from "@t3tools/client-runtime/provider-update-all";
import {
  collectManagedRuntimeUpdateCandidates,
  isManagedRuntimeUpdateCandidate,
  managedRuntimeUpdateTargets,
  resolveManagedRuntimeUpdateOutcome,
} from "../scient/providerConnection/ManagedRuntimeUpdateNotification.logic";

const checkedAt = "2026-04-23T10:00:00.000Z";

const driver = (value: string) => ProviderDriverKind.make(value);
const instanceId = (value: string) => ProviderInstanceId.make(value);

function provider(input: {
  readonly driver: ReturnType<typeof ProviderDriverKind.make>;
  readonly instanceId?: ReturnType<typeof ProviderInstanceId.make>;
  readonly enabled?: boolean;
  readonly version?: string | null;
  readonly latestVersion?: string | null;
  readonly canUpdate?: boolean;
  readonly updateCommand?: string | null;
  readonly advisoryStatus?: NonNullable<ServerProvider["versionAdvisory"]>["status"];
  readonly runtimeSource?: "scient_managed" | "system";
  readonly runtimeActions?: ReadonlyArray<"install" | "update" | "repair" | "remove">;
  readonly managedVersion?: string | null;
  readonly availableManagedVersion?: string | null;
}): ServerProvider {
  const result: ServerProvider = {
    instanceId: input.instanceId ?? instanceId(String(input.driver)),
    driver: input.driver,
    enabled: input.enabled ?? true,
    installed: true,
    version: input.version ?? "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    ...(input.runtimeSource
      ? {
          connection: {
            methods: [],
            canDisconnect: false,
            operation: null,
            runtime: {
              source: input.runtimeSource,
              supportTier: "fully_assisted",
              target: "darwin-arm64",
              actions: input.runtimeActions ?? [],
              managedVersion:
                input.runtimeSource === "scient_managed"
                  ? (input.managedVersion ?? "1.0.0")
                  : (input.managedVersion ?? null),
              availableManagedVersion:
                input.availableManagedVersion ??
                (input.runtimeActions?.includes("update") ? "1.1.0" : null),
              previousManagedVersion: null,
              operation: null,
              message: "Runtime ready.",
            },
          },
        }
      : {}),
    versionAdvisory: {
      status: input.advisoryStatus ?? "behind_latest",
      currentVersion: input.version ?? "1.0.0",
      latestVersion: "latestVersion" in input ? input.latestVersion : "1.1.0",
      updateCommand: "updateCommand" in input ? input.updateCommand : "npm install -g provider",
      canUpdate: input.canUpdate ?? true,
      checkedAt,
      message: "Update available.",
    },
  };

  return result;
}

describe("managed runtime update candidates", () => {
  it("leaves a Scient-managed runtime to its own updater", () => {
    expect(
      isProviderUpdateCandidate(
        provider({ driver: driver("codex"), runtimeSource: "scient_managed" }),
      ),
    ).toBe(false);
    expect(
      isProviderUpdateCandidate(provider({ driver: driver("codex"), runtimeSource: "system" })),
    ).toBe(true);
  });
  it("detects managed updates only from active Scient lifecycle capabilities", () => {
    const managed = provider({
      driver: driver("codex"),
      runtimeSource: "scient_managed",
      runtimeActions: ["update", "repair", "remove"],
      managedVersion: "0.155.1",
      availableManagedVersion: "0.156.1",
    });
    expect(isManagedRuntimeUpdateCandidate(managed)).toBe(true);
    expect(
      isManagedRuntimeUpdateCandidate({
        ...managed,
        enabled: false,
      }),
    ).toBe(false);
    expect(
      isManagedRuntimeUpdateCandidate({
        ...managed,
        connection: {
          ...managed.connection!,
          runtime: { ...managed.connection!.runtime!, actions: ["repair", "remove"] },
        },
      }),
    ).toBe(false);
    expect(
      isManagedRuntimeUpdateCandidate({
        ...managed,
        connection: {
          ...managed.connection!,
          runtime: {
            ...managed.connection!.runtime!,
            operation: {
              operationId: "op-update",
              action: "update",
              status: "downloading",
              startedAt: checkedAt,
              finishedAt: null,
              message: "Downloading update.",
            },
          },
        },
      }),
    ).toBe(false);
  });
});

describe("managed runtime one-click updates", () => {
  const macos = "local:macos" as EnvironmentId;
  const wsl = "local:wsl" as EnvironmentId;
  const managedCodex = (patch: { readonly instanceId?: string; readonly source?: "system" } = {}) =>
    provider({
      driver: driver("codex"),
      instanceId: instanceId(patch.instanceId ?? "codex"),
      runtimeSource: patch.source ?? "scient_managed",
      runtimeActions: ["update", "repair", "remove"],
      managedVersion: "0.157.0",
      availableManagedVersion: "0.157.1",
    });
  const withOperation = (
    snapshot: ServerProvider,
    operation: Partial<
      NonNullable<NonNullable<ServerProvider["connection"]>["runtime"]>["operation"]
    >,
    managedVersion = "0.157.0",
  ): ServerProvider => ({
    ...snapshot,
    connection: {
      ...snapshot.connection!,
      runtime: {
        ...snapshot.connection!.runtime!,
        managedVersion,
        operation: {
          operationId: "op-1",
          action: "update",
          status: "downloading",
          startedAt: checkedAt,
          finishedAt: null,
          message: "Downloading.",
          ...operation,
        },
      },
    },
  });

  it("updates one shared runtime per environment and driver", () => {
    const groups = [
      {
        environmentId: macos,
        label: "macOS",
        providers: [managedCodex(), managedCodex({ instanceId: "codex_work" })],
      },
      {
        environmentId: wsl,
        label: "WSL",
        providers: [managedCodex()],
      },
    ];
    const targets = managedRuntimeUpdateTargets(collectManagedRuntimeUpdateCandidates(groups));
    expect(targets.map(({ environmentId, instanceId }) => [environmentId, instanceId])).toEqual([
      [macos, "codex"],
      [wsl, "codex"],
    ]);
  });

  it("reads the started operation's terminal state", () => {
    const base = managedCodex();
    const resolve = (snapshot: ServerProvider | undefined, observed = true) =>
      resolveManagedRuntimeUpdateOutcome(
        {
          provider: snapshot,
          operationId: "op-1",
          observed,
          expectedVersion: "0.157.1",
        },
        mSource,
      );
    expect(resolve(withOperation(base, {}))).toEqual({ status: "pending" });
    expect(resolve(withOperation(base, { status: "succeeded" }, "0.157.1"))).toEqual({
      status: "succeeded",
      version: "0.157.1",
    });
    expect(
      resolve(withOperation(base, { status: "failed", message: "Checksum mismatch." })),
    ).toEqual({ status: "failed", message: "Checksum mismatch." });
  });

  it("waits for a lagging snapshot, then settles a vanished operation by version", () => {
    const base = managedCodex();
    const resolve = (snapshot: ServerProvider, observed: boolean) =>
      resolveManagedRuntimeUpdateOutcome(
        {
          provider: snapshot,
          operationId: "op-1",
          observed,
          expectedVersion: "0.157.1",
        },
        mSource,
      );
    expect(resolve(base, false)).toEqual({ status: "pending" });
    expect(resolve(withOperation(base, { operationId: "other" }, "0.157.1"), true)).toEqual({
      status: "succeeded",
      version: "0.157.1",
    });
    expect(resolve(base, true)).toMatchObject({ status: "failed" });
  });

  it("does not call an update successful while the system runtime is still in use", () => {
    const standingIn = managedCodex({ source: "system" });
    expect(
      resolveManagedRuntimeUpdateOutcome(
        {
          provider: withOperation(standingIn, { status: "succeeded" }, "0.157.1"),
          operationId: "op-1",
          observed: true,
          expectedVersion: "0.157.1",
        },
        mSource,
      ),
    ).toMatchObject({ status: "failed" });
  });

  it("reports a lost environment instead of waiting forever", () => {
    expect(
      resolveManagedRuntimeUpdateOutcome(
        {
          provider: undefined,
          operationId: "op-1",
          observed: false,
          expectedVersion: "0.157.1",
        },
        mSource,
      ),
    ).toMatchObject({ status: "failed", message: expect.stringContaining("lost contact") });
  });
});
