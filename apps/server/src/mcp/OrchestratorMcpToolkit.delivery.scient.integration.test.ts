import { CommandId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "@effect/vitest";
import * as McpServer from "effect/ai/McpServer";
import * as Effect from "effect/Effect";

import {
  parentThreadId,
  type ToolkitFixture,
  makeWithToolkit,
} from "./orchestratorMcpToolkit.scient.testkit.ts";

const withToolkit = makeWithToolkit(Effect.service(McpServer.McpServer));

describe("orchestrator MCP completion delivery", () => {
  it.live(
    "acknowledges a result through task_status, cancelling its queued wake that edit, reorder and steer cannot change",
    () =>
      withToolkit((fx) =>
        Effect.gen(function* () {
          const parentRun = yield* fx.startParent;
          const { task, queuedRun } = yield* fx.queueCompletionWake(
            parentRun,
            "owned-wake",
            "Complete a task whose wake the server owns.",
          );
          const before = yield* fx.projection(parentThreadId);
          const refusal = (command: Parameters<ToolkitFixture["orchestrator"]["dispatch"]>[0]) =>
            fx.orchestrator.dispatch(command).pipe(Effect.flip);
          const edit = yield* refusal({
            type: "queued-run.edit",
            commandId: CommandId.make("command:owned-wake:edit"),
            threadId: parentThreadId,
            runId: queuedRun.id,
            text: "Rewrite the automatic delivery.",
          });
          expect(edit._tag).toBe("OrchestratorCommandRejectedError");
          const reorder = yield* refusal({
            type: "queued-run.reorder",
            commandId: CommandId.make("command:owned-wake:reorder"),
            threadId: parentThreadId,
            runId: queuedRun.id,
            beforeRunId: null,
          });
          expect(reorder._tag).toBe("OrchestratorDispatchError");
          const steer = yield* refusal({
            type: "queued-message.promote-to-steer",
            commandId: CommandId.make("command:owned-wake:steer"),
            threadId: parentThreadId,
            queuedRunId: queuedRun.id,
            targetRunId: parentRun.id,
          });
          expect(steer._tag).toBe("OrchestratorDispatchError");
          const afterRefusals = yield* fx.projection(parentThreadId);
          expect(afterRefusals.runs).toEqual(before.runs);
          expect(afterRefusals.messages).toEqual(before.messages);

          expect((yield* fx.taskStatus(task.id)).isError).toBe(false);
          const acknowledged = yield* fx.waitFor(
            parentThreadId,
            (projection) =>
              projection.runs.find((run) => run.id === queuedRun.id)?.status === "cancelled" &&
              projection.subagents.find((row) => row.id === task.id)?.completionDelivery?.state ===
                "acknowledged",
            "owned-wake-acknowledged",
          );
          expect(
            acknowledged.runs.find((run) => run.id === parentRun.id)?.delegatedCompletion?.delivery,
          ).toBeNull();
        }),
      ),
  );
});
