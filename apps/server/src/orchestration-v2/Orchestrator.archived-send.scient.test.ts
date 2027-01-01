import { assert, it } from "@effect/vitest";
import { CommandId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import { dispatchCommandRpcError } from "./DispatchCommandRpcError.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";

const instanceId = ProviderInstanceId.make("codex");
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No provider process is needed"),
} as ProviderAdapter.ProviderAdapter["Service"];
const layerDatabase = SqlitePersistence.layerMemory;
const layerTest = Layer.mergeAll(
  layerDatabase,
  ProjectionStore.layer.pipe(Layer.provide(layerDatabase)),
  EffectOutbox.layer.pipe(Layer.provide(layerDatabase)),
  ProviderReplayHarness.layerWithRegistry(
    { name: "archived-send" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    { databaseLayer: layerDatabase, runEffectWorker: false },
  ),
);

const createThread = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`create:${threadId}`),
      threadId,
      projectId: ProjectId.make("project:archived-send"),
      title: "Earlier work",
      modelSelection: { instanceId, model: "gpt-5.1-codex" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
  });

// The web composer keeps one command id for an unchanged draft until a send is accepted.
const composerSend = (threadId: ThreadId) =>
  ({
    type: "message.dispatch",
    commandId: CommandId.make(`composer-submission:${threadId}`),
    threadId,
    messageId: MessageId.make(`message:${threadId}`),
    text: "Pick up where we left off.",
    attachments: [],
    dispatchMode: { type: "defer_start" },
    createdBy: "user",
    creationSource: "web",
  }) as const;

it.effect("admits the same composer send once an archived thread is unarchived", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threadId = ThreadId.make("thread:archived-send");
    yield* createThread(threadId);
    yield* orchestrator.dispatch({
      type: "thread.archive",
      commandId: CommandId.make("archive:archived-send"),
      threadId,
    });
    const send = composerSend(threadId);

    const refused = yield* orchestrator.dispatch(send).pipe(Effect.flip);
    assert.equal(refused._tag, "OrchestratorThreadArchivedError");
    const rpcError = dispatchCommandRpcError(send, refused);
    assert.equal(rpcError.message, "This thread is archived. Unarchive it to send a message.");
    // No durable rejection, so the client keeps the draft's id.
    assert.isUndefined(rpcError.commandDisposition);

    // Send again while still archived: the same refusal, not a recorded rejection.
    const again = yield* orchestrator.dispatch(send).pipe(Effect.flip);
    assert.equal(again._tag, "OrchestratorThreadArchivedError");

    yield* orchestrator.dispatch({
      type: "thread.unarchive",
      commandId: CommandId.make("unarchive:archived-send"),
      threadId,
    });
    const admitted = yield* orchestrator.dispatch(send).pipe(Effect.result);
    assert.equal(
      admitted._tag,
      "Success",
      admitted._tag === "Failure" ? admitted.failure.message : undefined,
    );
    assert.equal(admitted._tag === "Success" ? admitted.success.replayed : true, undefined);

    // Once admitted, the same id is an accepted command: a resend replays it.
    const resent = yield* orchestrator.dispatch(send);
    assert.isTrue(resent.replayed);
    const { messages } = yield* projections.getThreadRecords(threadId, ["messages"]);
    assert.deepEqual(
      messages.filter((message) => message.role === "user").map((message) => message.id),
      [send.messageId],
    );
  }).pipe(Effect.provide(layerTest)),
);

it.effect("still records a send to a deleted thread as rejected", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const threadId = ThreadId.make("thread:deleted-send");
    yield* createThread(threadId);
    yield* orchestrator.dispatch({
      type: "thread.delete",
      commandId: CommandId.make("delete:deleted-send"),
      threadId,
    });
    const send = composerSend(threadId);

    const refused = yield* orchestrator.dispatch(send).pipe(Effect.flip);
    assert.equal(refused._tag, "OrchestratorDispatchError");
    assert.equal(dispatchCommandRpcError(send, refused).commandDisposition, "rejected");
    const replayed = yield* orchestrator.dispatch(send).pipe(Effect.flip);
    assert.equal(replayed._tag, "OrchestratorCommandPreviouslyRejectedError");
  }).pipe(Effect.provide(layerTest)),
);
