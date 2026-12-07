import { describe, expect, it } from "@effect/vitest";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderRuntimeOperation,
  type ServerProvider,
} from "@t3tools/contracts";

import { createProviderLifecycleAnalyticsMapper } from "./ProviderLifecycleAnalytics.ts";

function provider(operation: ProviderRuntimeOperation | null = null): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make("private-name"),
    driver: ProviderDriverKind.make("droid"),
    enabled: true,
    installed: true,
    version: "0.200.0",
    status: "ready",
    auth: { status: "authenticated", email: "private@example.invalid" },
    checkedAt: "2026-08-31T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    connection: {
      methods: ["droid_device_pairing"],
      canDisconnect: true,
      operation: null,
      runtime: {
        source: "scient_managed",
        supportTier: "fully_assisted",
        target: "darwin-arm64",
        actions: ["repair", "remove"],
        managedVersion: "0.200.0",
        previousManagedVersion: null,
        message: "private path /Users/private",
        operation,
      },
    },
  };
}

function operation(status: ProviderRuntimeOperation["status"]): ProviderRuntimeOperation {
  return {
    operationId: "private-operation-id",
    action: "repair",
    status,
    startedAt: "2026-08-31T00:00:00.000Z",
    finishedAt: status === "failed" ? "2026-08-31T00:00:12.000Z" : null,
    message: "private provider output",
  };
}

describe("Provider lifecycle analytics", () => {
  it("never measures the completion of a baseline running operation", () => {
    const mapper = createProviderLifecycleAnalyticsMapper();
    for (let epoch = 0; epoch < 2; epoch++) {
      mapper.clear();
      mapper.observe([provider(operation("downloading"))]);
      expect(mapper.observe([provider(operation("failed"))])).toEqual([]);
    }
  });
  it("records observed starts and one terminal outcome, never progress ticks or raw data", () => {
    const mapper = createProviderLifecycleAnalyticsMapper();
    mapper.observe([provider()]);
    expect(mapper.observe([provider(operation("preparing"))])).toMatchObject([
      { name: "provider.lifecycle.started", properties: { provider: "droid", action: "repair" } },
    ]);
    expect(mapper.observe([provider(operation("downloading"))])).toEqual([]);
    const failed = mapper.observe([provider(operation("failed"))]);
    expect(failed).toEqual([
      {
        name: "provider.lifecycle.failed",
        properties: {
          provider: "droid",
          action: "repair",
          source: "scient_managed",
          stage: "downloading",
          durationMs: 12_000,
          failureClass: "unknown",
          trigger: "user",
        },
      },
    ]);
    expect(JSON.stringify(failed)).not.toContain("private");
    expect(mapper.observe([provider(operation("failed"))])).toEqual([]);
  });

  it("says why a sign-in failed and which page it waited on", () => {
    const signIn = (
      status: NonNullable<NonNullable<ServerProvider["connection"]>["operation"]>["status"],
      extra: Partial<NonNullable<NonNullable<ServerProvider["connection"]>["operation"]>> = {},
    ): ServerProvider => {
      const base = provider();
      return {
        ...base,
        connection: {
          ...base.connection!,
          operation: {
            operationId: "private-sign-in",
            method: "droid_device_pairing",
            status,
            startedAt: "2026-08-31T00:00:00.000Z",
            finishedAt: status === "failed" ? "2026-08-31T00:10:00.000Z" : null,
            message: "private provider text",
            ...extra,
          },
        },
      };
    };
    const mapper = createProviderLifecycleAnalyticsMapper();
    mapper.observe([provider()]);
    mapper.observe([signIn("starting")]);
    expect(
      mapper.observe([
        signIn("waiting_for_browser", {
          authorizationUrl: "https://private.example.invalid/",
          authorizationUrlKind: "manual_fallback",
        }),
      ]),
    ).toEqual([]);
    mapper.observe([signIn("verifying")]);
    const failed = mapper.observe([signIn("failed", { failureReason: "timeout" })]);
    expect(failed).toMatchObject([
      {
        name: "provider.lifecycle.failed",
        properties: {
          action: "sign-in",
          stage: "verifying",
          failureReason: "timeout",
          signInPage: "manual_fallback",
        },
      },
    ]);
    expect(JSON.stringify(failed)).not.toContain("private");
  });

  it("aggregates multiple instances without exposing instance identifiers", () => {
    const mapper = createProviderLifecycleAnalyticsMapper();
    const installed = provider();
    const { connection: _connection, ...withoutConnection } = installed;
    const missing = {
      ...withoutConnection,
      instanceId: ProviderInstanceId.make("another-private-name"),
      installed: false,
      status: "disabled" as const,
    };

    expect(mapper.observe([missing, installed])).toEqual([
      {
        name: "provider.installation.observed",
        properties: { provider: "droid", installed: true },
      },
      {
        name: "provider.readiness.observed",
        properties: { provider: "droid", state: "ready", runtimeSource: "scient_managed" },
      },
    ]);
    const events = mapper.observe([missing]);
    expect(JSON.stringify(events)).not.toContain("private-name");
    expect(events).toContainEqual({
      name: "provider.installation.changed",
      properties: { provider: "droid", fromInstalled: true, toInstalled: false },
    });
  });
});
