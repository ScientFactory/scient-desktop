import { describe, expect, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Effect from "effect/Effect";
import { AnalyticsService } from "./AnalyticsService.ts";
import { makeAnalyticsUiAdapter } from "./AnalyticsUiAdapter.ts";
import { makeTestAnalytics } from "../../testkit/AnalyticsFixtures.ts";

function fixture() {
  const events: unknown[] = [];
  const service = AnalyticsService.of({
    ...makeTestAnalytics(),
    record: (name, properties) =>
      Effect.sync(() => {
        events.push({ name, properties });
        return true;
      }),
    flush: Effect.void,
  });
  return { service, events };
}

describe("UI operation collection context", () => {
  it.effect("allows current UI actions, rejects server-only signals and stale contexts", () =>
    Effect.gen(function* () {
      const f = fixture();
      const ui = makeAnalyticsUiAdapter(f.service, { available: true });
      const collectionContext = (yield* ui.status).collectionContext;
      const event = {
        name: "work.observed",
        properties: { signal: "agent_artifact", result: "opened" },
      };
      expect((yield* ui.record(event)).accepted).toBe(false);
      expect((yield* ui.record({ ...event, collectionContext })).accepted).toBe(true);
      for (const signal of [
        "checkpoint",
        "speech",
        "machine",
        "terminal",
        "drained",
        "startup",
        "event_loop_stall",
        "redirect",
      ])
        expect(
          (yield* ui.record({ ...event, collectionContext, properties: { signal } })).accepted,
        ).toBe(false);
      expect(f.events).toEqual([event]);
      for (const signal of ["experience", "dictation"]) {
        const action = {
          ...event,
          properties: { signal, step: signal === "dictation" ? "recording" : "switch_ready" },
        };
        expect((yield* ui.record({ ...action, collectionContext: "stale" })).accepted).toBe(false);
        expect((yield* ui.record({ ...action, collectionContext })).accepted).toBe(true);
        expect(f.events.at(-1)).toEqual(action);
      }
    }).pipe(Effect.provide(NodeCrypto.layer)),
  );
  it.effect(
    "takes an Office session only in its own context, and never the state of a switch",
    () =>
      Effect.gen(function* () {
        const f = fixture();
        const ui = makeAnalyticsUiAdapter(f.service, { available: true });
        const collectionContext = (yield* ui.status).collectionContext;
        const event = {
          name: "office.session.ended",
          properties: { app: "word", actions: ["bold"], actionVia: ["menu"], actionCounts: [2] },
        };
        expect((yield* ui.record(event)).accepted).toBe(false);
        expect((yield* ui.record({ ...event, collectionContext: "stale" })).accepted).toBe(false);
        expect((yield* ui.record({ ...event, collectionContext })).accepted).toBe(true);
        const forged = {
          name: "office.switch.observed",
          properties: { app: "word", enabled: true },
        };
        expect((yield* ui.record({ ...forged, collectionContext })).accepted).toBe(false);
        expect(f.events).toEqual([event]);
      }).pipe(Effect.provide(NodeCrypto.layer)),
  );
  it.effect("fences all voice stages across a server restart without exporting the context", () =>
    Effect.gen(function* () {
      const f = fixture();
      const ui = makeAnalyticsUiAdapter(f.service, { available: true });
      const status = yield* ui.status;
      expect(status.voiceLifecycleVersion).toBe(2);
      for (const name of [
        "voice.transcription.started",
        "voice.transcription.completed",
        "voice.transcription.failed",
        "voice.transcription.cancelled",
        "voice.recording.failed",
      ]) {
        const event = { name, properties: { voiceSchemaVersion: 2 } };
        expect(yield* ui.record(event)).toEqual({ accepted: false });
        expect(yield* ui.record({ ...event, collectionContext: status.collectionContext })).toEqual(
          { accepted: true },
        );
      }
      const restarted = makeAnalyticsUiAdapter(f.service, { available: true });
      expect(
        yield* restarted.record({
          name: "voice.transcription.completed",
          properties: {},
          collectionContext: status.collectionContext,
        }),
      ).toEqual({ accepted: false });
      expect(JSON.stringify(f.events)).not.toMatch(/collectionContext|voiceLifecycleVersion/u);
    }).pipe(Effect.provide(NodeCrypto.layer)),
  );
  it.effect("strips the context before recording and rejects absent or wrong contexts", () =>
    Effect.gen(function* () {
      const f = fixture();
      const ui = makeAnalyticsUiAdapter(f.service, { available: true });
      const current = yield* ui.status;
      expect(current.collectionContext).toEqual(expect.any(String));
      const event = {
        name: "scient.operation.completed" as const,
        properties: { operationKind: "pdf-export", durationMs: 100 },
      };
      expect(yield* ui.record(event)).toEqual({ accepted: false });
      expect(yield* ui.record({ ...event, collectionContext: "wrong-context" })).toEqual({
        accepted: false,
      });
      expect(yield* ui.record({ ...event, collectionContext: current.collectionContext })).toEqual({
        accepted: true,
      });
      expect(f.events).toEqual([event]);
      expect((yield* ui.status).collectionContext).toBe(current.collectionContext);
    }).pipe(Effect.provide(NodeCrypto.layer)),
  );

  it.effect("records on-screen browser time only under the current server's context", () =>
    Effect.gen(function* () {
      const f = fixture();
      const before = yield* makeAnalyticsUiAdapter(f.service, { available: true }).status;
      const ui = makeAnalyticsUiAdapter(f.service, { available: true });
      const current = yield* ui.status;
      const event = {
        name: "browser.site.viewed" as const,
        properties: { site: "example.org", visibleMs: 95_000 },
      };
      expect(yield* ui.record(event)).toEqual({ accepted: false });
      expect(yield* ui.record({ ...event, collectionContext: "wrong-context" })).toEqual({
        accepted: false,
      });
      expect(yield* ui.record({ ...event, collectionContext: before.collectionContext })).toEqual({
        accepted: false,
      });
      expect(f.events).toEqual([]);
      expect(yield* ui.record({ ...event, collectionContext: current.collectionContext })).toEqual({
        accepted: true,
      });
      expect(f.events).toEqual([event]);
    }).pipe(Effect.provide(NodeCrypto.layer)),
  );

  it.effect("keeps the legacy UI protocol and restricts new operations to UI-owned kinds", () =>
    Effect.gen(function* () {
      const f = fixture();
      const ui = makeAnalyticsUiAdapter(f.service, { available: true });
      const context = (yield* ui.status).collectionContext;
      expect(
        yield* ui.record({
          name: "scient.operation.completed",
          collectionContext: context,
          properties: { operationKind: "compute-run" },
        }),
      ).toEqual({ accepted: false });
      const legacy = { name: "project.opened" as const, properties: {} };
      expect(yield* ui.record(legacy)).toEqual({ accepted: true });
      expect(f.events).toEqual([legacy]);
      const disabled = makeAnalyticsUiAdapter(f.service, { available: false });
      expect(yield* disabled.status).toEqual({ available: false, consent: "off" });
      // Older clients still read a consent level; it is always the full one.
      expect(yield* ui.status).toMatchObject({ available: true, consent: "diagnostic" });
    }).pipe(Effect.provide(NodeCrypto.layer)),
  );

  it.effect("accepts HUJI setup stages only in the original collection context", () =>
    Effect.gen(function* () {
      const f = fixture();
      const ui = makeAnalyticsUiAdapter(f.service, { available: true });
      const context = (yield* ui.status).collectionContext;
      const event = {
        name: "feature.used",
        properties: { feature: "accounts.huji_setup", stage: "closed", variant: "guided" },
      };
      expect(yield* ui.record(event)).toEqual({ accepted: false });
      expect(yield* ui.record({ ...event, collectionContext: context })).toEqual({
        accepted: true,
      });
      expect(
        yield* ui.record({
          name: "feature.used",
          properties: { feature: "accounts.huji_trial", stage: "saved" },
          collectionContext: context,
        }),
      ).toEqual({ accepted: false });
      const restarted = makeAnalyticsUiAdapter(f.service, { available: true });
      expect(yield* restarted.record({ ...event, collectionContext: context })).toEqual({
        accepted: false,
      });
      expect(f.events).toEqual([event]);
    }).pipe(Effect.provide(NodeCrypto.layer)),
  );

  it.effect("drops a repair answer whose consent context is gone", () =>
    Effect.gen(function* () {
      const f = fixture();
      const ui = makeAnalyticsUiAdapter(f.service, { available: true });
      const context = (yield* ui.status).collectionContext;
      const repair = {
        name: "credential.repair",
        properties: { surface: "needs_you", action: "reconnect", credentialKind: "website" },
      };
      expect(yield* ui.record(repair)).toEqual({ accepted: false });
      expect(yield* ui.record({ ...repair, collectionContext: context })).toEqual({
        accepted: true,
      });
      // Begun before a restart: the new server's context differs.
      const restarted = makeAnalyticsUiAdapter(f.service, { available: true });
      expect(yield* restarted.record({ ...repair, collectionContext: context })).toEqual({
        accepted: false,
      });
      expect(f.events).toEqual([repair]);
    }).pipe(Effect.provide(NodeCrypto.layer)),
  );
});
