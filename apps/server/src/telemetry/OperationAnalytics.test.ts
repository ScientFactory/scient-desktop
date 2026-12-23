import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { AnalyticsService } from "./AnalyticsService.ts";
import { ScientAnalyticsAvailability } from "./ScientAnalytics.ts";
import { makeOperationAnalytics, observeAnalyticsEffect } from "./OperationAnalytics.ts";
import { makeTestAnalytics } from "../../testkit/AnalyticsFixtures.ts";

function fixture() {
  const events: { name: string; properties: Readonly<Record<string, unknown>> | undefined }[] = [];
  const availability = { available: true };
  const service = AnalyticsService.of({
    ...makeTestAnalytics(),
    record: (name, properties) =>
      Effect.sync(() => {
        events.push({ name, properties });
        return true;
      }),
    flush: Effect.void,
  });
  const setAvailable = (next: boolean) =>
    Effect.sync(() => {
      availability.available = next;
    });
  return { events, service, availability, setAvailable };
}

describe("semantic operation analytics", () => {
  it.effect("runs the product operation exactly once when recording defects", () => {
    const f = fixture();
    let executions = 0;
    return Effect.gen(function* () {
      expect(
        yield* observeAnalyticsEffect(
          Effect.sync(() => ++executions),
          { kind: "server-startup" },
        ),
      ).toBe(1);
      expect(executions).toBe(1);
      expect(f.events).toHaveLength(0);
    }).pipe(
      Effect.provideService(AnalyticsService, {
        ...f.service,
        record: () => Effect.die("observer unavailable"),
      }),
      Effect.provideService(ScientAnalyticsAvailability, f.availability),
    );
  });
  it.effect("observes sign-out completion and failure without account details", () => {
    const f = fixture();
    const measurement = {
      kind: "provider-sign-out",
      provider: "codex",
      source: "managed",
    } as const;
    return Effect.gen(function* () {
      yield* observeAnalyticsEffect(Effect.void, measurement);
      yield* Effect.exit(
        observeAnalyticsEffect(Effect.fail("private account detail"), measurement),
      );
      expect(f.events.map((event) => event.name)).toEqual([
        "provider.lifecycle.started",
        "provider.lifecycle.completed",
        "provider.lifecycle.started",
        "provider.lifecycle.failed",
      ]);
      expect(f.events[0]?.properties).toMatchObject({
        provider: "codex",
        action: "sign-out",
        source: "managed",
      });
      expect(f.events.flatMap((event) => Object.values(event.properties ?? {}))).not.toContain(
        "private account detail",
      );
    }).pipe(
      Effect.provideService(AnalyticsService, f.service),
      Effect.provideService(ScientAnalyticsAvailability, f.availability),
    );
  });
  it.effect("records one terminal outcome and ignores restored history", () => {
    const f = fixture();
    return Effect.gen(function* () {
      const observe = yield* makeOperationAnalytics;
      const operation = {
        key: "opaque-id",
        operationKind: "compute-run",
        startedAt: 1000,
      } as const;
      yield* observe({ ...operation, key: "old", status: "completed", finishedAt: 2000 });
      yield* observe({ ...operation, status: "active" });
      yield* observe({ ...operation, status: "active" });
      yield* observe({ ...operation, status: "cancelled", finishedAt: 2000 });
      yield* observe({ ...operation, status: "cancelled", finishedAt: 2000 });
      expect(f.events.map((event) => event.name)).toEqual([
        "scient.operation.started",
        "scient.operation.cancelled",
      ]);
      expect(f.events.flatMap((event) => Object.values(event.properties ?? {}))).not.toContain(
        "opaque-id",
      );
    }).pipe(
      Effect.provideService(AnalyticsService, f.service),
      Effect.provideService(ScientAnalyticsAvailability, f.availability),
    );
  });

  it.effect(
    "reports a document that builds again after failing, and how long it was broken",
    () => {
      const f = fixture();
      return Effect.gen(function* () {
        const observe = yield* makeOperationAnalytics;
        const build = (attempt: number, status: "completed" | "failed" | "cancelled", at: number) =>
          Effect.gen(function* () {
            const operation = {
              key: `private-build-${attempt}`,
              operationKind: "latex-build",
              subject: "private-document-key",
              startedAt: at,
            } as const;
            yield* observe({ ...operation, status: "active" });
            yield* observe({ ...operation, status, finishedAt: at + 1_000 });
          });
        yield* build(1, "completed", 0);
        yield* build(2, "failed", 60_000);
        yield* build(3, "cancelled", 120_000);
        yield* build(4, "failed", 180_000);
        yield* build(5, "completed", 600_000);
        yield* build(6, "completed", 700_000);
        const completions = f.events.filter((event) => event.name === "scient.operation.completed");
        expect(completions[0]?.properties).not.toHaveProperty("recovered");
        expect(completions[1]?.properties).toMatchObject({
          recovered: true,
          // From the first failure's end to the success's end; the cancelled build changes nothing.
          sinceBrokeMs: 601_000 - 61_000,
          failedAttempts: 2,
        });
        expect(completions[2]?.properties).not.toHaveProperty("recovered");
        expect(JSON.stringify(f.events)).not.toContain("private");
      }).pipe(
        Effect.provideService(AnalyticsService, f.service),
        Effect.provideService(ScientAnalyticsAvailability, f.availability),
      );
    },
  );

  it.effect("does not change the operation's result or error or capture its contents", () => {
    const f = fixture();
    return Effect.gen(function* () {
      const result = { private: "private-document-content" };
      expect(
        yield* observeAnalyticsEffect(Effect.succeed(result), {
          kind: "pdf-export",
          trigger: "agent",
        }),
      ).toBe(result);
      const failure = new Error("secret /user/document/path");
      const exit = yield* Effect.exit(
        observeAnalyticsEffect(Effect.fail(failure), { kind: "server-startup" }),
      );
      expect(Exit.isFailure(exit)).toBe(true);
      expect(
        f.events.flatMap((event) => Object.values(event.properties ?? {})).join(" "),
      ).not.toMatch(/private-document|secret|\/user/);
      expect(f.events.map((event) => event.name)).toEqual([
        "scient.operation.started",
        "scient.operation.completed",
        "app.health",
        "app.health",
      ]);
      yield* f.setAvailable(false);
      yield* observeAnalyticsEffect(Effect.succeed(result), {
        kind: "pdf-export",
        trigger: "agent",
      });
      expect(f.events).toHaveLength(4);
    }).pipe(
      Effect.provideService(AnalyticsService, f.service),
      Effect.provideService(ScientAnalyticsAvailability, f.availability),
    );
  });
});
