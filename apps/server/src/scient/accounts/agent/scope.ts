import {
  AccountsError,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2Run,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { ProjectionStoreV2 } from "../../../orchestration-v2/ProjectionStore.ts";
import { UNKNOWN_RUN } from "../taskPinRules.ts";
import { AgentInvocationContext } from "../../operations/AgentInvocationContext.ts";

export const accountSessionScope = Effect.fn("AccountsAgent.sessionScope")(function* () {
  const invocation = yield* AgentInvocationContext;
  const store = yield* ProjectionStoreV2;
  const projection = yield* store.getThreadRecords(invocation.threadId, ["runs", "messages"]).pipe(
    Effect.mapError(
      () =>
        new AccountsError({
          reason: "unavailable",
          message: "The account session could not be resolved.",
        }),
    ),
  );
  return deriveAccountSessionScope(
    invocation.threadId,
    projection.thread.projectId,
    projection.runs,
    projection.messages,
  );
});

export function deriveAccountSessionScope(
  threadId: ThreadId,
  projectId: ProjectId | undefined,
  runs: ReadonlyArray<Pick<OrchestrationV2Run, "id" | "ordinal" | "status" | "userMessageId">>,
  messages: ReadonlyArray<Pick<OrchestrationV2ConversationMessage, "id" | "scheduledTaskId">>,
) {
  const active = runs.filter((candidate) =>
    ["running", "waiting", "starting", "preparing"].includes(candidate.status),
  );
  const scheduledTaskId = active
    .map((run) => messages.find((candidate) => candidate.id === run.userMessageId)?.scheduledTaskId)
    .find((id) => id !== undefined);
  return {
    threadId,
    projectId,
    unattended:
      active.length === 0 ||
      active.some((run) => {
        const message = messages.find((candidate) => candidate.id === run.userMessageId);
        return message === undefined || message.scheduledTaskId !== undefined;
      }),
    ...(scheduledTaskId === undefined ? {} : { scheduledTaskId }),
  };
}

/**
 * Where a thread's connector requests run: its project and worktree, and the scheduled task its
 * active run belongs to. A run whose records can't be read may be one, so it is `UNKNOWN_RUN`.
 * The connector proxy and connector admission both place a thread this way.
 */
export function connectorLocationOf(
  threadId: ThreadId,
  thread: { readonly projectId: ProjectId; readonly worktreePath: string | null },
  records: Option.Option<{
    readonly runs: ReadonlyArray<
      Pick<OrchestrationV2Run, "id" | "ordinal" | "status" | "userMessageId">
    >;
    readonly messages: ReadonlyArray<
      Pick<OrchestrationV2ConversationMessage, "id" | "scheduledTaskId">
    >;
  }>,
): {
  readonly projectId: ProjectId;
  readonly worktreePath: string | null;
  readonly scheduledTaskId?: string;
} {
  const scheduledTaskId = Option.isSome(records)
    ? deriveAccountSessionScope(
        threadId,
        thread.projectId,
        records.value.runs,
        records.value.messages,
      ).scheduledTaskId
    : UNKNOWN_RUN;
  return {
    projectId: thread.projectId,
    worktreePath: thread.worktreePath,
    ...(scheduledTaskId === undefined ? {} : { scheduledTaskId }),
  };
}
