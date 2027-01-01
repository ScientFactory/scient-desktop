import {
  EnvironmentId,
  MessageId,
  NodeId,
  RunId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2Run,
  OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import * as Cause from "effect/Cause";
import type { ComponentProps } from "react";
import { createRef } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

import { makeThreadProjectionFixture } from "../../test-fixtures";

const state = vi.hoisted(() => ({
  projection: null as unknown,
  shell: null as unknown,
  command: vi.fn<(input: unknown) => Promise<unknown>>(),
}));

vi.mock(import("../../state/entities"), async (importOriginal) => ({
  ...(await importOriginal()),
  useThreadProjection: (() => state.projection) as never,
  // The queue control reads the quiet structure, which never changes while text streams.
  useQuietThreadProjection: (() => state.projection) as never,
  useThreadShell: (() => state.shell) as never,
}));
vi.mock(import("../../state/use-atom-command"), async (importOriginal) => ({
  ...(await importOriginal()),
  useAtomCommand: (() => state.command) as never,
}));
vi.mock(import("../../assets/assetUrls"), async (importOriginal) => ({
  ...(await importOriginal()),
  useAssetUrls: ((_environmentId: never, resources: ReadonlyArray<unknown>) =>
    resources.map(() => null)) as never,
}));

import { act, render } from "../../../test/render";
import { QueuedRunsControl, type QueuedRunsControlHandle } from "./QueuedRunsControl";

const base = makeThreadProjectionFixture();

function setup(projection: OrchestrationV2ThreadProjection, shell: unknown = null) {
  state.projection = { projection };
  state.shell = shell;
  state.command.mockReset().mockResolvedValue({ _tag: "Success", value: undefined });
}

const props = {
  canOperateThread: true,
  environmentId: EnvironmentId.make("environment:test"),
  threadId: base.thread.id,
  optimisticMessages: [],
  editingRunId: null,
  editBlockedReason: null,
  onEditQueuedRun: () => undefined,
  onCancelEdit: () => undefined,
  timestampFormat: "locale",
  onOpenThread: () => undefined,
  onImageExpand: () => undefined,
} satisfies ComponentProps<typeof QueuedRunsControl>;

function queuedRun(ordinal: number, held: boolean): OrchestrationV2Run {
  return {
    id: RunId.make(`run-${ordinal}`),
    threadId: base.thread.id,
    ordinal,
    providerInstanceId: base.thread.providerInstanceId,
    modelSelection: base.thread.modelSelection,
    providerThreadId: null,
    userMessageId: MessageId.make(`message-${ordinal}`),
    rootNodeId: null,
    activeAttemptId: null,
    status: "queued",
    queueHeld: held,
    queuePosition: ordinal,
    requestedAt: base.updatedAt,
    startedAt: null,
    completedAt: null,
    checkpointId: null,
    contextHandoffId: null,
  };
}

/** A held queue on an idle thread. */
function heldQueue(input: {
  readonly turnItems?: OrchestrationV2ThreadProjection["turnItems"];
}): OrchestrationV2ThreadProjection {
  const runs = [queuedRun(2, true), queuedRun(3, true)];
  return {
    ...base,
    runs,
    messages: runs.map((run) => ({
      id: run.userMessageId,
      threadId: base.thread.id,
      runId: run.id,
      nodeId: null,
      role: "user" as const,
      text: `Message ${run.ordinal}`,
      attachments: [],
      streaming: false,
      createdBy: "user" as const,
      creationSource: "web" as const,
      createdAt: base.updatedAt,
      updatedAt: base.updatedAt,
    })),
    turnItems: input.turnItems ?? [],
  };
}

const errorItem = (runId: RunId, code: string, nodeId: NodeId | null = null) =>
  ({
    id: TurnItemId.make(`error-${runId}`),
    type: "error",
    threadId: base.thread.id,
    runId,
    nodeId,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status: "failed",
    title: "Error",
    startedAt: base.updatedAt,
    completedAt: base.updatedAt,
    updatedAt: base.updatedAt,
    failure: { class: code, message: "Failed.", code, retryable: null },
  }) as OrchestrationV2ThreadProjection["turnItems"][number];

describe("held queue Send now", () => {
  it("sends the head from the shortcut once, ignoring key repeats", async () => {
    setup(heldQueue({}));
    const ref = createRef<QueuedRunsControlHandle>();
    await using _screen = await render(<QueuedRunsControl {...props} ref={ref} />);
    expect(ref.current?.steerNext(true)).toBe(true);
    expect(state.command).not.toHaveBeenCalled();
    await act(async () => {
      expect(ref.current?.steerNext(false)).toBe(true);
      expect(ref.current?.steerNext(false)).toBe(true);
    });
    expect(state.command).toHaveBeenCalledExactlyOnceWith({
      environmentId: props.environmentId,
      input: { threadId: props.threadId, runId: RunId.make("run-2") },
    });
  });
});

it("keeps pending sends and late failures with the originating machine's queue", async () => {
  setup(heldQueue({}));
  const first = Promise.withResolvers<unknown>();
  const second = Promise.withResolvers<unknown>();
  state.command.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  const ref = createRef<QueuedRunsControlHandle>();
  await using screen = await render(<QueuedRunsControl {...props} ref={ref} />);
  const send = () =>
    act(async () => {
      expect(ref.current?.steerNext(false)).toBe(true);
    });
  await send();
  const other = { ...props, environmentId: EnvironmentId.make("environment:other") };
  await screen.rerender(<QueuedRunsControl {...other} ref={ref} />);
  await send();
  expect(state.command).toHaveBeenCalledTimes(2);
  await act(async () =>
    first.resolve({ _tag: "Failure", cause: Cause.fail(new Error("First queue failed")) }),
  );
  expect(screen.container.querySelector('[role="alert"]')).toBeNull();
  await send();
  expect(state.command).toHaveBeenCalledTimes(2);
  await screen.rerender(<QueuedRunsControl {...props} ref={ref} />);
  expect(screen.getByRole("alert").element().textContent).toContain("First queue failed");
  await act(async () => second.resolve({ _tag: "Success", value: undefined }));
});

it("shows a failed start with Retry, keeps the row, and retries that message", async () => {
  setup(heldQueue({ turnItems: [errorItem(RunId.make("run-2"), "queued_start_failed")] }));
  await using screen = await render(<QueuedRunsControl {...props} />);
  expect(screen.getByRole("alert").element().textContent).toContain(
    "The queued message could not start.",
  );
  expect(screen.getByRole("listitem").elements()).toHaveLength(2);
  await screen.getByRole("button", { name: "Retry" }).click();
  expect(state.command).toHaveBeenCalledExactlyOnceWith({
    environmentId: props.environmentId,
    input: { threadId: props.threadId, runId: RunId.make("run-2") },
  });
});

it("shows no notice when a queue command is interrupted", async () => {
  setup(heldQueue({}));
  const settled = Promise.withResolvers<unknown>();
  state.command.mockReturnValue(settled.promise);
  await using screen = await render(<QueuedRunsControl {...props} />);
  const removeButton = screen
    .getByRole("button", { name: "Remove queued message", exact: true })
    .first();
  await removeButton.click();
  await vi.waitFor(() => expect(removeButton.element()).toBeDisabled());
  settled.resolve({ _tag: "Failure", cause: Cause.interrupt() });
  await vi.waitFor(() => expect(removeButton.element()).toBeEnabled());
  expect(screen.container.querySelector('[role="alert"]')).toBeNull();
});

it("steers the head into the running turn, and edits the latest message unless an edit is open", async () => {
  const running: OrchestrationV2Run = {
    ...queuedRun(1, false),
    id: RunId.make("active"),
    status: "running",
    queueHeld: undefined,
    queuePosition: undefined,
    activeAttemptId: "attempt" as never,
    startedAt: base.updatedAt,
  } as OrchestrationV2Run;
  const queue = heldQueue({});
  setup({
    ...queue,
    runs: [running, ...queue.runs.map((run) => ({ ...run, queueHeld: false }))],
    providerTurns: [{ runAttemptId: "attempt", status: "running" }] as never,
    providerSessions: [
      {
        providerInstanceId: base.thread.modelSelection.instanceId,
        capabilities: { turns: { supportsActiveSteering: true } },
      },
    ] as never,
  });
  const onEditQueuedRun = vi.fn();
  const ref = createRef<QueuedRunsControlHandle>();
  await using screen = await render(
    <QueuedRunsControl {...props} ref={ref} onEditQueuedRun={onEditQueuedRun} />,
  );
  await act(async () => {
    expect(ref.current?.steerNext(false)).toBe(true);
  });
  expect(state.command).toHaveBeenCalledExactlyOnceWith({
    environmentId: props.environmentId,
    input: { threadId: props.threadId, queuedRunId: RunId.make("run-2"), targetRunId: running.id },
  });
  await act(async () => {
    expect(ref.current?.editLatest(false)).toBe(true);
  });
  expect(onEditQueuedRun).toHaveBeenCalledWith(
    expect.objectContaining({ runId: RunId.make("run-3"), text: "Message 3" }),
  );
  await screen.rerender(
    <QueuedRunsControl
      {...props}
      ref={ref}
      onEditQueuedRun={onEditQueuedRun}
      editingRunId={RunId.make("run-3")}
    />,
  );
  expect(ref.current?.editLatest(false)).toBe(false);
});
