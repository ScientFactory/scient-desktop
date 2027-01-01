import { assert, it } from "@effect/vitest";
import { RuntimeRequestId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import {
  makeDynamicToolItem,
  makeTurnItem,
  TEST_PROVIDER_DRIVER,
  turnItemUpdatedEvent,
} from "../../../testkit/PersistenceFixtures.ts";
import { needsFullCommitPath } from "./progressWritePath.ts";

it("keeps tool progress eligible for batching unless the write may need a committed answer", () => {
  const thread = ThreadId.make("progress");
  const now = DateTime.makeUnsafe(0);
  const tool = turnItemUpdatedEvent(
    "progress",
    makeDynamicToolItem(thread, TurnItemId.make("tool"), now),
  );
  const question = makeTurnItem(thread, TurnItemId.make("question"), now, {
    type: "user_input_request",
    nativeItemRef: { driver: TEST_PROVIDER_DRIVER, nativeId: "question", strength: "strong" },
    requestId: RuntimeRequestId.make("request"),
    questions: [{ id: "dataset", header: "Data", question: "Which dataset?", options: [] }],
  });
  const progress = { events: [tool], retainCommittedQuestionAnswers: true };
  assert.isFalse(needsFullCommitPath(progress));
  assert.isTrue(needsFullCommitPath({ ...progress, requireLiveThreadIds: [thread] }));
  assert.isTrue(
    needsFullCommitPath({
      ...progress,
      events: [tool, turnItemUpdatedEvent("settled", question)],
    }),
  );
});
