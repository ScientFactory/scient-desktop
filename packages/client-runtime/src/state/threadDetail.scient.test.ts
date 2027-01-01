import { EnvironmentId, MessageId, RunId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ThreadHistoryOrigin,
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { describe, expect, it } from "@effect/vitest";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { v2MessageRow, v2Now, v2Projection, v2ThreadId } from "./orchestrationV2TestFixtures.ts";
import { createEnvironmentThreadDetailAtoms } from "./threadDetail.ts";
import type { ThreadHistoryMeta } from "./threadHistoryMerge.ts";
import { EMPTY_ENVIRONMENT_THREAD_STATE } from "./threadState.ts";

const ref = { environmentId: EnvironmentId.make("environment-1"), threadId: v2ThreadId };

function reply(id: string, ordinal: number, runId: RunId | null): OrchestrationV2TurnItem {
  return {
    id: TurnItemId.make(id),
    threadId: v2ThreadId,
    runId,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal,
    status: "completed",
    title: null,
    startedAt: v2Now,
    completedAt: v2Now,
    updatedAt: v2Now,
    type: "assistant_message",
    messageId: MessageId.make(id),
    text: `Answer ${id}`,
    attachments: [],
    streaming: false,
  };
}

/** A conversation whose history ends with `items`, as `historyOrigin` wrote it. */
function conversation(
  historyOrigin: OrchestrationV2ThreadHistoryOrigin | undefined,
  items: ReadonlyArray<OrchestrationV2TurnItem>,
): OrchestrationV2ThreadProjection {
  const rows = [
    v2MessageRow("question", 0),
    ...items.map((item, index) => ({
      position: index + 1,
      visibility: "local" as const,
      sourceThreadId: v2ThreadId,
      sourceItemId: item.id,
      item,
    })),
  ];
  return {
    ...v2Projection,
    thread: {
      ...v2Projection.thread,
      ...(historyOrigin === undefined ? {} : { historyOrigin }),
    },
    turnItems: rows.map((row) => row.item),
    visibleTurnItems: rows,
  };
}

function forkAvailability(
  projection: OrchestrationV2ThreadProjection,
  history: Partial<ThreadHistoryMeta> = {},
) {
  const state = Atom.make(
    AsyncResult.success({
      ...EMPTY_ENVIRONMENT_THREAD_STATE,
      data: Option.some(projection),
      history: { ...EMPTY_ENVIRONMENT_THREAD_STATE.history, ...history },
    }),
  );
  const details = createEnvironmentThreadDetailAtoms(() => state);
  const registry = AtomRegistry.make();
  try {
    return {
      target: registry.get(details.latestForkTargetAtom(ref)),
      frozenReply: registry.get(details.frozenReplyForkableAtom(ref)),
    };
  } finally {
    registry.dispose();
  }
}

describe("fork availability for Scient's message fork", () => {
  it("forks an imported conversation from its reply before the first native turn", () => {
    // Conversation import writes completed replies without a run, and no runs.
    const imported = conversation("conversation_import", [reply("imported", 1, null)]);
    expect(forkAvailability(imported)).toEqual({ target: null, frozenReply: true });
  });

  it("forks a conversation migrated from the old thread store before its first native turn", () => {
    // The V1 importer writes completed replies without a run, as conversation import does.
    const migrated = conversation("v1_import", [reply("migrated", 1, null)]);
    expect(forkAvailability(migrated)).toEqual({ target: null, frozenReply: true });
  });

  it("forks a Scient fork from its inherited reply before the first native turn", () => {
    const fork = conversation("scient_fork", [reply("inherited", 1, null)]);
    expect(forkAvailability(fork).frozenReply).toBe(true);
  });

  it("leaves a reply with a run to the run fork target", () => {
    const run = RunId.make("run-native");
    const continued = conversation("conversation_import", [
      reply("imported", 1, null),
      reply("native", 2, run),
    ]);
    expect(forkAvailability(continued)).toEqual({
      target: { sourceThreadId: v2ThreadId, runId: run },
      frozenReply: false,
    });
  });

  it("does not fork a run-less reply of a native thread", () => {
    const native = conversation(undefined, [reply("orphan", 1, null)]);
    expect(forkAvailability(native)).toEqual({ target: null, frozenReply: false });
  });

  it("waits for history above a gap before forking an older imported reply", () => {
    const imported = conversation("conversation_import", [reply("imported", 1, null)]);
    const gap = { seamItemId: "seam", ordinal: 5, afterOrdinal: 1, cursor: "cursor-gap" };
    const availability = forkAvailability(imported, { gaps: [gap] });
    expect(availability.frozenReply).toBe(false);
    expect(availability.target).toMatchObject({ cursor: "cursor-gap" });
  });
});
