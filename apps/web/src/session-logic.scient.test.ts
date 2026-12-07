import {
  CheckpointId,
  CheckpointRef,
  RunId,
  MessageId,
  ProviderDriverKind,
  RoomMessageId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2Checkpoint,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import {
  findRevertCheckpoint,
  type ThreadCheckpointSummary,
} from "@t3tools/client-runtime/state/thread-checkpoints";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  deriveActiveWorkStartedAt,
  createMessageAttachmentPreviewProjector,
  deriveRevertTurnCountByUserMessageId,
  deriveTimelineEntriesFromVisibleTurnItems,
  isLatestRunSettled,
  workEntrySignalsSevereFailure,
  type TimelineEntry,
} from "./session-logic";

const timestamp = DateTime.makeUnsafe("2026-09-04T12:00:00.000Z");
const base = {
  id: TurnItemId.make("native-item"),
  threadId: ThreadId.make("native-thread"),
  runId: RunId.make("native-run"),
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 0,
  status: "completed" as const,
  title: null,
  startedAt: timestamp,
  completedAt: timestamp,
  updatedAt: timestamp,
};
const visible = (item: OrchestrationV2TurnItem): OrchestrationV2ProjectedTurnItem => ({
  position: 0,
  visibility: "local",
  sourceThreadId: item.threadId,
  sourceItemId: item.id,
  item,
});
const entriesFor = (...items: OrchestrationV2TurnItem[]) =>
  deriveTimelineEntriesFromVisibleTurnItems({
    visibleTurnItems: items.map((item, position) => ({ ...visible(item), position })),
    optimisticMessages: [],
  });

describe("Scient skill loads in the v2 work log", () => {
  it.each(["scient_skill_load", "mcp__scient__scient_skill_load"])(
    "labels a completed native skill load from its input: %s",
    (toolName) => {
      const item = {
        ...base,
        type: "dynamic_tool" as const,
        toolName,
        title: "Generic provider title",
        input: { name: "latex-authoring" },
        output: { content: "Skill instructions" },
      } satisfies OrchestrationV2TurnItem;
      expect(entriesFor(item)[0]).toMatchObject({
        kind: "work",
        entry: {
          label: "Used Latex Authoring",
          toolTitle: "Used Latex Authoring",
          toolLifecycleStatus: "completed",
          toolData: { input: item.input, output: item.output },
        },
      });
    },
  );

  // regression: 794ff29ed2 merge: complete orchestration v2 alignment with Scient main
  it.each([
    ["running", "Loading Latex Authoring"],
    ["pending", "Loading Latex Authoring"],
    ["waiting", "Loading Latex Authoring"],
    ["failed", "Couldn't load Latex Authoring"],
    ["cancelled", "Didn't load Latex Authoring"],
    ["interrupted", "Didn't load Latex Authoring"],
  ] as const)("reflects the durable skill load status: %s", (status, label) => {
    const item = {
      ...base,
      type: "dynamic_tool" as const,
      toolName: "scient_skill_load",
      status,
      input: { releaseKey: "scient.latex-authoring@immutable-release" },
    } satisfies OrchestrationV2TurnItem;
    const [entry] = deriveTimelineEntriesFromVisibleTurnItems({
      visibleTurnItems: [visible(item)],
      optimisticMessages: [],
    });
    expect(entry).toMatchObject({ kind: "work", entry: { label, toolTitle: label } });
  });

  it.each(["mcp__foreign__scient_skill_load", "scient_skill_load_extra"])(
    "keeps a different tool's native label: %s",
    (toolName) => {
      const item = {
        ...base,
        type: "dynamic_tool" as const,
        toolName,
        input: { name: "latex-authoring" },
      } satisfies OrchestrationV2TurnItem;
      expect(entriesFor(item)[0]).toMatchObject({ kind: "work", entry: { label: toolName } });
    },
  );
});

describe("Scient work-log entries", () => {
  it("keeps context compaction as a normal work-log entry", () => {
    const entries = entriesFor({ ...base, type: "compaction" as const, driver: null });

    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ kind: "work", entry: { label: "Context compacted" } });
  });

  it("shows a concise, severe provider failure and leaves the technical detail inspectable", () => {
    const [failureEntry, noticeEntry] = entriesFor(
      {
        ...base,
        status: "failed" as const,
        type: "error" as const,
        failure: {
          class: "provider_error" as const,
          message: "technical detail",
          code: "turn_start_failed",
          retryable: false,
        },
      },
      {
        ...base,
        id: TurnItemId.make("native-notice"),
        type: "system_notice" as const,
        message: "Provider reported a warning",
      },
    );
    if (failureEntry?.kind !== "work" || noticeEntry?.kind !== "work") {
      throw new Error("Expected work entries");
    }

    expect(failureEntry.entry.detail).toBe("technical detail");
    expect(failureEntry.entry.label).not.toBe("technical detail");
    expect(workEntrySignalsSevereFailure(failureEntry.entry)).toBe(true);
    expect(workEntrySignalsSevereFailure(noticeEntry.entry)).toBe(false);
  });

  it("leaves out MCP startup and sign-in notices older servers wrote", () => {
    const entries = entriesFor(
      {
        ...base,
        id: TurnItemId.make("mcp-notice"),
        type: "system_notice" as const,
        title: "MCP server cloudflare failed to start",
        message: "MCP client for `cloudflare` failed to start: huge raw error chain",
        nativeItemRef: {
          driver: ProviderDriverKind.make("codex"),
          nativeId: "mcp-startup-failed:turn-1:cloudflare",
          strength: "weak" as const,
        },
      },
      {
        ...base,
        id: TurnItemId.make("generic-notice"),
        type: "system_notice" as const,
        title: "Steer delivery not confirmed",
        message: "Your steer could not be confirmed before the turn ended.",
      },
      {
        ...base,
        id: TurnItemId.make("sign-in-notice"),
        type: "system_notice" as const,
        title: "MCP server guru needs a sign-in",
        message: "The guru MCP server needs a sign-in before Claude can use it.",
        mcpSignIn: { server: "guru" },
      },
      {
        ...base,
        id: TurnItemId.make("sign-in-request"),
        type: "system_notice" as const,
        title: "Sign in to guru",
        message: "Claude needs guru for this request. Sign in, then ask again.",
        mcpSignIn: { server: "guru" },
        nativeItemRef: {
          driver: ProviderDriverKind.make("claudeAgent"),
          nativeId: "mcp-sign-in-request:turn-1:guru",
          strength: "weak" as const,
        },
      },
    );
    // The row the agent asked for when it needed the server stays.
    expect(
      entries.map((entry) => (entry?.kind === "work" ? entry.entry.label : entry?.kind)),
    ).toEqual([
      "Your steer could not be confirmed before the turn ended.",
      "Claude needs guru for this request. Sign in, then ask again.",
    ]);
  });

  // regression: 5b6c34265c fix(fork): keep inherited readers and windows consistent
  it("reads a fork's shared MCP app through the fork that shows it", () => {
    const call = {
      ...base,
      id: TurnItemId.make("render"),
      threadId: ThreadId.make("render-thread"),
      type: "dynamic_tool" as const,
      toolName: "weather.get_weather",
      input: { title: "Chart", height: 420 },
      output: {
        t3McpApp: {
          attachmentId: "render-thread-app-html",
          server: "weather",
          tool: "get_weather",
          resourceUri: "ui://weather/dashboard",
        },
        result: { content: [] },
      },
    } satisfies OrchestrationV2TurnItem;
    const forkId = ThreadId.make("fork-showing-app");
    const entries = deriveTimelineEntriesFromVisibleTurnItems({
      visibleTurnItems: [
        {
          position: 0,
          visibility: "inherited",
          sourceThreadId: call.threadId,
          sourceItemId: call.id,
          item: { ...call, threadId: forkId },
        },
      ],
      optimisticMessages: [],
    });
    expect(entries.find((entry) => entry.kind === "mcp-app")).toMatchObject({
      sourceThreadId: forkId,
      itemId: call.id,
    });
  });
});

describe("thread room messages in the timeline", () => {
  const roomMessage = (
    id: string,
    extra: Partial<Extract<OrchestrationV2TurnItem, { type: "room_message" }>> = {},
  ): OrchestrationV2TurnItem => ({
    ...base,
    id: TurnItemId.make(id),
    runId: null,
    type: "room_message",
    roomMessageId: RoomMessageId.make(`message-${id}`),
    author: { kind: "owner" },
    text: "For people first",
    anchorRunOrdinal: null,
    ...extra,
  });
  const delivery = (status: "sent" | "cancelled") => ({
    messageId: MessageId.make("sent-message"),
    by: { kind: "owner" as const },
    at: "2026-09-04T12:01:00.000Z",
    status,
  });

  it("shows a message until it is sent to the agent or deleted, and again if the send is cancelled", () => {
    const entries = entriesFor(
      roomMessage("waiting"),
      roomMessage("sent", { deliveries: [delivery("sent")] }),
      roomMessage("cancelled", { deliveries: [delivery("cancelled")] }),
      roomMessage("deleted", { deletedAt: "2026-09-04T12:02:00.000Z" }),
    );
    expect(entries.map((entry) => [entry.id, entry.kind])).toEqual([
      ["waiting", "event"],
      ["cancelled", "event"],
    ]);
  });
});

// Rows that mutating isLatestRunSettled, deriveActiveWorkStartedAt and resolveThreadWorkingStartedAt
// showed no other test guards; the remaining branches fail upstream session-logic and Sidebar.logic tests.
describe("isLatestRunSettled", () => {
  const latestRun = {
    runId: RunId.make("run-1"),
    status: "completed",
    startedAt: "2026-02-27T21:10:00.000Z",
    completedAt: "2026-02-27T21:10:06.000Z",
  } as const;

  // regression: b8fbae4ffa merge(upstream): compose orchestration v2 through ca7df394ed
  it("returns true once the session is idle and no run is active", () => {
    expect(
      isLatestRunSettled(latestRun, {
        status: "idle",
        activeRunId: null,
      }),
    ).toBe(true);
  });

  // regression: b8fbae4ffa merge(upstream): compose orchestration v2 through ca7df394ed
  it("returns true once the runtime owns a different run than the latest settled one", () => {
    expect(
      isLatestRunSettled(latestRun, {
        status: "running",
        activeRunId: RunId.make("run-2"),
      }),
    ).toBe(true);
  });

  it("returns false while the same run is still active in a running session", () => {
    expect(
      isLatestRunSettled(latestRun, {
        status: "running",
        activeRunId: RunId.make("run-1"),
      }),
    ).toBe(false);
  });

  it("returns false when the latest run is still in flight by status", () => {
    expect(
      isLatestRunSettled(
        {
          runId: RunId.make("run-1"),
          status: "running",
          startedAt: "2026-02-27T21:10:00.000Z",
          completedAt: null,
        },
        null,
      ),
    ).toBe(false);
  });

  it("settles on run status alone, ignoring timestamp completeness", () => {
    expect(
      isLatestRunSettled(
        {
          runId: RunId.make("run-1"),
          status: "completed",
          startedAt: null,
          completedAt: "2026-02-27T21:10:06.000Z",
        },
        null,
      ),
    ).toBe(true);
  });

  it("returns false when there is no latest run at all", () => {
    expect(isLatestRunSettled(null, null)).toBe(false);
  });
});

describe("deriveActiveWorkStartedAt", () => {
  const completedRun = {
    runId: RunId.make("run-1"),
    status: "completed",
    requestedAt: "2026-02-27T21:09:00.000Z",
    startedAt: "2026-02-27T21:10:00.000Z",
    completedAt: "2026-02-27T21:10:06.000Z",
  } as const;

  // regression: b8fbae4ffa merge(upstream): compose orchestration v2 through ca7df394ed
  it("suppresses the local send clock once the runtime owns an active run", () => {
    expect(
      deriveActiveWorkStartedAt(
        completedRun,
        {
          status: "running",
          activeRunId: RunId.make("run-2"),
        },
        "2026-02-27T21:11:00.000Z",
      ),
    ).toBeNull();
  });

  // regression: b8fbae4ffa merge(upstream): compose orchestration v2 through ca7df394ed
  it("prefers the runtime activity clock over any run timestamp", () => {
    expect(
      deriveActiveWorkStartedAt(
        completedRun,
        {
          status: "running",
          activeRunId: RunId.make("run-2"),
          activityStartedAt: "2026-02-27T21:12:00.000Z",
        },
        "2026-02-27T21:11:00.000Z",
      ),
    ).toBe("2026-02-27T21:12:00.000Z");
  });

  it("prefers the in-flight run start while the runtime still owns that run", () => {
    expect(
      deriveActiveWorkStartedAt(
        {
          runId: RunId.make("run-1"),
          status: "running",
          requestedAt: "2026-02-27T21:09:00.000Z",
          startedAt: "2026-02-27T21:10:00.000Z",
          completedAt: null,
        },
        {
          status: "running",
          activeRunId: RunId.make("run-1"),
        },
        "2026-02-27T21:11:00.000Z",
      ),
    ).toBe("2026-02-27T21:10:00.000Z");
  });

  it("falls back to the request time when an owned run never reported a start", () => {
    expect(
      deriveActiveWorkStartedAt(
        {
          runId: RunId.make("run-1"),
          status: "preparing",
          requestedAt: "2026-02-27T21:09:00.000Z",
          startedAt: null,
          completedAt: null,
        },
        {
          status: "preparing",
          activeRunId: RunId.make("run-1"),
        },
        "2026-02-27T21:11:00.000Z",
      ),
    ).toBe("2026-02-27T21:09:00.000Z");
  });

  it("uses sendStartedAt once no run is active", () => {
    expect(
      deriveActiveWorkStartedAt(
        completedRun,
        {
          status: "idle",
          activeRunId: null,
        },
        "2026-02-27T21:11:00.000Z",
      ),
    ).toBe("2026-02-27T21:11:00.000Z");
  });

  it("uses sendStartedAt for a fresh send when the thread has no run history", () => {
    expect(deriveActiveWorkStartedAt(null, null, "2026-02-27T21:11:00.000Z")).toBe(
      "2026-02-27T21:11:00.000Z",
    );
  });
});

describe("message attachment previews", () => {
  const streamingMessage = {
    id: MessageId.make("streaming-message"),
    role: "assistant" as const,
    text: "",
    runId: RunId.make("streaming-run"),
    createdAt: "2026-02-23T00:00:03.000Z",
    updatedAt: "2026-02-23T00:00:03.000Z",
    streaming: true,
  };

  // regression: 19c1710a88 perf(web): reuse timeline rows while text streams (#9725)
  it("reuses preview objects while preserving URL and attachment metadata changes", () => {
    const image = {
      type: "image" as const,
      id: "image",
      name: "image.png",
      mimeType: "image/png",
      sizeBytes: 42,
    };
    const file = {
      type: "file" as const,
      id: "file",
      name: "file.txt",
      mimeType: "text/plain",
      sizeBytes: 8,
    };
    const message = { ...streamingMessage, attachments: Object.freeze([image, file]) };
    const project = createMessageAttachmentPreviewProjector();
    const urls = new Map([[image.id, "https://first.test/image"]]);
    const first = project(message, (attachment) => urls.get(attachment.id));
    Object.freeze(first.attachments);
    expect(project(message, (attachment) => new Map(urls).get(attachment.id))).toBe(first);
    const streamed = project({ ...message, text: "Next" }, (attachment) => urls.get(attachment.id));
    expect(streamed.attachments).toBe(first.attachments);
    expect(streamed.text).toBe("Next");
    expect(first.text).toBe("");
    expect(first.attachments?.[1]).toBe(file);

    urls.set(image.id, "https://second.test/image");
    const renewed = project(message, (attachment) => urls.get(attachment.id));
    expect(renewed.attachments?.[0]).toMatchObject({ previewUrl: "https://second.test/image" });
    expect(first.attachments?.[0]).toMatchObject({ previewUrl: "https://first.test/image" });
    const renamed = project(
      { ...message, attachments: [{ ...image, name: "renamed.png" }, file] },
      (attachment) => urls.get(attachment.id),
    );
    expect(renamed.attachments?.[0]).toMatchObject({
      name: "renamed.png",
      previewUrl: "https://second.test/image",
    });
    expect(project(message, () => undefined)).toBe(message);
  });

  // regression: 19c1710a88 perf(web): reuse timeline rows while text streams (#9725)
  it("keeps pending preview handoffs stable and restores the current server URL", () => {
    const message = {
      ...streamingMessage,
      role: "user" as const,
      streaming: false,
      attachments: [
        {
          type: "image" as const,
          id: "image",
          name: "image.png",
          mimeType: "image/png",
          sizeBytes: 42,
        },
      ],
    };
    const server = createMessageAttachmentPreviewProjector();
    const handoff = createMessageAttachmentPreviewProjector();
    const first = handoff(
      server(message, () => undefined),
      () => "blob:handoff",
    );
    expect(
      handoff(
        server(message, () => undefined),
        () => "blob:handoff",
      ),
    ).toBe(first);
    const ready = server(message, () => "https://server.test/image");
    expect(handoff(ready, () => "blob:handoff").attachments?.[0]).toMatchObject({
      previewUrl: "blob:handoff",
    });
    expect(handoff(ready, () => undefined)).toBe(ready);
    expect(ready.attachments?.[0]).toMatchObject({ previewUrl: "https://server.test/image" });
    expect(first.attachments?.[0]).toMatchObject({ previewUrl: "blob:handoff" });
  });
});

describe("rewind targets without a file snapshot", () => {
  const runId = (ordinal: number) => RunId.make(`snapshot-run-${ordinal}`);
  const userTurn = (ordinal: number): TimelineEntry => {
    const id = MessageId.make(`user-${ordinal}`);
    const createdAt = `2026-11-05T00:00:0${ordinal}.000Z`;
    return {
      id,
      kind: "message",
      createdAt,
      message: {
        id,
        role: "user",
        text: "user",
        runId: runId(ordinal),
        inputIntent: "turn_start",
        streaming: false,
        createdAt,
        updatedAt: createdAt,
      },
    };
  };
  const summary = (ordinal: number, status: ThreadCheckpointSummary["status"]) => ({
    runId: runId(ordinal),
    checkpointTurnCount: ordinal,
    checkpointRef: CheckpointRef.make(`snapshot-${ordinal}`),
    status,
    files: [],
    assistantMessageId: null,
    completedAt: "2026-11-05T00:00:09.000Z",
  });

  it("offers a conversation rewind past failed or missing snapshots, not rolled-back ones", () => {
    const targets = (checkpoints: ReadonlyArray<ThreadCheckpointSummary>) =>
      Object.fromEntries(
        deriveRevertTurnCountByUserMessageId({
          timelineEntries: [1, 2, 3].map(userTurn),
          checkpoints,
          threadStartCheckpointAvailable: true,
        }),
      );
    expect(targets([summary(1, "error"), summary(2, "missing")])).toEqual({
      "user-1": 0,
      "user-2": 1,
      "user-3": 2,
    });
    expect(targets([summary(1, "stale"), summary(2, "ready")])).toEqual({
      "user-1": 0,
      "user-3": 2,
    });
  });

  it("targets a captured snapshot when one exists and the failed boundary otherwise", () => {
    const checkpoint = (id: string, status: OrchestrationV2Checkpoint["status"]) =>
      ({
        id: CheckpointId.make(id),
        status,
        ordinalWithinScope: 0,
        appRunOrdinal: null,
      }) as OrchestrationV2Checkpoint;
    const projection = (checkpoints: OrchestrationV2Checkpoint[]) => ({
      checkpoints,
      checkpointScopes: [],
    });
    expect(
      findRevertCheckpoint(
        projection([checkpoint("captured", "ready"), checkpoint("failed", "error")]),
        0,
      )?.id,
    ).toBe("captured");
    expect(findRevertCheckpoint(projection([checkpoint("failed", "error")]), 0)?.id).toBe("failed");
    expect(
      findRevertCheckpoint(projection([checkpoint("rolled-back", "stale")]), 0),
    ).toBeUndefined();
  });
});
