import type { OrchestrationV2ThreadHandoff } from "@t3tools/contracts/orchestrationV2";

/** The destinations of the move with the thread's Git work, as the server answered. */
export interface HandoffDestinations {
  readonly options: ReadonlyArray<unknown>;
  /** Echoed by a server that reads `conversationOnly`; an older one leaves it out. */
  readonly conversationOnly?: boolean | undefined;
}

/**
 * Whether the move dialog offers moving the conversation alone, whether that is ticked, and
 * whether the move uses it. It is offered only when the server echoes `conversationOnly`: an
 * older server would ignore the choice and move the code. It starts ticked when the thread's
 * failed move was conversation-only, so Try again repeats it.
 */
export function resolveConversationOnlyMove(input: {
  readonly withCode: HandoffDestinations | null;
  readonly chosen: boolean | null;
  readonly handoff: OrchestrationV2ThreadHandoff | null | undefined;
}): { readonly offered: boolean; readonly checked: boolean; readonly active: boolean } {
  const offered =
    input.withCode !== null &&
    input.withCode.conversationOnly !== undefined &&
    input.withCode.options.length > 0;
  const retried = input.handoff?.state === "failed" && input.handoff.conversationOnly === true;
  const checked = input.chosen ?? retried;
  return { offered, checked, active: offered && checked };
}
