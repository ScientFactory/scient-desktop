import { describe, expect, it } from "@effect/vitest";
import { normalizeInheritedEvent } from "@scientfactory/analytics";
import {
  EventId,
  MessageId,
  NodeId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2Run,
  OrchestrationV2StoredEvent,
} from "@t3tools/contracts/orchestrationV2";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { AnalyticsService } from "./AnalyticsService.ts";
import * as ScientAnalytics from "./ScientAnalytics.ts";
import {
  createV2AnalyticsEventMapper,
  launchV2AnalyticsEventObservers,
  makeV2AnalyticsObservers,
} from "./AnalyticsEventObserversV2.ts";
import { BrowserToolCallLedger } from "./ScientMcpAnalytics.ts";
import { ToolCallLedger } from "./ToolTurnAnalytics.ts";
import { INVENTORY_INTERVAL_MS } from "./ExtensionAnalytics.ts";
import { CredentialAnalytics, createCredentialLedger } from "./CredentialAnalytics.ts";
import { ProviderSignOuts, recordProviderSignOut } from "./ProviderCredentialAnalytics.ts";
import { analyticsRunRef, conversationDigest } from "./AnalyticsRunRef.ts";
import { EventSinkV2 } from "../orchestration-v2/EventSink.ts";
import { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import { ProviderInstanceRegistry } from "../provider/ProviderInstanceRegistry.ts";
import { makeThread } from "../../testkit/PersistenceFixtures.ts";
import { makeTestAnalytics } from "../../testkit/AnalyticsFixtures.ts";

const now = DateTime.makeUnsafe("2026-10-04T10:00:00Z");
const threadId = ThreadId.make("private-thread");
const instanceId = ProviderInstanceId.make("private-configured-instance");
const runId = RunId.make("private-run");
const driver = ProviderDriverKind.make("codex");
const base = { id: EventId.make("private-event"), threadId, occurredAt: now };
function steerEvent(
  id = "private-steer",
  intent: "steer" | "promoted_queued_to_steer" = "steer",
  inputAlreadyAdmitted: boolean | undefined = false,
): Extract<OrchestrationV2DomainEvent, { type: "turn-item.updated" }> {
  return {
    ...base,
    type: "turn-item.updated",
    providerInstanceId: instanceId,
    payload: {
      id: TurnItemId.make("private-item:" + id),
      messageId: MessageId.make(id),
      threadId,
      runId,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 1,
      type: "user_message",
      createdBy: "user",
      creationSource: "web",
      inputIntent: intent,
      inputAlreadyAdmitted,
      status: "completed",
      title: null,
      startedAt: now,
      completedAt: now,
      updatedAt: now,
      get text(): string {
        throw new Error("Analytics read message content");
      },
      get attachments(): [] {
        throw new Error("Analytics read attachments");
      },
    },
  };
}
const run: OrchestrationV2Run = {
  id: runId,
  threadId,
  ordinal: 1,
  providerInstanceId: instanceId,
  modelSelection: { instanceId, model: "gpt-6" },
  providerThreadId: null,
  userMessageId: MessageId.make("private-message"),
  rootNodeId: null,
  activeAttemptId: null,
  status: "running",
  requestedAt: now,
  startedAt: now,
  completedAt: null,
  checkpointId: null,
  contextHandoffId: null,
};
function runEvent(
  status: OrchestrationV2Run["status"],
): Extract<OrchestrationV2DomainEvent, { type: "run.updated" }> {
  return {
    ...base,
    type: "run.updated",
    driver,
    payload: { ...run, status },
    occurredAt: DateTime.add(now, { seconds: status === "running" ? 0 : 5 }),
  };
}
function analyticsFixture() {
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
  return { service, availability, events, setAvailable };
}
/** The credential ledger on a clock the test moves, recording what it reports. */
function credentialFixture() {
  const events: unknown[] = [];
  const ledger = createCredentialLedger();
  let at = 0;
  const report = (event: unknown) =>
    Effect.sync(() => {
      if (event !== undefined) events.push(event);
    });
  const service = CredentialAnalytics.of({
    signedIn: (credential, via) =>
      Effect.suspend(() => report(ledger.signedIn(credential, via, at))),
    working: (credential) => Effect.suspend(() => report(ledger.working(credential, at))),
    broke: (credential, facts) => Effect.suspend(() => report(ledger.broke(credential, facts, at))),
    forget: (credential) => Effect.sync(() => ledger.forget(credential)),
    known: (credential) => Effect.sync(() => ledger.known(credential)),
    sinceBroke: (credential) => Effect.sync(() => ledger.sinceBroke(credential, at)),
    record: () => Effect.void,
    inventorySource: () => Effect.void,
  });
  return { service, events, advance: (ms: number) => (at += ms) };
}

const claude = ProviderDriverKind.make("claudeAgent");
function claudeProvider(
  auth: "authenticated" | "unauthenticated",
  operation?: { readonly id: string; readonly status: "starting" | "connected" },
): ServerProvider {
  return {
    instanceId,
    driver: claude,
    enabled: true,
    installed: true,
    version: null,
    status: auth === "authenticated" ? "ready" : "warning",
    auth: { status: auth, email: "private@example.invalid" },
    checkedAt: "2026-10-04T10:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    connection: {
      methods: ["claude_subscription"],
      canDisconnect: true,
      operation:
        operation === undefined
          ? null
          : {
              operationId: operation.id,
              method: "claude_subscription",
              status: operation.status,
              startedAt: "2026-10-04T10:00:00.000Z",
              finishedAt: null,
              message: "private provider text",
            },
    },
  };
}

describe("native V2 analytics", () => {
  it.effect("observes only events committed after the startup watermark", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fixture = analyticsFixture();
        const queue = yield* Queue.unbounded<OrchestrationV2StoredEvent>();
        const recorded = yield* Deferred.make<void>();
        let subscriptionAfter: number | undefined;
        yield* launchV2AnalyticsEventObservers.pipe(
          Effect.provide(
            Layer.mergeAll(
              Layer.succeed(ScientAnalytics.ScientAnalyticsAvailability, fixture.availability),
              Layer.succeed(AnalyticsService, {
                ...fixture.service,
                record: (name, properties) =>
                  fixture.service
                    .record(name, properties)
                    .pipe(Effect.andThen(Deferred.succeed(recorded, undefined))),
              }),
              Layer.mock(EventSinkV2)({
                latestSequence: () => Effect.succeed(10),
                stream: (input) => {
                  subscriptionAfter = input?.afterSequence;
                  return Stream.fromQueue(queue);
                },
              }),
              Layer.mock(ProviderRegistry)({
                getProviders: Effect.succeed([]),
                streamChanges: Stream.empty,
              }),
              Layer.mock(ProviderInstanceRegistry)({
                getInstance: () => Effect.undefined,
              }),
              Layer.mock(ProjectionStoreV2)({
                findThread: (id) =>
                  Effect.succeed(
                    makeThread(id, now, {
                      historyOrigin: "scient_fork",
                      forkLineage: {
                        originThreadId: ThreadId.make("parent-before-restart"),
                        baselineAssistantMessageId: null,
                      },
                    }),
                  ),
              }),
            ),
          ),
        );
        expect(subscriptionAfter).toBe(10);
        for (const sequence of [10, 11]) {
          yield* Queue.offer(queue, {
            sequence,
            commandId: null,
            event: {
              ...runEvent("running"),
              type: "run.created",
              payload: { ...run, id: RunId.make("run:" + sequence) },
            },
          });
        }
        yield* Deferred.await(recorded);
        expect(fixture.events).toMatchObject([
          {
            name: "provider.turn.sent",
            properties: {
              conversationRef: conversationDigest(threadId),
              parentConversationRef: conversationDigest("parent-before-restart"),
            },
          },
        ]);
        expect(fixture.events).toHaveLength(1);
      }),
    ),
  );
  it.each(["codex", "scient"])(
    "counts initial, queued and steering %s prompts once without reading content",
    (kind) => {
      const mapper = createV2AnalyticsEventMapper();
      const context = { driver: ProviderDriverKind.make(kind) };
      const admitted: OrchestrationV2DomainEvent = {
        ...base,
        type: "run.created",
        payload: {
          ...run,
          status: "queued",
          startedAt: null,
          runtimeMode: "full-access",
          interactionMode: "plan",
        },
      };
      const first = mapper.event(admitted, context);
      expect(first).toEqual([
        {
          name: "provider.turn.sent",
          properties: {
            provider: kind,
            submissionKind: "initial",
            runRef: analyticsRunRef(runId),
            conversationRef: conversationDigest(threadId),
            model: "gpt-6",
            runtimeMode: "full-access",
            interactionMode: "plan",
          },
        },
      ]);
      expect(JSON.stringify(first)).not.toContain("private");
      expect(mapper.event(admitted, context)).toEqual([]);
      expect(mapper.event({ ...runEvent("running"), driver: context.driver })).toEqual([]);
      const steer = steerEvent();
      expect(mapper.event(steer, context)).toMatchObject([
        {
          name: "provider.turn.sent",
          properties: { provider: kind, submissionKind: "steer", runRef: analyticsRunRef(runId) },
        },
      ]);
      expect(mapper.event(steer, context)).toEqual([]);
      expect(
        mapper.event(steerEvent("private-message", "promoted_queued_to_steer"), context),
      ).toEqual([]);
      mapper.clear();
      // Promotion remains excluded even after the caches clear and with identical timestamps.
      expect(
        mapper.event(steerEvent("private-message", "promoted_queued_to_steer"), context),
      ).toEqual([]);
      expect(
        mapper.event({ ...steer, occurredAt: DateTime.add(now, { seconds: 5 }) }, context),
      ).toEqual([]);
      expect(mapper.event({ ...runEvent("running"), driver: context.driver })).toEqual([]);
      expect(mapper.event({ ...runEvent("completed"), driver: context.driver })).toMatchObject([
        {
          name: "provider.turn.completed",
          properties: { provider: kind },
        },
      ]);
    },
  );
  it("suppresses copied restart/legacy input but counts a distinct later steer", () => {
    for (const excluded of [
      { restartContinuationOfRunId: RunId.make("private-original") },
      { legacyQueue: { queueItemId: "private-queue" } },
    ]) {
      const mapper = createV2AnalyticsEventMapper();
      expect(
        mapper.event({
          ...runEvent("running"),
          type: "run.created",
          payload: { ...run, ...excluded },
        }),
      ).toEqual([]);
      expect(mapper.event(steerEvent("private-new-steer"), { driver })).toMatchObject([
        { name: "provider.turn.sent" },
      ]);
    }
  });
  it.effect("never counts held Droid re-delivery or legacy unknown admission", () => {
    const fixture = analyticsFixture();
    return Effect.gen(function* () {
      const observer = yield* makeV2AnalyticsObservers;
      const context = { driver: ProviderDriverKind.make("droid") };
      // Held release may have fresh timestamps and a reconstructed `steer` intent.
      yield* observer.event(steerEvent("private-steer", "steer", true), context);
      const unknown = steerEvent("private-unknown");
      Object.defineProperty(unknown.payload, "inputAlreadyAdmitted", { value: undefined });
      yield* observer.event(unknown, context);
      expect(fixture.events).toEqual([]);
      yield* observer.event(steerEvent("private-fresh-steer"), context);
      expect(fixture.events).toMatchObject([
        { name: "provider.turn.sent", properties: { provider: "droid" } },
      ]);
    }).pipe(
      Effect.provideService(AnalyticsService, fixture.service),
      Effect.provideService(ScientAnalytics.ScientAnalyticsAvailability, fixture.availability),
    );
  });
  it("uses the real driver and reports one observed outcome without private identifiers or transcript", () => {
    const mapper = createV2AnalyticsEventMapper();
    expect(mapper.event(runEvent("running"))).toEqual([]);
    mapper.event({
      ...base,
      type: "turn-item.updated",
      payload: {
        id: TurnItemId.make("private-tool"),
        threadId,
        runId,
        nodeId: NodeId.make("private-node"),
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        status: "completed",
        title: "private command",
        startedAt: now,
        completedAt: now,
        updatedAt: now,
        type: "command_execution",
        input: "private command",
        output: "private output",
        exitCode: 0,
      },
    });
    const output = mapper.event(runEvent("completed"));
    expect(output).toEqual([
      {
        name: "provider.turn.completed",
        properties: {
          provider: "codex",
          model: "gpt-6",
          runRef: analyticsRunRef(runId),
          conversationRef: conversationDigest(threadId),
          durationMs: 5000,
          usedTools: true,
          hasAttachment: false,
          retryAttempts: 0,
        },
      },
      {
        name: "provider.commands.observed",
        properties: {
          provider: "codex",
          model: "gpt-6",
          commandCategory: "shell-other",
          commandCount: 1,
          failedCount: 0,
        },
      },
    ]);
    expect(JSON.stringify(output)).not.toContain("private");
    expect(mapper.event(runEvent("completed"))).toEqual([]);
  });
  describe("why a turn failed", () => {
    const rootNodeId = NodeId.make("private-root-node");
    const rootRun = { ...run, rootNodeId };
    const runAt = (status: OrchestrationV2Run["status"]) => ({
      ...runEvent(status),
      payload: { ...rootRun, status },
    });
    const errorItem = (
      id: string,
      status: "running" | "completed" | "failed",
      failure: {
        class: "provider_error" | "usage_limit" | "transport_error";
        code: string | null;
        httpStatus?: number;
        authFailure?: "expired" | "wrong_account";
      },
      options: { attempt?: number; nodeId?: string; ordinal?: number; at?: number } = {},
    ): OrchestrationV2DomainEvent => ({
      ...base,
      type: "turn-item.updated",
      payload: {
        id: TurnItemId.make(id),
        threadId,
        runId,
        nodeId: NodeId.make(options.nodeId ?? rootNodeId),
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: options.ordinal ?? 1,
        status,
        title: null,
        startedAt: now,
        completedAt: status === "running" ? null : now,
        updatedAt: DateTime.add(now, { seconds: options.at ?? 0 }),
        type: "error",
        failure: { message: "private provider text", retryable: null, ...failure },
        ...(options.attempt === undefined
          ? {}
          : { retry: { attempt: options.attempt, maxAttempts: null, retryDelayMs: null } }),
      },
    });

    it("reports the run's terminal failure, not a retry that recovered", () => {
      const mapper = createV2AnalyticsEventMapper();
      mapper.event(runAt("running"));
      mapper.event(
        errorItem(
          "terminal",
          "failed",
          { class: "provider_error", code: "auth-failed", httpStatus: 401 },
          { ordinal: 2, at: 4 },
        ),
      );
      // A retry row whose last word arrives after the terminal: it recovered, so it is not the failure.
      const recovered = { class: "transport_error" as const, code: "transient", httpStatus: 503 };
      mapper.event(errorItem("retry", "running", recovered, { attempt: 1, at: 5 }));
      mapper.event(errorItem("retry", "running", recovered, { attempt: 2, at: 6 }));
      mapper.event(errorItem("retry", "completed", recovered, { attempt: 2, at: 7 }));
      mapper.event(
        errorItem(
          "child",
          "failed",
          { class: "usage_limit", code: "usage-limit" },
          { nodeId: "private-child-node", ordinal: 3, at: 5 },
        ),
      );
      const output = mapper.event(runAt("failed"));
      expect(output).toEqual([
        {
          name: "provider.turn.failed",
          properties: {
            provider: "codex",
            model: "gpt-6",
            runRef: analyticsRunRef(runId),
            conversationRef: conversationDigest(threadId),
            durationMs: 5000,
            failureClass: "provider_error",
            started: true,
            // Codex never sets "auth-failed", so that code is dropped; its status is still a status.
            httpStatus: 401,
            authFailure: "invalid",
            retryAttempts: 2,
          },
        },
      ]);
      expect(JSON.stringify(output)).not.toContain("private");
    });

    it.each([
      // The adapter's own reading wins over the one the 403 gives.
      {
        provider: "claudeAgent",
        failure: { code: "api_error_403", authFailure: "wrong_account" as const },
        expected: "wrong_account",
      },
      {
        provider: "codex",
        failure: { code: "responseStreamConnectionFailed", httpStatus: 401 },
        expected: "invalid",
      },
      { provider: "scient", failure: { code: "oauth-expiry" }, expected: "expired" },
      { provider: "scient", failure: { code: "http_401", httpStatus: 401 }, expected: "invalid" },
      { provider: "codex", failure: { code: "serverOverloaded" }, expected: undefined },
      // A 403 that names no account problem may refuse a model or region, not the sign-in.
      {
        provider: "claudeAgent",
        failure: { code: "api_error_403", httpStatus: 403 },
        expected: undefined,
      },
    ])("says what a $provider failure ($failure.code) meant for the account", (input) => {
      const mapper = createV2AnalyticsEventMapper();
      const providerDriver = ProviderDriverKind.make(input.provider);
      mapper.event({ ...runAt("running"), driver: providerDriver });
      mapper.event(errorItem("terminal", "failed", { class: "provider_error", ...input.failure }));
      const [failed] = mapper.event({ ...runAt("failed"), driver: providerDriver });
      expect(failed?.properties.authFailure).toBe(input.expected);
    });

    describe("agent sign-ins as credentials", () => {
      const HOUR = 3_600_000;
      const withCredentials = <A, E>(
        service: CredentialAnalytics["Service"],
        effect: Effect.Effect<A, E, AnalyticsService | CredentialAnalytics>,
      ) =>
        effect.pipe(
          Effect.provideService(AnalyticsService, analyticsFixture().service),
          Effect.provideService(ScientAnalytics.ScientAnalyticsAvailability, { available: true }),
          Effect.provideService(CredentialAnalytics, service),
          Effect.provideService(ProviderSignOuts, new Map()),
        );

      it.effect("a failed turn breaks the sign-in once; signing in again restores it", () => {
        const credentials = credentialFixture();
        return withCredentials(
          credentials.service,
          Effect.gen(function* () {
            const observer = yield* makeV2AnalyticsObservers;
            yield* observer.providers([claudeProvider("unauthenticated")]);
            const first = { id: "private-sign-in", status: "starting" } as const;
            yield* observer.providers([claudeProvider("unauthenticated", first)]);
            yield* observer.providers([
              claudeProvider("authenticated", { ...first, status: "connected" }),
            ]);
            credentials.advance(3 * HOUR);
            yield* observer.event({ ...runAt("running"), driver: claude });
            yield* observer.event(
              errorItem("terminal", "failed", {
                class: "provider_error",
                code: "api_error_403",
                authFailure: "wrong_account",
              }),
            );
            yield* observer.event({ ...runAt("failed"), driver: claude });
            // The status check that follows finds the same broken spell.
            yield* observer.providers([
              claudeProvider("unauthenticated", { ...first, status: "connected" }),
            ]);
            credentials.advance(10 * 60_000);
            const again = { id: "private-sign-in-again", status: "starting" } as const;
            yield* observer.providers([claudeProvider("unauthenticated", again)]);
            yield* observer.providers([
              claudeProvider("authenticated", { ...again, status: "connected" }),
            ]);
            expect(credentials.events).toEqual([
              {
                name: "credential.broke",
                properties: {
                  credentialKind: "provider",
                  credentialOwner: "claudeAgent",
                  detectedBy: "turn_failure",
                  state: "wrong_account",
                  sinceSignInMs: 3 * HOUR,
                },
              },
              {
                name: "credential.restored",
                properties: {
                  credentialKind: "provider",
                  credentialOwner: "claudeAgent",
                  via: "person",
                  sinceBrokeMs: 10 * 60_000,
                },
              },
            ]);
            expect(JSON.stringify(credentials.events)).not.toContain("private");
          }),
        );
      });

      it.effect("a sign-in after a restart reconnects an account an earlier run saw", () => {
        const credentials = credentialFixture();
        const analytics = analyticsFixture();
        return Effect.gen(function* () {
          // An earlier run's ledger: the instance was signed in.
          yield* credentials.service.signedIn(
            { kind: "provider", id: instanceId, owner: "claudeAgent" },
            "person",
          );
          const observer = yield* makeV2AnalyticsObservers;
          yield* observer.providers([claudeProvider("unauthenticated")]);
          yield* observer.providers([
            claudeProvider("unauthenticated", { id: "private-sign-in", status: "starting" }),
          ]);
          expect(
            analytics.events.find((event) => event.name === "provider.lifecycle.started")
              ?.properties,
          ).toMatchObject({ action: "sign-in", signInKind: "reconnect" });
        }).pipe(
          Effect.provideService(AnalyticsService, analytics.service),
          Effect.provideService(ScientAnalytics.ScientAnalyticsAvailability, { available: true }),
          Effect.provideService(CredentialAnalytics, credentials.service),
          Effect.provideService(ProviderSignOuts, new Map()),
        );
      });

      it.effect("a person's sign-out is not a break; a signed-out status check is", () => {
        const credentials = credentialFixture();
        return withCredentials(
          credentials.service,
          Effect.gen(function* () {
            const observer = yield* makeV2AnalyticsObservers;
            yield* observer.providers([claudeProvider("authenticated")]);
            yield* recordProviderSignOut(instanceId, claude);
            yield* observer.providers([claudeProvider("unauthenticated")]);
            expect(credentials.events).toEqual([]);
            expect(yield* observer.credentialStates).toEqual([]);

            // Signed in again outside Scient, then found signed out an hour later.
            yield* observer.providers([claudeProvider("authenticated")]);
            credentials.advance(HOUR);
            yield* observer.providers([claudeProvider("unauthenticated")]);
            credentials.advance(5 * 60_000);
            yield* observer.providers([claudeProvider("authenticated")]);
            expect(credentials.events).toMatchObject([
              {
                name: "credential.broke",
                properties: {
                  detectedBy: "status_probe",
                  state: "signed_out",
                  sinceSignInMs: HOUR,
                },
              },
              {
                name: "credential.restored",
                properties: { via: "provider", sinceBrokeMs: 5 * 60_000 },
              },
            ]);
            expect(yield* observer.credentialStates).toEqual([
              {
                credential: { kind: "provider", id: instanceId, owner: "claudeAgent" },
                working: true,
              },
            ]);
          }),
        );
      });

      it.effect("a sign-in the provider refused breaks as rejected, not signed out", () => {
        const credentials = credentialFixture();
        return withCredentials(
          credentials.service,
          Effect.gen(function* () {
            const observer = yield* makeV2AnalyticsObservers;
            yield* observer.providers([claudeProvider("authenticated")]);
            const refused = claudeProvider("unauthenticated");
            yield* observer.providers([{ ...refused, auth: { ...refused.auth, rejected: true } }]);
            expect(credentials.events).toMatchObject([
              {
                name: "credential.broke",
                properties: { detectedBy: "status_probe", state: "rejected" },
              },
            ]);
          }),
        );
      });
    });
  });
  it("tallies an agent's own terminal commands by category once each, never their text", () => {
    const mapper = createV2AnalyticsEventMapper();
    mapper.event(runEvent("running"));
    const item = (
      id: string,
      status: "running" | "completed" | "failed" | "cancelled",
      fields:
        | { type: "command_execution"; input: string; exitCode?: number; title?: string }
        | { type: "dynamic_tool"; toolName: string; input: unknown },
    ) =>
      mapper.event({
        ...base,
        type: "turn-item.updated",
        payload: {
          id: TurnItemId.make(id),
          threadId,
          runId,
          nodeId: NodeId.make("private-node"),
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 1,
          status,
          startedAt: now,
          completedAt: now,
          updatedAt: now,
          ...fields,
          title: "title" in fields ? (fields.title ?? null) : null,
        },
      });
    const script = {
      type: "command_execution",
      input: '/bin/zsh -lc "python private.py"',
    } as const;
    item("private-1", "running", script);
    item("private-1", "completed", { ...script, exitCode: 0 });
    item("private-1", "completed", { ...script, exitCode: 0 });
    item("private-2", "failed", {
      type: "command_execution",
      input: "cd private && Rscript private.R",
      exitCode: 1,
    });
    item("private-3", "completed", {
      type: "command_execution",
      input: "pdflatex private.tex",
      exitCode: 2,
    });
    item("private-4", "completed", {
      type: "dynamic_tool",
      toolName: "bash",
      input: { command: "python3 -m pip install private-package" },
    });
    item("private-5", "cancelled", { type: "command_execution", input: "python private.py" });
    item("private-6", "completed", { type: "dynamic_tool", toolName: "read", input: "python" });
    item("private-7", "completed", { type: "command_execution", input: "Preparing workspace" });
    const output = mapper.event(runEvent("completed"));
    const tallies = output
      .filter((entry) => entry.name === "provider.commands.observed")
      .map((entry) => entry.properties);
    expect(tallies).toEqual([
      {
        provider: "codex",
        model: "gpt-6",
        commandCategory: "python",
        commandCount: 2,
        failedCount: 0,
        stoppedCount: 1,
      },
      { provider: "codex", model: "gpt-6", commandCategory: "r", commandCount: 1, failedCount: 1 },
      {
        provider: "codex",
        model: "gpt-6",
        commandCategory: "latex",
        commandCount: 1,
        failedCount: 1,
      },
      {
        provider: "codex",
        model: "gpt-6",
        commandCategory: "python-package-install",
        commandCount: 1,
        failedCount: 0,
      },
    ]);
    expect(JSON.stringify(output)).not.toContain("private");
  });
  it.each(["completed", "failed"] as const)(
    "keeps browser counts on the %s turn, not the next turn",
    (status) => {
      const ledger = new BrowserToolCallLedger();
      const completedAt = DateTime.toEpochMillis(runEvent("completed").occurredAt);
      const call = (at: number, failed: boolean) =>
        ledger.record(threadId, { at, tool: "preview_act", durationMs: 100, failed });
      call(completedAt - 2_000, false);
      call(completedAt - 1_000, true);
      call(completedAt + 1, false);
      const mapper = createV2AnalyticsEventMapper(ledger);
      mapper.event(runEvent("running"));
      const output = mapper.event(runEvent(status));
      expect(output[0]).toMatchObject({
        name: status === "completed" ? "provider.turn.completed" : "provider.turn.failed",
        properties: { browserToolCalls: 2, browserToolFailures: 1 },
      });
      expect(
        output.find((entry) => entry.name === "browser.turn.summary")?.properties,
      ).toMatchObject({
        provider: "codex",
        turnOutcome: status,
        calls: 2,
        failures: 1,
        actCalls: 2,
      });
      expect(ledger.take(threadId, completedAt + 1)).toMatchObject({ calls: 1, failures: 0 });
    },
  );
  it("summarizes every Scient tool call of the turn, successes included", () => {
    const ledger = new ToolCallLedger();
    const call = (tool: string, outcome: "ok" | "error") =>
      ledger.record(threadId, { tool, outcome, durationMs: 200 }, ledger.stamp(threadId));
    call("scient_theme_set", "error");
    call("scient_theme_set", "ok");
    call("scient_sources_list", "ok");
    const mapper = createV2AnalyticsEventMapper(undefined, ledger);
    mapper.event(runEvent("running"));
    const output = mapper.event(runEvent("completed"));
    expect(output.find((entry) => entry.name === "mcp.turn.summary")?.properties).toMatchObject({
      provider: "codex",
      turnOutcome: "completed",
      calls: 3,
      failures: 1,
      recoveredFailures: 1,
      tools: ["scient_theme_set", "scient_sources_list"],
      toolCalls: [2, 1],
      toolFailures: [1, 0],
    });
    // The next turn starts from nothing.
    expect(ledger.take(threadId, String(run.id))).toBeUndefined();
    expect(JSON.stringify(output)).not.toContain("private");
  });
  it("leaves the working run's calls when a queued run in its thread is cancelled", () => {
    const tools = new ToolCallLedger();
    const browser = new BrowserToolCallLedger();
    const endedAt = DateTime.toEpochMillis(runEvent("completed").occurredAt);
    const mapper = createV2AnalyticsEventMapper(browser, tools);
    mapper.event(runEvent("running"));
    tools.record(
      threadId,
      { tool: "scient_compute_run", outcome: "ok", durationMs: 10 },
      tools.stamp(threadId),
    );
    browser.record(threadId, {
      at: endedAt - 1,
      tool: "preview_act",
      durationMs: 10,
      failed: false,
    });
    // A message queued behind the working run, then cancelled before it ever started.
    const queued = { ...run, id: RunId.make("private-queued"), status: "queued" as const };
    mapper.event({
      ...runEvent("running"),
      type: "run.created",
      payload: { ...queued, startedAt: null },
    });
    expect(
      mapper.event({
        ...runEvent("cancelled"),
        payload: { ...queued, status: "cancelled", startedAt: null },
      }),
    ).toEqual([]);
    const output = mapper.event(runEvent("completed"));
    expect(output.find((entry) => entry.name === "mcp.turn.summary")?.properties).toMatchObject({
      calls: 1,
      tools: ["scient_compute_run"],
    });
    expect(output.find((entry) => entry.name === "browser.turn.summary")?.properties).toMatchObject(
      { calls: 1 },
    );
  });
  it("counts a call that finished after its run ended in neither that run nor the next", () => {
    const tools = new ToolCallLedger();
    const mapper = createV2AnalyticsEventMapper(undefined, tools);
    mapper.event(runEvent("running"));
    tools.record(
      threadId,
      { tool: "scient_compute_run", outcome: "ok", durationMs: 10 },
      tools.stamp(threadId),
    );
    const late = tools.stamp(threadId);
    expect(
      mapper.event(runEvent("cancelled")).find((entry) => entry.name === "mcp.turn.summary")
        ?.properties,
    ).toMatchObject({ calls: 1 });
    // The cancelled run's call returns late, then the next message's run starts in the thread.
    tools.record(
      threadId,
      { tool: "scient_compute_run", outcome: "cancelled", durationMs: 9_000 },
      late,
    );
    const next = { ...run, id: RunId.make("run-next") };
    mapper.event({ ...runEvent("running"), payload: { ...next, status: "running" } });
    tools.record(
      threadId,
      { tool: "scient_sources_list", outcome: "ok", durationMs: 10 },
      tools.stamp(threadId),
    );
    const output = mapper.event({
      ...runEvent("completed"),
      payload: { ...next, status: "completed" },
    });
    expect(output.find((entry) => entry.name === "mcp.turn.summary")?.properties).toMatchObject({
      calls: 1,
      cancelled: 0,
      tools: ["scient_sources_list"],
    });
  });
  it("counts a call that started in a cancelled run and returned in the next run in neither", () => {
    const tools = new ToolCallLedger();
    const mapper = createV2AnalyticsEventMapper(undefined, tools);
    mapper.event(runEvent("running"));
    // A long call starts in the first run, which is cancelled while it runs.
    const startedIn = tools.stamp(threadId);
    mapper.event(runEvent("cancelled"));
    // The next message's run starts, and only then does the first run's call return.
    const next = { ...run, id: RunId.make("run-next") };
    mapper.event({ ...runEvent("running"), payload: { ...next, status: "running" } });
    tools.record(
      threadId,
      { tool: "scient_compute_run", outcome: "cancelled", durationMs: 60_000 },
      startedIn,
    );
    tools.record(
      threadId,
      { tool: "scient_sources_list", outcome: "ok", durationMs: 10 },
      tools.stamp(threadId),
    );
    const summary = mapper
      .event({ ...runEvent("completed"), payload: { ...next, status: "completed" } })
      .find((entry) => entry.name === "mcp.turn.summary");
    expect(
      normalizeInheritedEvent("mcp.turn.summary", summary?.properties ?? {}, {
        appVersion: "1.0.0",
        buildChannel: "stable",
      })?.properties,
    ).toMatchObject({ calls: 1, cancelled: 0, tools: ["scient_sources_list"] });
  });
  it("counts a call that started before its run was seen in that run, and never in the next", () => {
    const tools = new ToolCallLedger();
    const mapper = createV2AnalyticsEventMapper(undefined, tools);
    // Two calls start before the observer has seen the run begin.
    const early = tools.stamp(threadId);
    const stale = tools.stamp(threadId);
    mapper.event(runEvent("running"));
    tools.record(threadId, { tool: "scient_compute_run", outcome: "ok", durationMs: 10 }, early);
    expect(
      mapper.event(runEvent("cancelled")).find((entry) => entry.name === "mcp.turn.summary")
        ?.properties,
    ).toMatchObject({ calls: 1, tools: ["scient_compute_run"] });
    // The second returns only once the next run is working: it counts in neither run.
    const next = { ...run, id: RunId.make("run-next") };
    mapper.event({ ...runEvent("running"), payload: { ...next, status: "running" } });
    expect(tools.current(threadId, stale)).toBe(false);
    tools.record(threadId, { tool: "scient_theme_set", outcome: "ok", durationMs: 60_000 }, stale);
    tools.record(
      threadId,
      { tool: "scient_sources_list", outcome: "ok", durationMs: 10 },
      tools.stamp(threadId),
    );
    expect(
      mapper
        .event({ ...runEvent("completed"), payload: { ...next, status: "completed" } })
        .find((entry) => entry.name === "mcp.turn.summary")?.properties,
    ).toMatchObject({ calls: 1, tools: ["scient_sources_list"] });
  });
  it("ignores restored terminals and workspace-preparation failures", () => {
    const mapper = createV2AnalyticsEventMapper();
    expect(mapper.event(runEvent("completed"))).toEqual([]);
    mapper.clear();
    expect(
      mapper.event({
        ...runEvent("running"),
        payload: { ...run, status: "preparing", startedAt: null },
      }),
    ).toEqual([]);
    expect(mapper.event(runEvent("failed"))).toEqual([]);
  });
  it.effect("clears correlations while unavailable before later native outcomes", () => {
    const fixture = analyticsFixture();
    return Effect.gen(function* () {
      const observer = yield* makeV2AnalyticsObservers;
      yield* observer.event(runEvent("running"));
      yield* fixture.setAvailable(false);
      yield* observer.event(runEvent("waiting"));
      yield* fixture.setAvailable(true);
      yield* observer.event(runEvent("completed"));
      expect(fixture.events).toEqual([]);
      yield* observer.event({
        ...runEvent("running"),
        payload: { ...run, id: RunId.make("third") },
      });
      yield* observer.event({
        ...runEvent("completed"),
        payload: { ...run, id: RunId.make("third"), status: "completed" },
      });
      expect(fixture.events).toHaveLength(1);
    }).pipe(
      Effect.provideService(AnalyticsService, fixture.service),
      Effect.provideService(ScientAnalytics.ScientAnalyticsAvailability, fixture.availability),
    );
  });
  it.effect("looks at an unchanged snapshot's extensions again each day", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fixture = analyticsFixture();
        const withPlugin: ServerProvider = {
          ...claudeProvider("authenticated"),
          plugins: [
            {
              id: "notion@claude-plugins-official",
              name: "notion",
              marketplace: "claude-plugins-official",
              source: "remote",
              enabled: true,
            },
          ],
        } as ServerProvider;
        yield* launchV2AnalyticsEventObservers.pipe(
          Effect.provide(
            Layer.mergeAll(
              Layer.succeed(ScientAnalytics.ScientAnalyticsAvailability, fixture.availability),
              Layer.succeed(AnalyticsService, fixture.service),
              Layer.mock(EventSinkV2)({
                latestSequence: () => Effect.succeed(0),
                stream: () => Stream.never,
              }),
              Layer.mock(ProviderRegistry)({
                getProviders: Effect.succeed([withPlugin]),
                streamChanges: Stream.never,
              }),
              Layer.mock(ProviderInstanceRegistry)({ getInstance: () => Effect.undefined }),
              Layer.mock(ProjectionStoreV2)({}),
            ),
          ),
        );
        const inventory = () =>
          fixture.events.filter((event) => event.name === "extension.observed").length;
        expect(inventory()).toBe(1);
        yield* TestClock.adjust(INVENTORY_INTERVAL_MS - 1);
        expect(inventory()).toBe(1);
        yield* TestClock.adjust(1);
        expect(inventory()).toBe(2);
        yield* TestClock.adjust(INVENTORY_INTERVAL_MS);
        expect(inventory()).toBe(3);
      }),
    ),
  );
  it.effect("sends again within a minute the inventory rows the queue turned away", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fixture = analyticsFixture();
        let full = true;
        const withPlugin: ServerProvider = {
          ...claudeProvider("authenticated"),
          plugins: [
            {
              id: "notion@claude-plugins-official",
              name: "notion",
              source: "remote",
              enabled: true,
            },
          ],
        } as ServerProvider;
        yield* launchV2AnalyticsEventObservers.pipe(
          Effect.provide(
            Layer.mergeAll(
              Layer.succeed(ScientAnalytics.ScientAnalyticsAvailability, fixture.availability),
              Layer.succeed(AnalyticsService, {
                ...fixture.service,
                // The queue is full for extension rows until it drains.
                record: (name, properties) =>
                  name === "extension.observed" && full
                    ? Effect.succeed(false)
                    : fixture.service.record(name, properties),
              }),
              Layer.mock(EventSinkV2)({
                latestSequence: () => Effect.succeed(0),
                stream: () => Stream.never,
              }),
              Layer.mock(ProviderRegistry)({
                getProviders: Effect.succeed([withPlugin]),
                streamChanges: Stream.never,
              }),
              Layer.mock(ProviderInstanceRegistry)({ getInstance: () => Effect.undefined }),
              Layer.mock(ProjectionStoreV2)({}),
            ),
          ),
        );
        const inventory = () =>
          fixture.events.filter((event) => event.name === "extension.observed").length;
        expect(inventory()).toBe(0);
        full = false;
        yield* TestClock.adjust(60_000);
        expect(inventory()).toBe(1);
        yield* TestClock.adjust(60_000);
        expect(inventory()).toBe(1);
      }),
    ),
  );
  it.effect("does not acquire provider or orchestration observers when unavailable", () =>
    launchV2AnalyticsEventObservers.pipe(
      Effect.provide(
        Layer.mergeAll(
          ScientAnalytics.layerDisabled,
          Layer.mock(EventSinkV2)({}),
          Layer.mock(ProjectionStoreV2)({}),
          Layer.mock(ProviderRegistry)({}),
          Layer.mock(ProviderInstanceRegistry)({}),
        ),
      ),
    ),
  );
});
