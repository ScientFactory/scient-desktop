import { describe, expect, it } from "@effect/vitest";
import * as McpServer from "effect/ai/McpServer";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";

import {
  cancellationPrompt,
  claudeInstanceId,
  claudeModel,
  agentClaudePromptText,
  claudeSelection,
  codexInstanceId,
  codexModel,
  decodeLocalDelegateTaskResult,
  declaredFailure,
  delegatedPrompt,
  delegatedResult,
  parentPrompt,
  parentThreadId,
  type ToolkitFixture,
  makeWithToolkit,
} from "./orchestratorMcpToolkit.scient.testkit.ts";

const withToolkit = makeWithToolkit(Effect.service(McpServer.McpServer));

const delegatedOptions = [
  { id: "effort", value: "max" },
  { id: "fastMode", value: true },
];
const delegateToClaude = {
  task: delegatedPrompt,
  target: {
    providerInstanceId: claudeInstanceId,
    model: claudeModel,
    options: { effort: "max", fastMode: true },
  },
  mode: "wait",
  timeoutMs: 10_000,
  clientRequestId: "delegate-claude-1",
};

/** Delegates to Claude and waits until the parent holds the task's published result. */
const delegateAndPublish = (fx: ToolkitFixture) =>
  Effect.gen(function* () {
    const delegated = yield* fx.delegateAs(parentThreadId, delegateToClaude);
    const parent = yield* fx.waitFor(
      parentThreadId,
      (projection) =>
        projection.subagents.some(
          (task) =>
            task.id === delegated.taskId &&
            task.status === "completed" &&
            task.result === delegatedResult,
        ) &&
        projection.contextTransfers.some(
          (transfer) =>
            transfer.type === "subagent_result" &&
            transfer.sourceThreadId === delegated.childThreadId,
        ),
      "delegated-result-published",
    );
    return { delegated, task: parent.subagents.find((task) => task.id === delegated.taskId)! };
  });

const status = (fx: ToolkitFixture, taskId: string) =>
  fx
    .taskStatus(taskId)
    .pipe(Effect.flatMap((call) => decodeLocalDelegateTaskResult(call.structuredContent)));

describe("orchestrator MCP delegation", () => {
  it.live(
    "delegates to another provider with its options and records lineage, sender and an isolated prompt",
    () =>
      withToolkit((fx) =>
        Effect.gen(function* () {
          yield* fx.startParent;
          const { delegated, task } = yield* delegateAndPublish(fx);
          expect(delegated).toMatchObject({
            status: "completed",
            summary: delegatedResult,
            providerInstanceId: claudeInstanceId,
            options: delegatedOptions,
          });
          expect(task).toMatchObject({
            origin: "app_owned",
            createdBy: "agent",
            childThreadId: delegated.childThreadId,
            status: "completed",
            result: delegatedResult,
          });
          const child = yield* fx.projection(delegated.childThreadId);
          expect(child.messages[0]).toMatchObject({ senderThreadId: parentThreadId });
          expect(child.turnItems.find((item) => item.type === "user_message")).toMatchObject({
            senderThreadId: parentThreadId,
          });
          expect(child.thread.lineage).toEqual({
            parentThreadId,
            relationshipToParent: "subagent",
            rootThreadId: parentThreadId,
          });
          expect(child.thread).toMatchObject({ createdBy: "agent", creationSource: "mcp" });
          expect(child.thread.modelSelection).toEqual({
            ...claudeSelection,
            options: delegatedOptions,
          });
          expect(
            child.messages
              .filter((message) => message.role === "user")
              .map((message) => message.text),
          ).toEqual([delegatedPrompt]);
          expect(
            child.contextTransfers.some(
              (transfer) =>
                transfer.type === "subagent_spawn" && transfer.sourceThreadId === parentThreadId,
            ),
          ).toBe(true);
          const childTurns = (yield* Ref.get(fx.capturedTurns)).filter(
            (turn) => turn.threadId === delegated.childThreadId,
          );
          expect(childTurns).toEqual([
            {
              instanceId: claudeInstanceId,
              threadId: delegated.childThreadId,
              text: agentClaudePromptText(delegatedPrompt),
              modelSelection: { ...claudeSelection, options: delegatedOptions },
            },
          ]);
          expect(childTurns.some((turn) => turn.text.includes(parentPrompt))).toBe(false);

          const delegatedStatus = yield* status(fx, delegated.taskId);
          expect(delegatedStatus).toMatchObject({
            childRunId: delegated.childRunId,
            status: "completed",
            hasPendingChildRuns: false,
            latestTerminalRunId: delegated.childRunId,
            latestTerminalStatus: "completed",
            latestTerminalSummary: null,
            latestTerminalResultContextTransferId: null,
          });
          expect(delegatedStatus.resultContextTransferId).not.toBeNull();
          // The wait returned the result, so no wake is owed.
          yield* fx.expectOffersToStay(0);
        }),
      ),
  );

  it.live(
    "replays one request key and refuses invalid or duplicate options without starting a child",
    () =>
      withToolkit((fx) =>
        Effect.gen(function* () {
          yield* fx.startParent;
          const { delegated } = yield* delegateAndPublish(fx);
          const tasksBefore = (yield* fx.projection(parentThreadId)).subagents;
          const turnsBefore = yield* Ref.get(fx.capturedTurns);
          // The key names the request; changed mode and options cannot fork it.
          const repeated = yield* fx.delegateAs(parentThreadId, {
            task: delegatedPrompt,
            target: { providerInstanceId: claudeInstanceId, model: claudeModel },
            mode: "async",
            clientRequestId: "delegate-claude-1",
          });
          expect(repeated.taskId).toBe(delegated.taskId);
          expect(repeated.childThreadId).toBe(delegated.childThreadId);

          for (const [options, message, clientRequestId] of [
            [{ reasoning: "extreme" }, "rejected options", "delegate-rejected-options-1"],
            [
              [
                { id: "reasoning", value: "low" },
                { id: "reasoning", value: "high" },
              ],
              "more than once",
              "delegate-duplicate-options-1",
            ],
          ] as const) {
            const refused = yield* fx.invoke("delegate_task", {
              task: cancellationPrompt,
              target: { providerInstanceId: codexInstanceId, model: codexModel, options },
              mode: "async",
              clientRequestId,
            });
            expect(declaredFailure(refused)).toMatchObject({
              _tag: "OrchestratorMcpFailure",
              code: "invalid_request",
              message: expect.stringContaining(message),
            });
          }
          yield* fx.worker.drain();
          expect((yield* fx.projection(parentThreadId)).subagents).toEqual(tasksBefore);
          expect(yield* Ref.get(fx.capturedTurns)).toEqual(turnsBefore);
        }),
      ),
  );
});
