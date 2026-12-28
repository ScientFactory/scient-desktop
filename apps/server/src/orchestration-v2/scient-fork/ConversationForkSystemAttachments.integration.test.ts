import * as Hex from "effect/encoding/Hex";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import { CommandId, EventId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ComposerContextId, OrchestrationMessageContext } from "@t3tools/contracts/composerContext";
import { ConversationImportId } from "@t3tools/contracts/scientConversationImport";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { Sha256Digest } from "@t3tools/contracts/scientConversationExport";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { createDeterministicAttachmentId, resolveAttachmentPath } from "../../attachmentStore.ts";
import { ServerConfig } from "../../config.ts";
import { layerMemory as SqlitePersistenceMemory } from "../../persistence/Sqlite.ts";
import * as Exports from "../../scient/conversationExport/ConversationExportService.ts";
import * as ExportFiles from "../../scient/conversationExport/ConversationExportFiles.ts";
import * as Snapshots from "../../scient/conversationExport/ConversationSnapshotService.ts";
import { readScicPackage } from "../../scient/conversationFile/ScicReader.ts";
import { PandocWordConverter } from "../../scient/pandoc/PandocWordConverter.ts";
import { CodexProviderCapabilities } from "../Adapters/CodexAdapterSupport.ts";
import * as EventStore from "../EventStore.ts";
import { OrchestratorV2 } from "../Orchestrator.ts";
import * as Registry from "../ProviderAdapterRegistry.ts";
import { ProjectStoreV2 } from "../ProjectStore.ts";
import { ProjectionStoreV2 } from "../ProjectionStore.ts";
import {
  HistoricalSystemMessage,
  HISTORICAL_SYSTEM_MESSAGE_TOOL_NAME,
} from "../legacy/HistoricalSystemMessage.ts";
import * as LegacyImporter from "../legacy/LegacyV1ThreadImporter.ts";
import { layerWithRegistry as makeOrchestratorV2ReplayLayerWithRegistry } from "../../../testkit/ProviderReplayHarness.ts";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import { forkConversation } from "../../../testkit/ConversationForkCommand.ts";

const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "fixture" };
const encodeAttachments = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(ChatAttachment)));
const encodeMessageContext = Schema.encodeEffect(
  Schema.fromJsonString(OrchestrationMessageContext),
);
const decodeHistoricalSystemMessage = Schema.decodeUnknownEffect(HistoricalSystemMessage);
const decodeImportId = Schema.decodeEffect(ConversationImportId);
const decodeDigest = Schema.decodeEffect(Sha256Digest);
const runtime = makeOrchestratorV2ReplayLayerWithRegistry(
  { name: "fork-system-attachments" },
  Registry.layerFromAdapters([
    {
      instanceId,
      driver: ProviderDriverKind.make("codex"),
      getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
      planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
      openSession: () => Effect.die("Inert system history must not execute a provider"),
    },
  ]),
  { configureMcp: false },
);
const testLayer = Exports.layer.pipe(
  Layer.provideMerge(
    Layer.succeed(
      PandocWordConverter,
      PandocWordConverter.of({
        availability: Effect.succeed({
          available: false,
          reason: "Word is outside this package test",
          installable: false,
        }),
        convert: () => Effect.die("SCIC export must not invoke Word"),
      }),
    ),
  ),
  Layer.provideMerge(Snapshots.layer),
  Layer.provideMerge(ExportFiles.layer),
  Layer.provideMerge(LegacyImporter.layer),
  Layer.provideMerge(EventStore.layer),
  Layer.provideMerge(runtime),
  Layer.provideMerge(SqlitePersistenceMemory),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

it.live(
  "owns migrated system attachment bytes and context through fork and portable export after source deletion",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const cwd = yield* checkpointWorkspace("fork-system-attachments");
        const sql = yield* SqlClient.SqlClient;
        const fs = yield* FileSystem.FileSystem;
        const { attachmentsDir } = yield* ServerConfig;
        const source = ThreadId.make("system-attachment-source");
        const target = ThreadId.make("system-attachment-fork");
        const projectId = ProjectId.make("system-attachment-project");
        const now = "2026-01-01T00:00:00.000Z";
        yield* (yield* ProjectStoreV2).apply({
          sequence: 1,
          eventId: EventId.make("system-attachment-project-created"),
          type: "project.created",
          aggregateKind: "project",
          aggregateId: projectId,
          occurredAt: now,
          commandId: null,
          causationEventId: null,
          correlationId: null,
          metadata: {},
          payload: {
            projectId,
            title: "System attachment history",
            workspaceRoot: cwd,
            scripts: [],
            defaultModelSelection: modelSelection,
            createdAt: now,
            updatedAt: now,
          },
        });
        yield* sql`INSERT INTO projection_threads (thread_id, project_id, title, model_selection_json, runtime_mode, interaction_mode, created_at, updated_at)
      VALUES (${source}, ${projectId}, 'System attachment history', '{"instanceId":"codex","model":"fixture"}', 'full-access', 'default', ${now}, ${now})`;
        const rawId = createDeterministicAttachmentId(source, "system-file");
        assert.isNotNull(rawId);
        const attachment = {
          type: "file" as const,
          id: `${rawId}-txt`,
          name: "history.txt",
          mimeType: "text/plain",
          sizeBytes: 16,
        };
        const sourcePath = resolveAttachmentPath({ attachmentsDir, attachment });
        assert.isNotNull(sourcePath);
        yield* fs.writeFileString(sourcePath!, "Immutable bytes.");
        const context = {
          version: 1 as const,
          records: [
            {
              version: 1 as const,
              kind: "file" as const,
              contextId: ComposerContextId.make("historical-file"),
              label: attachment.name,
              attachmentId: attachment.id,
              name: attachment.name,
              mimeType: attachment.mimeType,
              sizeBytes: attachment.sizeBytes,
            },
          ],
        };
        const attachmentsJson = yield* encodeAttachments([attachment]);
        const contextJson = yield* encodeMessageContext(context);
        yield* sql`INSERT INTO projection_thread_messages (message_id, thread_id, role, text, turn_id, attachments_json, context_json, is_streaming, created_at, updated_at)
      VALUES ('system-file-question', ${source}, 'user', 'Original question', 'system-turn', NULL, NULL, 0, '2026-01-01T00:00:01.000Z', '2026-01-01T00:00:01.000Z'),
        ('system-file-history', ${source}, 'system', 'Preserve this system history.', 'system-turn', ${attachmentsJson}, ${contextJson}, 0, '2026-01-01T00:00:02.000Z', '2026-01-01T00:00:02.000Z'),
        ('system-file-answer', ${source}, 'assistant', 'Completed answer', 'system-turn', NULL, NULL, 0, '2026-01-01T00:00:03.000Z', '2026-01-01T00:00:03.000Z')`;
        const importer = yield* LegacyImporter.LegacyV1ThreadImporter;
        yield* importer.reconcileShells;
        yield* importer.ensureTranscript(source);
        const command = {
          type: "thread.fork" as const,
          commandId: CommandId.make("system-file-fork"),
          originThreadId: source,
          newThreadId: target,
          sourceAssistantMessageId: MessageId.make("system-file-answer"),
          workspaceMode: "local" as const,
        };
        const receipt = yield* forkConversation(command);
        yield* (yield* OrchestratorV2).dispatch({
          type: "thread.delete",
          commandId: CommandId.make("system-file-source-delete"),
          threadId: source,
        });
        // The fork still shows the deleted source's history, so the source's
        // cleanup leaves the shared file alone.
        assert.deepEqual(yield* (yield* ProjectionStoreV2).getThreadAttachmentIds(source), []);
        assert.isTrue(yield* fs.exists(sourcePath!));
        const snapshots = yield* Snapshots.ConversationSnapshotService;
        const captured = yield* snapshots.capture({
          threadId: target,
          selection: { workLog: true, reasoning: true, throughMessageId: null },
        });
        assert.equal(
          captured.attachmentFiles.size,
          1,
          "The fork must keep system-only bytes after its source is gone",
        );
        const system = captured.snapshot.messages.find((message) => message.role === "system");
        assert.ok(system);
        assert.equal(system.text, "Preserve this system history.");
        // Shared, not copied: the fork names the source's file.
        assert.equal(receipt.forkAttachmentIdMap[attachment.id], attachment.id);
        const ownedId = attachment.id;
        assert.equal(system.attachments[0]?.localId, ownedId);
        const targetProjection = yield* (yield* ProjectionStoreV2).getThreadProjection(target);
        const systemItem = targetProjection.visibleTurnItems
          .map((row) => row.item)
          .find(
            (item) =>
              item.type === "dynamic_tool" && item.toolName === HISTORICAL_SYSTEM_MESSAGE_TOOL_NAME,
          );
        assert.ok(systemItem?.type === "dynamic_tool");
        const systemRecord = yield* decodeHistoricalSystemMessage(systemItem.input);
        assert.deepEqual(systemRecord.context, {
          ...context,
          records: [{ ...context.records[0]!, attachmentId: ownedId }],
        });
        assert.equal(
          yield* fs.readFileString(captured.attachmentFiles.get(ownedId)!),
          "Immutable bytes.",
        );
        const archive = yield* (yield* Exports.ConversationExportService).produce({
          threadId: target,
          format: "scic",
          delivery: "file",
          options: { includeWorkLog: true, includeReasoning: true, range: { _tag: "whole" } },
        });
        assert.ok(archive.output._tag === "file");
        const bytes = yield* fs.readFile(archive.output.path);
        const sha256 = yield* (yield* Digest.Digest).digest(Digest.sha256, bytes);
        const importDirectory = yield* fs.makeTempDirectoryScoped({
          prefix: "fork-system-package-",
        });
        const parsed = yield* readScicPackage({
          importId: yield* decodeImportId("cimp_0f8e7d6c-5b4a-4938-8271-605f4e3d2c1b"),
          packagePath: archive.output.path,
          packageBytes: bytes.byteLength,
          packageSha256: yield* decodeDigest(`sha256:${Hex.encode(sha256)}`),
          attachmentsDirectory: importDirectory,
        });
        assert.equal(parsed.attachments.length, 1);
        assert.equal(
          parsed.snapshot.messages.find((message) => message.role === "system")?.text,
          system.text,
        );
        assert.deepEqual(
          (yield* snapshots.capture({
            threadId: target,
            selection: { workLog: true, reasoning: true, throughMessageId: null },
          })).snapshot.messages,
          captured.snapshot.messages,
        );
        // Deleting the last conversation that shows it releases the system file.
        yield* (yield* OrchestratorV2).dispatch({
          type: "thread.delete",
          commandId: CommandId.make("system-file-target-delete"),
          threadId: target,
        });
        assert.deepEqual(yield* (yield* ProjectionStoreV2).getReleasableFiles(target), [
          attachment.id,
        ]);
      }).pipe(Effect.provide(testLayer), Effect.timeout("15 seconds")),
    ),
);
