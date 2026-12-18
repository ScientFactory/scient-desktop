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

describe("Provider readiness recoveries", () => {
  it("says how long a provider was broken when it is ready again", () => {
    const mapper = createProviderLifecycleAnalyticsMapper();
    const at = (status: ServerProvider["status"]) => ({ ...provider(), status });
    const minute = 60_000;
    mapper.observe([at("ready")], new Set(), 0);
    expect(mapper.observe([at("error")], new Set(), minute)).toEqual([
      {
        name: "provider.readiness.changed",
        properties: { provider: "droid", from: "ready", to: "error" },
      },
    ]);
    // Still broken, only differently: the break began at the error.
    mapper.observe([at("warning")], new Set(), 10 * minute);
    expect(mapper.observe([at("ready")], new Set(), 46 * minute)).toEqual([
      {
        name: "provider.readiness.changed",
        properties: { provider: "droid", from: "warning", to: "ready", sinceBrokeMs: 45 * minute },
      },
    ]);
    // A ready provider that becomes ready again after a disable has no break to report.
    mapper.observe([at("error")], new Set(), 50 * minute);
    mapper.observe([at("disabled")], new Set(), 51 * minute);
    const [again] = mapper.observe([at("ready")], new Set(), 52 * minute);
    expect(again?.properties).not.toHaveProperty("sinceBrokeMs");
  });
});

type SignInOperation = NonNullable<NonNullable<ServerProvider["connection"]>["operation"]>;

function signingIn(
  auth: ServerProvider["auth"]["status"],
  operation: Pick<SignInOperation, "operationId" | "status"> | null,
): ServerProvider {
  const base = provider();
  return {
    ...base,
    auth: { status: auth },
    connection: {
      ...base.connection!,
      operation:
        operation === null
          ? null
          : {
              ...operation,
              method: "droid_device_pairing",
              startedAt: "2026-08-31T00:00:00.000Z",
              finishedAt: operation.status === "connected" ? "2026-08-31T00:01:00.000Z" : null,
              message: "private provider text",
            },
    },
  };
}

describe("Provider sign-in attempts", () => {
  it("pairs each start with exactly one outcome and says whether an account signed in before", () => {
    const mapper = createProviderLifecycleAnalyticsMapper();
    mapper.observe([signingIn("unauthenticated", null)]);
    const first = { operationId: "private-first", status: "starting" } as const;
    const [started] = mapper.observe([signingIn("unauthenticated", first)]);
    const [completed] = mapper.observe([
      signingIn("authenticated", { ...first, status: "connected" }),
    ]);
    expect(mapper.observe([signingIn("authenticated", { ...first, status: "connected" })])).toEqual(
      [],
    );
    expect(started).toMatchObject({
      name: "provider.lifecycle.started",
      properties: { action: "sign-in", signInKind: "first" },
    });
    expect(completed).toMatchObject({
      name: "provider.lifecycle.completed",
      properties: { action: "sign-in", signInKind: "first" },
    });
    expect(started!.properties.attemptRef).toMatch(/^[0-9a-f]{16}$/u);
    expect(completed!.properties.attemptRef).toBe(started!.properties.attemptRef);
    expect(JSON.stringify([started, completed])).not.toContain("private");

    // Signed out since, the instance had an account: signing in again reconnects it.
    mapper.observe([signingIn("unauthenticated", null)]);
    const [again] = mapper.observe([
      signingIn("unauthenticated", { operationId: "private-second", status: "starting" }),
    ]);
    expect(again).toMatchObject({ properties: { signInKind: "reconnect" } });
    expect(again!.properties.attemptRef).not.toBe(started!.properties.attemptRef);
  });

  it("counts a sign-in after a restart as a reconnect when an earlier run saw the account", () => {
    const restarted = createProviderLifecycleAnalyticsMapper();
    const before = new Set([String(signingIn("unauthenticated", null).instanceId)]);
    restarted.observe([signingIn("unauthenticated", null)], before);
    const [started] = restarted.observe(
      [signingIn("unauthenticated", { operationId: "private-after-restart", status: "starting" })],
      before,
    );
    expect(started).toMatchObject({
      name: "provider.lifecycle.started",
      properties: { action: "sign-in", signInKind: "reconnect" },
    });
  });

  it("ends a started sign-in that disappears before its outcome as cancelled, once", () => {
    const mapper = createProviderLifecycleAnalyticsMapper();
    mapper.observe([signingIn("authenticated", null)]);
    const [started] = mapper.observe([
      signingIn("authenticated", { operationId: "private-dropped", status: "waiting_for_browser" }),
    ]);
    const [replacedBy, ...rest] = mapper.observe([
      signingIn("authenticated", { operationId: "private-next", status: "starting" }),
    ]);
    expect(replacedBy).toMatchObject({
      name: "provider.lifecycle.cancelled",
      properties: {
        action: "sign-in",
        stage: "waiting_for_browser",
        signInKind: "reconnect",
        attemptRef: started!.properties.attemptRef,
      },
    });
    expect(rest).toMatchObject([{ name: "provider.lifecycle.started" }]);
    // The dropped attempt's late outcome is not counted; only the attempt it replaces ends.
    expect(
      mapper.observe([
        signingIn("authenticated", { operationId: "private-dropped", status: "connected" }),
      ]),
    ).toMatchObject([
      {
        name: "provider.lifecycle.cancelled",
        properties: { attemptRef: rest[0]!.properties.attemptRef },
      },
    ]);
  });
});
