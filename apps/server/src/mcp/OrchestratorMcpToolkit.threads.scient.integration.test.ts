import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import { describe, expect, it } from "@effect/vitest";
import * as McpServer from "effect/ai/McpServer";
import * as Effect from "effect/Effect";

import {
  cancellationPrompt,
  claudeInstanceId,
  claudeModel,
  codexInstanceId,
  codexModel,
  createdThreadPrompt,
  decodeCreateThreadsResult,
  decodeThreadInterruptResult,
  decodeThreadReadResult,
  decodeThreadSendResult,
  decodeThreadWaitResult,
  parentThreadId,
  type ToolkitFixture,
  makeWithToolkit,
} from "./orchestratorMcpToolkit.scient.testkit.ts";

const withToolkit = makeWithToolkit(Effect.service(McpServer.McpServer));

const batchInput = {
  clientRequestId: "create-thread-batch-1",
  threads: [
    { title: "Inherited empty thread" },
    {
      title: "Claude ordinary thread",
      prompt: createdThreadPrompt,
      target: { driverKind: "claudeAgent" },
    },
  ],
};

/** Creates an empty Codex thread and a prompted Claude thread through MCP. */
const createBatch = (fx: ToolkitFixture) =>
  Effect.gen(function* () {
    const call = yield* fx.invoke("create_threads", batchInput);
    expect(call.isError).toBe(false);
    const created = yield* decodeCreateThreadsResult(call.structuredContent).pipe(Effect.orDie);
    const [emptyThread, promptedThread] = created.threads;
    if (emptyThread === undefined || promptedThread === undefined) {
      return yield* Effect.die(new Error("Expected two created threads."));
    }
    const prompted = yield* fx.waitFor(
      promptedThread.threadId,
      (projection) =>
        projection.runs.some(
          (run) => run.id === promptedThread.runId && run.status === "completed",
        ),
      "prompted-thread-completed",
    );
    return { created, emptyThread, promptedThread, prompted };
  });

const createEmptyThread = (fx: ToolkitFixture, title: string, clientRequestId: string) =>
  fx.invoke("create_threads", { clientRequestId, threads: [{ title }] }).pipe(
    Effect.flatMap((call) => decodeCreateThreadsResult(call.structuredContent)),
    Effect.orDie,
    Effect.map((result) => result.threads[0]!),
  );

const createdItems = (
  projection: OrchestrationV2ThreadProjection,
  threadIds: ReadonlySet<string>,
) =>
  projection.visibleTurnItems.filter(
    (row) => row.item.type === "thread_created" && threadIds.has(row.item.targetThreadId),
  );

describe("orchestrator MCP thread operations", () => {
  it.live(
    "creates an empty and a prompted thread with agent provenance and replays the same batch",
    () =>
      withToolkit((fx) =>
        Effect.gen(function* () {
          yield* fx.startParent;
          const { created, emptyThread, promptedThread, prompted } = yield* createBatch(fx);
          expect(emptyThread).toMatchObject({
            status: "idle",
            createdBy: "agent",
            creationSource: "mcp",
            providerInstanceId: codexInstanceId,
            model: codexModel,
          });
          expect(promptedThread).toMatchObject({
            createdBy: "agent",
            creationSource: "mcp",
            providerInstanceId: claudeInstanceId,
            model: claudeModel,
          });
          expect(prompted.messages[0]).toMatchObject({ senderThreadId: parentThreadId });
          expect(prompted.turnItems.find((item) => item.type === "user_message")).toMatchObject({
            senderThreadId: parentThreadId,
          });
          expect(prompted.thread.lineage.parentThreadId).toBeNull();
          expect(
            prompted.messages
              .filter((message) => message.role === "user")
              .map((message) => message.text),
          ).toEqual([createdThreadPrompt]);
          const empty = yield* fx.projection(emptyThread.threadId);
          expect(empty.thread.lineage).toEqual({
            parentThreadId: null,
            relationshipToParent: null,
            rootThreadId: emptyThread.threadId,
          });
          expect(empty.thread).toMatchObject({ createdBy: "agent", creationSource: "mcp" });
          expect(empty.thread.forkedFrom).toBeNull();
          expect(empty.runs).toEqual([]);

          const createdIds = new Set(created.threads.map((thread) => thread.threadId));
          expect(
            createdItems(yield* fx.projection(parentThreadId), createdIds).map(({ item }) =>
              item.type === "thread_created"
                ? {
                    targetThreadId: item.targetThreadId,
                    targetRunId: item.targetRunId,
                    title: item.title,
                    providerInstanceId: item.targetProviderInstanceId,
                    model: item.targetModel,
                  }
                : undefined,
            ),
          ).toEqual([
            {
              targetThreadId: emptyThread.threadId,
              targetRunId: null,
              title: emptyThread.title,
              providerInstanceId: codexInstanceId,
              model: codexModel,
            },
            {
              targetThreadId: promptedThread.threadId,
              targetRunId: promptedThread.runId,
              title: promptedThread.title,
              providerInstanceId: claudeInstanceId,
              model: claudeModel,
            },
          ]);

          const promptRead = yield* fx
            .invoke("scient_thread_inspect", {
              threadId: promptedThread.threadId,
              // An agent's cursorless read starts at the newest item; page from the oldest.
              afterPosition: -1,
              limit: 1,
            })
            .pipe(
              Effect.flatMap((call) => decodeThreadReadResult(call.structuredContent)),
              Effect.orDie,
            );
          expect(promptRead.thread).toMatchObject({
            status: "completed",
            createdBy: "agent",
            creationSource: "mcp",
          });
          expect(promptRead.items).toMatchObject([
            { type: "user_message", createdBy: "agent", creationSource: "mcp" },
          ]);
          const resultRead = yield* fx
            .invoke("scient_thread_inspect", {
              threadId: promptedThread.threadId,
              afterPosition: promptRead.nextPosition,
              limit: 1,
            })
            .pipe(
              Effect.flatMap((call) => decodeThreadReadResult(call.structuredContent)),
              Effect.orDie,
            );
          expect(resultRead.items).toMatchObject([
            { type: "assistant_message", text: `Claude completed: ${createdThreadPrompt}` },
          ]);

          const repeated = yield* fx.invoke("create_threads", batchInput).pipe(
            Effect.flatMap((call) => decodeCreateThreadsResult(call.structuredContent)),
            Effect.orDie,
          );
          expect(repeated.threads.map((thread) => thread.threadId)).toEqual(
            created.threads.map((thread) => thread.threadId),
          );
          expect(createdItems(yield* fx.projection(parentThreadId), createdIds)).toHaveLength(2);
        }),
      ),
  );

  it.live(
    "sends to, waits on, steers and interrupts an ordinary thread's run and replays a repeated send",
    () =>
      withToolkit((fx) =>
        Effect.gen(function* () {
          yield* fx.startParent;
          const target = yield* createEmptyThread(fx, "Ordinary loop thread", "ordinary-target");
          const ordinaryLoopPrompt = "Run an ordinary thread loop iteration.";
          const send = {
            threadId: target.threadId,
            message: ordinaryLoopPrompt,
            clientRequestId: "ordinary-loop-send-1",
          };
          const sent = yield* fx.invoke("scient_thread_send", send).pipe(
            Effect.flatMap((call) => decodeThreadSendResult(call.structuredContent)),
            Effect.orDie,
          );
          expect(sent.delivery).toBe("started");
          const expectSentByParent = (threadId: ThreadId, messageId: string) =>
            Effect.gen(function* () {
              const source = yield* fx.projection(threadId);
              expect(source.messages.find((message) => message.id === messageId)).toMatchObject({
                senderThreadId: parentThreadId,
              });
              expect(
                source.turnItems.find(
                  (item) => item.type === "user_message" && item.messageId === messageId,
                ),
              ).toMatchObject({ senderThreadId: parentThreadId });
            });
          yield* expectSentByParent(target.threadId, sent.messageId);
          const wait = (threadId: ThreadId, runId: string, timeoutMs: number) =>
            fx.invoke("scient_thread_wait", { threadId, runId, timeoutMs }).pipe(
              Effect.flatMap((call) => decodeThreadWaitResult(call.structuredContent)),
              Effect.orDie,
            );
          expect(yield* wait(target.threadId, sent.runId, 10_000)).toMatchObject({
            runId: sent.runId,
            status: "completed",
            timedOut: false,
          });
          const repeated = yield* fx.invoke("scient_thread_send", send).pipe(
            Effect.flatMap((call) => decodeThreadSendResult(call.structuredContent)),
            Effect.orDie,
          );
          expect(repeated.runId).toBe(sent.runId);
          expect((yield* fx.projection(target.threadId)).runs).toHaveLength(1);

          const active = (yield* fx
            .invoke("create_threads", {
              threads: [{ prompt: cancellationPrompt, title: "Managed active thread" }],
              clientRequestId: "managed-active-thread-1",
            })
            .pipe(
              Effect.flatMap((call) => decodeCreateThreadsResult(call.structuredContent)),
              Effect.orDie,
            )).threads[0]!;
          expect(
            createdItems(yield* fx.projection(parentThreadId), new Set([active.threadId]))[0]?.item,
          ).toMatchObject({
            type: "thread_created",
            title: "Managed active thread",
            targetThreadId: active.threadId,
            targetRunId: active.runId,
            targetProviderInstanceId: codexInstanceId,
            targetModel: codexModel,
          });
          const activeRun = (yield* fx.waitFor(
            active.threadId,
            (projection) =>
              projection.runs.some((run) => run.status === "running") &&
              projection.providerTurns.some((turn) => turn.status === "running"),
            "managed-active-running",
          )).runs[0]!;
          expect(yield* wait(active.threadId, activeRun.id, 1)).toMatchObject({
            runId: activeRun.id,
            status: "running",
            timedOut: true,
          });
          const steered = yield* fx
            .invoke("scient_thread_send", {
              threadId: active.threadId,
              message: "Include the latest parent guidance before finishing.",
              mode: "steer",
              clientRequestId: "managed-active-steer-1",
            })
            .pipe(
              Effect.flatMap((call) => decodeThreadSendResult(call.structuredContent)),
              Effect.orDie,
            );
          expect(steered).toMatchObject({ runId: activeRun.id, delivery: "steered" });
          yield* expectSentByParent(active.threadId, steered.messageId);
          const interrupt = (args: Record<string, unknown>) =>
            fx.invoke("scient_thread_interrupt", { threadId: active.threadId, ...args }).pipe(
              Effect.flatMap((call) => decodeThreadInterruptResult(call.structuredContent)),
              Effect.orDie,
            );
          expect(
            yield* interrupt({
              reason: "The orchestration loop has enough evidence.",
              clientRequestId: "managed-active-interrupt-1",
            }),
          ).toMatchObject({ runId: activeRun.id, status: "interrupt_requested" });
          expect((yield* wait(active.threadId, activeRun.id, 10_000)).status).toBe("interrupted");
          expect((yield* interrupt({ runId: activeRun.id })).status).toBe("interrupted");
        }),
      ),
  );
});
