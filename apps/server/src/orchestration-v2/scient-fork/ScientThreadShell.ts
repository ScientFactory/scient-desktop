import { roomPeople } from "@t3tools/contracts/scient/threadRoom";
import type {
  OrchestrationV2ThreadProjection,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import { latestCompletedAnswerFromProjection } from "@t3tools/shared/scientCompletedAnswer";

/**
 * Scient's thread-shell fields. T3's in-memory (`threadShellFromProjection`) and
 * database (`shellFromState`) shell builders in ProjectionStore.ts spread these last,
 * so both give the same values. Room guests' waiting messages are added to T3's
 * `pendingGuestMessageCount` in place, at a marked line in each builder.
 */
export function scientThreadShellFields(
  thread: OrchestrationV2ThreadProjection["thread"],
  latestCompletedAnswer: OrchestrationV2ThreadShell["latestCompletedAnswer"],
) {
  return {
    // Who has joined the thread's room, for its sidebar card.
    roomPeople: roomPeople(thread.room),
    // Thread filing and origin must survive detail-only archived routes.
    sectionId: thread.sectionId ?? null,
    conversationImport: thread.conversationImport ?? null,
    forkLineage: thread.forkLineage ?? null,
    latestCompletedAnswer,
  } satisfies Partial<OrchestrationV2ThreadShell>;
}

/**
 * The in-memory shell's Scient fields. `shellRuns` are the runs the shell presents
 * (T3 leaves silent idle compactions out), as the SQL shell's answer query does.
 */
export const scientThreadShellFieldsFromProjection = (
  projection: OrchestrationV2ThreadProjection,
  shellRuns: OrchestrationV2ThreadProjection["runs"],
) =>
  scientThreadShellFields(
    projection.thread,
    latestCompletedAnswerFromProjection({ ...projection, runs: shellRuns }),
  );
