import { assert, it } from "@effect/vitest";

import { OmpWaitRows } from "./OmpWaitRows.ts";

const task = (id: string, status = "running") => ({
  id,
  type: "task",
  status,
  label: id,
  agentUrlId: id,
});
const waiting = (...jobs: object[]) => ({ details: { op: "wait", jobs } });
const idle = (...jobs: object[]) => ({ ...waiting(...jobs), useless: true });

it("shows no rows for idle waits on subagents the timeline already groups", () => {
  const rows = new OmpWaitRows();
  rows.noteSubagent("reviewer", false);
  rows.noteSubagent("tester", false);
  for (const call of ["w1", "w2", "w3"]) {
    assert.isUndefined(rows.title(call, "running", undefined));
    assert.isUndefined(rows.title(call, "running", waiting(task("reviewer"), task("tester"))));
    assert.isUndefined(rows.title(call, "completed", idle(task("reviewer"), task("tester"))));
  }
});

it("shows a subagent's result only when its own row has not settled yet", () => {
  const rows = new OmpWaitRows();
  rows.noteSubagent("reviewer", false);
  assert.strictEqual(
    rows.title("w1", "completed", waiting(task("reviewer", "completed"))),
    "Result from reviewer",
  );
  rows.noteSubagent("reviewer", true);
  assert.isUndefined(rows.title("w2", "completed", waiting(task("reviewer", "completed"))));
});
