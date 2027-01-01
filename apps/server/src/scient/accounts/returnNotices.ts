import type { OrchestrationV2ConversationMessage } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import { OrchestratorV2 } from "../../orchestration-v2/Orchestrator.ts";
import { forkParked } from "../../serverActivation.ts";
import { AccountsService } from "./AccountsService.ts";

export function settleReturnNotice(
  accounts: AccountsService["Service"],
  message: Pick<
    OrchestrationV2ConversationMessage,
    | "role"
    | "createdBy"
    | "threadId"
    | "scheduledTaskId"
    | "createdAt"
    | "idleCompaction"
    | "delegatedCompletion"
  >,
  completed: boolean,
) {
  if (message.role !== "user") return Effect.void;
  const task = message.scheduledTaskId;
  if (
    task
      ? !completed
      : message.createdBy !== "user" || message.idleCompaction || message.delegatedCompletion
  )
    return Effect.void;
  // A run must never erase a request it raised itself, even if the agent reports completion.
  return accounts.clearNeedsYou(
    task ? "browser-task:" + task : "connector-return:" + message.threadId,
    DateTime.toEpochMillis(message.createdAt),
  );
}

// No polling, vault prompt or message read in the normal case. Scheduler dispatch alone
// proves nothing. Observe the later run in the thread, including queued occurrences.
export const returnNoticesLayer = Layer.effectDiscard(
  Effect.gen(function* () {
    const accounts = yield* AccountsService;
    const engine = yield* OrchestratorV2;
    yield* forkParked(
      Stream.runForEach(engine.streamReactorEvents("lifecycle"), (event) => {
        if (event.type !== "run.created" && event.type !== "run.updated") return Effect.void;
        const run = event.payload;
        const completed = run.status === "completed";
        if ((!completed && run.status !== "running") || !run.startedAt) return Effect.void;
        return accounts.hasReturnNotice(event.threadId, completed).pipe(
          Effect.flatMap((needed) =>
            needed ? engine.getMessagesById(event.threadId, [run.userMessageId]) : Effect.undefined,
          ),
          Effect.flatMap((messages) => {
            const message = messages?.get(run.userMessageId);
            return message ? settleReturnNotice(accounts, message, completed) : Effect.void;
          }),
          Effect.ignore,
        );
      }).pipe(Effect.catchCause(() => Effect.logWarning("Account notice observer stopped"))),
    );
  }),
);
