import * as DocumentText from "../provider/DocumentText.ts";
// oxlint-disable effecttsgo/node-builtin-import -- reason not recorded before the move to Oxlint
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ChatAttachmentId } from "@t3tools/contracts/chatAttachment";
import {
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2Command,
  OrchestrationV2ServerCommand,
  OrchestrationV2StoredEvent,
} from "@t3tools/contracts/orchestrationV2";
import type { UserInputAttachments } from "@t3tools/contracts/providerPolicy";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ProjectCloneTracker from "../project/ProjectCloneTracker.ts";
import { createPendingAttachmentId, resolveAttachmentPath } from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import { OrchestratorDispatchError, OrchestratorThreadArchivedError } from "./Orchestrator.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";
import * as ThreadMessageIntake from "./ThreadMessageIntake.ts";
import { attachmentHasReservations } from "./AttachmentFileUse.ts";

const dispatchCommand = (command: OrchestrationV2Command, sender = { managesProviders: true }) =>
  ThreadMessageIntake.dispatchCommand(command, sender);

const layerIntakeTest = ServerConfig.layerTest(process.cwd(), {
  prefix: "t3-question-intake-",
}).pipe(
  Layer.provideMerge(
    Layer.merge(
      DocumentText.layer.pipe(Layer.provideMerge(NodeServices.layer)),
      Layer.mock(ProjectCloneTracker.ProjectCloneTracker)({ get: () => Effect.succeed(null) }),
    ),
  ),
  Layer.provideMerge(ServerSettings.layerTest()),
);

const layerFailingDispatchHandler =
  (captured: OrchestrationV2ServerCommand[]) => (command: OrchestrationV2ServerCommand) => {
    captured.push(command);
    return Effect.fail(
      new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: "Stop after intake",
      }),
    );
  };

const noPendingRuntimeRequests: ThreadManagementService.ThreadManagementServiceShape["getThreadRecords"] =
  () =>
    Effect.succeed({ runtimeRequests: [] } as unknown as Effect.Success<
      ReturnType<ThreadManagementService.ThreadManagementServiceShape["getThreadRecords"]>
    >);

const layerFailingDispatch = (captured: OrchestrationV2ServerCommand[]) =>
  Layer.mock(ThreadManagementService.ThreadManagementService)({
    dispatch: layerFailingDispatchHandler(captured),
    getThreadRecords: noPendingRuntimeRequests,
  });

const NOW = DateTime.makeUnsafe("2026-09-13T00:00:00.000Z");

const answeredRespondEvents = (input: {
  readonly threadId: ThreadId;
  readonly requestId: string;
  readonly attachmentsByQuestionId: UserInputAttachments;
}): OrchestrationV2StoredEvent[] => [
  {
    sequence: 1,
    commandId: null,
    event: {
      id: EventId.make("evt-recorded-answer"),
      type: "turn-item.updated",
      threadId: input.threadId,
      occurredAt: NOW,
      payload: {
        id: TurnItemId.make("item-recorded-answer"),
        type: "user_input_request",
        threadId: input.threadId,
        runId: null,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        status: "completed",
        title: null,
        startedAt: null,
        completedAt: NOW,
        updatedAt: NOW,
        requestId: RuntimeRequestId.make(input.requestId),
        questions: [],
        questionAnswer: {
          requestId: input.requestId,
          answers: {},
          attachmentsByQuestionId: input.attachmentsByQuestionId,
        },
      },
    },
  },
];

it.effect("retains claimed copies referenced by a fresh recorded answer", () =>
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const threadId = ThreadId.make("thread-fresh-answer");
    const firstId = ChatAttachmentId.make(createPendingAttachmentId()!);
    const secondId = ChatAttachmentId.make(createPendingAttachmentId()!);
    NodeFS.writeFileSync(
      NodePath.join(config.attachmentsDir, `${firstId}.png`),
      new Uint8Array([1, 2, 3]),
    );
    NodeFS.writeFileSync(
      NodePath.join(config.attachmentsDir, `${secondId}.png`),
      new Uint8Array([7, 7]),
    );
    const result = yield* dispatchCommand({
      type: "runtime-request.respond",
      commandId: CommandId.make("answer-fresh"),
      threadId,
      requestId: RuntimeRequestId.make("request-fresh"),
      answers: { q1: ["one"], q2: ["two"] },
      attachmentsByQuestionId: {
        q1: [
          {
            type: "image",
            id: firstId,
            name: "one.png",
            mimeType: "image/png",
            sizeBytes: 3,
          },
        ],
        q2: [
          {
            type: "image",
            id: secondId,
            name: "two.png",
            mimeType: "image/png",
            sizeBytes: 2,
          },
        ],
      },
    }).pipe(
      Effect.provide(
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          dispatch: (command) =>
            Effect.succeed({
              sequence: 1,
              storedEvents: answeredRespondEvents({
                threadId,
                requestId: "request-fresh",
                attachmentsByQuestionId:
                  command.type === "runtime-request.respond"
                    ? (command.attachmentsByQuestionId ?? {})
                    : {},
              }),
            }),
          // The intake reads the pending question before claiming its answer's files.
          getThreadRecords: noPendingRuntimeRequests,
        }),
      ),
      Effect.result,
    );
    expect(result._tag).toBe("Success");
    expect(
      NodeFS.readdirSync(config.attachmentsDir).filter((entry) =>
        entry.startsWith("thread-fresh-answer-"),
      ),
    ).toHaveLength(2);
    for (const name of NodeFS.readdirSync(config.attachmentsDir).filter((entry) =>
      entry.startsWith("thread-fresh-answer-"),
    )) {
      expect(yield* attachmentHasReservations(name.slice(0, -4))).toBe(false);
    }
  }).pipe(Effect.provide(layerIntakeTest)),
);

it.effect("releases a send's claimed files when its archived thread refuses it", () =>
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const threadId = ThreadId.make("thread-archived-intake");
    const pendingId = ChatAttachmentId.make(createPendingAttachmentId()!);
    NodeFS.writeFileSync(
      NodePath.join(config.attachmentsDir, `${pendingId}.png`),
      new Uint8Array([1, 2, 3]),
    );
    const captured: OrchestrationV2ServerCommand[] = [];
    const result = yield* dispatchCommand({
      type: "message.dispatch",
      commandId: CommandId.make("archived-intake-send"),
      threadId,
      messageId: MessageId.make("archived-intake-message"),
      text: "With a screenshot",
      attachments: [
        { type: "image", id: pendingId, name: "screen.png", mimeType: "image/png", sizeBytes: 3 },
      ],
      dispatchMode: { type: "defer_start" },
      createdBy: "user",
      creationSource: "web",
    }).pipe(
      Effect.provide(
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          getThreadShell: () => Effect.succeed(null),
          dispatch: (command) => {
            captured.push(command);
            return Effect.fail(
              new OrchestratorThreadArchivedError({ commandId: command.commandId, threadId }),
            );
          },
        }),
      ),
      Effect.result,
    );
    expect(result._tag).toBe("Failure");
    expect(captured).toHaveLength(1);
    // The claim copied the upload into the thread; the refusal leaves no copy behind.
    expect(
      NodeFS.readdirSync(config.attachmentsDir).filter((entry) =>
        entry.startsWith("thread-archived-intake-"),
      ),
    ).toEqual([]);
  }).pipe(Effect.provide(layerIntakeTest)),
);

it.effect(
  "releases an agent send's claimed files when the thread is archived before dispatch",
  () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const threadId = ThreadId.make("thread-archived-agent-send");
      const pendingId = ChatAttachmentId.make(createPendingAttachmentId()!);
      NodeFS.writeFileSync(
        NodePath.join(config.attachmentsDir, `${pendingId}.png`),
        new Uint8Array([1, 2, 3]),
      );
      const sent: ThreadManagementService.ThreadManagementSendInput[] = [];
      const send = yield* ThreadMessageIntake.makeAttachmentSender;
      const result = yield* send({
        retryable: false,
        projectId: ProjectId.make("project-archived-agent-send"),
        commandId: CommandId.make("archived-agent-send"),
        threadId,
        messageId: MessageId.make("archived-agent-message"),
        text: "With a screenshot",
        attachments: [
          { type: "image", id: pendingId, name: "screen.png", mimeType: "image/png", sizeBytes: 3 },
        ],
        mode: "auto",
        createdBy: "agent",
        creationSource: "mcp",
      }).pipe(
        Effect.provide(
          Layer.mock(ThreadManagementService.ThreadManagementService)({
            // The thread was archived after the caller checked it.
            sendToThread: (input) => {
              sent.push(input);
              return Effect.fail(
                new ThreadManagementService.ThreadManagementThreadArchivedError({ threadId }),
              );
            },
          }),
        ),
        Effect.result,
      );
      expect(result._tag).toBe("Failure");
      expect(sent).toHaveLength(1);
      expect(
        NodeFS.readdirSync(config.attachmentsDir).filter((entry) =>
          entry.startsWith("thread-archived-agent-send-"),
        ),
      ).toEqual([]);
    }).pipe(Effect.provide(layerIntakeTest)),
);

it.effect(
  "rejects historical thread files as question uploads without dispatching or deleting them",
  () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const id = ChatAttachmentId.make("other-thread-00000000-0000-4000-8000-000000000001-txt");
      const attachment = {
        type: "file" as const,
        id,
        name: "report.txt",
        mimeType: "text/plain",
        sizeBytes: 6,
      };
      const path = resolveAttachmentPath({ attachmentsDir: config.attachmentsDir, attachment });
      expect(path).not.toBeNull();
      NodeFS.writeFileSync(path!, "report");
      const captured: OrchestrationV2ServerCommand[] = [];
      const result = yield* Effect.result(
        dispatchCommand({
          type: "runtime-request.respond",
          commandId: CommandId.make("historical-question-upload"),
          threadId: ThreadId.make("question-thread"),
          requestId: RuntimeRequestId.make("question"),
          answers: { q: "" },
          attachmentsByQuestionId: { q: [attachment] },
        }).pipe(Effect.provide(layerFailingDispatch(captured))),
      );
      expect(result._tag).toBe("Failure");
      expect(captured).toEqual([]);
      expect(NodeFS.readFileSync(path!, "utf8")).toBe("report");
    }).pipe(Effect.provide(layerIntakeTest)),
);
