import {
  EnvironmentId,
  ContextHandoffId,
  RunId,
  ProviderThreadId,
  EventId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { layerMemory as SqlitePersistenceMemory } from "../../../persistence/Sqlite.ts";
import * as ProjectionStore from "../../../orchestration-v2/ProjectionStore.ts";
import { dispatchScientOperation } from "../../../scient/operations/AgentOperationDispatcher.ts";
import * as AgentInvocationContext from "../../../scient/operations/AgentInvocationContext.ts";
import { readHandoffSummaryForInvocation } from "./handlers.ts";
import { HANDOFF_SUMMARY_PAGE_CHARS, type ScientHandoffSummaryReadInput } from "./tools.ts";

const callerId = ThreadId.make("thread-read-caller");
const siblingId = ThreadId.make("thread-read-sibling");
const foreignId = ThreadId.make("thread-read-foreign");
const deletedId = ThreadId.make("thread-read-deleted");
const missingId = ThreadId.make("thread-read-missing");
const projectId = ProjectId.make("project-thread-read");
const instanceId = ProviderInstanceId.make("codex");
const now = DateTime.makeUnsafe("2026-10-04T10:00:00.000Z");
const TestLayer = ProjectionStore.layer.pipe(Layer.provide(SqlitePersistenceMemory));
const invocation = (
  capabilities: AgentInvocationContext.AgentInvocationScope["capabilities"] = new Set([
    "threads:read",
  ]),
) =>
  ({
    environmentId: EnvironmentId.make("environment-thread-read"),
    threadId: callerId,
    providerSessionId: "provider-session-thread-read",
    providerInstanceId: instanceId,
    capabilities,
    issuedAt: 1,
  }) satisfies AgentInvocationContext.AgentInvocationScope;
const read = (
  input: ScientHandoffSummaryReadInput,
  capabilities?: AgentInvocationContext.AgentInvocationScope["capabilities"],
) =>
  dispatchScientOperation(
    "threads.handoff-summary.read",
    readHandoffSummaryForInvocation(input),
  ).pipe(
    Effect.provideService(AgentInvocationContext.AgentInvocationContext, invocation(capabilities)),
  );

const seedThread = Effect.fn("seedThreadReadFixture")(function* (
  id: ThreadId,
  options: { projectId?: ProjectId; deleted?: boolean } = {},
) {
  const store = yield* ProjectionStore.ProjectionStoreV2;
  yield* store.apply({
    id: EventId.make(`create:${id}`),
    type: "thread.created",
    threadId: id,
    occurredAt: now,
    payload: {
      id,
      projectId: options.projectId ?? projectId,
      title: "Native thread read fixture",
      createdBy: "user",
      creationSource: "web",
      providerInstanceId: instanceId,
      modelSelection: { instanceId, model: "gpt-5" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: null,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: callerId },
      forkedFrom: null,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: options.deleted === true ? now : null,
    },
  });
});

describe("scient_handoff_summary_read", () => {
  it.effect("pages another project's retained handoff text, with the caller's capability", () =>
    Effect.gen(function* () {
      yield* seedThread(callerId);
      yield* seedThread(siblingId);
      yield* seedThread(foreignId, { projectId: ProjectId.make("other-project") });
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const handoffId = ContextHandoffId.make("read-summary");
      const summary = 'Original summary 🧪\n\\" ' + "retained ".repeat(3_000);
      yield* store.apply({
        id: EventId.make("summary-created"),
        type: "context-handoff.updated",
        threadId: foreignId,
        occurredAt: now,
        payload: {
          id: handoffId,
          threadId: foreignId,
          targetRunId: RunId.make("next"),
          fromProviderThreadIds: [],
          toProviderThreadId: ProviderThreadId.make("target"),
          coveredRunOrdinals: { from: 1, to: 1 },
          strategy: "manual_context",
          status: "ready",
          summaryMessageId: null,
          summaryText: summary,
          createdByProviderInstanceId: null,
          createdAt: now,
          updatedAt: now,
        },
      });
      expect(yield* read({ threadId: foreignId, contextHandoffId: handoffId })).toEqual({
        text: summary.slice(0, HANDOFF_SUMMARY_PAGE_CHARS),
        nextTextOffset: HANDOFF_SUMMARY_PAGE_CHARS,
      });
      expect(
        yield* read({ threadId: foreignId, contextHandoffId: handoffId, textOffset: 31 }),
      ).toEqual({
        text: summary.slice(31, 31 + HANDOFF_SUMMARY_PAGE_CHARS),
        nextTextOffset: 31 + HANDOFF_SUMMARY_PAGE_CHARS,
      });
      expect(
        yield* read({
          threadId: foreignId,
          contextHandoffId: handoffId,
          textOffset: HANDOFF_SUMMARY_PAGE_CHARS,
        }),
      ).toEqual({ text: summary.slice(HANDOFF_SUMMARY_PAGE_CHARS), nextTextOffset: null });
      expect(
        yield* read({ threadId: siblingId, contextHandoffId: handoffId }).pipe(Effect.flip),
      ).toMatchObject({ code: "thread_not_found" });
      expect(
        yield* read(
          { threadId: foreignId, contextHandoffId: handoffId },
          new Set(["sources:read"]),
        ).pipe(Effect.flip),
      ).toMatchObject({ _tag: "AgentOperationUnavailable" });
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("withholds a webhook token, even when a page ends or starts inside it", () =>
    Effect.gen(function* () {
      yield* seedThread(callerId);
      yield* seedThread(foreignId, { projectId: ProjectId.make("other-project") });
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const handoffId = ContextHandoffId.make("webhook-summary");
      const token = "synthetic-webhook-token_0123456789";
      const address = "https://scient.test/api/hooks/task-1/";
      // The first page would end halfway through the token.
      const before = "x".repeat(HANDOFF_SUMMARY_PAGE_CHARS - address.length - 10);
      yield* store.apply({
        id: EventId.make("webhook-summary-created"),
        type: "context-handoff.updated",
        threadId: foreignId,
        occurredAt: now,
        payload: {
          id: handoffId,
          threadId: foreignId,
          targetRunId: RunId.make("next"),
          fromProviderThreadIds: [],
          toProviderThreadId: ProviderThreadId.make("target"),
          coveredRunOrdinals: { from: 1, to: 1 },
          strategy: "manual_context",
          status: "ready",
          summaryMessageId: null,
          summaryText: `${before}${address}${token} and the rest`,
          createdByProviderInstanceId: null,
          createdAt: now,
          updatedAt: now,
        },
      });
      const shown = `${before}${address}[withheld] and the rest`;
      const page = (textOffset?: number) =>
        read({
          threadId: foreignId,
          contextHandoffId: handoffId,
          ...(textOffset === undefined ? {} : { textOffset }),
        });
      const first = yield* page();
      expect(first.text).toBe(shown.slice(0, HANDOFF_SUMMARY_PAGE_CHARS));
      expect(first.text + (yield* page(first.nextTextOffset!)).text).toBe(shown);
      for (const inside of [1, 5, token.length - 1]) {
        const { text } = yield* page(before.length + address.length + inside);
        expect(text).toBe(shown.slice(before.length + address.length + inside));
        expect(text).not.toContain(token.slice(-8));
      }
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("reads only as far as the requested page, even after withholding many tokens", () =>
    Effect.gen(function* () {
      yield* seedThread(callerId);
      yield* seedThread(foreignId, { projectId: ProjectId.make("other-project") });
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const handoffId = ContextHandoffId.make("many-webhooks-summary");
      const token = "synthetic-webhook-token_0123456789abcdefghijkl";
      const address = (index: number) => `https://scient.test/api/hooks/task-${index}/`;
      // Withholding shortens this opening by more than the read's margin.
      const opening = Array.from({ length: 200 }, (_, index) => `${address(index)}${token} `);
      const tail = "y".repeat(HANDOFF_SUMMARY_PAGE_CHARS * 10);
      yield* store.apply({
        id: EventId.make("many-webhooks-summary-created"),
        type: "context-handoff.updated",
        threadId: foreignId,
        occurredAt: now,
        payload: {
          id: handoffId,
          threadId: foreignId,
          targetRunId: RunId.make("next"),
          fromProviderThreadIds: [],
          toProviderThreadId: ProviderThreadId.make("target"),
          coveredRunOrdinals: { from: 1, to: 1 },
          strategy: "manual_context",
          status: "ready",
          summaryMessageId: null,
          summaryText: `${opening.join("")}${tail}`,
          createdByProviderInstanceId: null,
          createdAt: now,
          updatedAt: now,
        },
      });
      const shown = `${opening.map((_, index) => `${address(index)}[withheld] `).join("")}${tail}`;
      const requested: Array<number> = [];
      const page = (textOffset: number) =>
        read({ threadId: foreignId, contextHandoffId: handoffId, textOffset }).pipe(
          Effect.updateService(ProjectionStore.ProjectionStoreV2, (projections) => ({
            ...projections,
            getContextHandoffSummaryPage: (threadId, id, offset, maxChars, consume) => {
              // A streamed read covers the whole summary.
              requested.push(consume === undefined ? maxChars : Number.POSITIVE_INFINITY);
              return projections.getContextHandoffSummaryPage(
                threadId,
                id,
                offset,
                maxChars,
                consume,
              );
            },
          })),
        );
      let text = "";
      let offset: number | null = 0;
      while (offset !== null) {
        const next: { text: string; nextTextOffset: number | null } = yield* page(offset);
        expect(next.text).not.toContain(token);
        text += next.text;
        offset = next.nextTextOffset;
      }
      expect(text).toBe(shown);
      const readsBefore = requested.length;
      yield* page(0);
      expect(Math.max(...requested.slice(readsBefore))).toBeLessThan(
        HANDOFF_SUMMARY_PAGE_CHARS * 4,
      );
      // A far offset reads no more than the stored summary.
      const farReadsBefore = requested.length;
      expect(yield* page(1e15)).toEqual({ text: "", nextTextOffset: null });
      expect(Math.max(...requested.slice(farReadsBefore))).toBeLessThanOrEqual(
        Buffer.byteLength(`${opening.join("")}${tail}`) + 1,
      );
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("finishes a page when the summary grows between reads", () =>
    Effect.gen(function* () {
      yield* seedThread(callerId);
      yield* seedThread(foreignId, { projectId: ProjectId.make("other-project") });
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const handoffId = ContextHandoffId.make("growing-summary");
      const summaryEvent = (version: number, summaryText: string) =>
        store.apply({
          id: EventId.make(`growing-summary-${version}`),
          type: "context-handoff.updated",
          threadId: foreignId,
          occurredAt: now,
          payload: {
            id: handoffId,
            threadId: foreignId,
            targetRunId: RunId.make("next"),
            fromProviderThreadIds: [],
            toProviderThreadId: ProviderThreadId.make("target"),
            coveredRunOrdinals: { from: 1, to: 1 },
            strategy: "manual_context",
            status: "ready",
            summaryMessageId: null,
            summaryText,
            createdByProviderInstanceId: null,
            createdAt: now,
            updatedAt: now,
          },
        });
      yield* summaryEvent(1, "a".repeat(30_000));
      const grown = "b".repeat(200_000);
      let reads = 0;
      const offset = 50_000;
      const page = yield* read({
        threadId: foreignId,
        contextHandoffId: handoffId,
        textOffset: offset,
      }).pipe(
        Effect.updateService(ProjectionStore.ProjectionStoreV2, (projections) => ({
          ...projections,
          getContextHandoffSummaryPage: (threadId, id, at, maxChars, consume) =>
            Effect.gen(function* () {
              reads += 1;
              if (reads > 20) return yield* Effect.die("The read never finished.");
              // The summary grows after the first read.
              if (reads === 2) yield* summaryEvent(2, grown);
              return yield* projections.getContextHandoffSummaryPage(
                threadId,
                id,
                at,
                maxChars,
                consume,
              );
            }),
        })),
      );
      expect(page).toEqual({
        text: grown.slice(offset, offset + HANDOFF_SUMMARY_PAGE_CHARS),
        nextTextOffset: offset + HANDOFF_SUMMARY_PAGE_CHARS,
      });
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("answers a missing and a deleted thread alike, as upstream's reader does", () =>
    Effect.gen(function* () {
      yield* seedThread(callerId);
      yield* seedThread(deletedId, { deleted: true });
      const handoffId = ContextHandoffId.make("read-summary");
      const failures = yield* Effect.forEach([missingId, deletedId], (threadId) =>
        read({ threadId, contextHandoffId: handoffId }).pipe(Effect.flip),
      );
      for (const failure of failures)
        expect(failure).toMatchObject({
          code: "thread_not_found",
          message: "The thread was not found.",
        });
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("refuses a deleted calling thread", () =>
    Effect.gen(function* () {
      yield* seedThread(callerId, { deleted: true });
      expect(
        yield* read({ threadId: callerId, contextHandoffId: ContextHandoffId.make("any") }).pipe(
          Effect.flip,
        ),
      ).toMatchObject({ code: "thread_not_found", message: "The calling thread was not found." });
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("denies ungranted access before requiring persistence services", () =>
    Effect.gen(function* () {
      expect(
        yield* read(
          { threadId: callerId, contextHandoffId: ContextHandoffId.make("any") },
          new Set(["sources:read"]),
        ).pipe(Effect.flip),
      ).toMatchObject({ _tag: "AgentOperationUnavailable" });
    }).pipe(Effect.provide(Layer.mock(ProjectionStore.ProjectionStoreV2)({}))),
  );
});
