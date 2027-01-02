import { RunId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";
import { expect, it } from "vite-plus/test";

import { missedRunEnding, type OpenRunState } from "./missedRunEnding";

type Status = OrchestrationV2Run["status"];
const id = (name: string) => RunId.make(name);
const run = (name: string, ordinal: number, status: Status) => ({ id: id(name), ordinal, status });
const shell = (name: string, status: Status, activeRun?: string) =>
  ({
    latestRun: { runId: id(name), status, completedAt: "2026-12-20T00:00:00.000Z" },
    runtime: activeRun ? { activeRunId: id(activeRun) } : null,
  }) as OpenRunState["shell"];

it.each([
  {
    what: "a later run that the chat saw end",
    runs: [run("open", 2, "running"), run("later", 3, "completed")],
    sidebar: shell("later", "completed"),
    missed: true,
  },
  {
    what: "a run the chat does not know",
    runs: [run("open", 2, "running")],
    sidebar: shell("unknown", "completed"),
    missed: true,
  },
  {
    what: "a held message that the server moved behind the open run",
    runs: [run("held", 2, "queued"), run("open", 3, "running")],
    sidebar: shell("held", "completed"),
    missed: true,
  },
  {
    what: "a message that is still held",
    runs: [run("held", 2, "queued"), run("open", 3, "running")],
    sidebar: shell("held", "queued"),
    missed: false,
  },
  {
    what: "an earlier run, as a sidebar that is itself behind",
    runs: [run("earlier", 1, "completed"), run("open", 2, "running")],
    sidebar: shell("earlier", "completed"),
    missed: false,
  },
  {
    what: "the open run while another is active",
    runs: [run("open", 2, "running")],
    sidebar: shell("open", "completed", "next"),
    missed: false,
  },
])("when the sidebar shows $what, the chat missed an ending: $missed", (row) => {
  const { runs, sidebar } = row;
  const ending = missedRunEnding({ openRunId: id("open"), runs, shell: sidebar });
  expect(ending !== null).toBe(row.missed);
});

it("names each ending of a run that a retry used again", () => {
  const ending = (status: Status) =>
    missedRunEnding({
      openRunId: id("open"),
      runs: [run("open", 2, "running")],
      shell: shell("open", status),
    });
  expect(ending("failed")).not.toBe(ending("completed"));
});
