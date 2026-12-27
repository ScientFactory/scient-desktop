import { expect, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import {
  EnvironmentId,
  MessageId,
  ProjectId,
  RunId,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ProviderInteractionMode, RuntimeMode } from "@t3tools/contracts/providerPolicy";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ThreadSearch from "../../../orchestration-v2/ThreadSearch.ts";
import * as ScheduledTasks from "../../../scheduledTasks/ScheduledTaskService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { liveThreadShell } from "../../McpToolAccess.testkit.ts";
import * as ThreadHandlers from "./handlers.ts";
import { normalizeAnswerKeys, queueEntry } from "./handlers.ts";
import { ThreadToolkit } from "./tools.ts";
import { formatThreadLink } from "@t3tools/shared/threadLinks";

const callerId = ThreadId.make("thread:thread-tools");
const environmentId = EnvironmentId.make("environment:thread-tools");
const projectId = ProjectId.make("project:mcp-test");
const otherProjectId = ProjectId.make("project:other");
const providerInstanceId = ProviderInstanceId.make("codex");
const task = (targetProjectId: ProjectId): ScheduledTask => ({
  id: ScheduledTaskId.make(`task:${targetProjectId}`),
  title: "Synthetic scheduled task",
  prompt: "Run the synthetic task",
  enabled: true,
  schedule: { type: "interval", everyMs: 60000 },
  projectId: targetProjectId,
  threadId: null,
  sendMode: "queue",
  workspaceStrategy: { type: "root" },
  modelSelection: { instanceId: providerInstanceId, model: "gpt-5" },
  runtimeMode: "full-access",
  interactionMode: "default",
  createdBy: "user",
  creationSource: "web",
  createdAt: "2026-10-08T00:00:00.000Z",
  updatedAt: "2026-10-08T00:00:00.000Z",
  nextRunAt: null,
  lastRunAt: null,
  lastRunStatus: "never",
  lastRunError: null,
  runCount: 0,
});
const tasks = [task(projectId), task(otherProjectId)];
const matches = [projectId, otherProjectId].map((id) => ({
  projectId: id,
  threadId: ThreadId.make(`result:${id}`),
  title: `Thread in ${id}`,
  source: "assistant" as const,
  snippet: id === projectId ? "Caller project result" : "Other project result",
  messageCreatedAt: null,
}));
// T3's search result also names the calling thread, or null for an external client.
const listed = (
  found: ReadonlyArray<(typeof matches)[number]>,
  currentThreadId: ThreadId | null = callerId,
) => ({
  currentThreadId,
  matches: found.map((match) => ({
    ...match,
    link: formatThreadLink({ environmentId, threadId: match.threadId }, match.title),
  })),
});

const makeHarness = Effect.fn("threadTools.makeHarness")(function* (
  input: {
    readonly clientAccess?: McpInvocationContext.McpClientCaller["access"];
    readonly threadModes?: {
      runtimeMode: RuntimeMode;
      interactionMode: ProviderInteractionMode;
    };
  } = {},
) {
  const calls = { list: 0, run: [] as ScheduledTaskId[] };
  const dependencies = Layer.mergeAll(
    NodeCrypto.layer,
    Layer.succeed(McpInvocationContext.McpInvocationContext, {
      environmentId: EnvironmentId.make("environment:thread-tools"),
      requestNamespace: "provider:thread-tools",
      thread:
        input.clientAccess === undefined
          ? { threadId: callerId, providerSessionId: "provider:thread-tools", providerInstanceId }
          : undefined,
      client:
        input.clientAccess === undefined
          ? undefined
          : {
              sessionId: "client:thread-tools",
              label: "Synthetic external client",
              access: input.clientAccess,
            },
      capabilities: new Set(["orchestration" as const]),
      issuedAt: 0,
    }),
    Layer.mock(ThreadManagement.ThreadManagementService)({
      getThreadShell: () => Effect.succeed(liveThreadShell(callerId, input.threadModes)),
    }),
    Layer.mock(ScheduledTasks.ScheduledTaskService)({
      list: () =>
        Effect.sync(() => {
          calls.list++;
          return { tasks };
        }),
      runNow: ({ id }) =>
        Effect.sync(() => {
          calls.run.push(id);
          const scheduled = tasks.find((entry) => entry.id === id)!;
          return {
            task: { ...scheduled, runCount: 1, lastRunStatus: "running" as const },
            threadId: null,
          };
        }),
    }),
    Layer.mock(ThreadSearch.ThreadSearch)({
      // The service applies the project filter in its query, as searchThreads does.
      searchThreads: (query) =>
        Effect.sync(() => {
          return {
            matches:
              query.projectId === undefined
                ? matches
                : matches.filter((match) => match.projectId === query.projectId),
          };
        }),
    }),
  );
  const toolkit = yield* ThreadToolkit.pipe(
    Effect.provide(
      McpToolAccess.HandlersLayer.layer(ThreadHandlers.layer).pipe(Layer.provide(dependencies)),
    ),
  );
  const run = (taskId: ScheduledTaskId) =>
    toolkit.handle("run_scheduled_task_now", { taskId }).pipe(
      Stream.unwrap,
      Stream.runCollect,
      Effect.map((responses) => responses.at(-1)?.result),
      Effect.provide(dependencies),
    );
  const search = (targetProjectId?: ProjectId) =>
    toolkit
      .handle("scient_thread_search", {
        query: "result",
        ...(targetProjectId === undefined ? {} : { projectId: targetProjectId }),
      })
      .pipe(
        Stream.unwrap,
        Stream.runCollect,
        Effect.map((responses) => responses.at(-1)?.result),
        Effect.provide(dependencies),
      );
  return { calls, run, search };
});

it.effect.each([
  { runtimeMode: "approval-required" as const, interactionMode: "default" as const },
  { runtimeMode: "full-access" as const, interactionMode: "plan" as const },
])(
  "refuses scheduled execution while the thread is in $runtimeMode/$interactionMode",
  (threadModes) =>
    Effect.gen(function* () {
      const { calls, run } = yield* makeHarness({ threadModes });
      expect(yield* run(tasks[0]!.id)).toMatchObject({ code: "capability_denied" });
      expect(calls.list).toBe(0);
      expect(calls.run).toEqual([]);
    }),
);

it.effect("runs tasks in the calling thread's project and in other projects", () =>
  Effect.gen(function* () {
    const { calls, run } = yield* makeHarness();
    for (const { id } of tasks) expect(yield* run(id)).toMatchObject({ taskId: id, runCount: 1 });
    expect(calls.run).toEqual(tasks.map(({ id }) => id));
  }),
);

it.effect("searches the calling thread's project first and any project it names", () =>
  Effect.gen(function* () {
    const { search } = yield* makeHarness();
    expect(yield* search()).toEqual(listed([matches[0]!]));
    expect(yield* search(projectId)).toEqual(listed([matches[0]!]));
    expect(yield* search(otherProjectId)).toEqual(listed([matches[1]!]));
  }),
);

it.effect(
  "keeps global and explicitly targeted searches available to external read-only clients",
  () =>
    Effect.gen(function* () {
      const { search } = yield* makeHarness({ clientAccess: "read-only" });
      expect(yield* search()).toEqual(listed(matches, null));
      expect(yield* search(otherProjectId)).toEqual(listed([matches[1]!], null));
    }),
);

it.effect("lets an external Full-access client run a task without a calling project", () =>
  Effect.gen(function* () {
    const { calls, run } = yield* makeHarness({ clientAccess: "full-access" });
    expect(yield* run(tasks[1]!.id)).toMatchObject({ taskId: tasks[1]!.id, runCount: 1 });
    expect(calls.run).toEqual([tasks[1]!.id]);
  }),
);

it.effect.each(["read-only", "approval-required"] as const)(
  "refuses scheduled execution by an external %s client before reading tasks",
  (clientAccess) =>
    Effect.gen(function* () {
      const { calls, run } = yield* makeHarness({ clientAccess });
      expect(yield* run(tasks[1]!.id)).toMatchObject({ code: "capability_denied" });
      expect(calls.list).toBe(0);
      expect(calls.run).toEqual([]);
    }),
);

it("queueEntry cuts queued text at a whole grapheme", () => {
  const runId = RunId.make("run-1");
  const entry = (text: string) =>
    queueEntry(
      {
        runs: [{ id: runId, status: "queued", userMessageId: MessageId.make("message-1") }],
        messages: [{ id: MessageId.make("message-1"), text }],
      } as unknown as Pick<OrchestrationV2ThreadProjection, "runs" | "messages">,
      runId,
      1000,
    );

  expect(entry(`${"a".repeat(999)}🇺🇸`)).toMatchObject({ text: "a".repeat(999), truncated: true });
  expect(entry(`${"a".repeat(999)}ကါ`)).toMatchObject({ text: "a".repeat(999), truncated: true });
  expect(entry("a".repeat(1000))).toMatchObject({ text: "a".repeat(1000), truncated: false });
});

it("normalizeAnswerKeys unwraps a quoted key only when it uniquely matches a question id", () => {
  expect(normalizeAnswerKeys({ '"0"': "Allow" }, new Set(["0"]))).toEqual({ "0": "Allow" });

  const withQuotes = 'Should I update "fs_backend.py"?';
  expect(
    normalizeAnswerKeys({ [JSON.stringify(withQuotes)]: "Yes" }, new Set([withQuotes])),
  ).toEqual({ [withQuotes]: "Yes" });
  expect(normalizeAnswerKeys({ [`"${withQuotes}"`]: "Yes" }, new Set([withQuotes]))).toEqual({
    [withQuotes]: "Yes",
  });

  for (const [answers, ids] of [
    [{ '"0"': "Literal" }, ['"0"']],
    [{ "0": "Direct", '"0"': "Quoted" }, ["0"]],
    [{ '"a\\"b"': "First", '"a"b"': "Second" }, ['a"b']],
    [{ '"99"': "Unknown" }, ["0"]],
  ] as const) {
    expect(normalizeAnswerKeys(answers, new Set(ids))).toBe(answers);
  }
});
