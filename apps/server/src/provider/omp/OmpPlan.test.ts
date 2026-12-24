import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import {
  applyOmpPlanCommand,
  ompPlanMode,
  ompProposedPlan,
  parseOmpPlanCommand,
} from "./OmpPlan.ts";

it.effect("turns plan mode on and leaves the task to be sent as the prompt", () =>
  Effect.gen(function* () {
    const sent: Array<unknown> = [];
    const command = parseOmpPlanCommand("/plan  compare the two models ");
    assert.deepEqual(command, { type: "enter", task: "compare the two models" });
    if (command === null) return;
    const answer = yield* applyOmpPlanCommand(
      {
        command: (body) => {
          sent.push(body.op);
          return Effect.succeed({ type: "response" as const, command: "plan", success: true });
        },
      },
      command,
      (value) => value,
    );
    assert.deepEqual(answer, { answer: undefined, refused: false });
    assert.deepEqual(sent, ["enter"]);
  }),
);

it("reads the plan the agent proposed, and whether it is planning, from its frames", () => {
  assert.strictEqual(
    ompProposedPlan({ type: "plan_proposed", raw: { type: "plan_proposed", markdown: "# Fit" } }),
    "# Fit",
  );
  assert.isFalse(
    ompPlanMode({ type: "plan_updated", raw: { type: "plan_updated", enabled: false } }),
  );
  assert.isUndefined(ompPlanMode({ type: "plan_proposed", raw: { markdown: "# Fit" } }));
  assert.isUndefined(ompProposedPlan({ type: "goal_updated", goal: null }));
  assert.isNull(parseOmpPlanCommand("/planet"));
});
