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
