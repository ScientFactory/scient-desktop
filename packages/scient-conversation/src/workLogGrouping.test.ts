import { describe, expect, it } from "@effect/vitest";
import { TurnId } from "@t3tools/contracts/baseSchemas";

import { deriveTurnFolds, type GroupingTimelineEntry } from "./workLogGrouping.ts";

const turn = TurnId.make("t1");
const at = (second: number) => `2026-09-27T14:00:${String(second).padStart(2, "0")}.000Z`;

const entries: GroupingTimelineEntry[] = [
  {
    id: "u1",
    kind: "message",
    createdAt: at(0),
    message: { id: "u1", role: "user", streaming: false, createdAt: at(0), updatedAt: at(0) },
  },
  { id: "w1", kind: "work", createdAt: at(5), entry: { turnId: turn, tone: "tool" } },
  {
    id: "a1",
    kind: "message",
    createdAt: at(8),
    message: {
      id: "a1",
      role: "assistant",
      turnId: turn,
      streaming: false,
      createdAt: at(8),
      updatedAt: at(8),
    },
  },
  {
    id: "a2",
    kind: "message",
    createdAt: at(20),
    message: {
      id: "a2",
      role: "assistant",
      turnId: turn,
      streaming: false,
      createdAt: at(20),
      updatedAt: at(20),
    },
  },
];

describe("work-log grouping", () => {
  it("folds a settled turn's work behind a timed label", () => {
    const folds = deriveTurnFolds({
      timelineEntries: entries,
      terminalAssistantMessageIds: new Set(["a2"]),
      latestTurn: null,
      unfoldedTurnIds: new Set(),
      workIndicatesFailure: () => false,
    });
    expect([...folds.values()]).toEqual([
      {
        turnId: turn,
        anchorEntryId: "w1",
        createdAt: at(5),
        hiddenEntryIds: new Set(["w1", "a1"]),
        label: "Worked for 20s",
      },
    ]);
  });
});
