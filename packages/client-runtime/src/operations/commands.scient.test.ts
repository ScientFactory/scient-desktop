import { mergeThreadBack } from "./commands.ts";
import {
  CommandId,
  GuestShareId,
  EnvironmentId,
  MessageId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import {
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2Command,
  type OrchestrationV2GetThreadProjectionInput,
  type OrchestrationV2ThreadLaunchInput,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import { WS_METHODS, WsRpcGroup } from "@t3tools/contracts/rpc";
import type { ProjectMutation } from "@t3tools/contracts/project";
import { describe, expect, it } from "@effect/vitest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SubscriptionRef from "effect/SubscriptionRef";

import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type PreparedConnection,
  type SupervisorConnectionState,
} from "../connection/model.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import * as RpcSession from "../rpc/session.ts";
import type { WsRpcProtocolClient } from "../rpc/protocol.ts";
import { v2Projection, v2ThreadId } from "../state/orchestrationV2TestFixtures.ts";
import {
  cancelQueuedRun,
  closeGuestShare,
  editQueuedRun,
  forkThreadFromRun,
  promoteQueuedRun,
  resumeThreadQueue,
  startThreadTurn,
} from "./commands.ts";

const dispatchCommandRpc = WsRpcGroup.requests.get(ORCHESTRATION_V2_WS_METHODS.dispatchCommand);
if (dispatchCommandRpc === undefined) throw new Error("Missing registered dispatch RPC");
const decodeDispatchCommand = Schema.decodeUnknownEffect(dispatchCommandRpc.payloadSchema);

const layerTestRandom = Layer.succeed(
  SecureRandom.SecureRandom,
  SecureRandom.make((size) => new Uint8Array(size)),
);

const TARGET = new PrimaryConnectionTarget({
  environmentId: EnvironmentId.make("environment-1"),
  label: "Test environment",
  httpBaseUrl: "https://environment.example.test",
  wsBaseUrl: "wss://environment.example.test",
});

const CONNECTED_STATE: SupervisorConnectionState = {
  ...AVAILABLE_CONNECTION_STATE,
  desired: true,
  phase: "connected",
};

const makeSupervisor = Effect.fn("TestEnvironmentCommands.makeSupervisor")(function* (input: {
  readonly commands: OrchestrationV2Command[];
  readonly projects: ProjectMutation[];
  readonly launches?: OrchestrationV2ThreadLaunchInput[];
  readonly projection?: OrchestrationV2ThreadProjection;
  readonly projectionRequests?: ThreadId[];
  readonly projectionInputs?: OrchestrationV2GetThreadProjectionInput[];
  readonly advertiseThreadStop?: boolean;
}) {
  const client = {
    [ORCHESTRATION_V2_WS_METHODS.dispatchCommand]: (command: OrchestrationV2Command) =>
      Effect.sync(() => {
        input.commands.push(command);
        return { sequence: input.commands.length };
      }),
    [ORCHESTRATION_V2_WS_METHODS.getThreadProjection]: (
      requestInput: OrchestrationV2GetThreadProjectionInput,
    ) =>
      Effect.sync(() => {
        input.projectionRequests?.push(requestInput.threadId);
        input.projectionInputs?.push(requestInput);
        return input.projection ?? v2Projection;
      }),
    [ORCHESTRATION_V2_WS_METHODS.launchThread]: (launchInput: OrchestrationV2ThreadLaunchInput) =>
      Effect.sync(() => {
        input.launches?.push(launchInput);
        return {
          threadId: launchInput.threadId ?? v2ThreadId,
          projection: input.projection ?? v2Projection,
          resumed: false,
        };
      }),
    [WS_METHODS.projectsMutate]: (mutation: ProjectMutation) =>
      Effect.sync(() => {
        input.projects.push(mutation);
        return {
          id: mutation.projectId,
          title: mutation.type === "project.create" ? mutation.title : "Project",
          workspaceRoot:
            mutation.type === "project.create" ? mutation.workspaceRoot : "/workspace/project",
          repositoryIdentity: null,
          faviconPath: null,
          defaultModelSelection: null,
          scripts: [],
          createdAt: "2026-06-06T00:00:00.000Z",
          updatedAt: "2026-06-06T00:00:00.000Z",
          deletedAt: null,
        };
      }),
  } as unknown as WsRpcProtocolClient;
  const session: RpcSession.RpcSession = {
    client,
    initialConfig: Effect.succeed({
      environment: {
        capabilities: {
          repositoryIdentity: true,
          ...(input.advertiseThreadStop === true ? { threadStop: true } : {}),
        },
      },
    } as never),
    subscribeServerConfig: (input = {}) => client.subscribeServerConfig(input),
    ready: Effect.void,
    probe: Effect.void,
    inboundFrames: Effect.succeed(0),
    awaitingReply: Effect.succeed(false),
    socketOpened: Effect.void,
    closed: Effect.never,
  };
  return EnvironmentSupervisor.EnvironmentSupervisor.of({
    target: TARGET,
    state: yield* SubscriptionRef.make(CONNECTED_STATE),
    session: yield* SubscriptionRef.make(Option.some(session)),
    prepared: yield* SubscriptionRef.make(Option.none<PreparedConnection>()),
    connect: Effect.void,
    disconnect: Effect.void,
    retryNow: Effect.void,
  } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"]);
});

describe("V2 environment commands", () => {
  it.effect("revokes just the selected room invite or the matching single-guest link", () =>
    Effect.gen(function* () {
      const commands: OrchestrationV2Command[] = [];
      const supervisor = yield* makeSupervisor({ commands, projects: [] });
      for (const id of ["room:dana", "legacy"]) {
        yield* closeGuestShare({
          commandId: CommandId.make("remove-" + id),
          threadId: v2ThreadId,
          shareId: GuestShareId.make(id),
        }).pipe(Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor));
      }
      expect(yield* decodeDispatchCommand(commands[0])).toMatchObject({
        type: "thread.room",
        threadId: v2ThreadId,
        action: { type: "remove", participantId: "dana" },
      });
      expect(yield* decodeDispatchCommand(commands[1])).toMatchObject({
        type: "thread.guest-share.close",
        threadId: v2ThreadId,
        shareId: "legacy",
      });
    }).pipe(Effect.provide(layerTestRandom)),
  );

  it.effect.each(
    (["auto", "steer"] as const).map((dispatchMode) => ({
      caseTitle: `preserves captured modes through the registered RPC for ${dispatchMode}`,
      dispatchMode,
    })),
  )("$caseTitle", ({ dispatchMode }) =>
    Effect.gen(function* () {
      const commands: OrchestrationV2Command[] = [];
      const supervisor = yield* makeSupervisor({ commands, projects: [] });
      yield* startThreadTurn({
        commandId: CommandId.make(`captured-modes-${dispatchMode}`),
        threadId: v2ThreadId,
        message: {
          messageId: MessageId.make(`captured-modes-message-${dispatchMode}`),
          role: "user",
          text: "Work within the selected permission and planning modes.",
          attachments: [],
        },
        runtimeMode: "approval-required",
        interactionMode: "plan",
        dispatchMode,
      }).pipe(Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor));
      expect(commands).toHaveLength(1);
      const transported = yield* decodeDispatchCommand(commands[0]);
      expect(transported).toMatchObject({
        type: "message.dispatch",
        runtimeMode: "approval-required",
        interactionMode: "plan",
      });
    }).pipe(Effect.provide(layerTestRandom)),
  );

  it.effect(
    "forwards native extraction revision and selected queued-run start without changing command identity",
    () =>
      Effect.gen(function* () {
        const commands: OrchestrationV2Command[] = [];
        const supervisor = yield* makeSupervisor({ commands, projects: [] });
        const provide = Effect.provideService(
          EnvironmentSupervisor.EnvironmentSupervisor,
          supervisor,
        );
        const revision = "2026-10-04T00:00:00.000Z";
        const commandId = CommandId.make("client:queue-extract:durable-edit-token");
        yield* cancelQueuedRun({
          commandId,
          threadId: v2ThreadId,
          runId: RunId.make("held-run"),
          expectedUpdatedAt: revision,
        }).pipe(provide);
        yield* resumeThreadQueue({
          commandId: CommandId.make("head-send"),
          threadId: v2ThreadId,
          runId: RunId.make("held-run"),
        }).pipe(provide);
        yield* resumeThreadQueue({
          commandId: CommandId.make("whole-resume"),
          threadId: v2ThreadId,
        }).pipe(provide);
        expect(commands[0]).toMatchObject({
          type: "queued-run.cancel",
          commandId,
          runId: "held-run",
          expectedUpdatedAt: DateTime.makeUnsafe(revision),
        });
        expect(commands[1]).toEqual({
          type: "queued-run.start",
          commandId: CommandId.make("head-send"),
          threadId: v2ThreadId,
          runId: RunId.make("held-run"),
        });
        expect(commands[2]).toEqual({
          type: "queue.resume",
          commandId: CommandId.make("whole-resume"),
          threadId: v2ThreadId,
        });
      }).pipe(Effect.provide(layerTestRandom)),
  );

  it.effect(
    "dispatches V2-native relationship and queue commands without compatibility shaping",
    () =>
      Effect.gen(function* () {
        const commands: OrchestrationV2Command[] = [];
        const supervisor = yield* makeSupervisor({ commands, projects: [] });
        const provide = Effect.provideService(
          EnvironmentSupervisor.EnvironmentSupervisor,
          supervisor,
        );

        yield* forkThreadFromRun({
          commandId: CommandId.make("fork"),
          sourceThreadId: v2ThreadId,
          targetThreadId: ThreadId.make("thread-fork"),
          runId: RunId.make("run-1"),
        }).pipe(provide);
        yield* mergeThreadBack({
          commandId: CommandId.make("merge"),
          sourceThreadId: ThreadId.make("thread-fork"),
          targetThreadId: v2ThreadId,
          runId: RunId.make("run-2"),
        }).pipe(provide);
        yield* promoteQueuedRun({
          commandId: CommandId.make("promote"),
          threadId: v2ThreadId,
          queuedRunId: RunId.make("run-3"),
          targetRunId: RunId.make("run-active"),
        }).pipe(provide);
        yield* cancelQueuedRun({
          commandId: CommandId.make("cancel"),
          threadId: v2ThreadId,
          runId: RunId.make("run-3"),
        }).pipe(provide);
        yield* editQueuedRun({
          commandId: CommandId.make("edit"),
          threadId: v2ThreadId,
          runId: RunId.make("run-3"),
          text: "updated queued text",
        }).pipe(provide);
        yield* editQueuedRun({
          commandId: CommandId.make("edit-attachments"),
          threadId: v2ThreadId,
          runId: RunId.make("run-3"),
          text: "updated queued text with attachments",
          selectedScientSkillNames: [],
          edit: {
            messageId: MessageId.make("message-3"),
            context: null,
            attachments: [
              {
                type: "image",
                id: "attachment-kept",
                name: "kept.png",
                mimeType: "image/png",
                sizeBytes: 64,
              },
            ],
          },
        }).pipe(provide);

        expect(commands).toMatchObject([
          { type: "thread.fork", sourcePoint: { type: "run", runId: "run-1" } },
          { type: "thread.merge_back", sourcePoint: { type: "run", runId: "run-2" } },
          {
            type: "queued-message.promote-to-steer",
            queuedRunId: "run-3",
            targetRunId: "run-active",
          },
          { type: "queued-run.cancel", runId: "run-3" },
          { type: "queued-run.edit", runId: "run-3", text: "updated queued text" },
          {
            type: "queued-run.edit",
            runId: "run-3",
            text: "updated queued text with attachments",
            selectedScientSkillNames: [],
            context: null,
            attachments: [{ id: "attachment-kept" }],
          },
        ]);
        expect(commands[4]).not.toHaveProperty("attachments");
        expect(commands[4]).not.toHaveProperty("context");
        expect(commands[4]).not.toHaveProperty("selectedScientSkillNames");
      }).pipe(Effect.provide(layerTestRandom)),
  );
});
