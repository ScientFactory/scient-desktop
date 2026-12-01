import type { ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { ProjectionStoreV2 } from "../../../orchestration-v2/ProjectionStore.ts";
import { withoutWebhookUrlToken } from "../../../scheduledTasks/webhookUrlToken.ts";
import * as AgentInvocationContext from "../../../scient/operations/AgentInvocationContext.ts";
import {
  HANDOFF_SUMMARY_PAGE_CHARS,
  type ScientHandoffSummaryReadInput,
  ScientHandoffSummaryReadToolError,
  ScientThreadsToolkit,
} from "./tools.ts";

const toolError = (code: ScientHandoffSummaryReadToolError["code"], message: string) =>
  new ScientHandoffSummaryReadToolError({ code, message });

const readFailed = (threadId: ThreadId) => () =>
  toolError("orchestration_error", `Thread ${threadId} could not be read.`);

/**
 * Authority comes from the host-issued invocation, never from the input. As with
 * upstream's `readThread`, a caller reads threads in every project, and a missing
 * or deleted thread reads the same.
 */
export const readHandoffSummaryForInvocation = Effect.fn("ScientThreadsToolkit.readHandoffSummary")(
  function* (input: ScientHandoffSummaryReadInput) {
    const invocation = yield* AgentInvocationContext.AgentInvocationContext;
    const projections = yield* ProjectionStoreV2;
    const shell = (threadId: ThreadId) =>
      projections.getThreadShell(threadId).pipe(Effect.mapError(readFailed(input.threadId)));
    const caller = yield* shell(invocation.threadId);
    if (caller === null || caller.deletedAt !== null)
      return yield* toolError("thread_not_found", "The calling thread was not found.");
    const target = input.threadId === caller.id ? caller : yield* shell(input.threadId);
    if (target === null || target.deletedAt !== null)
      return yield* toolError("thread_not_found", "The thread was not found.");
    // Tokens are withheld before paging, so a page that starts inside one cannot show its rest.
    const parts: Array<string> = [];
    const found = yield* projections
      .getContextHandoffSummaryPage(
        input.threadId,
        input.contextHandoffId,
        0,
        HANDOFF_SUMMARY_PAGE_CHARS,
        (part) => Effect.sync(() => void parts.push(part)),
      )
      .pipe(Effect.mapError(readFailed(input.threadId)));
    if (found === null)
      return yield* toolError("thread_not_found", "That handoff is not retained by this thread.");
    const text = withoutWebhookUrlToken(parts.join(""));
    const offset = input.textOffset ?? 0;
    const end = offset + HANDOFF_SUMMARY_PAGE_CHARS;
    return { text: text.slice(offset, end), nextTextOffset: end < text.length ? end : null };
  },
);

const handlers = {
  scient_handoff_summary_read: (input) => readHandoffSummaryForInvocation(input),
} satisfies Parameters<typeof ScientThreadsToolkit.toLayer>[0];

export const ScientThreadsToolkitHandlersLive = ScientThreadsToolkit.toLayer(handlers);
