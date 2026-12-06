import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import { ProjectId } from "./baseSchemas.ts";
import { isProviderSendTurnSupportedImageMimeType } from "./chatAttachment.ts";
import { OrchestrationGetTurnDiffInput } from "./checkpointDiff.ts";
import {
  OrchestrationEvent,
  ThreadCreatedPayload,
  ThreadMessageSentPayload,
  ThreadMetaUpdatedPayload,
} from "./legacy/orchestrationEvent.ts";
import { OrchestrationDispatchCommandError } from "./orchestrationDispatch.ts";
import { OrchestrationProjectShell } from "./orchestrationProject.ts";
import {
  ProjectIconOverride,
  ProjectUpdatePayload,
  ReceivedProjectIcon,
  StoredProjectIcon,
} from "./project.ts";
import { ProviderInstanceId } from "./providerInstance.ts";
import { DEFAULT_RUNTIME_MODE } from "./providerPolicy.ts";
import { OrchestrationMessage } from "./scientConversationView.ts";
import { OrchestrationThread, OrchestrationThreadShell } from "./scientOrchestrationSnapshot.ts";
import { ThreadLinkedPullRequest } from "./threadPullRequest.ts";

const decodeOrchestrationMessage = Schema.decodeUnknownEffect(OrchestrationMessage);
const decodeThreadMessageSentPayload = Schema.decodeUnknownEffect(ThreadMessageSentPayload);
const decodeThreadCreatedPayload = Schema.decodeUnknownEffect(ThreadCreatedPayload);
const encodeThreadCreatedPayload = Schema.encodeEffect(ThreadCreatedPayload);
const decodeOrchestrationThread = Schema.decodeUnknownEffect(OrchestrationThread);
const decodeOrchestrationThreadShell = Schema.decodeUnknownEffect(OrchestrationThreadShell);
const encodeOrchestrationThreadShell = Schema.encodeEffect(OrchestrationThreadShell);
const decodeOrchestrationEvent = Schema.decodeUnknownEffect(OrchestrationEvent);
const decodeThreadMetaUpdatedPayload = Schema.decodeUnknownEffect(ThreadMetaUpdatedPayload);
const decodeProjectUpdatePayload = Schema.decodeUnknownEffect(ProjectUpdatePayload);

// Attachments ride on persisted events and thread streams with no client
// version negotiation. A type this build does not know must decode instead of
// failing the whole message.
it.effect("tolerates attachment types from newer builds when decoding messages", () =>
  Effect.gen(function* () {
    const futureAttachment = {
      type: "somethingnew",
      id: "thread-1-00000000-0000-4000-8000-000000000003-glb",
      name: "scene.glb",
      mimeType: "model/gltf-binary",
      sizeBytes: 12,
    };

    const message = yield* decodeOrchestrationMessage({
      id: "message-1",
      role: "user",
      text: "look at this",
      attachments: [futureAttachment],
      turnId: null,
      streaming: false,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    assert.strictEqual(message.attachments?.length, 1);
    assert.strictEqual(message.attachments?.[0]!.type, "somethingnew");

    const payload = yield* decodeThreadMessageSentPayload({
      threadId: "thread-1",
      messageId: "message-1",
      role: "user",
      text: "look at this",
      attachments: [futureAttachment],
      turnId: null,
      streaming: false,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    assert.strictEqual(payload.attachments?.[0]!.type, "somethingnew");
  }),
);

it.effect("decodes thread.created runtime mode for historical events", () =>
  Effect.gen(function* () {
    const parsed = yield* decodeThreadCreatedPayload({
      threadId: "thread-1",
      projectId: "project-1",
      title: "Thread title",
      modelSelection: {
        provider: "codex",
        model: "gpt-5.4",
      },
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });

    assert.strictEqual(parsed.runtimeMode, DEFAULT_RUNTIME_MODE);
    assert.strictEqual(parsed.modelSelection.instanceId, "codex");
  }),
);

it.effect("defaults settled fields when decoding historical thread data", () =>
  Effect.gen(function* () {
    const common = {
      id: "thread-1",
      projectId: "project-1",
      title: "Historical thread",
      modelSelection: { provider: "codex", model: "gpt-5.4" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      latestTurn: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      archivedAt: null,
      session: null,
    };
    const thread = yield* decodeOrchestrationThread({
      ...common,
      deletedAt: null,
      messages: [],
      proposedPlans: [],
      activities: [],
      checkpoints: [],
    });
    const shell = yield* decodeOrchestrationThreadShell({
      ...common,
      latestUserMessageAt: null,
      hasPendingApprovals: false,
      hasPendingUserInput: false,
      hasActionableProposedPlan: false,
    });

    assert.strictEqual(thread.settledOverride, null);
    assert.strictEqual(thread.settledAt, null);
    assert.strictEqual(shell.settledOverride, null);
    assert.strictEqual(shell.settledAt, null);
    // Pre-link servers omit the array entirely.
    assert.deepStrictEqual(thread.pullRequests, []);
    assert.deepStrictEqual(shell.pullRequests, []);

    const legacyLink = {
      projectId: ProjectId.make("project-1"),
      repository: "acme/web",
      number: 42,
      url: "https://github.com/acme/web/pull/42",
    };
    const oldServerShell = yield* decodeOrchestrationThreadShell({
      ...common,
      latestUserMessageAt: null,
      hasPendingApprovals: false,
      hasPendingUserInput: false,
      hasActionableProposedPlan: false,
      linkedPullRequest: legacyLink,
    });
    assert.deepStrictEqual(oldServerShell.pullRequests, []);
    assert.deepStrictEqual(oldServerShell.linkedPullRequest, legacyLink);

    // A decoder from before the array must still read its single-link field
    // after a new server encodes the expanded snapshot.
    const oldLinkFields = Schema.Struct({
      linkedPullRequest: Schema.optional(ThreadLinkedPullRequest),
    });
    const newServerWire = yield* encodeOrchestrationThreadShell({
      ...oldServerShell,
      pullRequests: [
        {
          host: "github.com",
          repository: legacyLink.repository,
          number: legacyLink.number,
          url: legacyLink.url,
          source: "agent",
          linkedAt: common.createdAt,
          snapshot: null,
          stack: null,
        },
      ],
    });
    const oldClientFields = yield* Schema.decodeUnknownEffect(oldLinkFields)(newServerWire);
    assert.deepStrictEqual(oldClientFields.linkedPullRequest, legacyLink);
  }),
);

// A stored event that fails to decode stops the event store read, and with it
// server startup, so rows written before `turnId` existed must still load.
it.effect("decodes a legacy message-sent event persisted without turnId", () =>
  Effect.gen(function* () {
    const event = yield* decodeOrchestrationEvent({
      sequence: 539,
      eventId: "event-message-legacy-1",
      aggregateKind: "thread",
      aggregateId: "thread-1",
      type: "thread.message-sent",
      occurredAt: "2026-01-01T00:00:00.000Z",
      commandId: "cmd-message-legacy-1",
      causationEventId: null,
      correlationId: "cmd-message-legacy-1",
      metadata: {},
      payload: {
        threadId: "thread-1",
        messageId: "message-1",
        role: "user",
        text: "written before turn ids were recorded",
        streaming: false,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    });
    assert.strictEqual(event.type, "thread.message-sent");
    if (event.type !== "thread.message-sent") return;
    assert.strictEqual(event.payload.turnId, null);
  }),
);

it.effect("decodes preserved Claude fork events with conservative new defaults", () =>
  Effect.gen(function* () {
    const base = {
      sequence: 1,
      eventId: "event-fork-legacy",
      aggregateKind: "thread",
      aggregateId: "fork-thread",
      occurredAt: "2026-08-08T00:00:00.000Z",
      commandId: "cmd-fork-legacy",
      causationEventId: null,
      correlationId: "cmd-fork-legacy",
      metadata: {},
    } as const;
    const forked = yield* decodeOrchestrationEvent({
      ...base,
      type: "thread.forked",
      payload: {
        originThreadId: "origin-thread",
        newThreadId: "fork-thread",
        forkAtTurnCount: 2,
        workspaceMode: "local",
        fidelityMode: "chat-only",
        createdAt: "2026-08-08T00:00:00.000Z",
      },
    });
    const completed = yield* decodeOrchestrationEvent({
      ...base,
      eventId: "event-fork-completed-legacy",
      type: "thread.fork-completed",
      payload: {
        threadId: "fork-thread",
        fidelityMode: "replay",
      },
    });

    if (forked.type !== "thread.forked" || completed.type !== "thread.fork-completed") {
      return assert.fail("Expected preserved fork events to decode.");
    }
    assert.strictEqual(forked.payload.providerMode, "transcript-bootstrap");
    assert.deepStrictEqual(forked.payload.attachmentCopies, []);
    assert.strictEqual(completed.payload.checkpointStatus, "unavailable");
    assert.strictEqual(completed.payload.workspaceStatus, "project-root");
  }),
);

it.effect("normalizes legacy object-shaped modelSelection.options on decode", () =>
  Effect.gen(function* () {
    const parsed = yield* decodeThreadCreatedPayload({
      threadId: "thread-1",
      projectId: "project-1",
      title: "Legacy options thread",
      modelSelection: {
        provider: "claudeAgent",
        model: "claude-opus-4-6",
        options: {
          effort: "max",
          fastMode: true,
          // Falsy/garbage entries are dropped, matching migration 026.
          emptyStr: "   ",
          nullish: null,
          nested: { foo: 1 },
        },
      },
      branch: null,
      worktreePath: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });

    assert.strictEqual(parsed.modelSelection.instanceId, ProviderInstanceId.make("claudeAgent"));
    assert.deepStrictEqual(parsed.modelSelection.options, [
      { id: "effort", value: "max" },
      { id: "fastMode", value: true },
    ]);
  }),
);

// regression: 8d1d699f88 Refactor provider model selections to option arrays (#2246)
it.effect(
  "normalizes legacy object-shaped options on decode and re-encodes as canonical array",
  () =>
    Effect.gen(function* () {
      const decoded = yield* decodeThreadCreatedPayload({
        threadId: "thread-1",
        projectId: "project-1",
        title: "Round trip thread",
        modelSelection: {
          provider: "codex",
          model: "gpt-5.4",
          options: { fastMode: true },
        },
        branch: null,
        worktreePath: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      });

      const encoded = yield* encodeThreadCreatedPayload(decoded);
      assert.deepStrictEqual(encoded.modelSelection.options, [{ id: "fastMode", value: true }]);
    }),
);

it.effect("decodes active placement on existing metadata events while accepting old payloads", () =>
  Effect.gen(function* () {
    const payload = { threadId: "thread-1", updatedAt: "2026-01-01T00:00:00.000Z" };
    const oldPayload = yield* decodeThreadMetaUpdatedPayload(payload);
    assert.strictEqual(oldPayload.activeOrderKey, undefined);
    const resetPayload = yield* decodeThreadMetaUpdatedPayload({
      ...payload,
      activeOrderKey: null,
    });
    assert.strictEqual(resetPayload.activeOrderKey, null);
    const event = yield* decodeOrchestrationEvent({
      type: "thread.meta-updated",
      sequence: 1,
      eventId: "event-active-reorder",
      aggregateKind: "thread",
      aggregateId: "thread-1",
      occurredAt: "2026-01-02T00:00:00.000Z",
      commandId: "cmd-active-reorder",
      causationEventId: null,
      correlationId: null,
      metadata: {},
      payload: { ...payload, activeOrderKey: "gm" },
    });
    assert.strictEqual(event.type, "thread.meta-updated");
    if (event.type === "thread.meta-updated") {
      assert.strictEqual(event.payload.activeOrderKey, "gm");
      assert.strictEqual(event.payload.updatedAt, payload.updatedAt);
    }
  }),
);

it.effect("decodes historical project reassignment fields on thread.meta-updated", () =>
  Effect.gen(function* () {
    const parsed = yield* decodeThreadMetaUpdatedPayload({
      threadId: "thread-general",
      projectId: "project-research",
      workspaceRoot: null,
      branch: null,
      worktreePath: null,
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    assert.strictEqual(parsed.projectId, "project-research");
    assert.strictEqual(parsed.workspaceRoot, null);
  }),
);

it.effect("still decodes a persisted thread.meta-updated event carrying linkedPullRequest", () =>
  Effect.gen(function* () {
    const event = yield* decodeOrchestrationEvent({
      sequence: 1,
      eventId: "event-legacy-link",
      aggregateKind: "thread",
      aggregateId: "thread-1",
      type: "thread.meta-updated",
      occurredAt: "2026-01-01T00:00:00.000Z",
      commandId: "cmd-legacy-link",
      causationEventId: null,
      correlationId: "cmd-legacy-link",
      metadata: {},
      payload: {
        threadId: "thread-1",
        linkedPullRequest: {
          projectId: "project-1",
          repository: "pingdotgg/t3code",
          number: 42,
          url: "https://github.com/pingdotgg/t3code/pull/42",
        },
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    });
    if (event.type !== "thread.meta-updated") {
      assert.fail(`Expected thread.meta-updated event, received ${event.type}.`);
    }
    assert.strictEqual(event.payload.linkedPullRequest?.number, 42);
  }),
);

// regression: 34a12bc33f fix(web): reject unsupported composer image types at attach time (#6574)
it("isProviderSendTurnSupportedImageMimeType accepts raster formats and rejects svg", () => {
  assert.strictEqual(isProviderSendTurnSupportedImageMimeType("image/png"), true);
  assert.strictEqual(isProviderSendTurnSupportedImageMimeType("IMAGE/JPEG"), true);
  assert.strictEqual(isProviderSendTurnSupportedImageMimeType("image/svg+xml"), false);
});

const decodeProjectIcon = Schema.decodeUnknownEffect(ProjectIconOverride);
const encodeProjectIcon = Schema.encodeEffect(ProjectIconOverride);
const decodeStoredProjectIcon = Schema.decodeUnknownEffect(StoredProjectIcon);
const encodeStoredProjectIcon = Schema.encodeEffect(StoredProjectIcon);
const decodeReceivedProjectIcon = Schema.decodeUnknownEffect(ReceivedProjectIcon);
const encodeReceivedProjectIcon = Schema.encodeEffect(ReceivedProjectIcon);

// Historical pre-monogram validators describe the fallback records being recovered, not current writes.
const decodeOldIcon = Schema.decodeUnknownEffect(
  Schema.Union([
    Schema.Struct({ kind: Schema.Literal("lucide"), name: Schema.String, color: Schema.String }),
    Schema.Struct({ kind: Schema.Literal("emoji"), emoji: Schema.String }),
  ]),
);
const decodeNightlyIcon = Schema.decodeUnknownEffect(
  Schema.Union([
    Schema.Struct({
      kind: Schema.Literal("lucide"),
      name: Schema.String,
      color: Schema.String,
      // Fail if this field is ever sent; old validators must never see the new text.
      monogram: Schema.optional(Schema.Never),
    }),
    Schema.Struct({ kind: Schema.Literal("emoji"), emoji: Schema.String }),
  ]),
);

it.effect("writes canonical monograms while recovering legacy icons and project updates", () =>
  Effect.gen(function* () {
    const fallback = { kind: "lucide", name: "folder-code", color: "violet" } as const;
    for (const text of ["T3", "क्ष्म", "e\u0301"]) {
      const monogram = { kind: "monogram", text, color: "violet" } as const;
      const wire = yield* encodeProjectIcon(monogram);
      assert.deepEqual(wire, monogram);
      assert.deepEqual(yield* encodeStoredProjectIcon(monogram), monogram);
      assert.deepEqual(yield* encodeReceivedProjectIcon(monogram), monogram);
      assert.strictEqual((yield* Effect.exit(decodeOldIcon(wire)))._tag, "Failure");
      assert.strictEqual((yield* Effect.exit(decodeNightlyIcon(wire)))._tag, "Failure");
      const legacyWire = { ...fallback, monogramText: text };
      assert.deepEqual(yield* decodeOldIcon(legacyWire), fallback);
      assert.deepEqual(yield* decodeNightlyIcon(legacyWire), fallback);
      assert.deepEqual(yield* decodeProjectIcon(wire), monogram);
      assert.deepEqual(yield* decodeProjectIcon(monogram), monogram);
      for (const legacy of [legacyWire, { ...fallback, monogram: text }]) {
        assert.deepEqual(yield* decodeStoredProjectIcon(legacy), monogram);
        assert.deepEqual(yield* decodeReceivedProjectIcon(legacy), monogram);
        assert.deepEqual(yield* decodeProjectUpdatePayload({ projectIcon: legacy }), {
          projectIcon: monogram,
        });
      }
    }
    for (const icon of [
      { kind: "lucide", name: "alarm-clock", color: "blue" },
      { kind: "emoji", emoji: "🚀" },
    ] as const) {
      assert.deepEqual(yield* decodeProjectIcon(icon), icon);
      assert.deepEqual(yield* encodeProjectIcon(icon), icon);
    }
  }),
);

const encodeProjectShell = Schema.encodeEffect(OrchestrationProjectShell);
const decodeProjectShell = Schema.decodeUnknownEffect(OrchestrationProjectShell);
const decodeLegacyShell = Schema.decodeUnknownEffect(
  Schema.Struct({
    ...OrchestrationProjectShell.fields,
    projectIcon: Schema.optional(
      Schema.NullOr(
        Schema.Struct({
          kind: Schema.Literal("lucide"),
          name: Schema.String,
          color: Schema.String,
        }),
      ),
    ),
  }),
);

it.effect("recovers legacy monograms inside snapshots and writes their canonical shape", () =>
  Effect.gen(function* () {
    const projectIcon = { kind: "monogram", text: "क्ष्म", color: "violet" } as const;
    const shell = yield* encodeProjectShell({
      id: ProjectId.make("monogram"),
      title: "Monogram",
      workspaceRoot: "/tmp/monogram",
      defaultModelSelection: null,
      scripts: [],
      projectIcon,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    const fallback = { kind: "lucide", name: "folder-code", color: "violet" } as const;
    assert.deepEqual(shell.projectIcon, projectIcon);
    assert.deepEqual((yield* decodeProjectShell(shell)).projectIcon, projectIcon);
    for (const legacyIcon of [
      { ...fallback, monogramText: projectIcon.text },
      { ...fallback, monogram: projectIcon.text },
    ]) {
      const legacyShell = { ...shell, projectIcon: legacyIcon };
      assert.deepEqual((yield* decodeLegacyShell(legacyShell)).projectIcon, fallback);
      const recovered = yield* decodeProjectShell(legacyShell);
      assert.deepEqual(recovered.projectIcon, projectIcon);
      assert.deepEqual(yield* encodeProjectShell(recovered), shell);
    }
  }),
);

const decodeDispatchCommandError = Schema.decodeUnknownEffect(OrchestrationDispatchCommandError);
const decodeTurnDiffInput = Schema.decodeUnknownEffect(OrchestrationGetTurnDiffInput);

// regression: 8824f8f24f fix(web): retry failed thread bootstraps with a fresh id (#7664)
it.effect("decodes a dispatch error after its bootstrap thread was deleted", () =>
  Effect.gen(function* () {
    const error = yield* decodeDispatchCommandError({
      _tag: "OrchestrationDispatchCommandError",
      message: "Failed to create worktree.",
      bootstrapThreadDisposition: "deleted",
    });

    assert.strictEqual(error.bootstrapThreadDisposition, "deleted");
  }),
);

// regression: c2b9680a5e buuuunch of cleanup
it.effect("rejects turn diff input when fromTurnCount > toTurnCount", () =>
  Effect.gen(function* () {
    const result = yield* Effect.exit(
      decodeTurnDiffInput({
        threadId: "thread-1",
        fromTurnCount: 3,
        toTurnCount: 2,
      }),
    );
    assert.strictEqual(Exit.isFailure(result), true);
  }),
);
