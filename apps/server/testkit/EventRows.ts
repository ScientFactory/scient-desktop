import { EventId, RunId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import type * as DateTime from "effect/DateTime";

/** A stored event without the envelope `eventsFor` adds. */
export type EventRow = OrchestrationV2DomainEvent extends infer Event
  ? Event extends OrchestrationV2DomainEvent
    ? Pick<Event, "type" | "payload">
    : never
  : never;

let written = 0;

/** Each row as an event of the thread and run its payload names, or of `threadId` if it names none. */
export const eventsFor = (
  rows: ReadonlyArray<EventRow>,
  occurredAt: DateTime.Utc,
  threadId?: ThreadId,
): ReadonlyArray<OrchestrationV2DomainEvent> =>
  rows.map((row) => {
    const { payload, type } = row;
    const runId =
      type === "run.created" || type === "run.updated"
        ? payload.id
        : "runId" in payload
          ? payload.runId
          : null;
    return {
      ...row,
      id: EventId.make(`event:row:${++written}`),
      threadId:
        type === "thread.created"
          ? payload.id
          : "threadId" in payload
            ? payload.threadId
            : threadId,
      occurredAt,
      ...(runId == null ? {} : { runId: RunId.make(runId) }),
    } as OrchestrationV2DomainEvent;
  });
