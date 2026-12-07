import { MessageId, ProjectId, RunId, ScheduledTaskId, ThreadId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import * as Option from "effect/Option";
import { UNKNOWN_RUN } from "../taskPinRules.ts";
import { connectorLocationOf, deriveAccountSessionScope } from "./scope.ts";

it("derives unattended authority from the active run's initiating scheduled message and fails closed when unknown", () => {
  const scheduled = {
    id: MessageId.make("message-scheduled"),
    scheduledTaskId: ScheduledTaskId.make("task-fixture"),
  };
  const interactive = { id: MessageId.make("message-interactive") };
  const run = {
    id: RunId.make("run-fixture"),
    ordinal: 1,
    status: "running" as const,
    userMessageId: scheduled.id,
  };
  const threadId = ThreadId.make("thread-fixture");
  const projectId = ProjectId.make("project-fixture");
  // The task it serves comes along, so that task's pin binds what the run signs in as.
  expect(deriveAccountSessionScope(threadId, projectId, [run], [scheduled, interactive])).toEqual({
    threadId,
    projectId,
    unattended: true,
    scheduledTaskId: "task-fixture",
  });
  expect(
    deriveAccountSessionScope(
      threadId,
      projectId,
      [{ ...run, userMessageId: interactive.id }],
      [scheduled, interactive],
    ).unattended,
  ).toBe(false);
  expect(
    deriveAccountSessionScope(
      threadId,
      projectId,
      [{ ...run, ordinal: 2, userMessageId: interactive.id }, run],
      [interactive, scheduled],
    ).unattended,
  ).toBe(true);
  expect(
    deriveAccountSessionScope(threadId, projectId, [{ ...run, status: "completed" }], [scheduled])
      .unattended,
  ).toBe(true);
});

it("places a thread's connector requests where its active run is, an unreadable run apart", () => {
  const threadId = ThreadId.make("thread-fixture");
  const thread = { projectId: ProjectId.make("project-fixture"), worktreePath: null };
  const scheduled = {
    id: MessageId.make("message-scheduled"),
    scheduledTaskId: ScheduledTaskId.make("task-fixture"),
  };
  const run = {
    id: RunId.make("run-fixture"),
    ordinal: 1,
    status: "running" as const,
    userMessageId: scheduled.id,
  };
  expect(
    connectorLocationOf(threadId, thread, Option.some({ runs: [run], messages: [scheduled] })),
  ).toEqual({ ...thread, scheduledTaskId: "task-fixture" });
  expect(connectorLocationOf(threadId, thread, Option.some({ runs: [], messages: [] }))).toEqual(
    thread,
  );
  expect(connectorLocationOf(threadId, thread, Option.none())).toEqual({
    ...thread,
    scheduledTaskId: UNKNOWN_RUN,
  });
});
