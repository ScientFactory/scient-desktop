import { expect, it } from "@effect/vitest";
import {
  MessageId,
  NodeId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  RunId,
  WhatsAppError,
  WhatsAppToolError,
  WhatsAppTalkCommand,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import { ThreadManagementRunNotFoundError } from "../../orchestration-v2/ThreadManagementService.ts";
import { AnalyticsService } from "../../telemetry/AnalyticsService.ts";
import { makeBridge, TalkState } from "./talkBridge.ts";
import { answerFor, destination, matches, reviewOf, type TalkThreads } from "./talkThreads.ts";
import type { TalkMessage, WhatsAppTalkTransport } from "./talkTransport.ts";

const isState = Schema.is(TalkState);
const decodeState = Schema.decodeUnknownSync(TalkState);
const self = "123@s.whatsapp.net";
const group = "123@g.us";
const shell = (id: string, fields: Partial<OrchestrationV2ThreadShell> = {}) =>
  ({
    id: ThreadId.make(id),
    projectId: ProjectId.make("project-" + id),
    title: "Title " + id,
    providerInstanceId: "codex",
    runtimeMode: "approval-required",
    worktreePath: null,
    lineage: {},
    archivedAt: null,
    deletedAt: null,
    latestRunId: null,
    ...fields,
  }) as OrchestrationV2ThreadShell;

const fixture = Effect.gen(function* () {
  const calls: Array<{ text: string; threadId: string; media?: string | undefined; key: string }> =
    [];
  const messages: TalkMessage[] = [];
  const sent: Array<{ chat: string; text: string; reply?: string | undefined }> = [];
  const started = yield* Deferred.make<void>();
  const data = {
    saved: undefined as TalkState | undefined,
    storeId: "one",
    offline: false,
    fail: false,
    uncertainPart: "",
    expired: false,
    hang: false,
    ready: false,
    badRow: "",
    badRun: "",
    changedGroup: false,
    gone: false,
    result: "Task complete",
    updates: [] as import("./talkUpdates.ts").TalkUpdate[],
    madeGroups: 0,
    madeProjects: 0,
    failedSuggestion: false,
    failReview: false,
    dailyPlans: [] as (string | undefined)[],
    dailyWrites: 0,
    dailyFailure: false,
    dailyPause: false,
    unavailable: "",
    changedPeer: undefined as OrchestrationV2ThreadShell | undefined,
    home: undefined as
      | { projectId: ProjectId; threadId: ThreadId; workspaceRoot: string }
      | undefined,
    shell: shell("a"),
    created: 0,
    groups: 0,
    stops: 0,
  };
  const assistants = new Map<string, OrchestrationV2ThreadShell>();
  const lookup = (id: string) => (id === "a" ? data.shell : (assistants.get(id) ?? shell(id)));
  const select = (id: string): Effect.Effect<OrchestrationV2ThreadShell, WhatsAppError> =>
    id === "deleted" || id === data.unavailable
      ? Effect.fail(new WhatsAppError({ message: "Unavailable" }))
      : Effect.succeed(data.changedPeer?.id === id ? data.changedPeer : lookup(id));
  const threads: TalkThreads = {
    workspace: () => Effect.succeed("/test"),
    shareText: () => Effect.succeed("Shared reply"),
    setup: Effect.succeed({ projects: [], agents: [] }),
    search: () => Effect.succeed({ threads: [], more: false }),
    assistant: (choice, key, dedicated) =>
      Effect.gen(function* () {
        if (dedicated) yield* dedicated;
        data.created++;
        const assistant = shell(key, { runtimeMode: choice.runtimeMode });
        assistants.set(key, assistant);
        return assistant;
      }),
    list: (ids) =>
      Effect.succeed(
        ids.map((id) => ({
          projectId: ProjectId.make("project-" + id),
          id: ThreadId.make(id),
          title: id,
          review: reviewOf(lookup(id)),
          project: "Project " + id,
          agent: "a",
          permissions: lookup(id).runtimeMode,
        })),
      ),
    select,
    current: (target) =>
      select(target.threadId).pipe(
        Effect.filterOrFail(
          (s) => matches(target, s),
          () => new WhatsAppError({ message: "changed" }),
        ),
      ),
    create: (target, key) => {
      if (data.home) assistants.set(key, shell(key, { projectId: target.projectId }));
      return select(key);
    },
    stop: () =>
      Effect.sync(() => {
        data.stops++;
        return "Stop requested.";
      }),
    send: (target, key, text, media, _active, context) =>
      Effect.sync(() => {
        calls.push({
          threadId: target.threadId,
          key,
          text,
          media: media?.media,
          ...(context ? { context } : {}),
        });
        return RunId.make(key);
      }),
    delegationStatus: () => Effect.succeed(new Map()),
    memoryRequests: (_target, ids) =>
      Effect.succeed(new Map(ids.map((id) => [id, calls.find((c) => c.key === id)?.text]))),
    followUpContext: (_target, runId, pending) =>
      Effect.succeed({
        request: calls.find((c) => c.key === runId)?.text,
        answer: pending ? undefined : data.result,
      }),
    answer: (_target, runId) =>
      runId === data.badRun
        ? Effect.fail(new ThreadManagementRunNotFoundError({ threadId: _target.threadId, runId }))
        : Effect.succeed(data.ready ? { runId, text: data.result } : undefined),
  };
  const transport: WhatsAppTalkTransport = {
    selfChat: () => Effect.succeed(self),
    privateGroups: () =>
      Effect.sync(() => {
        data.groups++;
        return [{ chat: group, name: "Solo" }];
      }),
    checkpoint: () => Effect.succeed({ storeId: data.storeId, checkpoint: "start" }),
    changes: () =>
      data.expired
        ? Effect.fail(new WhatsAppToolError({ code: "invalid-input", message: "expired" }))
        : Effect.succeed({
            storeId: data.storeId,
            checkpoint: "now",
            hasMore: false,
            changes: messages,
          }),
    message: (chat, id) =>
      id === data.badRow
        ? Effect.fail(
            new WhatsAppToolError({
              code: data.changedGroup ? "invalid-input" : "failed",
              message: "unavailable",
            }),
          )
        : Effect.succeed(messages.find((m) => m.id === id && m.chat === chat)),
    sendChat: (chat, text, reply) => transport.send(chat, text, reply),
    sendFile: (chat, file, _caption, reply) => transport.send(chat, "file " + file, reply),
    chatInfo: (chat) =>
      Effect.succeed({ name: "Chat " + chat, unavailable: data.gone && chat === group }),
    send: (chat, text, reply) =>
      data.offline || data.fail || (data.uncertainPart && text.includes(data.uncertainPart))
        ? Effect.fail(
            new WhatsAppToolError({
              code: data.offline
                ? "not-connected"
                : data.uncertainPart
                  ? "send-uncertain"
                  : "failed",
              message: "send failed",
            }),
          )
        : Effect.sync(() => {
            sent.push({ chat, text, reply });
            return "s" + sent.length;
          }),
    quote: (request) =>
      request.quotedId === "missing"
        ? Effect.fail(new WhatsAppToolError({ code: "invalid-input", message: "missing quote" }))
        : Effect.succeed({
            text: "Quoted reference",
            media: {
              bytes: new Uint8Array([1]),
              filename: "notes.pdf",
              mimeType: "application/pdf",
              media: "document",
            },
          }),
    download: () =>
      data.hang
        ? Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never))
        : Effect.succeed({ bytes: new Uint8Array([1]), filename: "note", mimeType: "audio/ogg" }),
  };
  const reviews: string[][] = [];
  const writes: string[] = [];
  const memoryStart = yield* Deferred.make<void>();
  const finishReview = yield* Deferred.make<void>();
  const build = () =>
    makeBridge({
      maintenance: {
        prepare: (_root, _model, digest) =>
          Effect.gen(function* () {
            data.dailyPlans.push(digest);
            yield* Deferred.succeed(memoryStart, undefined);
            if (data.dailyPause) yield* Deferred.await(finishReview);
            if (data.dailyFailure) return yield* new WhatsAppError({ message: "unavailable" });
            return { updates: [], writes: [], digest: "fingerprint" };
          }),
        publish: () =>
          Effect.sync(() => {
            data.dailyWrites++;
          }),
      },
      memory: {
        read: () => Effect.succeed([]),
        context: () => Effect.succeed("Scoped notes"),
        command: (_id, cmd) =>
          Effect.succeed({
            message: "Private notes",
            change:
              cmd.action === "memory" || cmd.value === "missing"
                ? undefined
                : cmd.action === "forget"
                  ? ("forgotten" as const)
                  : ("saved" as const),
          }),
        review: (_id, requests) =>
          Effect.gen(function* () {
            reviews.push(requests.map((r) => r.request));
            yield* Deferred.succeed(memoryStart, undefined);
            yield* Deferred.await(finishReview);
            if (data.failReview) return yield* Effect.die("Review failed");
            return [];
          }),
        write: (id) =>
          Effect.sync(() => {
            writes.push(id);
          }),
      },
      updates: (_ids, after, limit) =>
        Effect.succeed(data.updates.filter((u) => u.at > after).slice(0, limit)),
      followUp: (_shell, _cwd, previous, text) =>
        Effect.succeed(
          text === "Cheaper?" ||
            (previous.request === "Are you there?" &&
              previous.answer === "Yes, I'm here." &&
              text === "תוכל לסכם את הדוח?") ||
            (previous.request === "Compare these results" &&
              previous.answer === undefined &&
              text === "Include the percentages."),
        ),
      outbox: (_root, path) =>
        Effect.succeed(path === "outbox/file.pdf" ? "/test/" + path : undefined),
      home: {
        upgrade: () => Effect.void,
        lookup: () =>
          data.failedSuggestion
            ? Effect.fail(new WhatsAppError({ message: "stale" }))
            : Effect.succeed(data.home),
        ensure: () =>
          Effect.sync(() => {
            data.madeProjects++;
            return ProjectId.make("project");
          }),
        remember: (_self, projectId, threadId) =>
          Effect.sync(() => {
            data.home = { projectId, threadId, workspaceRoot: "/test" };
            return undefined;
          }),
      },
      transport,
      createGroup: Effect.sync(() => {
        data.madeGroups++;
        return { chat: group, name: "Scient 3" };
      }),
      threads,
      status: Effect.succeed({
        state: { _tag: "Linked", connection: "connected", account: "+123" },
        deviceName: "test",
        platformSupported: true,
      }),
      initial: data.saved,
      persist: (value) =>
        Effect.sync(() => {
          if (value) expect(isState(value)).toBe(true);
          data.saved = value;
        }),
    });
  const bridge = yield* build();
  const test = (chat = "self", anywhere = false) =>
    bridge.command({ action: "test", chat, anywhere });
  const enable = (
    chat = "self",
    notify = false,
    code = sent[0]?.text.match(/\d{6}/u)?.[0] ?? "",
    anywhere = false,
  ) =>
    bridge.command({
      action: "enable",
      anywhere,
      chat,
      code,
      threadIds: ["a", "b"],
      reviews: [reviewOf(shell("a")), reviewOf(shell("b"))],
      notify,
    });
  const setup = Effect.fn("setup")(function* (chat = "self", notify = false) {
    yield* test(chat);
    yield* enable(chat, notify);
    yield* TestClock.adjust("2 seconds");
  });
  const add = (text: string, fields: Partial<TalkMessage> = {}) =>
    messages.push({ text, chat: self, id: "m" + messages.length, at: 2000, ...fields });
  const setupGroup = Effect.gen(function* () {
    yield* bridge.command({
      action: "test",
      chat: group,
      anywhere: true,
    });
    yield* bridge.command({
      action: "enable",
      chat: group,
      anywhere: true,
      code: sent[0]?.text.match(/\d{6}/u)?.[0] ?? "",
      threadIds: ["a"],
      reviews: [reviewOf(shell("a"))],
      notify: true,
    });
    yield* TestClock.adjust("2 seconds");
  });
  return {
    reviews,
    writes,
    memoryStart,
    finishReview,
    data,
    calls,
    sent,
    bridge,
    test,
    enable,
    setup,
    add,
    build,
    started,
    setupGroup,
  };
});

it.effect("a single-use code expires and cannot enable a different chat or link", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* f.test();
    expect((yield* Effect.flip(f.enable("self", false, "000000"))).message).toContain("code");
    yield* Effect.flip(f.enable(group));
    f.data.storeId = "two";
    yield* Effect.flip(f.enable());
    yield* TestClock.adjust("6 minutes");
    yield* Effect.flip(f.enable());
    expect(f.data.saved).toBeUndefined();
  }),
);

it.effect(
  "queues fresh addressed instructions once across restart and maps replies to their original project",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      yield* f.setup();
      f.add("my shopping list");
      f.add("@scient old", { at: 0 });
      f.add("@scient other", { chat: group });
      f.add("@scient /use 2");
      f.add("@scient confidential");
      f.add("", { media: "audio", quotedId: "s1" });
      f.add("Scient · echoed", { quotedId: "s1" });
      f.add("✦ *Scient*\nTask complete", { quotedId: "s1" });
      f.add("@scient /stop");
      yield* f.bridge.tick;
      expect(f.data.stops).toBe(1);
      expect(f.calls.map((c) => [c.threadId, c.text, c.media])).toEqual([
        ["b", "confidential", undefined],
        ["a", "", "audio"],
      ]);
      expect(JSON.stringify(f.data.saved)).not.toContain("confidential");
      const restarted = yield* f.build();
      f.data.ready = true;
      yield* restarted.tick;
      yield* restarted.tick;
      expect(f.calls).toHaveLength(2);
      expect(
        f.sent
          .filter((x) => x.text.includes("Task complete"))
          .map((x) => x.reply)
          .sort(),
      ).toEqual(["m4", "m5"]);
      yield* restarted.disable;
      f.add("@scient later");
      yield* restarted.tick;
      expect(f.calls).toHaveLength(2);
      expect(f.data.saved).toBeUndefined();
    }),
);

it.effect("sends the setup code privately and returns group answers and alerts to the group", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* f.setup(group, true);
    f.add("@scient unrelated note");
    f.add("do this", { chat: group });
    f.add("✦ *Scient*\nTask complete", { chat: group });
    f.data.ready = true;
    yield* f.bridge.tick;
    f.data.updates.push({
      threadId: ThreadId.make("a"),
      runId: RunId.make("scheduled"),
      kind: "schedule",
      at: 1200,
    });
    f.data.shell = shell("a", {
      latestRunId: RunId.make("scheduled"),
      activeRunId: RunId.make("scheduled"),
      latestRunRequestedAt: DateTime.makeUnsafe(1200),
      pendingRuntimeRequest: {
        id: "approval",
      } as OrchestrationV2ThreadShell["pendingRuntimeRequest"],
    });
    yield* f.bridge.tick;
    yield* f.bridge.tick;
    expect(f.calls.map((c) => c.text)).toEqual(["do this"]);
    expect(f.sent).toHaveLength(4);
    expect(f.sent.map((s) => s.chat)).toEqual([self, group, group, group]);
    expect(f.sent[1]?.reply).toBe("m1");
    expect(f.sent[1]?.text).toBe("✦ *Scient*\nTask complete");
    expect(f.sent[2]?.text).toContain("approval");
    f.data.shell = shell("a", {
      latestRunId: RunId.make("old"),
      latestRunRequestedAt: DateTime.makeUnsafe(-5000),
    });
    yield* f.bridge.tick;
    expect(f.sent).toHaveLength(4);
  }),
);

it.effect("retries definite offline failures but never duplicates an uncertain delivery", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* f.setup();
    f.add("@scient job");
    f.data.ready = true;
    f.data.offline = true;
    yield* f.bridge.tick;
    expect(f.data.saved?.jobs).toHaveLength(1);
    f.data.offline = false;
    yield* f.bridge.tick;
    expect(f.sent).toHaveLength(2);
    f.add("@scient job 2");
    f.data.fail = true;
    yield* f.bridge.tick;
    f.data.fail = false;
    yield* f.bridge.tick;
    expect(f.sent).toHaveLength(2);
    expect(f.data.saved?.problem).toContain("confirm");
    f.add("@scient /status");
    yield* f.bridge.tick;
    expect(f.data.saved?.problem).toBeUndefined();
  }),
);

it.effect(
  "refuses permission drift, allows switching away and disarms after an invalid checkpoint",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      yield* f.setup();
      f.data.shell = shell("a", { runtimeMode: "full-access" });
      f.add("@scient /threads");
      yield* f.bridge.tick;
      expect(f.sent.at(-1)?.text).toContain("Use /use 2 to switch.");
      f.add("@scient rejected");
      f.add("@scient /use 2");
      f.add("@scient /new Study");
      f.add("@scient accepted");
      yield* f.bridge.tick;
      expect(f.calls.map((c) => c.text)).toEqual(["accepted"]);
      expect(f.data.saved?.routes).toHaveLength(3);
      f.data.expired = true;
      yield* f.bridge.tick;
      expect(f.data.saved).toBeUndefined();
    }),
);

it.effect("turning off interrupts a stalled media request before it can start a run", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* f.setup();
    f.data.hang = true;
    f.add("@scient file", { media: "document" });
    const work = yield* Effect.forkChild(f.bridge.tick);
    yield* Deferred.await(f.started);
    yield* f.bridge.command({ action: "disable" });
    yield* Fiber.join(work);
    expect(f.calls).toEqual([]);
    expect(f.data.saved).toBeUndefined();
  }),
);

it("selects only a completed root answer from the requested run", () => {
  const run = { id: RunId.make("r"), rootNodeId: "root" } as Parameters<typeof answerFor>[0];
  const base = {
    runId: run.id,
    nodeId: "root",
    type: "assistant_message",
    status: "completed",
    phase: "final_answer",
    text: "correct",
  };
  const items = [
    base,
    ...[
      { nodeId: "child" },
      { runId: "later" },
      { phase: "commentary" },
      { delivery: "async" },
      { streaming: true },
    ].map((row) => ({ ...base, ...row, text: "other" })),
  ] as OrchestrationV2TurnItem[];
  expect(answerFor(run, items, [])).toBe("correct");
  expect(answerFor(run, items.slice(1), [])).toBeUndefined();
  expect(matches(destination(shell("a")), shell("a", { worktreePath: "elsewhere" }))).toBe(false);
});

it("delivers a Codex final answer only from a completed direct assistant node", () => {
  const run = { id: RunId.make("r"), rootNodeId: NodeId.make("root") };
  const direct = {
    id: NodeId.make("codex"),
    runId: run.id,
    rootNodeId: run.rootNodeId,
    parentNodeId: run.rootNodeId,
    kind: "assistant_message",
    status: "completed",
  } as const;
  const nodes = [
    direct,
    { ...direct, id: NodeId.make("nested"), parentNodeId: NodeId.make("subagent") },
    { ...direct, id: NodeId.make("wrong-run"), runId: RunId.make("other") },
    { ...direct, id: NodeId.make("wrong-root"), rootNodeId: NodeId.make("other") },
    { ...direct, id: NodeId.make("tool"), kind: "tool_call" },
    { ...direct, id: NodeId.make("unfinished"), status: "running" },
  ] as const;
  const items = nodes.map(({ id }) => ({
    type: "assistant_message",
    runId: run.id,
    nodeId: id,
    phase: "final_answer",
    status: "completed",
    text: id === "codex" ? "18%" : "excluded",
  })) as OrchestrationV2TurnItem[];
  expect(answerFor(run, items, nodes)).toBe("18%");
  expect(answerFor(run, items.slice(1), nodes)).toBeUndefined();
});

it("uses the last phase-less answer but never progress before more work", () => {
  const run = { id: RunId.make("r"), rootNodeId: NodeId.make("root") };
  const nodes = ["progress", "tool", "answer"].map((id) => ({
    id: NodeId.make(id),
    runId: run.id,
    rootNodeId: run.rootNodeId,
    parentNodeId: run.rootNodeId,
    kind: id === "tool" ? ("tool_call" as const) : ("assistant_message" as const),
    status: "completed" as const,
  }));
  const items = ["progress", "answer"].map((text) => ({
    type: "assistant_message",
    runId: run.id,
    nodeId: NodeId.make(text),
    status: "completed",
    text,
  })) as OrchestrationV2TurnItem[];
  expect(answerFor(run, items, nodes)).toBe("answer");
  for (const kind of ["tool_call", "subagent", "approval_request", "user_input_request"] as const) {
    expect(answerFor(run, items.slice(0, 1), [nodes[0]!, { ...nodes[1]!, kind }])).toBeUndefined();
  }
});

it.effect("keeps later parts without repeating an unconfirmed part", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* f.setupGroup;
    f.add("Write a report", { chat: group });
    f.data.ready = true;
    f.data.result = "A".repeat(4000) + "B".repeat(4000) + "Last part";
    f.data.uncertainPart = "BBBB";
    yield* f.bridge.tick;
    expect(f.data.saved?.problem).toContain("confirm");
    f.data.uncertainPart = "";
    yield* (yield* f.build()).tick;
    expect(f.sent.slice(1).map((x) => x.text.slice(-9))).toEqual(["AAAAAAAAA", "Last part"]);
  }),
);

it.effect("warns when a desktop share is unconfirmed", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* f.setupGroup;
    f.data.uncertainPart = "Shared reply";
    const error = yield* Effect.flip(
      f.bridge.command({
        action: "share",
        chat: group,
        threadId: ThreadId.make("a"),
        messageId: MessageId.make("reply"),
      }),
    );
    expect(error.message).toContain("confirm delivery");
  }),
);

it.effect("throttles a verification code that might have been delivered", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    f.data.uncertainPart = "Enter ";
    yield* Effect.flip(f.test());
    f.data.uncertainPart = "";
    expect((yield* Effect.flip(f.test())).message).toContain("Wait");
    yield* TestClock.adjust("15 seconds");
    yield* f.test();
    expect(f.sent).toHaveLength(1);
  }),
);

it.effect("preserves punctuation separated from a leading tag by whitespace", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* f.setup();
    const requests = ["./deploy.sh failed", ".env is missing", "?"];
    for (const request of requests) f.add("@scient " + request);
    yield* f.bridge.tick;
    expect(f.calls.map((c) => c.text)).toEqual(requests);
  }),
);

it.effect("keeps mentions inside the body of a dedicated group message", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* f.setupGroup;
    const text = "Tell Dana about the @scient feature";
    f.add(text, { chat: group });
    yield* f.bridge.tick;
    expect(f.calls.map((c) => c.text)).toEqual([text]);
  }),
);

it.effect("handles punctuation, formatting and a tag alone on a quoted document", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* f.setupGroup;
    f.add("@scient, what time?", { chat: family });
    f.add("hi (@scient)", { chat: family });
    f.add("*@scient*\u200f hello", { chat: family });
    f.add("@scient", { chat: family, quotedId: "doc" });
    yield* f.bridge.tick;
    expect(f.calls.map((x) => x.text)).toEqual([
      "what time?",
      "hi",
      "hello",
      expect.stringContaining("Quoted reference"),
    ]);
    expect(f.calls.at(-1)?.media).toBe("document");
  }),
);

it.effect("skips unreadable records without disabling a dedicated group", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* f.setup(group);
    f.data.badRow = "m0";
    f.add("stale roster", { chat: group });
    f.add("fresh", { chat: group });
    yield* f.bridge.tick;
    yield* f.bridge.tick;
    expect(f.calls).toHaveLength(0);
    yield* f.bridge.tick;
    expect(f.calls.map((c) => c.text)).toEqual(["fresh"]);
    expect(f.data.saved?.problem).toContain("Couldn’t read a WhatsApp message");
    f.data.changedGroup = true;
    f.data.badRow = "m2";
    f.add("new member", { chat: group });
    yield* f.bridge.tick;
    expect(f.data.saved?.chat).toBe(group);
  }),
);

it.effect("reports late requests once and keeps processing later jobs after a broken run", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* f.setup();
    yield* TestClock.adjust("25 hours");
    f.add("@scient late");
    f.add("@scient also late");
    f.add("@scient broken", { at: 90_002_000 });
    f.add("@scient good", { at: 90_002_000 });
    yield* f.bridge.tick;
    expect(f.sent.filter((row) => row.text.includes("skipped"))).toHaveLength(1);
    expect(f.calls.map((c) => c.text)).toEqual(["broken", "good"]);
    f.data.badRun = f.calls[0]!.key;
    f.data.ready = true;
    yield* f.bridge.tick;
    yield* f.bridge.tick;
    yield* f.bridge.tick;
    yield* f.bridge.tick;
    expect(f.sent.at(-1)?.reply).toBe("m3");
    expect(f.data.saved?.jobs).toEqual([]);
  }),
);

it.effect("only discovers groups on request and creates an assistant after proof", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    for (const action of ["inspect", "setup"] as const) {
      const status = yield* f.bridge.command({ action });
      expect(status.threads).toEqual([]);
      expect(status.chats).toHaveLength(1);
    }
    expect(f.data.groups).toBe(0);
    expect((yield* f.bridge.command({ action: "groups" })).chats).toHaveLength(2);
    expect(f.data.groups).toBe(1);
    yield* f.test();
    const enable = (code: string) =>
      f.bridge.command({
        action: "enable",
        chat: "self",
        code,
        threadIds: [],
        reviews: [],
        assistant: {
          projectId: null,
          agentId: "agent",
          model: "model",
          runtimeMode: "full-access",
        },
        notify: false,
      });
    yield* Effect.flip(enable("000000"));
    expect(f.data.created).toBe(0);
    expect(f.data.madeProjects).toBe(0);
    const code = f.sent[0]?.text.match(/\d{6}/u)?.[0] ?? "";
    const status = yield* enable(code);
    expect(status.threadIds).toHaveLength(1);
    expect(f.data.saved?.routes[0]?.permissions).toBe("full-access");
    yield* Effect.flip(enable(code));
    expect(f.data.created).toBe(1);
    yield* TestClock.adjust("2 seconds");
    f.add("@scient Continue my analysis");
    yield* f.bridge.tick;
    expect(f.calls[0]?.threadId).toBe(status.threadIds[0]);
    expect(f.data.madeProjects).toBe(1);
    yield* f.bridge.disable;
    const again = yield* f.bridge.command({ action: "setup" });
    expect(again.suggestedThreadId).toBe(status.threadIds[0]);
    expect(again.threadIds).toEqual([]);
    expect(f.data.created).toBe(1);
  }),
);

it.effect("rejects a permission increase between picking and confirming", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* f.test();
    f.data.shell = shell("a", { runtimeMode: "full-access" });
    expect((yield* Effect.flip(f.enable())).message).toContain("permissions");
    expect(f.data.saved).toBeUndefined();
  }),
);
it.effect("keeps pending answers and quote routing for unchanged conversations", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* f.setup();
    f.add("@scient pending");
    yield* f.bridge.tick;
    yield* TestClock.adjust("16 seconds");
    yield* f.test();
    yield* f.enable("self", true, f.sent.at(-1)?.text.match(/\d{6}/u)?.[0]);
    expect(f.data.saved?.jobs).toHaveLength(1);
    expect(f.data.saved?.sent.some((item) => item.id === "s1")).toBe(true);
    f.data.ready = true;
    yield* f.bridge.tick;
    expect(f.sent.at(-1)?.text).toContain("Task complete");
  }),
);

it.effect("a notifications edit keeps unread instructions on their active conversation", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* f.setup();
    f.add("@scient /use 2");
    yield* f.bridge.tick;
    yield* TestClock.adjust("16 seconds");
    f.add("@scient still here", { at: 17000 });
    yield* f.test();
    yield* f.enable("self", true, f.sent.at(-1)?.text.match(/\d{6}/u)?.[0]);
    yield* f.bridge.tick;
    expect(f.calls.map((c) => [c.threadId, c.text])).toEqual([["b", "still here"]]);
  }),
);

it("requires an explicit full-access mode when creating a new assistant", () => {
  const enable = {
    action: "enable",
    chat: "self",
    code: "123456",
    threadIds: [],
    reviews: [],
    notify: false,
  };
  const assistant = { projectId: "project", agentId: "agent", model: "model" };
  const valid = Schema.is(WhatsAppTalkCommand);
  expect(valid({ ...enable, assistant })).toBe(false);
  expect(valid({ ...enable, assistant: { ...assistant, runtimeMode: "full-access" } })).toBe(true);
  expect(valid({ ...enable, threadIds: ["existing"], reviews: ["review"] })).toBe(true);
});

it.effect("creates the group exactly once after confirmation and keeps other chats separate", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* f.test("new", true);
    yield* Effect.flip(f.enable("new", false, "000000", true));
    expect(f.data.madeGroups).toBe(0);
    expect(f.sent[0]?.chat).toBe(self);
    expect(f.data.saved).toBeUndefined();
    const result = yield* f.enable("new", false, undefined, true);
    expect(result).toMatchObject({ chat: group, enabled: true });
    expect(result.chats).toContainEqual({ id: group, name: "Scient 3" });
    expect(f.data.saved?.groupName).toBe("Scient 3");
    yield* Effect.flip(f.enable("new", false, undefined, true));
    expect(f.data.madeGroups).toBe(1);
    yield* TestClock.adjust("2 seconds");
    f.add("one", { chat: group });
    f.add("@scient two", { chat: "972500000002@s.whatsapp.net" });
    yield* f.bridge.tick;
    const restarted = yield* f.build();
    f.data.ready = true;
    yield* restarted.tick;
    yield* restarted.tick;
    expect(f.sent.map((m) => m.chat)).toEqual([self, group, "972500000002@s.whatsapp.net"]);
    yield* restarted.command({ action: "turnOffOption", chat: group, option: "anywhere" });
    expect(f.data.saved?.anywhere).toBe(false);
    f.add("three", { chat: group });
    f.data.changedGroup = true;
    yield* restarted.tick;
    expect(f.sent.at(-1)?.chat).toBe(group);
    expect(f.sent).toHaveLength(4);
  }),
);

it.effect(
  "binds anywhere to verification, isolates quoted requests and ignores peer switch commands",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      yield* f.test("self", true);
      yield* Effect.flip(f.enable());
      yield* f.enable("self", false, undefined, true);
      const restarted = yield* f.build();
      expect((yield* restarted.command({ action: "inspect" })).anywhere).toBe(true);
      yield* TestClock.adjust("2 seconds");
      const dm = "456@s.whatsapp.net";
      f.add("email hi@scient.org", { chat: group });
      f.add("@scientist wrong", { chat: group });
      f.add("plain reply", { chat: group, quotedId: "s1" });
      f.add("@scient /use 2", { chat: group });
      f.add("@scient summarize", { chat: group, quotedId: "s1", id: "shared" });
      f.add("@SCIENT hi", { chat: dm, id: "shared" });
      f.add("@scient do something", { chat: group, quotedId: "missing" });
      f.add("@scient test", { chat: "status@broadcast" });
      f.add("@scient ignored", { chat: "20@newsletter" });
      f.data.ready = true;
      yield* restarted.tick;
      yield* restarted.tick;
      expect(f.calls).toHaveLength(2);
      expect(f.calls[0]).toMatchObject({
        threadId: f.data.saved?.peers?.find((p) => p.chat === group)?.threadId,
        media: "document",
        text: expect.stringContaining("Quoted reference"),
      });
      expect(f.calls[1]).toMatchObject({
        threadId: f.data.saved?.peers?.find((p) => p.chat === dm)?.threadId,
        text: "hi",
      });
      expect(f.data.saved?.active).toBe("a");
      expect(f.calls[0]?.key).not.toBe(f.calls[1]?.key);
      expect(f.sent.filter((s) => s.text.includes("didn’t start this task"))).toHaveLength(1);
      expect(f.sent.filter((s) => s.text.includes("Task complete"))).toHaveLength(2);
      expect(
        f.sent.filter((s) => s.text.includes("Task complete")).map((s) => [s.chat, s.reply]),
      ).toEqual([
        [group, "shared"],
        [dm, "shared"],
      ]);
    }),
);
it.effect("answers inline group and trailing direct mentions in their original chats", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* f.test("self", true);
    yield* f.enable("self", false, undefined, true);
    const live = yield* f.build();
    yield* TestClock.adjust("2 seconds");
    const dm = "456@s.whatsapp.net";
    f.add("שלום @SCIENT מה השעה?", { chat: group, id: "inline" });
    f.add("Summarize this @scient", { chat: dm, id: "end" });
    f.add("Remember this @scient!", { id: "self-tag" });
    f.add("@scient.", { chat: group });
    f.add("✦ *Scient*", { chat: group, media: "document" });
    f.data.ready = true;
    yield* live.tick;
    yield* live.tick;
    expect(f.calls.map((c) => c.text)).toEqual([
      "שלום מה השעה?",
      "Summarize this",
      "Remember this",
    ]);
    expect(
      f.sent.filter((s) => s.text.includes("Task complete")).map((s) => [s.chat, s.reply]),
    ).toEqual([
      [self, "self-tag"],
      [group, "inline"],
      [dm, "end"],
    ]);
  }),
);

it.effect("never backfills earlier mentions or carries the opt-in across a disable", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* f.setup();
    yield* TestClock.adjust("20 seconds");
    yield* f.test("self", true);
    yield* f.enable("self", false, f.sent.at(-1)?.text.match(/\d{6}/u)?.[0], true);
    f.add("@scient before", { chat: group, at: 15000 });
    yield* f.bridge.tick;
    expect(f.calls).toHaveLength(0);
    yield* f.bridge.disable;
    expect((yield* f.bridge.command({ action: "inspect" })).anywhere).toBe(false);
  }),
);

it.effect(
  "delivers two cross-project completions between checks once, in order in the originating chat",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      yield* f.setup(group, true);
      f.data.ready = true;
      for (const id of ["first", "second"])
        f.data.updates.push({
          threadId: ThreadId.make("a"),
          runId: RunId.make(id),
          kind: "completion",
          at: 1200,
        });
      f.data.shell = shell("a", {
        latestRunId: RunId.make("second"),
        latestRunRequestedAt: DateTime.makeUnsafe(1200),
      });
      yield* f.bridge.tick;
      yield* f.bridge.tick;
      yield* f.bridge.tick;
      expect(f.data.saved?.answered).toEqual(["first", "second"]);
      expect(f.sent.map((row) => row.chat)).toEqual([self, group, group]);
    }),
);

it.effect("a failed assistant lookup still lets the owner customize setup", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    f.data.failedSuggestion = true;
    const setup = yield* f.bridge.command({ action: "setup" });
    expect(setup.enabled).toBe(false);
    expect(setup.suggestedThreadId).toBeUndefined();
    expect(setup.chats[0]?.id).toBe("self");
    expect(f.data.madeProjects).toBe(0);
  }),
);

const family = "321@g.us";
const dm = "456@s.whatsapp.net";

it.effect("keeps the peer's thread, new settings and pending replies after a desktop change", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* f.setupGroup;
    f.add("@scient First", { chat: family });
    yield* f.bridge.tick;
    const id = f.calls[0]!.threadId;
    f.data.changedPeer = shell(id, {
      runtimeMode: "full-access",
      providerInstanceId: ProviderInstanceId.make("claude"),
    });
    yield* f.bridge.tick;
    expect(f.data.saved?.peers?.[0]).toMatchObject({ threadId: id, provider: "claude" });
    expect(f.data.saved?.jobs).toHaveLength(1);
    f.data.changedPeer = shell(id, { runtimeMode: "approval-required" });
    f.data.ready = true;
    f.add("@scient Continue", { chat: family });
    yield* f.bridge.tick;
    expect(f.calls.map((c) => c.threadId)).toEqual([id, id]);
    expect(f.data.saved?.peers?.[0]).toMatchObject({
      threadId: id,
      provider: "codex",
      permissions: "approval-required",
    });
    expect(f.sent.slice(1).map((m) => [m.chat, m.reply])).toEqual([
      [family, "m0"],
      [family, "m1"],
    ]);
  }),
);

it.effect("does not start another task with an orphaned clarification", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* f.setupGroup;
    f.data.ready = true;
    f.data.result = "[[ask-owner]]\nWhich dataset?";
    f.add("@scient Share the plot", { chat: family });
    yield* f.bridge.tick;
    f.data.unavailable = f.calls[0]!.threadId;
    f.add("The latest", { chat: self, quotedId: "s2" });
    yield* f.bridge.tick;
    expect(f.calls).toHaveLength(1);
    expect(f.sent.at(-1)).toMatchObject({
      chat: self,
      text: expect.stringContaining("That conversation changed"),
    });
  }),
);

it.effect("delivers a former home group's scheduled result privately after a move", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* f.setupGroup;
    f.data.ready = true;
    f.add("Check daily", { chat: group });
    yield* f.bridge.tick;
    f.data.updates.push({
      threadId: ThreadId.make("a"),
      runId: RunId.make("later"),
      origin: f.calls[0]!.key,
      at: 3000,
      kind: "schedule",
    });
    f.data.saved = { ...f.data.saved!, chat: family };
    const restarted = yield* f.build();
    yield* restarted.tick;
    expect(f.sent.map((m) => m.chat)).toEqual([self, group, self]);
  }),
);

it.effect("replaces only an unavailable peer on the next explicit request", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* f.setupGroup;
    f.add("@scient First", { chat: family });
    f.add("@scient Other", { chat: dm });
    yield* f.bridge.tick;
    f.data.unavailable = f.calls[0]!.threadId;
    f.add("@scient Restart", { chat: family });
    yield* f.bridge.tick;
    const replacement = f.calls[2]!.threadId;
    expect(replacement).not.toBe(f.data.unavailable);
    expect(f.data.saved?.peers).toHaveLength(2);
    expect(f.data.saved?.jobs.map((job) => job.threadId)).toEqual([
      f.calls[1]?.threadId,
      replacement,
    ]);
    f.data.ready = true;
    f.add("@scient Continue", { chat: family });
    yield* f.bridge.tick;
    expect(f.calls[3]?.threadId).toBe(replacement);
    expect(f.sent.slice(1).map((m) => m.chat)).toEqual([dm, family, family]);
  }),
);

it.effect("keeps peers and pending replies when switching home to a former peer", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* f.test("self", true);
    yield* f.enable("self", true, undefined, true);
    yield* TestClock.adjust("2 seconds");
    f.add("@scient First", { chat: family });
    f.add("@scient Second", { chat: group });
    yield* f.bridge.tick;
    yield* TestClock.adjust("16 seconds");
    yield* f.test(group, true);
    yield* f.enable(group, true, f.sent.at(-1)!.text.match(/\d{6}/u)![0], true);
    expect(f.data.saved?.peers?.map((p) => p.chat)).toEqual([family]);
    expect(f.data.saved?.jobs.map((j) => j.threadId)).toEqual([f.calls[0]?.threadId]);
    yield* TestClock.adjust("2 seconds");
    f.data.ready = true;
    f.add("@scient Continue", { chat: family, at: 20000 });
    yield* f.bridge.tick;
    expect(f.calls[2]?.threadId).toBe(f.calls[0]?.threadId);
    expect(f.sent.slice(-2).map((m) => m.chat)).toEqual([family, family]);
  }),
);

it.effect("explains disabled mentions once when the owner answers a pending question", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* f.setupGroup;
    f.data.ready = true;
    f.data.result = "[[ask-owner]]\nWhich dataset?";
    f.add("@scient Share the plot", { chat: family });
    yield* f.bridge.tick;
    yield* f.bridge.command({ action: "turnOffOption", chat: group, option: "anywhere" });
    f.add("The latest", { chat: self, quotedId: "s2" });
    yield* f.bridge.tick;
    yield* f.bridge.tick;
    expect(f.calls).toHaveLength(1);
    expect(f.sent).toHaveLength(3);
    expect(f.sent.at(-1)).toMatchObject({
      chat: self,
      text: expect.stringContaining("Turn on @scient anywhere"),
    });
  }),
);

it.effect("bounds idle notification scans while allowing recent updates to arrive late", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* f.setupGroup;
    yield* TestClock.adjust("2 minutes");
    yield* f.bridge.tick;
    expect(f.data.saved?.updatesSince).toBe(62000);
    f.data.updates = [
      { threadId: ThreadId.make("a"), runId: RunId.make("late"), at: 120000, kind: "completion" },
    ];
    yield* f.bridge.tick;
    expect(f.data.saved?.jobs.map((j) => j.runId)).toEqual(["late"]);
  }),
);

it.effect(
  "keeps the home, group and DM separate, reuses each on restart and never mirrors desktop runs",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      yield* f.setupGroup;
      f.data.ready = true;
      f.add("Home");
      f.add("Hello", { chat: group });
      f.add("Ignored", { chat: family });
      f.add("@scient One", { chat: family });
      f.add("@scient Two", { chat: dm });
      yield* f.bridge.tick;
      expect(f.calls.map((c) => c.text)).toEqual(["Hello", "One", "Two"]);
      expect(new Set(f.calls.map((c) => c.threadId)).size).toBe(3);
      expect(f.sent.slice(1).map((s) => [s.chat, s.reply])).toEqual([
        [group, "m1"],
        [family, "m3"],
        [dm, "m4"],
      ]);
      const bridge = yield* f.build();
      const status = yield* bridge.command({ action: "inspect" });
      expect(status.conversations?.map((c) => c.kind)).toEqual(["home", "group", "direct"]);
      f.data.shell = shell("a", {
        latestRunId: RunId.make("desktop"),
        latestRunRequestedAt: DateTime.makeUnsafe(2500),
      });
      f.add("More", { chat: family, quotedId: "s3" });
      f.add("Cross-chat", { chat: dm, quotedId: "s3" });
      yield* bridge.tick;
      expect(f.calls).toHaveLength(4);
      expect(f.calls.at(-1)?.threadId).toBe(f.calls[1]?.threadId);
      expect(f.sent).toHaveLength(5);
      const share = {
        action: "share",
        chat: family,
        threadId: ThreadId.make(f.calls[1]!.threadId),
        messageId: MessageId.make("reply"),
      } as const;
      yield* Effect.flip(bridge.command({ ...share, chat: "unregistered@g.us" }));
      yield* bridge.command({ ...share, chat: dm, threadId: ThreadId.make("desktop") });
      expect(f.sent.at(-1)?.chat).toBe(dm);
      yield* bridge.command(share);
      expect(f.sent.at(-1)).toMatchObject({ chat: family, text: "✦ *Scient*\nShared reply" });
    }),
);
it.effect("intelligently filters unaddressed follow-ups for three minutes only", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* f.setupGroup;
    f.data.ready = true;
    f.add("@scient Restaurants?", { chat: family });
    yield* f.bridge.tick;
    f.add("Are you there Dave?", { chat: family, at: 2100 });
    f.add("Cheaper?", { chat: family, at: 2200 });
    yield* f.bridge.tick;
    yield* TestClock.adjust("4 minutes");
    f.add("Cheaper?", { chat: family, at: 242000 });
    f.add("Cheaper?", { chat: family, at: 242000, quotedId: "s2" });
    yield* f.bridge.tick;
    expect(f.calls.map((c) => c.text)).toEqual(["Restaurants?", "Cheaper?", "Cheaper?"]);
    expect(f.sent.at(-1)?.reply).toBe("m4");
  }),
);
it.effect("picks up a pending follow-up first synced after delivery and restart", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* f.setupGroup;
    f.add("@scient Restaurants?", { chat: family });
    yield* f.bridge.tick;
    yield* TestClock.adjust("2 seconds");
    f.add("Are you there Dave?", { chat: family, at: 4000 });
    yield* f.bridge.tick;
    expect(f.calls).toHaveLength(1);
    yield* TestClock.adjust("5 seconds");
    f.data.ready = true;
    yield* f.bridge.tick;
    expect(f.data.saved?.jobs).toHaveLength(0);
    f.add("Cheaper?", { chat: family, at: 7000 });
    const restarted = yield* f.build();
    yield* restarted.tick;
    yield* restarted.tick;
    expect(f.calls.map((c) => c.text)).toEqual(["Restaurants?", "Cheaper?"]);
    expect(f.sent.at(-1)).toMatchObject({ chat: family, reply: "m2" });
  }),
);

it.effect("lets a greeting lead to a request and considers extra details while working", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* f.setupGroup;
    f.data.ready = true;
    f.data.result = "Yes, I'm here.";
    f.add("@scient Are you there?", { chat: dm });
    yield* f.bridge.tick;
    yield* TestClock.adjust("29 seconds");
    f.add("תוכל לסכם את הדוח?", { chat: dm, at: 31000 });
    yield* f.bridge.tick;
    expect(f.calls.map((c) => c.text)).toEqual(["Are you there?", "תוכל לסכם את הדוח?"]);
    expect(f.sent.at(-1)).toMatchObject({ chat: dm, reply: "m1" });

    f.data.ready = false;
    f.add("@scient Compare these results", { chat: family, at: 31000 });
    f.add("Include the percentages.", { chat: family, at: 31000 });
    yield* f.bridge.tick;
    expect(f.calls.slice(2).map((c) => c.text)).toEqual([
      "Compare these results",
      "Include the percentages.",
    ]);
    expect(f.calls[3]?.threadId).toBe(f.calls[2]?.threadId);
    expect(f.calls[3]?.threadId).not.toBe(f.calls[0]?.threadId);
    yield* TestClock.adjust("181 seconds");
    f.add("Cheaper?", { chat: family, at: 212000 });
    yield* f.bridge.tick;
    expect(f.calls).toHaveLength(4);
  }),
);
it.effect("acknowledges once, then quotes the original on reconnect even the next day", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* f.setupGroup;
    f.add("@scient Long task", { chat: dm });
    yield* f.bridge.tick;
    yield* TestClock.adjust("59 seconds");
    yield* f.bridge.tick;
    expect(f.sent).toHaveLength(1);
    yield* TestClock.adjust("1 second");
    yield* f.bridge.tick;
    expect(f.sent.at(-1)).toMatchObject({
      chat: dm,
      reply: "m0",
      text: expect.stringContaining("working"),
    });
    yield* TestClock.adjust("25 hours");
    const bridge = yield* f.build();
    yield* bridge.tick;
    f.data.ready = true;
    f.data.offline = true;
    yield* bridge.tick;
    expect(f.sent).toHaveLength(2);
    f.data.offline = false;
    yield* bridge.tick;
    yield* bridge.tick;
    expect(f.sent).toHaveLength(3);
    expect(f.sent.at(-1)).toMatchObject({
      chat: dm,
      reply: "m0",
      text: "✦ *Scient*\nTask complete",
    });
  }),
);
it.effect(
  "sends a question only to Message Yourself, then returns the result and file to the original request",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      yield* f.setupGroup;
      f.data.ready = true;
      f.data.result = "[[ask-owner]]\nWhich dataset?";
      f.add("@scient Share the plot", { chat: family });
      yield* f.bridge.tick;
      expect(f.sent.at(-1)).toMatchObject({
        chat: self,
        text: expect.stringContaining("Which dataset?"),
      });
      f.data.result = "**Here**\n[[file:outbox/file.pdf]]";
      f.add("The latest", { chat: self, quotedId: "s2" });
      yield* f.bridge.tick;
      expect(f.calls[1]?.threadId).toBe(f.calls[0]?.threadId);
      expect(f.sent.slice(-2)).toEqual([
        { chat: family, text: "✦ *Scient*\n*Here*", reply: "m0" },
        { chat: family, text: "file /test/outbox/file.pdf", reply: "m0" },
      ]);
    }),
);
it.effect("handles timely offline requests, targeted cancellation and a deleted home group", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* f.setupGroup;
    yield* TestClock.adjust("26 hours");
    f.add("Too late", { chat: group });
    f.add("@scient Start", { chat: family, at: 86400000 });
    yield* f.bridge.tick;
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]).toMatchObject({ context: expect.stringContaining("Delayed request") });
    f.add("stop", { chat: family, at: 93600000 });
    yield* f.bridge.tick;
    expect(f.data.stops).toBe(0);
    f.add("stop", { chat: family, quotedId: "m1", at: 93600000 });
    yield* f.bridge.tick;
    expect(f.data.stops).toBe(1);
    f.data.gone = true;
    yield* TestClock.adjust("31 seconds");
    yield* f.bridge.tick;
    expect(f.data.saved?.chat).toBe(self);
    expect(f.data.saved?.peers).toHaveLength(1);
    expect(f.sent.at(-1)?.chat).toBe(self);
  }),
);
it.effect(
  "preserves origin for scheduled runs in a different thread and deduplicates on restart",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      yield* f.setupGroup;
      f.data.ready = true;
      f.add("@scient Forecast on Sunday", { chat: family });
      yield* f.bridge.tick;
      f.data.updates.push({
        kind: "schedule",
        threadId: ThreadId.make(f.calls[0]!.threadId),
        runId: RunId.make("scheduled"),
        runThreadId: ThreadId.make("other"),
        at: 2100,
      });
      f.data.result = "Sunny";
      yield* f.bridge.tick;
      yield* (yield* f.build()).tick;
      expect(f.sent).toHaveLength(3);
      expect(f.sent.at(-1)).toMatchObject({ chat: family, text: "✦ *Scient*\nSunny" });
    }),
);

it.effect("keeps self-chat schedules and launch notices out of a shared home group", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* f.setupGroup;
    f.data.ready = true;
    f.add("@scient Check daily");
    yield* f.bridge.tick;
    const origin = f.calls[0]!.key;
    for (const kind of ["schedule", "completion"] as const)
      f.data.updates.push({
        kind,
        origin,
        threadId: ThreadId.make("a"),
        runId: RunId.make(kind),
        at: 2100,
      });
    const bridge = yield* f.build();
    yield* bridge.tick;
    expect(f.sent.map((s) => s.chat)).toEqual([self, self, self, self]);
  }),
);
it.effect(
  "acknowledges queued requests individually and keeps working after a broken schedule",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      yield* f.setupGroup;
      f.data.updates.push({
        threadId: ThreadId.make("a"),
        runId: RunId.make("broken"),
        kind: "schedule",
        runThreadId: ThreadId.make("deleted"),
        at: 1000,
      });
      yield* f.bridge.tick;
      f.add("First", { chat: group });
      f.add("Second", { chat: group });
      yield* f.bridge.tick;
      yield* TestClock.adjust("61 seconds");
      yield* f.bridge.tick;
      expect(f.sent.slice(1).map((s) => s.reply)).toEqual(["m0", "m1"]);
      f.data.ready = true;
      yield* f.bridge.tick;
      expect(f.sent.slice(3).map((s) => s.reply)).toEqual(["m0", "m1"]);
    }),
);
it.effect("allows editing an existing group after a member joins", () =>
  Effect.gen(function* () {
    const fresh = yield* fixture;
    yield* fresh.setupGroup;
    const lookups = fresh.data.groups;
    yield* TestClock.adjust("16 seconds");
    yield* fresh.bridge.command({
      action: "test",
      chat: group,
      anywhere: true,
    });
    expect(fresh.data.groups).toBe(lookups);
  }),
);

it.effect("resumes older setups without a code and answers new mentions in their own chat", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* f.test("self", true);
    yield* f.enable("self", false, undefined, true);
    f.data.saved = decodeState({
      ...f.data.saved,
      sameChat: false,
      jobs: [{ threadId: "a", runId: "already-pending" }],
    });
    const restarted = yield* f.build();
    yield* TestClock.adjust("2 seconds");
    f.data.ready = true;
    f.add("@scient new question", { chat: group });
    yield* restarted.tick;
    expect(f.sent.filter((s) => s.text.includes("Enter "))).toHaveLength(1);
    expect(f.sent.slice(1)).toContainEqual(expect.objectContaining({ chat: group, reply: "m0" }));
    expect(f.sent.slice(1)).toContainEqual(
      expect.objectContaining({ chat: self, reply: undefined }),
    );
    expect(f.data.saved?.peers).toHaveLength(1);
  }),
);

it.effect("records a request and one final reply without conversation data or polling events", () =>
  Effect.gen(function* () {
    const events: unknown[] = [];
    const f = yield* fixture.pipe(
      Effect.provideService(AnalyticsService, {
        record: (name, fields) =>
          Effect.sync(() => {
            events.push([name, fields]);
            return true;
          }),
        recordOwners: () => Effect.void,
        flush: Effect.void,
      }),
    );
    yield* f.setup();
    f.add("@scient private text");
    yield* f.bridge.tick;
    yield* TestClock.adjust("2 seconds");
    f.data.ready = true;
    yield* f.bridge.tick;
    yield* f.bridge.tick;
    expect(events).toEqual([
      ["feature.used", { feature: "whatsapp.enabled", variant: "direct" }],
      ["feature.used", { feature: "whatsapp.request", variant: "direct" }],
      ["feature.used", { feature: "whatsapp.reply", variant: "direct", durationMs: 2000 }],
    ]);
  }),
);

const setupWithMemory = (maintenance = false) =>
  Effect.gen(function* () {
    const f = yield* fixture;
    f.data.home = {
      projectId: f.data.shell.projectId,
      threadId: f.data.shell.id,
      workspaceRoot: "/test",
    };
    yield* f.test(group, true);
    yield* f.bridge.command({
      action: "enable",
      chat: group,
      anywhere: true,
      memory: true,
      maintenance,
      code: f.sent[0]!.text.match(/\d{6}/u)![0],
      threadIds: ["a"],
      reviews: [reviewOf(f.data.shell)],
      notify: true,
    });
    yield* TestClock.adjust("2 seconds");
    f.data.ready = true;
    return f;
  });

const setupMemory = setupWithMemory();

it.effect(
  "reviews new owner turns after inactivity even across restart, without sending or repeating",
  () =>
    Effect.gen(function* () {
      const f = yield* setupMemory;
      f.add("One", { chat: group });
      f.add("Two", { chat: group });
      f.add("Summarize", { chat: group, quotedId: "file" });
      yield* f.bridge.tick;
      expect(f.data.saved?.pendingReviews).toHaveLength(2);
      expect(JSON.stringify(f.data.saved)).not.toContain("Summarize");
      const count = f.sent.length;
      const again = yield* f.build();
      yield* TestClock.adjust("14 minutes");
      yield* again.tick;
      yield* again.review;
      expect(f.reviews).toEqual([]);
      yield* TestClock.adjust("1 minute");
      yield* Deferred.succeed(f.finishReview, undefined);
      yield* again.review;
      yield* again.review;
      expect(f.reviews).toEqual([["One", "Two"]]);
      expect(f.writes).toHaveLength(1);
      expect(f.sent).toHaveLength(count);
      expect(f.data.saved?.pendingReviews).toEqual([]);
    }),
);
it.effect("forget invalidates an in-flight review without blocking replies or exposing notes", () =>
  Effect.gen(function* () {
    const f = yield* setupMemory;
    f.add("Private preference", { chat: group });
    yield* f.bridge.tick;
    yield* TestClock.adjust("16 minutes");
    const worker = yield* Effect.forkChild(f.bridge.review);
    yield* Deferred.await(f.memoryStart);
    f.add("/forget all", { chat: group, at: 962000 });
    yield* f.bridge.tick;
    expect(f.sent.at(-1)).toMatchObject({
      chat: self,
      text: expect.stringContaining("Private notes"),
    });
    yield* Deferred.succeed(f.finishReview, undefined);
    yield* Fiber.join(worker);
    expect(f.writes).toHaveLength(0);
    expect(f.data.saved?.pendingReviews).toEqual([]);
  }),
);
it.effect("asks privately even from the home group and delivers the final answer there", () =>
  Effect.gen(function* () {
    const f = yield* setupMemory;
    f.data.result = "[[ask-owner]]\nWhich one?";
    f.add("Share the graph", { chat: group });
    yield* f.bridge.tick;
    expect(f.sent.at(-1)?.chat).toBe(self);
    expect(f.sent.at(-1)?.text).toContain("For Chat " + group);
    f.data.result = "The plot";
    f.add("Last", { chat: self, quotedId: "s2" });
    yield* f.bridge.tick;
    expect(f.sent.at(-1)).toMatchObject({ chat: group, reply: "m0" });
    expect(f.data.saved?.pendingReviews).toHaveLength(0);
  }),
);

it.effect(
  "finds an older chat beyond the recent eight and sends directory results only to the owner",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      yield* f.setupGroup;
      for (let i = 0; i < 12; i++)
        f.add("@scient test", { chat: String(4545000 + i) + "@g.us", at: 2000 + i });
      yield* f.bridge.tick;
      f.add("What did we do in Chat 4545011@g.us?", { chat: group, at: 3000 });
      f.add("/chats 4545011", { chat: group, at: 3001 });
      yield* f.bridge.tick;
      expect(f.calls.at(-1)).toMatchObject({ context: expect.stringContaining("4545011@g.us") });
      expect(f.sent.at(-1)).toMatchObject({
        chat: self,
        text: expect.stringContaining("4545011@g.us"),
      });
      expect(f.sent.at(-1)?.text).not.toContain("4545000@g.us");
      expect(f.data.saved?.peers).toHaveLength(12);
    }),
);
it.effect(
  "leaves private notes out of a shared home thread and stops background writes on disable",
  () =>
    Effect.gen(function* () {
      const f = yield* setupMemory;
      f.add("@scient hello", { chat: self });
      yield* f.bridge.tick;
      expect(f.calls[0]).toMatchObject({ context: expect.not.stringContaining("Scoped notes") });
      expect(f.data.saved?.pendingReviews).toEqual([]);
      f.add("Home", { chat: group });
      yield* f.bridge.tick;
      expect(f.calls[1]).toMatchObject({ context: expect.stringContaining("Scoped notes") });
      yield* TestClock.adjust("16 minutes");
      const worker = yield* Effect.forkChild(f.bridge.review);
      yield* Deferred.await(f.memoryStart);
      yield* f.bridge.disable;
      yield* Deferred.succeed(f.finishReview, undefined);
      yield* Fiber.join(worker);
      expect(f.writes).toHaveLength(0);
      expect(f.data.saved).toBeUndefined();
    }),
);

it.effect(
  "passes ordinary requests through and handles explicit commands on replies privately",
  () =>
    Effect.gen(function* () {
      const f = yield* setupMemory;
      f.add("Remember that the date changed and update my calendar", { chat: group });
      f.add("תזכור שהפגישה זזה ותעדכן את היומן", { chat: group });
      yield* f.bridge.tick;
      expect(f.calls).toHaveLength(2);
      f.add("/memory", { chat: group, quotedId: "s2" });
      yield* f.bridge.tick;
      expect(f.sent.at(-1)).toMatchObject({
        chat: self,
        text: expect.stringContaining("Private notes"),
      });
      expect(f.calls).toHaveLength(2);
    }),
);

it.effect("never opens an empty conversation to list, remove or reject notes", () =>
  Effect.gen(function* () {
    const f = yield* setupMemory;
    for (const command of ["/memory", "/forget all", "/remember", "/lesson password 123456"])
      f.add("@scient " + command, { chat: dm });
    yield* f.bridge.tick;
    expect(f.data.saved?.peers).toEqual([]);
    expect(f.sent.slice(1).map((s) => s.chat)).toEqual([self, self, self, self]);
    expect(f.calls).toHaveLength(0);
    f.add("@scient /remember Short answers", { chat: dm });
    yield* f.bridge.tick;
    expect(f.data.saved?.peers).toHaveLength(1);
  }),
);

it.effect("waits from each thread's last delivery and honors updated peer permissions", () =>
  Effect.gen(function* () {
    const f = yield* setupMemory;
    yield* Deferred.succeed(f.finishReview, undefined);
    f.add("First", { chat: group });
    f.add("@scient Other", { chat: dm });
    yield* f.bridge.tick;
    const peer = f.data.saved!.peers![0]!;
    f.data.changedPeer = shell(peer.threadId, { projectId: peer.projectId, runtimeMode: "auto" });
    yield* TestClock.adjust("8 minutes");
    f.add("Second", { chat: group, at: 482000 });
    yield* f.bridge.tick;
    yield* TestClock.adjust("7 minutes");
    yield* f.bridge.review;
    expect(f.reviews).toEqual([["Other"]]);
    yield* TestClock.adjust("8 minutes");
    yield* f.bridge.review;
    expect(f.reviews).toEqual([["Other"], ["First", "Second"]]);
    expect(f.writes).toHaveLength(2);
    yield* f.bridge.command({ action: "turnOffOption", chat: group, option: "anywhere" });
    f.add("Again", { chat: group, at: 1382000 });
    yield* f.bridge.tick;
    expect(f.calls.at(-1)).toMatchObject({
      context: expect.not.stringContaining("Recent WhatsApp threads"),
    });
  }),
);

it.effect("discards a changed provider mid-review without delaying the next chat", () =>
  Effect.gen(function* () {
    const f = yield* setupMemory;
    f.add("@scient Other", { chat: dm });
    yield* f.bridge.tick;
    f.add("Home", { chat: group });
    yield* f.bridge.tick;
    yield* TestClock.adjust("15 minutes");
    const worker = yield* Effect.forkChild(f.bridge.review);
    yield* Deferred.await(f.memoryStart);
    expect(f.reviews).toEqual([["Other"]]);
    const peer = f.data.saved!.peers![0]!;
    f.data.changedPeer = shell(peer.threadId, {
      projectId: peer.projectId,
      providerInstanceId: ProviderInstanceId.make("other"),
    });
    yield* Deferred.succeed(f.finishReview, undefined);
    yield* Fiber.join(worker);
    expect(f.writes).toHaveLength(0);
    yield* f.bridge.review;
    expect(f.writes).toHaveLength(1);
    expect(f.data.saved?.pendingReviews).toEqual([]);
  }),
);

it.effect("keeps a review failure visible across sync until the next successful review", () =>
  Effect.gen(function* () {
    const f = yield* setupMemory;
    f.data.failReview = true;
    yield* Deferred.succeed(f.finishReview, undefined);
    f.add("First", { chat: group });
    yield* f.bridge.tick;
    for (const delay of ["15 minutes", "15 minutes", "30 minutes"] as const) {
      yield* TestClock.adjust(delay);
      yield* f.bridge.review;
    }
    yield* f.bridge.tick;
    expect(f.reviews).toHaveLength(3);
    expect(f.data.saved?.pendingReviews).toEqual([]);
    expect((yield* f.bridge.command({ action: "inspect" })).problem).toContain("review");
    f.data.failReview = false;
    f.add("Another", { chat: group, at: 3602000 });
    yield* f.bridge.tick;
    yield* TestClock.adjust("15 minutes");
    yield* f.bridge.review;
    expect((yield* f.bridge.command({ action: "inspect" })).problem).toBeUndefined();
  }),
);

it.effect(
  "only runs an opted-in daily review, persists its checkpoint and catches up once after restart",
  () =>
    Effect.gen(function* () {
      const f = yield* setupWithMemory(true);
      const off = yield* setupMemory;
      expect((yield* f.bridge.command({ action: "inspect" })).maintenance).toBe(true);
      yield* TestClock.adjust("23 hours");
      yield* f.bridge.tick;
      yield* f.bridge.review;
      expect(f.data.dailyPlans).toEqual([]);
      const sent = f.sent.length;
      yield* TestClock.adjust("1 hour");
      yield* off.bridge.tick;
      yield* off.bridge.review;
      expect(off.data.dailyPlans).toEqual([]);
      expect(f.bridge.reviewDue(86_404_000)).toBe(true);
      yield* f.bridge.review;
      yield* f.bridge.review;
      expect(f.data.dailyPlans).toEqual([undefined]);
      expect(f.data.dailyWrites).toBe(1);
      const again = yield* f.build();
      yield* TestClock.adjust("4 days");
      yield* again.review;
      expect(f.data.dailyWrites).toBe(1);
      yield* again.tick;
      yield* again.review;
      yield* again.review;
      expect(f.data.dailyPlans).toEqual([undefined, "fingerprint"]);
      expect(f.data.dailyWrites).toBe(2);
      expect(f.sent).toHaveLength(sent);
      expect(f.calls).toEqual([]);
    }),
);
it.effect("a new request or disable invalidates the daily plan while replies keep flowing", () =>
  Effect.gen(function* () {
    for (const disable of [false, true]) {
      const f = yield* setupWithMemory(true);
      f.data.dailyPause = true;
      yield* TestClock.adjust("24 hours");
      yield* f.bridge.tick;
      const worker = yield* Effect.forkChild(f.bridge.review);
      yield* Deferred.await(f.memoryStart);
      expect(yield* f.bridge.canRestart).toBe(false);
      const recovered = yield* f.build();
      yield* recovered.tick;
      expect(recovered.reviewDue(f.data.saved!.since + 86_400_002)).toBe(false);
      if (disable) yield* f.bridge.disable;
      else {
        f.add("/forget all", { chat: group, at: f.data.saved!.since + 86_400_001 });
        yield* f.bridge.tick;
        expect(f.sent.at(-1)?.text).toContain("Private notes");
      }
      yield* Deferred.succeed(f.finishReview, undefined);
      yield* Fiber.join(worker);
      yield* TestClock.adjust("31 minutes");
      expect(yield* f.bridge.canRestart).toBe(true);
      expect(f.data.dailyWrites).toBe(0);
    }
  }),
);
it.effect("backs off a failed daily review through restart, with no WhatsApp alerts", () =>
  Effect.gen(function* () {
    const f = yield* setupWithMemory(true);
    const count = f.sent.length;
    f.data.dailyFailure = true;
    yield* TestClock.adjust("1 day");
    yield* f.bridge.tick;
    yield* f.bridge.review;
    const again = yield* f.build();
    yield* again.tick;
    yield* again.review;
    expect(f.data.dailyPlans).toHaveLength(1);
    expect((yield* again.command({ action: "inspect" })).problem).toContain("Daily review");
    f.data.dailyFailure = false;
    yield* TestClock.adjust("1 day");
    yield* again.review;
    expect(f.data.dailyWrites).toBe(1);
    expect(f.sent).toHaveLength(count);
  }),
);

it.effect(
  "explains manual-only recall in Message Yourself without exposing private notes to the group",
  () =>
    Effect.gen(function* () {
      const f = yield* setupMemory;
      for (const action of ["remember", "lesson", "followup"]) {
        f.add("@scient /" + action + " Private text");
        yield* f.bridge.tick;
        expect(f.sent.at(-1)).toMatchObject({
          chat: self,
          text: expect.stringContaining("Saved privately"),
        });
        expect(f.sent.at(-1)?.text).toContain("automatic recall is off");
        expect(f.sent.at(-1)?.text).toContain("@scient /memory");
      }
      for (const command of ["/memory", "/forget all"]) {
        f.add("@scient " + command);
        yield* f.bridge.tick;
        expect(f.sent.at(-1)).toMatchObject({
          chat: self,
          text: expect.stringContaining("Private notes"),
        });
      }
      f.add("/remember Shared text", { chat: group });
      yield* f.bridge.tick;
      expect(f.sent.at(-1)?.text).not.toContain("automatic recall is off");
      expect(f.calls).toHaveLength(0);
      expect(f.data.saved?.pendingReviews).toEqual([]);
    }),
);

it.effect("an unmatched forget command leaves queued reviews intact", () =>
  Effect.gen(function* () {
    const f = yield* setupWithMemory(true);
    f.add("Remember this request", { chat: group });
    yield* f.bridge.tick;
    const pending = f.data.saved?.pendingReviews;
    const daily = f.data.saved?.maintenance;
    expect(pending).toHaveLength(1);
    f.add("/forget missing", { chat: group });
    yield* f.bridge.tick;
    expect(f.data.saved?.pendingReviews).toBe(pending);
    expect(f.data.saved?.maintenance).toBe(daily);
  }),
);

it.effect(
  "keeps the last digest without a failure or paid replay when desktop activity interrupts daily review",
  () =>
    Effect.gen(function* () {
      for (const pending of [false, true]) {
        const g = yield* setupWithMemory(true);
        const state = g.data.saved!;
        g.data.saved = {
          ...state,
          maintenance: { next: state.maintenance!.next, digest: "fingerprint" },
        };
        g.data.dailyPause = true;
        const bridge = yield* g.build();
        yield* TestClock.adjust("1 day");
        yield* bridge.tick;
        const worker = yield* Effect.forkChild(bridge.review);
        yield* Deferred.await(g.memoryStart);
        const reserved = g.data.saved?.maintenance;
        g.data.shell = shell(
          "a",
          pending
            ? {
                pendingRuntimeRequest: {
                  id: "approval",
                } as OrchestrationV2ThreadShell["pendingRuntimeRequest"],
              }
            : { activeRunId: RunId.make("desktop") },
        );
        yield* Deferred.succeed(g.finishReview, undefined);
        yield* Fiber.join(worker);
        expect(g.data.dailyWrites).toBe(0);
        expect((yield* bridge.command({ action: "inspect" })).problem).toBeUndefined();
        expect(g.data.saved?.maintenance).toEqual(reserved);
        g.data.shell = shell("a");
        yield* bridge.review;
        expect(g.data.dailyPlans).toEqual(["fingerprint"]);
        yield* TestClock.adjust("1 day");
        yield* bridge.review;
        expect(g.data.dailyPlans).toEqual(["fingerprint", "fingerprint"]);
        expect(g.data.dailyWrites).toBe(1);
      }
    }),
);
