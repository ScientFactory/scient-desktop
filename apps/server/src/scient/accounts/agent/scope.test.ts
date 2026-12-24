import {
  MessageId,
  ProjectId,
  RunId,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";
import { deriveAccountSessionScope } from "./scope.ts";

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
    runId: run.id,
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

it("binds a request to one active run with a known initiating message or to none", () => {
  const thread = ThreadId.make("thread");
  const message = { id: MessageId.make("owner-message") };
  const first = {
    id: RunId.make("owner-run"),
    ordinal: 1,
    userMessageId: message.id,
    status: "waiting" as const,
  };
  const other = { ...first, ordinal: 2, id: RunId.make("other-run") };
  expect(deriveAccountSessionScope(thread, undefined, [first], [message]).runId).toBe(first.id);
  expect(
    deriveAccountSessionScope(thread, undefined, [first, other], [message]).runId,
  ).toBeUndefined();
  expect(deriveAccountSessionScope(thread, undefined, [first], []).runId).toBeUndefined();
  expect(
    deriveAccountSessionScope(thread, undefined, [{ ...first, status: "completed" }], [message])
      .runId,
  ).toBeUndefined();
});
