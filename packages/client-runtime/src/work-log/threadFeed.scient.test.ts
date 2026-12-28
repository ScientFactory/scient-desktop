import { RoomMessageId } from "@t3tools/contracts/scient/threadRoom";
import { MessageId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { buildThreadFeed, createThreadFeedCache } from "./threadFeed.ts";

const threadId = ThreadId.make("room-thread");
const time = DateTime.makeUnsafe("2026-11-13T00:00:00.000Z");
function roomRow(deleted = false) {
  const id = TurnItemId.make("room-item");
  return {
    position: 0,
    visibility: "local",
    sourceThreadId: threadId,
    sourceItemId: id,
    item: {
      id,
      threadId,
      runId: null,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 0,
      status: "completed",
      title: null,
      startedAt: time,
      completedAt: time,
      updatedAt: time,
      type: "room_message",
      roomMessageId: RoomMessageId.make("room-message"),
      author: { kind: "owner" },
      text: deleted ? "" : "A message to people",
      anchorRunOrdinal: null,
      ...(deleted ? { deletedAt: "2026-11-13T00:01:00.000Z" } : {}),
    },
  } satisfies OrchestrationV2ProjectedTurnItem;
}

describe("room timeline projection", () => {
  it("drops a room message once deleted or sent to the agent, and keeps it after a cancelled send", () => {
    const row = roomRow();
    const withDelivery = (status: "sent" | "cancelled") => ({
      ...row,
      item: {
        ...row.item,
        deliveries: [
          {
            messageId: MessageId.make("sent"),
            by: { kind: "owner" as const },
            at: "2026-11-13T00:00:00.000Z",
            status,
          },
        ],
      },
    });
    expect(buildThreadFeed([roomRow(true)])).toEqual([]);
    expect(buildThreadFeed([withDelivery("sent")])).toEqual([]);
    expect(buildThreadFeed([withDelivery("cancelled")])).toHaveLength(1);
  });

  it("drops a cached row when its message is deleted", () => {
    const cache = createThreadFeedCache();
    expect(buildThreadFeed([roomRow()], { cache })).toHaveLength(1);
    expect(buildThreadFeed([roomRow(true)], { cache })).toEqual([]);
  });
});
