import type { ThreadStructure } from "@t3tools/client-runtime/state/shell";
import { hasCommittedConversationMessages } from "~/components/chat/composerModelPickerFork";

export const selectInterrupts = (thread: ThreadStructure | null) =>
  thread?.turnItems.filter(
    (item) => item.type === "run_interrupt_request" || item.type === "run_interrupt_result",
  ) ?? [];

export const selectTruncations = (thread: ThreadStructure | null) =>
  thread?.turnItems.filter(
    (item) => item.type === "notification" && item.source?.kind === "output_truncated",
  );

export function selectConversationHistory(thread: ThreadStructure | null) {
  const rows = thread?.visibleTurnItems ?? [];
  const inherited = rows.findLast(
    (row) => row.visibility === "inherited" && row.item.type === "assistant_message",
  )?.item;
  return {
    hasVisibleRows: rows.length > 0,
    inheritedAssistantMessageId:
      inherited?.type === "assistant_message" ? inherited.messageId : null,
    hasConversationMessages:
      thread !== null &&
      hasCommittedConversationMessages({
        messages: thread.messages,
        runs: thread.runs,
        rows,
      }),
  };
}
