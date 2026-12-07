import * as NodeURL from "node:url";
import { toolOutputImages } from "@t3tools/shared/toolOutput";
import { T3_MCP_TOOL_NAMES } from "@t3tools/shared/t3McpToolPresentation";
import * as NodeServices from "@effect/platform-node/NodeServices";
// SCIENT-FORK:START — Scient Extensions connectors: `node:crypto` must be the `NodeCrypto`
// namespace, so the platform crypto layer is imported as `PlatformNodeCrypto`.
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Expected connector names are computed synchronously, independent of the adapter's own hashing.
import * as NodeCrypto from "node:crypto";
import * as PlatformNodeCrypto from "@effect/platform-node/NodeCrypto";
// SCIENT-FORK:END
import { assert, describe, it } from "@effect/vitest";
import {
  ChatAttachmentId,
  ChatFileAttachment,
  ChatImageAttachment,
  CheckpointId,
  // SCIENT-FORK:START — Scient Extensions connectors.
  ConnectorId,
  // SCIENT-FORK:END
  EnvironmentId,
  MessageId,
  NodeId,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  type RuntimeRequestId,
  ThreadId,
  type ModelSelection,
  type OrchestrationV2AppThread,
  type OrchestrationV2ProviderFailure,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ProviderTurn,
  ProviderReplayEntry,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as Exit from "effect/Exit";
import { TestClock } from "effect/testing";
import { buildScientRuntimeInstructions } from "../../provider/ScientRuntimeInstructions.ts";
import { buildScientOrchestrationSystemPrompt } from "../../provider/ScientProviderInstructions.ts";
import { buildOpenCodeRuntimeGuidance } from "../../provider/OpenCodeDriverComposition.ts";
// SCIENT-FORK:START — Scient Extensions connectors.
import * as Semaphore from "effect/Semaphore";
import * as ExtensionDeliveryReceipts from "../../scient/extensions/ExtensionDeliveryReceipts.ts";
import * as ConnectorSessionDelivery from "../../scient/extensions/ConnectorSessionDelivery.ts";
import {
  ConnectorRuntime as ConnectorRuntimeTag,
  type ConnectorRuntimeShape,
  ExtensionDeliveryReceipts as ExtensionDeliveryReceiptsTag,
} from "../../scient/extensions/ExtensionsServices.ts";
// SCIENT-FORK:END

import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
// SCIENT-FORK:START — Scient Extensions connectors.
import type {
  McpConnectorRegistrationReporter,
  McpProviderSessionConnector,
} from "@t3tools/provider-core/server/mcpSession";
// SCIENT-FORK:END
import { htmlRenderFromToolItem, sentMessageFromToolItem } from "@t3tools/shared/toolOutput";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import {
  OPENCODE_2_STILL_STOPPING,
  OPENCODE_PROVIDER,
  t3McpServerName,
} from "@t3tools/provider-opencode/testing";
import { resolveAttachmentPath } from "../../attachmentStore.ts";
import { openCode2ReplayRuntime } from "./OpenCode2AdapterV2.testkit.ts";
import {
  makeProviderReplayGate,
  type ProviderReplayGate,
} from "@t3tools/provider-testing/replayGate";

const SESSION = "ses_f148ca2deffeJcwCnRQtb0YFNX";
const WORK = "/work/opencode2";
const instanceId = ProviderInstanceId.make("opencode");
const threadId = ThreadId.make("thread:opencode2-adapter");

const out = (type: string, input?: unknown): ProviderReplayEntry => ({
  type: "expect_outbound",
  frame: input === undefined ? { type } : { type, input },
});
const reply = (operation: string, data: unknown): ProviderReplayEntry => ({
  type: "emit_inbound",
  frame: { type: "sdk.response", operation, data },
});
const replyData = (operation: string, data: unknown) => reply(operation, { data });
const event = (
  type: string,
  data: Record<string, unknown>,
  label?: string,
  version = 1,
): ProviderReplayEntry => ({
  type: "emit_inbound",
  frame: {
    type: "sdk.event",
    event: {
      id: `evt_${type.replaceAll(".", "")}0000`,
      created: 1,
      type,
      ...(type.startsWith("rpc.") ? { location: { directory: WORK } } : {}),
      data,
      durable: { ...durable.durable, version },
    },
  },
  ...(label === undefined ? {} : { label }),
});
const durable = { durable: { aggregateID: SESSION, seq: 1, version: 1 } };

const mcpRules = [
  { action: "t3-code-*", resource: "*", effect: "deny" },
  { action: "t3-code-c26f2f1fb6fbbcc2_*", resource: "*", effect: "allow" },
  { action: "t3u-*", resource: "*", effect: "deny" },
];
const t3Rules = [{ action: "*", resource: "*", effect: "allow" }, ...mcpRules];
const TITLE = "Prime check";
const sessionInfo = (overrides: Record<string, unknown> = {}) => ({
  id: SESSION,
  title: TITLE,
  permissions: t3Rules,
  projectID: "global",
  model: { id: "big-pickle", providerID: "opencode", variant: "default" },
  cost: 0,
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  time: { created: 1790656601394, updated: 1790656601394 },
  location: { directory: WORK },
  ...overrides,
});
const modelCatalog = {
  location: { directory: WORK },
  data: [
    {
      id: "big-pickle",
      modelID: "big-pickle",
      providerID: "opencode",
      family: "big-pickle",
      name: "Big Pickle",
      compatibility: { reasoningField: "reasoning_content" },
      package: "@opencode/ai/providers/openai-compatible",
      settings: { apiKey: "public", baseURL: "https://opencode.ai/zen/v1", provider: "opencode" },
      capabilities: { tools: true, input: ["text"], output: ["text"] },
      variants: [],
      time: { released: 1760659200000 },
      cost: [{ input: 0, output: 0, cache: { read: 0, write: 0 } }],
      status: "active",
      enabled: true,
      limit: { context: 200000, input: 160000, output: 32000 },
    },
  ],
};

const PROMPT_ID = "msg_0eb735d41001NJee1EvVePJAK5";
const promptAccepted = replyData("session.prompt", {
  id: PROMPT_ID,
  sessionID: SESSION,
  time: { created: 1790656601410 },
  type: "user",
  payload: { text: "hi" },
  delivery: "steer",
});

const messageGet = (
  messageID: string,
  found: Record<string, unknown> | "missing" = { text: "prompt", type: "user" },
): ReadonlyArray<ProviderReplayEntry> => [
  out("session.message.get", { sessionID: SESSION, messageID }),
  found === "missing"
    ? reply("session.message.get", {
        status: 404,
        body: {
          _tag: "MessageNotFoundError",
          sessionID: SESSION,
          messageID,
          message: `Message not found: ${messageID}`,
        },
      })
    : replyData("session.message.get", { id: messageID, time: { created: 1 }, ...found }),
];
const newestUserMessage = (messageID: string | null): ReadonlyArray<ProviderReplayEntry> => [
  out("message.list", { sessionID: SESSION, type: "user", order: "desc", limit: "1" }),
  reply("message.list", {
    data:
      messageID === null
        ? []
        : [{ id: messageID, time: { created: 1 }, text: "kept", type: "user" }],
    cursor: {},
  }),
];

const emptyShellInventory: ReadonlyArray<ProviderReplayEntry> = [
  out("shell.list", "<any>"),
  reply("shell.list", { location: { directory: WORK }, data: [] }),
];

const noOpenRequests: ReadonlyArray<ProviderReplayEntry> = [
  out("permission.list", { sessionID: SESSION }),
  replyData("permission.list", []),
  out("session.form.list", { sessionID: SESSION }),
  replyData("session.form.list", []),
];

const withInstructions = (
  entries: ReadonlyArray<ProviderReplayEntry>,
  expectedInstructions = "<any>",
): ReadonlyArray<ProviderReplayEntry> => {
  const first = entries.findIndex(
    (entry) =>
      entry.type === "expect_outbound" &&
      typeof entry.frame === "object" &&
      entry.frame !== null &&
      "type" in entry.frame &&
      [
        "session.prompt",
        "session.command",
        "session.compact",
        "command.list",
        "skill.list",
        "rpc.call",
      ].includes(String(entry.frame.type)),
  );
  // SCIENT-FORK:START — Scient Extensions connectors.
  // T3's instructions follow every MCP server the turn adds: its own, then its connectors.
  const after = entries.findLastIndex(
    // SCIENT-FORK:END
    (entry, index) =>
      index < first &&
      entry.type === "emit_inbound" &&
      typeof entry.frame === "object" &&
      entry.frame !== null &&
      "operation" in entry.frame &&
      entry.frame.operation === "mcp.add",
  );
  const at = after < 0 ? first : after + 1;
  return first < 0
    ? entries
    : [
        ...entries.slice(0, at),
        out("session.instructions.entry.put", {
          sessionID: SESSION,
          key: "t3-code",
          value: expectedInstructions,
        }),
        reply("session.instructions.entry.put", null),
        ...entries.slice(at),
      ];
};

const openCode2ReplayRuntimeWithInstructions = (
  entries: ReadonlyArray<ProviderReplayEntry>,
  options?: { readonly external?: boolean },
) => openCode2ReplayRuntime(withInstructions(entries), options);

const opening: ReadonlyArray<ProviderReplayEntry> = [
  out("event.subscribe"),
  out("model.list", "<any>"),
  reply("model.list", modelCatalog),
];
const directoryModels = (directory: string): ReadonlyArray<ProviderReplayEntry> => [
  out("model.list", { "location[directory]": directory }),
  reply("model.list", { ...modelCatalog, location: { directory } }),
];

const bigPickle: ModelSelection = { instanceId, model: "opencode/big-pickle" };
const policy = (runtimeMode: "full-access" | "approval-required" = "full-access") => ({
  runtimeMode,
  interactionMode: "default" as const,
  cwd: WORK,
});

const providerThread = (now: DateTime.Utc): OrchestrationV2ProviderThread => ({
  id: ProviderThreadId.make("provider-thread:opencode2-adapter"),
  driver: OPENCODE_PROVIDER,
  providerInstanceId: instanceId,
  providerSessionId: ProviderSessionId.make("provider-session:opencode2-adapter"),
  appThreadId: threadId,
  ownerNodeId: null,
  nativeThreadRef: { driver: OPENCODE_PROVIDER, nativeId: SESSION, strength: "strong" },
  nativeConversationHeadRef: null,
  status: "idle",
  firstRunOrdinal: null,
  lastRunOrdinal: null,
  handoffIds: [],
  forkedFrom: null,
  createdAt: now,
  updatedAt: now,
});

const turnInput = (
  thread: OrchestrationV2ProviderThread,
  modelSelection: ModelSelection = bigPickle,
  runtimeMode: "full-access" | "approval-required" = "full-access",
) => ({
  appThread: {
    title: TITLE,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
  } as OrchestrationV2AppThread,
  threadId,
  runId: RunId.make("run:opencode2-adapter"),
  runOrdinal: 1,
  providerTurnOrdinal: 1,
  attemptId: RunAttemptId.make("attempt:opencode2-adapter"),
  rootNodeId: NodeId.make("node:opencode2-adapter"),
  providerThread: thread,
  message: {
    messageId: MessageId.make("message:opencode2-adapter"),
    text: "hi",
    attachments: [],
    createdBy: "user" as const,
    creationSource: "web" as const,
    scheduledTaskId: undefined,
    senderThreadId: undefined,
  },
  modelSelection,
  runtimePolicy: policy(runtimeMode),
});

const buildPaths = [
  {
    action: "external_directory",
    resource: "/home/.local/share/opencode/tool-output/*",
    effect: "allow",
  },
];
const agentList = {
  location: { directory: WORK },
  data: [
    {
      id: "build",
      name: "Build",
      request: { settings: {}, headers: {}, body: {} },
      description: "The default agent.",
      mode: "primary",
      hidden: false,
      permissions: [{ action: "*", resource: "*", effect: "allow" }, ...buildPaths],
    },
  ],
};
const supervisedRules = [
  { action: "shell", resource: "*", effect: "ask" },
  { action: "edit", resource: "*", effect: "ask" },
  { action: "external_directory", resource: "*", effect: "ask" },
  ...buildPaths,
  ...mcpRules,
];

const shellAsk = {
  data: {
    id: "per_0eb7c4d7e001Pyt8o50Vi4KrOO",
    sessionID: SESSION,
    action: "shell",
    resources: ["echo FIRST"],
    save: ["echo *"],
    source: { type: "tool", messageID: "msg_0eb7c4330001dYFQKuTpfD780v", id: "call_1" },
  },
};
const shellAskEvent = event("permission.asked", shellAsk.data);
const colorForm = {
  id: "frm_0eb79ab35001fkvFECSh3wYNVD",
  sessionID: SESSION,
  title: "Questions",
  metadata: { kind: "question" },
  fields: [
    {
      key: "q0",
      title: "Color preference",
      description: "Which color do you prefer?",
      type: "string",
      options: [{ value: "Red", label: "Red" }],
      custom: true,
    },
  ],
};

const resumed = (
  entries: ReadonlyArray<ProviderReplayEntry>,
  options?: {
    readonly version?: "2.2.1" | "2.2.5" | "2.2.6" | "2.4.5";
    readonly shellRecovery?: ReadonlyArray<ProviderReplayEntry>;
    readonly lastRunOrdinal?: number;
    readonly pendingBackgroundTasks?: OrchestrationV2ProviderThread["pendingBackgroundTasks"];
    readonly goal?: OrchestrationV2ProviderThread["goal"];
    readonly contextUsage?: OrchestrationV2ProviderThread["contextUsage"];
    readonly external?: boolean;
    readonly supervised?: boolean;
    readonly instructions?: string;
    readonly processExit?: Effect.Effect<void>;
    readonly beforeResponse?: (path: string, method: string) => Effect.Effect<void>;
    readonly borrowers?: { current: number };
    readonly replayGate?: ProviderReplayGate;
    readonly attachmentsDir?: string;
    readonly resolveExtractedTextPath?: (path: string) => Effect.Effect<string | undefined>;
    readonly fileSystem?: FileSystem.FileSystem;
    readonly onPrompt?: (input: unknown) => void;
  },
) =>
  Effect.gen(function* () {
    const runtime = yield* openCode2ReplayRuntime(
      [
        ...opening,
        out("session.get", { sessionID: SESSION }),
        replyData("session.get", sessionInfo()),
        ...noOpenRequests,
        ...(options?.version === "2.2.5" || options?.version === "2.2.6"
          ? [out("rpc.call", "<any>"), reply("rpc.call", { output: null })]
          : []),
        ...(options?.shellRecovery ??
          (options?.version === undefined
            ? []
            : [
                ...(options.version === "2.2.6"
                  ? [out("job.list", { kind: "shell" }), reply("job.list", { data: [] })]
                  : emptyShellInventory),
              ])),
        ...withInstructions(
          [
            ...(options?.supervised === true
              ? [
                  out("agent.list", "<any>"),
                  reply("agent.list", agentList),
                  out("session.update", { sessionID: SESSION, permissions: supervisedRules }),
                  reply("session.update", null),
                ]
              : []),
            ...entries,
          ],
          options?.instructions,
        ),
      ],
      {
        ...(options?.version === undefined ? {} : { version: options.version }),
        ...(options?.borrowers === undefined ? {} : { borrowers: options.borrowers }),
        ...(options?.fileSystem === undefined ? {} : { fileSystem: options.fileSystem }),
        ...(options?.onPrompt === undefined ? {} : { onPrompt: options.onPrompt }),
        ...(options?.external === undefined ? {} : { external: options.external }),
        ...(options?.processExit === undefined ? {} : { processExit: options.processExit }),
        ...(options?.beforeResponse === undefined
          ? {}
          : { beforeResponse: options.beforeResponse }),
        ...(options?.replayGate === undefined ? {} : { replayGate: options.replayGate }),
        ...(options?.attachmentsDir === undefined
          ? {}
          : { attachmentsDir: options.attachmentsDir }),
        ...(options?.resolveExtractedTextPath === undefined
          ? {}
          : { resolveExtractedTextPath: options.resolveExtractedTextPath }),
      },
    );
    const thread = yield* runtime.resumeThread({
      providerThread: {
        ...providerThread(yield* DateTime.now),
        ...(options?.lastRunOrdinal === undefined
          ? {}
          : { lastRunOrdinal: options.lastRunOrdinal }),
        ...(options?.goal === undefined ? {} : { goal: options.goal }),
        ...(options?.contextUsage === undefined ? {} : { contextUsage: options.contextUsage }),
        ...(options?.pendingBackgroundTasks === undefined
          ? {}
          : { pendingBackgroundTasks: options.pendingBackgroundTasks }),
      },
      threadId,
      modelSelection: bigPickle,
      runtimePolicy: policy(options?.supervised === true ? "approval-required" : "full-access"),
    });
    return { runtime, thread };
  });

const requestOf = (runtime: ProviderAdapter.ProviderAdapterV2SessionRuntime) =>
  runtime.events.pipe(
    Stream.filter(
      (
        event,
      ): event is Extract<
        ProviderAdapter.ProviderAdapterV2Event,
        { type: "runtime_request.updated" }
      > => event.type === "runtime_request.updated",
    ),
    Stream.map((event) => event.runtimeRequest),
    Stream.runHead,
    Effect.map(Option.getOrUndefined),
  );

const terminalOf = (runtime: ProviderAdapter.ProviderAdapterV2SessionRuntime) =>
  runtime.events.pipe(
    Stream.filter(
      (
        event,
      ): event is Extract<ProviderAdapter.ProviderAdapterV2Event, { type: "turn.terminal" }> =>
        event.type === "turn.terminal",
    ),
    Stream.runHead,
    Effect.map(Option.getOrUndefined),
  );

const history = {
  data: [
    {
      id: "msg_0eb732081001RntUJfRtTXOAjd",
      time: { created: 1790656585885 },
      text: "Think carefully step by step about whether 391 is prime, showing your reasoning, then answer in one short sentence.",
      type: "user",
    },
    {
      id: "msg_0eb7320a9001vve3OV5uNi2HRT",
      time: { created: 1790656585925, streamed: 1790656590719, completed: 1790656590736 },
      type: "assistant",
      agent: "build",
      model: { id: "space-bunny-free", providerID: "opencode", variant: "high" },
      content: [
        { type: "reasoning", text: "Check divisibility up to sqrt(391)." },
        { type: "text", text: "391 is not prime: it's the product 17 × 23." },
      ],
      finish: "stop",
      cost: 0,
      tokens: { input: 8701, output: 113, reasoning: 147, cache: { read: 489, write: 0 } },
    },
    {
      id: "msg_0eb733399001NhwTrB32UU6d6H",
      time: { created: 1790656590745 },
      type: "idle",
      outcome: "succeeded",
    },
  ],
  cursor: {},
};

const nativeGoal = (status: "active" | "paused" | "complete") => ({
  id: "goal-1",
  objective: "Write proof.txt",
  status,
  rounds: 2,
  maxRounds: 100,
  boot: "boot-1",
  updatedAt: 1,
  reason: "Checked proof.txt",
});

it.layer(McpProviderSessions.layer)("OpenCode2 adapter", (it) => {
  it.effect.each(
    (
      [
        "confirmed",
        "foreign-id",
        "foreign-session",
        "missing-id",
        "terminal-first",
        "native-start-foreign-id",
      ] as const
    ).map((proof) => ({
      caseTitle: `confirms only native-owned prompt boundaries: ${proof}`,
      proof,
    })),
  )("$caseTitle", ({ proof }) =>
    Effect.gen(function* () {
      let releaseTerminal: (() => void) | undefined;
      const nativeTerminalObserved = new Promise<void>((resolve) => {
        releaseTerminal = resolve;
      });
      const body: Record<string, unknown> = {
        id:
          proof === "foreign-id" || proof === "native-start-foreign-id"
            ? "msg_foreign_boundary"
            : PROMPT_ID,
        sessionID: proof === "foreign-session" ? "ses_foreign_boundary" : SESSION,
        time: { created: 1790656601410 },
        type: "user",
        payload: { text: "hi" },
        delivery: "steer",
      };
      if (proof === "missing-id") delete body.id;
      const terminalFrame = event("session.execution.succeeded", { sessionID: SESSION });
      const { runtime, thread } = yield* resumed(
        [
          out("session.prompt", { sessionID: SESSION, id: PROMPT_ID, text: "<any>" }),
          ...(proof === "terminal-first"
            ? [terminalFrame]
            : proof === "native-start-foreign-id"
              ? [event("session.execution.started", { sessionID: SESSION })]
              : []),
          replyData("session.prompt", body),
          ...(proof === "terminal-first" || proof === "missing-id" ? [] : [terminalFrame]),
        ],
        proof === "terminal-first" || proof === "native-start-foreign-id"
          ? {
              beforeResponse: (path) =>
                path.endsWith("/prompt")
                  ? Effect.promise(() => nativeTerminalObserved)
                  : Effect.void,
            }
          : undefined,
      );
      const seen: ProviderAdapter.ProviderAdapterV2Event[] = [];
      const terminal = yield* Deferred.make<void>();
      const confirmed = yield* Deferred.make<void>();
      yield* runtime.events.pipe(
        Stream.runForEach((entry) =>
          Effect.gen(function* () {
            seen.push(entry);
            if (
              proof === "native-start-foreign-id" &&
              entry.type === "provider_turn.updated" &&
              entry.providerTurn.nativeAcceptance === "accepted"
            )
              releaseTerminal?.();
            if (entry.type === "turn.terminal") {
              releaseTerminal?.();
              yield* Deferred.succeed(terminal, undefined);
            }
            if (
              entry.type === "provider_turn.updated" &&
              entry.providerTurn.nativeTurnRef?.strength === "strong"
            ) {
              yield* Deferred.succeed(confirmed, undefined);
            }
          }),
        ),
        Effect.forkScoped,
      );
      const started = yield* runtime.startTurn(turnInput(thread)).pipe(Effect.exit);
      assert.equal(Exit.isSuccess(started), proof !== "missing-id");
      yield* Deferred.await(terminal);
      const expectedStrong = proof === "confirmed" || proof === "terminal-first";
      if (expectedStrong) yield* Deferred.await(confirmed);
      const receipts = seen.flatMap((entry) =>
        entry.type === "provider_turn.updated" ? [entry.providerTurn] : [],
      );
      const latest = receipts.at(-1);
      assert.ok(latest);
      assert.equal(latest.nativeTurnRef?.strength, expectedStrong ? "strong" : "weak");
      assert.equal(latest.status, proof === "missing-id" ? "failed" : "completed");
      assert.equal(latest.runAttemptId, turnInput(thread).attemptId);
      assert.equal(latest.providerThreadId, thread.id);
      if (expectedStrong) {
        assert.equal(
          latest.nativeTurnRef?.nativeId,
          `msg_t3_turn_${SESSION}:attempt:opencode2-adapter`,
        );
        assert.ok(latest.acceptedAt);
        assert.equal(latest.nativeAcceptance, "accepted");
      }
      if (expectedStrong || proof === "native-start-foreign-id") {
        assert.equal(latest.nativeAcceptance, "accepted");
        assert.ok(latest.acceptedAt);
      }
      if (proof === "native-start-foreign-id") {
        assert.isTrue(
          seen.some(
            (entry) =>
              entry.type === "provider_turn.updated" &&
              entry.providerTurn.status === "running" &&
              entry.providerTurn.nativeAcceptance === "accepted" &&
              entry.providerTurn.nativeTurnRef?.strength === "weak",
          ),
        );
      }
      if (proof === "terminal-first") {
        const terminalIndex = seen.findIndex((entry) => entry.type === "turn.terminal");
        const confirmedIndex = seen.findIndex(
          (entry) =>
            entry.type === "provider_turn.updated" &&
            entry.providerTurn.nativeTurnRef?.strength === "strong",
        );
        assert.isAbove(confirmedIndex, terminalIndex);
        assert.ok(latest.completedAt);
      }
    }).pipe(Effect.scoped),
  );

  it.effect.each(
    (
      ["appended", "last", "absent", "duplicate", "weak", "foreign-thread", "command-cut"] as const
    ).map((boundary) => ({
      caseTitle: `cuts frozen native forks at an inclusive confirmed boundary: ${boundary}`,
      boundary,
    })),
  )("$caseTitle", ({ boundary }) =>
    Effect.gen(function* () {
      const FORK = "ses_f1484db83ffeLGtrRCFimo1H0e";
      const selectedMessage = {
        id: PROMPT_ID,
        time: { created: 1 },
        text: "hi",
        type: "user",
      };
      const appended = { ...selectedMessage, id: "msg_appended", time: { created: 2 } };
      const commandPath = boundary === "command-cut";
      const command = { ...appended, id: "msg_command", time: { created: 3 } };
      const shouldFork =
        boundary === "appended" || boundary === "last" || boundary === "command-cut";
      const shouldRead = boundary !== "weak" && boundary !== "foreign-thread";
      const { runtime, thread } = yield* resumed([
        out("session.prompt", { sessionID: SESSION, id: PROMPT_ID, text: "<any>" }),
        promptAccepted,
        event("session.execution.succeeded", { sessionID: SESSION }),
        ...(shouldRead && !commandPath
          ? [
              out("message.list", { sessionID: SESSION, limit: "100", type: "user" }),
              reply("message.list", {
                data:
                  boundary === "absent"
                    ? [appended]
                    : boundary === "duplicate"
                      ? [selectedMessage, selectedMessage]
                      : boundary === "appended"
                        ? [appended, selectedMessage]
                        : [selectedMessage],
                cursor: {},
              }),
              out("message.list", { sessionID: SESSION, limit: "100", type: "synthetic" }),
              reply("message.list", { data: [], cursor: {} }),
            ]
          : []),
        ...(commandPath
          ? [
              out("message.list", { sessionID: SESSION, order: "asc", limit: "100" }),
              reply("message.list", { data: [selectedMessage, appended, command], cursor: {} }),
              out("message.list", { sessionID: SESSION, cursor: "cursor_next", limit: "1" }),
              reply("message.list", { data: [command], cursor: {} }),
            ]
          : []),
        ...(shouldFork
          ? [
              out("session.fork", {
                sessionID: SESSION,
                ...(boundary === "last" ? {} : { before: "msg_appended" }),
              }),
              replyData("session.fork", sessionInfo({ id: FORK })),
              out("session.update", { sessionID: FORK, permissions: "<any>" }),
              reply("session.update", null),
            ]
          : []),
      ]);
      const receipts: OrchestrationV2ProviderTurn[] = [];
      const terminal = yield* Deferred.make<void>();
      const confirmedBoundary = yield* Deferred.make<void>();
      yield* runtime.events.pipe(
        Stream.runForEach((entry) =>
          Effect.gen(function* () {
            if (entry.type === "provider_turn.updated") {
              receipts.push(entry.providerTurn);
              if (entry.providerTurn.nativeTurnRef?.strength === "strong") {
                yield* Deferred.succeed(confirmedBoundary, undefined);
              }
            }
            if (entry.type === "turn.terminal") yield* Deferred.succeed(terminal, undefined);
          }),
        ),
        Effect.forkScoped,
      );
      yield* runtime.startTurn(turnInput(thread));
      yield* Deferred.await(terminal);
      // The native execution can finish before the session.prompt response
      // confirms the exact message id; fork only after that receipt arrives.
      yield* Deferred.await(confirmedBoundary);
      const confirmed = receipts.at(-1);
      assert.ok(confirmed);
      assert.equal(confirmed.nativeTurnRef?.strength, "strong");
      assert.ok(confirmed.nativeTurnRef);
      const selected: OrchestrationV2ProviderTurn =
        boundary === "weak"
          ? { ...confirmed, nativeTurnRef: { ...confirmed.nativeTurnRef, strength: "weak" } }
          : boundary === "foreign-thread"
            ? { ...confirmed, providerThreadId: ProviderThreadId.make("foreign-provider-thread") }
            : confirmed;
      // A slash command after the selected turn is retained as a weak command-cursor turn.
      const commandTurn: OrchestrationV2ProviderTurn = {
        ...confirmed,
        id: ProviderTurnId.make("provider-turn:command"),
        ordinal: confirmed.ordinal + 1,
        nativeTurnRef: {
          ...confirmed.nativeTurnRef,
          nativeId: "command-cursor:cursor_next",
          strength: "weak",
        },
      };
      // Admission retained this turn only; native history may already contain a later prompt.
      const forked = yield* runtime
        .forkThread({
          sourceProviderThread: thread,
          sourceProviderTurns: [selected, ...(commandPath ? [commandTurn] : [])],
          providerTurnId: selected.id,
          targetThreadId: ThreadId.make("thread:opencode2-adapter:fork"),
        })
        .pipe(Effect.result);
      assert.equal(forked._tag, shouldFork ? "Success" : "Failure");
      if (forked._tag === "Success") assert.equal(forked.success.nativeThreadRef?.nativeId, FORK);
      else assert.equal(forked.failure._tag, "ProviderAdapterProtocolError");
    }).pipe(Effect.scoped),
  );

  it.effect.each(
    [false, true].map((external) => ({
      caseTitle: `writes exact Scient awareness through native OpenCode2 instructions with external ${external}`,
      external,
    })),
  )("$caseTitle", ({ external }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const capabilities = new Set(["documents:build", "skills:read", "compute"] as const);
        const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
        yield* mcpSessions.set({
          environmentId: EnvironmentId.make("opencode2-awareness"),
          threadId,
          providerSessionId: "opencode2-awareness",
          providerInstanceId: instanceId,
          endpoint: "http://127.0.0.1:3773/mcp",
          authorizationHeader: "Bearer thread-credential",
          capabilities,
          // SCIENT-FORK:START — Scient Extensions connectors.
          connectors: [],
          // SCIENT-FORK:END
        });
        yield* Effect.addFinalizer(() => mcpSessions.clear(threadId));
        const server = "t3-code-c26f2f1fb6fbbcc2";
        const instructions = [
          buildOpenCodeRuntimeGuidance(external ? undefined : capabilities),
          buildScientRuntimeInstructions({ harness: "OpenCode", model: bigPickle.model }),
          buildScientOrchestrationSystemPrompt(!external),
          // SCIENT-FORK:START — background-wait recovery: the ID exists only once the start result returns.
          external
            ? undefined
            : "To wait for a background shell you started (tests, a build), call `scient_background_wait` with `taskIds: [id]` in a later response, once the start result shows the shell ID, before you end your turn. Do not mark work you leave running, or PRs.",
          // SCIENT-FORK:END
        ]
          .filter(Boolean)
          .join("\n\n");
        const { runtime, thread } = yield* resumed(
          [
            ...(external
              ? []
              : [
                  out("mcp.add", {
                    server,
                    "location[directory]": WORK,
                    config: {
                      type: "remote",
                      url: "http://127.0.0.1:3773/mcp",
                      headers: { Authorization: "Bearer thread-credential" },
                      oauth: false,
                    },
                  }),
                  reply("mcp.add", null),
                ]),
            out("session.prompt", { sessionID: SESSION, text: "<any>" }),
            promptAccepted,
            event("session.execution.succeeded", { sessionID: SESSION }),
            ...(external
              ? []
              : [
                  out("mcp.remove", { server, "location[directory]": WORK }),
                  reply("mcp.remove", null),
                ]),
          ],
          { external, instructions },
        );
        const terminal = yield* terminalOf(runtime).pipe(Effect.forkScoped);
        const started = yield* runtime.startTurn(turnInput(thread)).pipe(Effect.forkScoped);
        // OpenCode before 2.2.6 loads a newly added server's tools after a debounce.
        yield* TestClock.adjust("250 millis");
        yield* Fiber.join(started);
        assert.equal((yield* Fiber.join(terminal))?.status, "completed");
        yield* runtime.unloadThread!({ providerThread: thread });
      }),
    ),
  );

  it.effect("switches the session's model and variant before a turn that changed them", () =>
    Effect.gen(function* () {
      const { runtime, thread } = yield* resumed([
        out("session.switchModel", {
          sessionID: SESSION,
          model: { providerID: "openrouter", id: "deepseek/deepseek-v4-flash", variant: "high" },
        }),
        reply("session.switchModel", null),
        out("session.prompt", { sessionID: SESSION, text: "<any>" }),
        promptAccepted,
        event("session.execution.succeeded", { sessionID: SESSION }),
      ]);
      assert.deepEqual(thread.nativeMetadata?.modelSelection, {
        ...bigPickle,
        options: [{ id: "variant", value: "default" }],
      });
      assert.equal(bigPickle.options, undefined);
      const terminal = yield* terminalOf(runtime).pipe(Effect.forkScoped);
      yield* runtime.startTurn(
        turnInput(thread, {
          instanceId,
          model: "openrouter/deepseek/deepseek-v4-flash",
          options: [{ id: "variant", value: "high" }],
        }),
      );
      assert.equal((yield* Fiber.join(terminal))?.status, "completed");
    }),
  );

  it.effect("never sends a saved variant the catalog model does not list", () =>
    Effect.gen(function* () {
      const { runtime, thread } = yield* resumed([
        out("session.prompt", { sessionID: SESSION, text: "<any>" }),
        promptAccepted,
        event("session.execution.succeeded", { sessionID: SESSION }),
      ]);
      const terminal = yield* terminalOf(runtime).pipe(Effect.forkScoped);
      yield* runtime.startTurn(
        turnInput(thread, { ...bigPickle, options: [{ id: "variant", value: "medium" }] }),
      );
      assert.equal((yield* Fiber.join(terminal))?.status, "completed");
    }),
  );

  it.effect("resumes through OpenCode with an empty native prompt", () =>
    Effect.gen(function* () {
      const { runtime, thread } = yield* resumed([
        out("session.prompt", { sessionID: SESSION, text: "" }),
        promptAccepted,
        event("session.execution.succeeded", { sessionID: SESSION }),
      ]);
      const terminal = yield* terminalOf(runtime).pipe(Effect.forkScoped);
      const { message, ...input } = turnInput(thread);
      yield* runtime.resumeTurn!({ ...input, messageId: message.messageId });
      assert.equal((yield* Fiber.join(terminal))?.status, "completed");
    }).pipe(Effect.scoped),
  );

  it.effect("ends a turn on the provider thread it started on", () =>
    Effect.gen(function* () {
      const { runtime, thread } = yield* resumed([
        out("session.prompt", { sessionID: SESSION, text: "<any>" }),
        promptAccepted,
        event("session.execution.succeeded", { sessionID: SESSION }),
      ]);
      const forkedRow = {
        ...thread,
        id: ProviderThreadId.make("provider-thread:opencode2-adapter:forked-run-row"),
      };
      const terminal = yield* terminalOf(runtime).pipe(Effect.forkScoped);
      yield* runtime.startTurn(turnInput(forkedRow));
      assert.equal((yield* Fiber.join(terminal))?.providerThreadId, forkedRow.id);
    }),
  );

  // OpenCode types an empty balance as provider.quota too, but answers it with
  // HTTP 402 and it never resets. Usage windows and budgets arrive as 429.
  it.effect.each([
    {
      name: "an out-of-funds provider.quota (402)",
      failureClass: "provider_error",
      error: {
        type: "provider.quota",
        message: "Upstream request failed: Insufficient account funds",
        status: 402,
      },
    },
    {
      name: "a provider.quota usage window (429)",
      failureClass: "usage_limit",
      error: {
        type: "provider.quota",
        message: "Subscription quota exceeded.",
        status: 429,
        response: {
          body: JSON.stringify({
            type: "error",
            error: { type: "GoUsageLimitError", message: "Subscription quota exceeded." },
          }),
        },
      },
    },
    {
      name: "a provider.rate-limit failure (429)",
      failureClass: "usage_limit",
      error: {
        type: "provider.rate-limit",
        message: "Rate limit exceeded: free-models-per-min.",
        status: 429,
      },
    },
  ] as const)("classifies $name as $failureClass", ({ error, failureClass }) =>
    Effect.gen(function* () {
      const { runtime, thread } = yield* resumed([
        out("session.prompt", { sessionID: SESSION, text: "<any>" }),
        promptAccepted,
        event("session.retry.scheduled", {
          sessionID: SESSION,
          assistantMessageID: "msg_0eb735d5b001oAFVeY5jz3WD4Z",
          attempt: 2,
          at: 2_001,
          error,
        }),
        event("session.execution.failed", { sessionID: SESSION, error }),
      ]);
      const collected = yield* runtime.events.pipe(
        Stream.takeUntil((event) => event.type === "turn.terminal"),
        Stream.runCollect,
        Effect.forkScoped,
      );
      yield* runtime.startTurn(turnInput(thread));
      const seen = yield* Fiber.join(collected);
      assert.deepInclude(errorRows(seen)[0], {
        status: "running",
        failure: { class: failureClass, code: error.type, message: error.message, retryable: true },
      });
      const ended = seen.find((event) => event.type === "turn.terminal");
      assert.equal(ended?.status, "failed");
      assert.deepEqual(ended?.failure, {
        class: failureClass,
        code: error.type,
        message: error.message,
        retryable: null,
      });
    }),
  );

  // regression: #29289 Claude weekly limits through claude-agent lost their usage-limit reset
  it.effect(
    "classifies a Claude weekly limit as a usage limit that resets at its reported time",
    () =>
      Effect.gen(function* () {
        const message =
          "You've hit your weekly limit · resets 9pm (Europe/Paris) Resets at 2026-11-02T20:00:00.000Z.";
        const { runtime, thread } = yield* resumed([
          out("session.prompt", { sessionID: SESSION, text: "<any>" }),
          promptAccepted,
          event("session.execution.failed", {
            sessionID: SESSION,
            error: { type: "provider.unknown", message },
          }),
        ]);
        const terminal = yield* terminalOf(runtime).pipe(Effect.forkScoped);
        yield* runtime.startTurn(turnInput(thread));
        const ended = yield* Fiber.join(terminal);
        assert.equal(ended?.status, "failed");
        assert.deepEqual(ended?.failure, {
          class: "usage_limit",
          code: "provider.unknown",
          message,
          retryable: null,
          resetAt: "2026-11-02T20:00:00.000Z",
        });
      }),
  );

  it.effect("ends the turn when its terminal event is one this build cannot decode", () =>
    Effect.gen(function* () {
      const { runtime, thread } = yield* resumed([
        out("session.prompt", { sessionID: SESSION, text: "<any>" }),
        promptAccepted,
        event("session.execution.interrupted", { sessionID: SESSION, reason: "budget" }),
      ]);
      const terminal = yield* terminalOf(runtime).pipe(Effect.forkScoped);
      yield* runtime.startTurn(turnInput(thread));
      assert.equal((yield* Fiber.join(terminal))?.status, "interrupted");
    }),
  );

  it.effect("stops running turns on an external server when the session closes", () =>
    Effect.gen(function* () {
      const scope = yield* Scope.make();
      const { runtime, thread } = yield* resumed(
        [
          out("session.prompt", { sessionID: SESSION, text: "<any>" }),
          promptAccepted,
          out("session.interrupt", { sessionID: SESSION }),
          reply("session.interrupt", { interrupted: true }),
        ],
        { external: true },
      ).pipe(Scope.provide(scope));
      yield* runtime.startTurn(turnInput(thread));
      yield* Scope.close(scope, Exit.void);
    }),
  );

  const childCreated = (child: string) => ({
    sessionID: child,
    slug: "proud-canyon",
    version: "2.0.18",
    projectID: "global",
    parentID: SESSION,
    location: { directory: WORK },
    subpath: "",
    title: "Sleep",
    agent: "general",
    model: { id: "big-pickle", providerID: "opencode", variant: "default" },
  });
  const backgroundLaunch = (child: string): ReadonlyArray<ProviderReplayEntry> => {
    const call = "call-background";
    const tool = { sessionID: SESSION, assistantMessageID: "msg_assistant", id: call };
    return [
      out("session.prompt", { sessionID: SESSION, id: PROMPT_ID, text: "<any>" }),
      promptAccepted,
      event("session.execution.started", { sessionID: SESSION }),
      event("session.tool.input.started", { ...tool, name: "subagent" }),
      event("session.tool.called", {
        ...tool,
        name: "subagent",
        input: { description: "Sleep", prompt: "sleep", background: true },
        executed: false,
      }),
      event("session.created", childCreated(child)),
      event("session.tool.progress", {
        ...tool,
        metadata: { sessionID: child, status: "running" },
      }),
    ];
  };
  const withLineage = (thread: OrchestrationV2ProviderThread) => ({
    ...turnInput(thread),
    appThread: {
      id: threadId,
      title: TITLE,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
    } as OrchestrationV2AppThread,
  });
  const continuationTurn = (
    thread: OrchestrationV2ProviderThread,
    offer: ProviderContinuationRequests.ProviderContinuationRequest,
    suffix = "wake",
  ) => ({
    ...withLineage(thread),
    runId: RunId.make(`run:opencode2-adapter:${suffix}`),
    runOrdinal: 2,
    providerTurnOrdinal: 2,
    attemptId: RunAttemptId.make(`attempt:opencode2-adapter:${suffix}`),
    message: {
      ...turnInput(thread).message,
      messageId: offer.messageId!,
      text: offer.detail ?? "",
      createdBy: "agent" as const,
      creationSource: "provider" as const,
    },
  });
  const CHILD = "ses_f1485c529ffea4URrYruwEg0Ja";
  const watchBackgroundTurn = (runtime: ProviderAdapter.ProviderAdapterV2SessionRuntime) =>
    Effect.gen(function* () {
      const attached = yield* Deferred.make<void>();
      const terminal = yield* runtime.events.pipe(
        Stream.tap((event) =>
          event.type === "subagent.updated" && event.subagent.childThreadId !== null
            ? Deferred.succeed(attached, undefined)
            : Effect.void,
        ),
        Stream.filter(
          (
            event,
          ): event is Extract<ProviderAdapter.ProviderAdapterV2Event, { type: "turn.terminal" }> =>
            event.type === "turn.terminal",
        ),
        Stream.runHead,
        Effect.map(Option.getOrUndefined),
        Effect.forkScoped,
      );
      return { attached: Deferred.await(attached), terminal: Fiber.join(terminal) };
    });
  it.effect.each([false, true, "thread", "failed", "burst", "unicode", "poll"] as const)(
    "tracks native background shells through launch, retained output, stop=%s",
    (stop) =>
      Effect.gen(function* () {
        const stopped = stop === true || stop === "thread" || stop === "poll";
        const exitCode = stop === "failed" ? 7 : 0;
        const shellID = "sh_background";
        const tool = {
          sessionID: SESSION,
          assistantMessageID: "msg_assistant",
          id: "call-shell",
        };
        const gate = makeProviderReplayGate(["shell-exit"]);
        const { runtime, thread } = yield* resumed(
          [
            out("session.prompt", { sessionID: SESSION, text: "<any>" }),
            promptAccepted,
            event("session.execution.started", { sessionID: SESSION }),
            event("session.tool.input.started", { ...tool, name: "shell" }),
            event("session.tool.called", {
              ...tool,
              name: "shell",
              input: { command: "echo retained", background: true },
              executed: false,
            }),
            event(
              "session.tool.success",
              {
                ...tool,
                content: [{ type: "text", text: "Launched" }],
                metadata: { shellID },
                executed: false,
              },
              undefined,
              2,
            ),
            out("shell.output", "<any>"),
            reply("shell.output", {
              location: { directory: WORK },
              data: { output: "retained\n", cursor: 9, size: 9, truncated: false },
            }),
            ...(stop === "poll"
              ? [out("shell.output", "<any>"), reply("shell.output", "<hang>")]
              : []),
            event("session.execution.succeeded", { sessionID: SESSION }),
            ...(stopped
              ? []
              : [
                  event(
                    "shell.exited",
                    { id: shellID, exit: exitCode, status: "exited" },
                    "shell-exit",
                  ),
                ]),
            ...(stop === "burst"
              ? Array.from({ length: 5 }, (_, page) => [
                  out("shell.output", { cursor: String(9 + page * 65536) }),
                  reply("shell.output", {
                    location: { directory: WORK },
                    data: {
                      output:
                        page === 4 ? "x".repeat(65519) + "FINAL DIAGNOSTIC\n" : "x".repeat(65536),
                      cursor: 9 + (page + 1) * 65536,
                      size: 9 + 5 * 65536,
                      truncated: false,
                    },
                  }),
                ]).flat()
              : stop === "unicode"
                ? ["😀" + "a".repeat(65532), ...Array(3).fill("a".repeat(65536)), "aaa"]
                    .map((output, page) => [
                      out("shell.output", { cursor: String(9 + page * 65536) }),
                      reply("shell.output", {
                        location: { directory: WORK },
                        data: {
                          output,
                          cursor: 9 + Math.min((page + 1) * 65536, 262147),
                          size: 9 + 262147,
                          truncated: false,
                        },
                      }),
                    ])
                    .flat()
                : [
                    out("shell.output", "<any>"),
                    reply("shell.output", {
                      location: { directory: WORK },
                      data: { output: "", cursor: 9, size: 9, truncated: false },
                    }),
                  ]),
            ...(stopped
              ? [
                  out("shell.remove", { id: shellID, "location[directory]": WORK }),
                  event("shell.exited", { id: shellID, exit: 143, status: "exited" }),
                  reply("shell.remove", null),
                ]
              : []),
          ],
          { replayGate: gate },
        );
        const items: Array<import("@t3tools/contracts").OrchestrationV2TurnItem> = [];
        const shellStarted = yield* Deferred.make<void>();
        const terminal = yield* runtime.events.pipe(
          Stream.tap((e) =>
            Effect.gen(function* () {
              if (e.type === "provider_thread.updated") {
                for (const task of e.providerThread.pendingBackgroundTasks ?? [])
                  assert.isUndefined(task.awaited);
              }
              if (e.type !== "turn_item.updated") return;
              items.push(e.turnItem);
              if (e.turnItem.type === "command_execution" && e.turnItem.output === "retained\n")
                yield* Deferred.succeed(shellStarted, undefined);
            }),
          ),
          Stream.filter((e) => e.type === "turn.terminal"),
          Stream.runHead,
          Effect.forkScoped,
        );
        yield* runtime.startTurn(withLineage(thread));
        if (stop === "poll") {
          yield* Deferred.await(shellStarted);
          yield* TestClock.adjust("2 seconds");
        }
        yield* Fiber.join(terminal);
        assert.isTrue(yield* runtime.hasPendingBackgroundWorkForThread!(thread));
        for (const awaited of [true, false, true]) {
          const roster = yield* runtime.events.pipe(
            Stream.filter(
              (e) =>
                e.type === "provider_thread.updated" &&
                e.providerThread.pendingBackgroundTasks?.some(
                  (task) => task.taskId === shellID && (task.awaited === true) === awaited,
                ) === true,
            ),
            Stream.runHead,
            Effect.forkScoped,
          );
          assert.deepEqual(
            yield* runtime.awaitBackgroundTasks!({
              providerThread: thread,
              taskIds: [shellID, shellID, "sh_unknown"],
              awaited,
            }),
            { matched: [shellID] },
          );
          yield* Fiber.join(roster);
        }
        assert.deepEqual(
          yield* runtime.awaitBackgroundTasks!({
            providerThread: {
              ...thread,
              nativeThreadRef: {
                driver: OPENCODE_PROVIDER,
                nativeId: "ses_foreign",
                strength: "strong",
              },
            },
            taskIds: [shellID],
            awaited: false,
          }),
          { matched: [] },
        );
        const settled = yield* runtime.events.pipe(
          Stream.tap((e) =>
            Effect.sync(() => {
              if (e.type === "turn_item.updated") items.push(e.turnItem);
            }),
          ),
          Stream.filter(
            (e) =>
              e.type === "provider_thread.updated" &&
              e.providerThread.pendingBackgroundTasks?.length === 0,
          ),
          Stream.runHead,
          Effect.forkScoped,
        );
        if (stop === "thread")
          yield* runtime.interruptTurn({
            providerThread: thread,
            providerTurnId: yield* providerTurnId,
            requestRuntimeRestart: true,
          });
        else if (stopped) yield* runtime.stopTask!({ providerThread: thread, taskId: shellID });
        else gate.release("shell-exit");
        yield* Fiber.join(settled);
        assert.isFalse(yield* runtime.hasPendingBackgroundWorkForThread!(thread));
        assert.deepEqual(
          yield* runtime.awaitBackgroundTasks!({
            providerThread: thread,
            taskIds: [shellID],
            awaited: true,
          }),
          // SCIENT-FORK:START — background-wait recovery: a finished shell reads as settled.
          { matched: [], settled: [shellID] },
          // SCIENT-FORK:END
        );
        assert.deepInclude(items.filter((i) => i.type === "command_execution").at(-1), {
          type: "command_execution",
          status: stopped ? "interrupted" : stop === "failed" ? "failed" : "completed",
          ...(stop === "failed" ? { exitCode: 7 } : {}),
          output:
            stop === "burst"
              ? "x".repeat(262127) + "FINAL DIAGNOSTIC\n"
              : stop === "unicode"
                ? "a".repeat(262143)
                : "retained\n",
        });
        assert.isFalse(items.some((i) => i.type === "subagent"));
      }),
  );

  it.effect.each([
    "shell",
    "job",
    "fallback",
    "descendant",
    "settled",
    "exited",
    "anchored",
    "awaited",
  ] as const)("recovers only owned native shells using %s inventory", (discovery) =>
    Effect.gen(function* () {
      const awaited = discovery === "awaited";
      const idAllocator = yield* IdAllocator.IdAllocatorV2.pipe(Effect.provide(IdAllocator.layer));
      const id = "sh_recovered";
      const info = {
        id,
        command: "sleep 600",
        status: discovery === "settled" ? "exited" : "running",
        ...(discovery === "settled" ? { exit: 0 } : {}),
        cwd: WORK,
        shell: "/bin/sh",
        file: "/remote/output",
        metadata: { sessionID: SESSION },
        time: { started: 1 },
      };
      const response = (data: unknown) => ({ location: { directory: WORK }, data });
      const inventory: Array<ProviderReplayEntry> =
        discovery === "shell"
          ? []
          : [
              out("job.list", { sessionID: SESSION, kind: "shell", descendants: "true" }),
              reply(
                "job.list",
                discovery === "fallback"
                  ? { status: 404, body: {} }
                  : {
                      data: [
                        {
                          kind: "shell",
                          shellID: id,
                          sessionID: discovery === "descendant" ? "ses_descendant" : SESSION,
                          command: info.command,
                          status: discovery === "settled" ? "completed" : "running",
                        },
                      ],
                    },
              ),
            ];
      if (discovery === "shell" || discovery === "fallback")
        inventory.push(
          out("shell.list", "<any>"),
          reply(
            "shell.list",
            response([info, { ...info, id: "sh_other", metadata: { sessionID: "ses_other" } }]),
          ),
        );
      inventory.push(
        out("shell.get", { id }),
        reply("shell.get", response(info)),
        out("shell.output", { id, cursor: "0" }),
        reply(
          "shell.output",
          response({ output: "retained", cursor: 8, size: 8, truncated: false }),
        ),
      );
      const gate = makeProviderReplayGate(["recovered-exit"]);
      const { runtime, thread } = yield* resumed(
        discovery === "settled"
          ? []
          : [
              ...(discovery === "exited"
                ? [event("shell.exited", { id, exit: 0, status: "exited" }, "recovered-exit")]
                : []),
              out("shell.output", { id, cursor: "8" }),
              reply(
                "shell.output",
                response({
                  output: discovery === "exited" ? " finished" : "",
                  cursor: discovery === "exited" ? 17 : 8,
                  size: discovery === "exited" ? 17 : 8,
                  truncated: false,
                }),
              ),
              ...(discovery === "exited"
                ? []
                : [out("shell.remove", { id }), reply("shell.remove", null)]),
            ],
        {
          version: discovery === "shell" ? "2.2.1" : "2.2.6",
          shellRecovery: inventory,
          external: true,
          ...(discovery === "anchored" ? { lastRunOrdinal: 7 } : {}),
          ...(awaited
            ? {
                pendingBackgroundTasks: [
                  {
                    taskId: id,
                    kind: "command" as const,
                    description: info.command,
                    awaited: true,
                  },
                ],
              }
            : {}),
          replayGate: gate,
        },
      );
      const items: Array<ProviderAdapter.ProviderAdapterV2Event> = [];
      const shellEnded = yield* Deferred.make<void>();
      const rosterEnded = yield* Deferred.make<void>();
      yield* runtime.events.pipe(
        Stream.runForEach((event) =>
          Effect.gen(function* () {
            if (
              event.type === "provider_thread.updated" &&
              event.sessionScoped === true &&
              event.providerThread.pendingBackgroundTasks?.length === 0
            )
              yield* Deferred.succeed(rosterEnded, undefined);
            if (event.type !== "turn_item.updated" || event.turnItem.type !== "command_execution")
              return;
            items.push(event);
            if (event.turnItem.status !== "running") yield* Deferred.succeed(shellEnded, undefined);
          }),
        ),
        Effect.forkScoped,
      );
      assert.deepEqual(
        thread.pendingBackgroundTasks ?? [],
        discovery === "settled"
          ? []
          : [
              {
                taskId: id,
                kind: "command",
                description: info.command,
                ...(awaited ? { awaited: true } : {}),
              },
            ],
      );
      assert.equal(
        yield* runtime.hasPendingBackgroundWorkForThread!(thread),
        discovery !== "settled",
      );
      yield* runtime.stopTask!({ providerThread: thread, taskId: "sh_other" });
      assert.deepEqual(
        yield* runtime.awaitBackgroundTasks!({
          providerThread: thread,
          taskIds: [id, "sh_other"],
          awaited: true,
        }),
        // SCIENT-FORK:START — background-wait recovery: a finished shell reads as settled.
        discovery === "settled" ? { matched: [], settled: [id] } : { matched: [id] },
        // SCIENT-FORK:END
      );
      assert.equal(
        yield* runtime.hasPendingBackgroundWorkForThread!(thread),
        discovery !== "settled",
      );
      if (discovery === "exited") gate.release("recovered-exit");
      else yield* runtime.stopTask!({ providerThread: thread, taskId: id });
      yield* Deferred.await(shellEnded);
      yield* Deferred.await(rosterEnded);
      assert.isFalse(yield* runtime.hasPendingBackgroundWorkForThread!(thread));
      const item = items;
      const projected = item.at(0);
      const stopped = item.at(-1);
      if (stopped?.type === "turn_item.updated" && stopped.turnItem.type === "command_execution") {
        assert.equal(
          stopped.turnItem.status,
          discovery === "settled" || discovery === "exited" ? "completed" : "interrupted",
        );
        assert.equal(
          stopped.turnItem.output,
          discovery === "exited" ? "retained finished" : "retained",
        );
        assert.equal(
          stopped.turnItem.id,
          projected?.type === "turn_item.updated" ? projected.turnItem.id : undefined,
        );
      }
      assert.equal(projected?.type, "turn_item.updated");
      if (projected?.type === "turn_item.updated") {
        assert.isTrue(
          item.every(
            (event) =>
              event.type === "turn_item.updated" &&
              event.turnItem.runId ===
                (discovery === "anchored"
                  ? idAllocator.derive.run({ threadId, ordinal: 7 })
                  : null),
          ),
        );
        assert.deepInclude(projected.turnItem, {
          type: "command_execution",
          input: info.command,
          output: "retained",
        });
      }
    }),
  );

  it.effect.each(["remove", "lookup", "output", "timeout"] as const)(
    "continues recovering and stopping native work when shell %s fails",
    (failure) =>
      Effect.gen(function* () {
        const ids = ["sh_unreachable", "sh_stoppable"];
        const info = (id: string) => ({
          id,
          command: "sleep 600",
          status: "running",
          cwd: WORK,
          shell: "/bin/sh",
          file: "/remote/output",
          metadata: { sessionID: SESSION },
          time: { started: 1 },
        });
        const response = (data: unknown) => ({ location: { directory: WORK }, data });
        const output = (id: string) => [
          out("shell.output", { id }),
          reply("shell.output", response({ output: "", cursor: 0, size: 0, truncated: false })),
        ];
        const gate = makeProviderReplayGate(["recovery-pending", "polled"]);
        const recovery = yield* resumed(
          [
            ...backgroundLaunch(CHILD),
            ...output(ids[0]!),
            out("shell.remove", { id: ids[0] }),
            reply("shell.remove", failure === "remove" ? { status: 500, body: {} } : null),
            ...output(ids[1]!),
            out("shell.remove", { id: ids[1] }),
            reply("shell.remove", null),
            out("session.interrupt", { sessionID: CHILD }),
            reply("session.interrupt", { interrupted: true }),
            out("session.interrupt", { sessionID: SESSION }),
            reply("session.interrupt", { interrupted: true }),
            event("session.execution.interrupted", { sessionID: SESSION }),
            ...(failure === "remove"
              ? [
                  ...output(ids[0]!),
                  out("shell.remove", { id: ids[0] }),
                  reply("shell.remove", null),
                ]
              : []),
          ],
          {
            version: "2.2.1",
            replayGate: gate,
            shellRecovery: [
              out("shell.list", "<any>"),
              reply("shell.list", response(ids.map(info))),
              ...(failure === "timeout"
                ? [
                    out("shell.get", { id: ids[0] }),
                    reply("shell.get", "<hang>"),
                    event(
                      "session.execution.succeeded",
                      { sessionID: "ses_unrelated" },
                      "recovery-pending",
                    ),
                    ...ids.map((id) => out("shell.output", { id })),
                    ...ids.map(() =>
                      reply(
                        "shell.output",
                        response({ output: "", cursor: 0, size: 0, truncated: false }),
                      ),
                    ),
                    event("session.execution.succeeded", { sessionID: "ses_unrelated" }, "polled"),
                  ]
                : ids.flatMap((id) => [
                    out("shell.get", { id }),
                    reply(
                      "shell.get",
                      id === ids[0] && failure === "lookup"
                        ? { status: 500, body: {} }
                        : response(info(id)),
                    ),
                    ...(id === ids[0] && failure === "lookup"
                      ? []
                      : id === ids[0] && failure === "output"
                        ? [
                            out("shell.output", { id }),
                            reply("shell.output", { status: 500, body: {} }),
                          ]
                        : output(id)),
                  ])),
            ],
          },
        ).pipe(Effect.forkScoped);
        if (failure === "timeout") {
          yield* Effect.promise(() => gate.waitForReached("recovery-pending"));
          yield* TestClock.adjust("5 seconds");
        }
        const { runtime, thread } = yield* Fiber.join(recovery);
        const recovered = yield* runtime.events.pipe(
          Stream.takeUntil(
            (event) =>
              event.type === "provider_thread.updated" &&
              event.providerThread.pendingBackgroundTasks?.length === 2,
          ),
          Stream.runCollect,
        );
        assert.sameMembers(
          recovered.flatMap((event) =>
            event.type === "turn_item.updated" && event.turnItem.type === "command_execution"
              ? [event.turnItem.nativeItemRef?.nativeId]
              : [],
          ),
          ids,
        );
        if (failure === "timeout") {
          gate.release("recovery-pending");
          yield* Effect.promise(() => gate.waitForReached("polled"));
          gate.release("polled");
        }
        const watch = yield* watchBackgroundTurn(runtime);
        yield* runtime.startTurn(withLineage(thread));
        yield* watch.attached;
        yield* runtime.interruptTurn({
          providerThread: thread,
          providerTurnId: yield* providerTurnId,
          requestRuntimeRestart: true,
        });
        assert.equal((yield* watch.terminal)?.status, "interrupted");
        assert.equal(
          yield* runtime.hasPendingBackgroundWorkForThread!(thread),
          failure === "remove",
        );
        if (failure === "remove")
          yield* runtime.stopTask!({ providerThread: thread, taskId: ids[0]! });
        assert.isFalse(yield* runtime.hasPendingBackgroundWorkForThread!(thread));
      }),
  );

  it.effect("keeps background subagents running when a turn is interrupted to restart it", () =>
    Effect.gen(function* () {
      const { runtime, thread } = yield* resumed([
        ...backgroundLaunch(CHILD),
        out("session.interrupt", { sessionID: SESSION }),
        reply("session.interrupt", { interrupted: true }),
        event("session.execution.interrupted", { sessionID: SESSION }),
      ]);
      const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
      yield* Effect.addFinalizer(() => mcpSessions.clear(threadId));
      const watch = yield* watchBackgroundTurn(runtime);
      yield* runtime.startTurn(withLineage(thread));
      yield* watch.attached;
      // The child's nested T3 MCP results live under the root thread and outlive its turn.
      const childResult = { message: "Child note" };
      yield* mcpSessions.recordToolResult(threadId, "send_to_user", childResult, {
        sentMessage: childResult.message,
      });
      yield* runtime.interruptTurn({
        providerThread: thread,
        providerTurnId: yield* providerTurnId,
      });
      assert.equal((yield* watch.terminal)?.status, "interrupted");
      assert.isTrue(yield* runtime.hasPendingBackgroundWork!);
      assert.deepEqual(yield* mcpSessions.takeToolResult(threadId, "send_to_user", childResult), {
        sentMessage: childResult.message,
      });
    }).pipe(Effect.scoped),
  );

  it.effect("stops background subagents on a user Stop", () =>
    Effect.gen(function* () {
      const { runtime, thread } = yield* resumed([
        ...backgroundLaunch(CHILD),
        out("session.interrupt", { sessionID: CHILD }),
        reply("session.interrupt", { interrupted: true }),
        out("session.interrupt", { sessionID: SESSION }),
        reply("session.interrupt", { interrupted: true }),
        event("session.execution.interrupted", { sessionID: SESSION }),
      ]);
      const watch = yield* watchBackgroundTurn(runtime);
      yield* runtime.startTurn(withLineage(thread));
      yield* watch.attached;
      yield* runtime.interruptTurn({
        providerThread: thread,
        providerTurnId: yield* providerTurnId,
        requestRuntimeRestart: true,
      });
      assert.equal((yield* watch.terminal)?.status, "interrupted");
      assert.isFalse(yield* runtime.hasPendingBackgroundWork!);
    }),
  );

  it.effect("gives a background subagent the rules of a mode changed while it runs", () =>
    Effect.gen(function* () {
      const { runtime, thread } = yield* resumed([
        ...backgroundLaunch(CHILD),
        event("session.execution.succeeded", { sessionID: SESSION }),
        out("agent.list", "<any>"),
        reply("agent.list", agentList),
        out("session.update", { sessionID: SESSION, permissions: supervisedRules }),
        reply("session.update", null),
        out("session.update", {
          sessionID: CHILD,
          permissions: [...supervisedRules.slice(0, 3), ...mcpRules],
        }),
        reply("session.update", null),
        out("session.prompt", { sessionID: SESSION, text: "<any>" }),
        promptAccepted,
        event("session.execution.succeeded", { sessionID: SESSION }),
      ]);
      const firstEnded = yield* Deferred.make<void>();
      const ended = yield* runtime.events.pipe(
        Stream.filter(
          (
            event,
          ): event is Extract<ProviderAdapter.ProviderAdapterV2Event, { type: "turn.terminal" }> =>
            event.type === "turn.terminal",
        ),
        Stream.tap(() => Deferred.succeed(firstEnded, undefined)),
        Stream.take(2),
        Stream.runCollect,
        Effect.forkScoped,
      );
      yield* runtime.startTurn(withLineage(thread));
      yield* Deferred.await(firstEnded);
      yield* runtime.startTurn({
        ...withLineage(thread),
        runId: RunId.make("run:opencode2-adapter:2"),
        runOrdinal: 2,
        providerTurnOrdinal: 2,
        attemptId: RunAttemptId.make("attempt:opencode2-adapter:2"),
        runtimePolicy: policy("approval-required"),
      });
      assert.deepEqual(
        [...(yield* Fiber.join(ended))].map((terminal) => terminal.status),
        ["completed", "completed"],
      );
    }),
  );

  const returnedRunning = (id: string): ProviderReplayEntry => ({
    type: "emit_inbound",
    frame: {
      type: "sdk.event",
      event: {
        id: `evt_toolsuccess_${id}`,
        created: 1,
        type: "session.tool.success",
        data: {
          sessionID: SESSION,
          assistantMessageID: "msg_assistant",
          id,
          content: [{ type: "text", text: "The subagent is working in the background." }],
          metadata: { sessionID: CHILD, status: "running" },
          executed: true,
        },
        durable: { aggregateID: SESSION, seq: 1, version: 2 },
      },
    },
  });
  const callAgain = (
    input: Record<string, unknown>,
    { id = "call-again", writesRules = true } = {},
  ): ReadonlyArray<ProviderReplayEntry> => {
    const tool = { sessionID: SESSION, assistantMessageID: "msg_assistant", id };
    return [
      event("session.tool.input.started", { ...tool, name: "subagent" }),
      event("session.tool.called", {
        ...tool,
        name: "subagent",
        input: { description: "Again", prompt: "also this", sessionID: CHILD, ...input },
        executed: false,
      }),
      event("session.tool.progress", {
        ...tool,
        metadata: { sessionID: CHILD, status: "running" },
      }),
      // The adapter writes a child's rules only when they changed.
      ...(writesRules
        ? [
            out("session.update", { sessionID: CHILD, permissions: "<any>" }),
            reply("session.update", null),
          ]
        : []),
      returnedRunning(tool.id),
    ];
  };
  const childReport = (inboxID: string, text: string, description = "Sleep") =>
    event("session.inbox.enqueued", {
      inboxID,
      sessionID: SESSION,
      item: {
        type: "synthetic",
        payload: {
          text: `<subagent sessionID="${CHILD}" state="completed" description="${description}">\n${text}\n</subagent>`,
          description,
          metadata: { source: "subagent", childID: CHILD, agent: "General", state: "completed" },
        },
        delivery: "steer",
      },
    });
  const watchCalls = (
    runtime: ProviderAdapter.ProviderAdapterV2SessionRuntime,
    thread: OrchestrationV2ProviderThread,
  ) =>
    Effect.gen(function* () {
      const calls = new Map<string, { status: string; result: string | null }>();
      const callsById = new Map<string, { status: string; result: string | null }>();
      const childTurns = new Map<string, string>();
      const callsAtChildTurnStart = new Map<
        string,
        Record<string, { status: string; result: string | null }>
      >();
      const state: { roster: ReadonlyArray<unknown> | undefined } = { roster: undefined };
      let wake = yield* Deferred.make<void>();
      yield* runtime.events.pipe(
        Stream.tap((event) =>
          Effect.gen(function* () {
            if (event.type === "subagent.updated") {
              callsById.set(event.subagent.nativeTaskRef?.nativeId ?? "", {
                status: event.subagent.status,
                result: event.subagent.result,
              });
            }
            if (event.type === "subagent.updated" && event.subagent.title !== null) {
              calls.set(event.subagent.title, {
                status: event.subagent.status,
                result: event.subagent.result,
              });
            }
            if (event.type === "provider_thread.updated" && event.providerThread.id === thread.id) {
              state.roster = event.providerThread.pendingBackgroundTasks;
            }
            const id =
              event.type === "provider_turn.updated"
                ? event.providerTurn.nativeTurnRef?.nativeId
                : undefined;
            if (
              event.type === "provider_turn.updated" &&
              id?.startsWith(`${CHILD}:turn:`) === true
            ) {
              if (!childTurns.has(id)) {
                callsAtChildTurnStart.set(id, Object.fromEntries(calls));
              }
              childTurns.set(id, event.providerTurn.status);
            }
            yield* Deferred.succeed(wake, undefined);
          }),
        ),
        Stream.runDrain,
        Effect.forkScoped,
      );
      const until = (check: () => boolean): Effect.Effect<void> =>
        Effect.suspend(() => {
          if (check()) return Effect.void;
          return Effect.gen(function* () {
            wake = yield* Deferred.make<void>();
            if (check()) return;
            yield* Deferred.await(wake);
            yield* until(check);
          });
        });
      return { calls, callsById, callsAtChildTurnStart, childTurns, state, until };
    });
  const launchedAndRunning = [
    ...backgroundLaunch(CHILD),
    returnedRunning("call-background"),
    event("session.execution.started", { sessionID: CHILD }),
  ];

  it.effect.each([false])(
    "settles a failed background subagent with recovered child=%s",
    (recoveredChild) =>
      Effect.gen(function* () {
        const ids = yield* IdAllocator.IdAllocatorV2.pipe(Effect.provide(IdAllocator.layer));
        const childThreadId = ids.derive.subagentThread({
          driver: OPENCODE_PROVIDER,
          nativeThreadId: CHILD,
          providerInstanceId: instanceId,
        });
        const childProviderThread = {
          ...providerThread(yield* DateTime.now),
          id: ids.derive.providerThread({
            driver: OPENCODE_PROVIDER,
            nativeThreadId: CHILD,
            providerInstanceId: instanceId,
          }),
          appThreadId: childThreadId,
          nativeThreadRef: {
            driver: OPENCODE_PROVIDER,
            nativeId: CHILD,
            strength: "strong" as const,
          },
        };
        const shell = {
          id: "sh_old_child",
          command: "echo done",
          status: "exited",
          exit: 0,
          cwd: WORK,
          shell: "/bin/sh",
          file: "/remote/output",
          metadata: { sessionID: CHILD },
          time: { started: 1, completed: 2 },
        };
        const response = (data: unknown) => ({ location: { directory: WORK }, data });
        const { runtime, thread } = yield* resumed(
          [
            ...(recoveredChild
              ? [
                  out("session.get", { sessionID: CHILD }),
                  replyData("session.get", sessionInfo({ id: CHILD })),
                  out("permission.list", { sessionID: CHILD }),
                  replyData("permission.list", []),
                  out("session.form.list", { sessionID: CHILD }),
                  replyData("session.form.list", []),
                  out("shell.list", "<any>"),
                  reply("shell.list", response([shell])),
                  out("shell.get", { id: shell.id }),
                  reply("shell.get", response(shell)),
                  out("shell.output", { id: shell.id }),
                  reply(
                    "shell.output",
                    response({ output: "done", cursor: 4, size: 4, truncated: false }),
                  ),
                  out("session.update", { sessionID: CHILD, permissions: "<any>" }),
                  reply("session.update", null),
                ]
              : []),
            ...launchedAndRunning,
            // The parent turn ends, and the background child fails: it reports
            // nothing back, so its call has to end with the failure.
            event("session.execution.succeeded", { sessionID: SESSION }),
            event("session.execution.failed", {
              sessionID: CHILD,
              error: { type: "provider.quota", message: "Rate limit exceeded." },
            }),
          ],
          recoveredChild ? { version: "2.2.1" } : undefined,
        );
        if (recoveredChild)
          yield* runtime.resumeThread({
            providerThread: childProviderThread,
            threadId: childThreadId,
            modelSelection: bigPickle,
            runtimePolicy: policy(),
          });
        const childUpdates: Array<
          Extract<ProviderAdapter.ProviderAdapterV2Event, { type: "provider_thread.updated" }>
        > = [];
        const watch = yield* watchCalls(
          {
            ...runtime,
            events: runtime.events.pipe(
              Stream.tap((event) =>
                Effect.sync(() => {
                  if (
                    event.type === "provider_thread.updated" &&
                    event.providerThread.id === childProviderThread.id &&
                    event.providerThread.ownerNodeId !== null
                  )
                    childUpdates.push(event);
                }),
              ),
            ),
          },
          thread,
        );
        yield* runtime.startTurn(withLineage(thread));
        yield* watch.until(
          () => watch.calls.get("Sleep")?.status === "failed" && watch.state.roster?.length === 0,
        );
        assert.includeMembers(
          childUpdates.map((event) => event.providerThread.status),
          ["active", "idle"],
        );
        assert.isFalse(
          childUpdates.some((event) => event.sessionScoped === true),
          "reattached child status must route through the parent run",
        );
        assert.deepEqual(watch.state.roster, []);
        assert.isFalse(yield* runtime.hasPendingBackgroundWorkForThread!(thread));
      }),
  );

  it.effect("settles every call that joined a running subagent with its one report", () =>
    Effect.gen(function* () {
      const { runtime, thread } = yield* resumed([
        ...launchedAndRunning,
        ...callAgain({ background: true }),
        event("session.execution.succeeded", { sessionID: SESSION }),
        event("session.execution.succeeded", { sessionID: CHILD }),
        childReport("msg_report", "CHILD_OK"),
      ]);
      const watch = yield* watchCalls(runtime, thread);
      yield* runtime.startTurn(withLineage(thread));
      yield* watch.until(
        () =>
          watch.calls.get("Again")?.status === "completed" &&
          watch.calls.get("Sleep")?.status === "completed" &&
          watch.state.roster?.length === 0,
      );
      assert.deepEqual(Object.fromEntries(watch.calls), {
        Sleep: { status: "completed", result: "CHILD_OK" },
        Again: { status: "completed", result: "CHILD_OK" },
      });
    }),
  );

  it.effect("keeps a call to a finished subagent for its own run's report", () =>
    Effect.gen(function* () {
      const { runtime, thread } = yield* resumed([
        ...launchedAndRunning,
        event("session.execution.succeeded", { sessionID: CHILD }),
        ...callAgain({ background: true }),
        childReport("msg_report_1", "FIRST_OK"),
        event("session.execution.started", { sessionID: CHILD }),
        event("session.execution.succeeded", { sessionID: CHILD }),
        event("session.execution.succeeded", { sessionID: SESSION }),
        childReport("msg_report_2", "SECOND_OK"),
      ]);
      const watch = yield* watchCalls(runtime, thread);
      yield* runtime.startTurn(withLineage(thread));
      yield* watch.until(() => watch.childTurns.has(`${CHILD}:turn:2`));
      assert.deepEqual(watch.callsAtChildTurnStart.get(`${CHILD}:turn:2`), {
        Sleep: { status: "completed", result: "FIRST_OK" },
        Again: { status: "running", result: null },
      });
      yield* watch.until(() => watch.calls.get("Again")?.status === "completed");
      assert.deepEqual(watch.calls.get("Again"), { status: "completed", result: "SECOND_OK" });
    }),
  );

  const MIDDLE = "ses_middle0000000000000000000";
  const DEEP = "ses_grandchild00000000000000";
  const toolOf = (session: string, id: string) => ({
    sessionID: session,
    assistantMessageID: `msg_assistant_${id}`,
    id,
  });
  const deepReport = (state: "completed" | "cancelled") =>
    event("session.inbox.enqueued", {
      inboxID: "msg_deep_report",
      sessionID: MIDDLE,
      item: {
        type: "synthetic",
        payload: {
          text: `<subagent sessionID="${DEEP}" state="${state}" description="Deep">\nDEEP_OK\n</subagent>`,
          description: "Deep",
          metadata: { source: "subagent", childID: DEEP, agent: "General", state },
        },
        delivery: "steer",
      },
    });
  const nestedLaunch: ReadonlyArray<ProviderReplayEntry> = [
    out("session.prompt", { sessionID: SESSION, text: "<any>" }),
    promptAccepted,
    event("session.execution.started", { sessionID: SESSION }),
    event("session.tool.input.started", { ...toolOf(SESSION, "call-middle"), name: "subagent" }),
    event("session.tool.called", {
      ...toolOf(SESSION, "call-middle"),
      name: "subagent",
      input: { description: "Middle", prompt: "delegate" },
      executed: false,
    }),
    event("session.created", { ...childCreated(MIDDLE), title: "Middle" }),
    event("session.tool.progress", {
      ...toolOf(SESSION, "call-middle"),
      metadata: { sessionID: MIDDLE, status: "running" },
    }),
    event("session.execution.started", { sessionID: MIDDLE }),
    event("session.tool.input.started", { ...toolOf(MIDDLE, "call-deep"), name: "subagent" }),
    event("session.tool.called", {
      ...toolOf(MIDDLE, "call-deep"),
      name: "subagent",
      input: { description: "Deep", prompt: "sleep", background: true },
      executed: false,
    }),
    event("session.created", { ...childCreated(DEEP), parentID: MIDDLE, title: "Deep" }),
    event("session.tool.progress", {
      ...toolOf(MIDDLE, "call-deep"),
      metadata: { sessionID: DEEP, status: "running" },
    }),
    event("session.tool.success", {
      ...toolOf(MIDDLE, "call-deep"),
      content: [{ type: "text", text: "The subagent is working in the background." }],
      metadata: { sessionID: DEEP, status: "running", truncated: false },
      executed: false,
    }),
    event("session.execution.started", { sessionID: DEEP }),
    event("session.execution.succeeded", { sessionID: MIDDLE }),
    event("session.tool.success", {
      ...toolOf(SESSION, "call-middle"),
      content: [{ type: "text", text: `<subagent sessionID="${MIDDLE}" state="completed">` }],
      metadata: { sessionID: MIDDLE, status: "completed", truncated: false },
      executed: false,
    }),
    event("session.execution.succeeded", { sessionID: SESSION }),
  ];
  const watchNested = (runtime: ProviderAdapter.ProviderAdapterV2SessionRuntime) =>
    Effect.gen(function* () {
      const deep: Array<string> = [];
      const middleTurns = new Map<string, string>();
      const pendingSnapshots = new Map<string, boolean>();
      const variants = new Map<string, unknown>();
      let rootVariant: unknown;
      const terminals: Array<string> = [];
      const changed = yield* Deferred.make<void>();
      let wake = changed;
      yield* runtime.events.pipe(
        Stream.tap((event) =>
          Effect.gen(function* () {
            if (event.type === "turn.terminal") terminals.push(event.status);
            if (event.type === "provider_thread.updated") {
              const nativeId = event.providerThread.nativeThreadRef?.nativeId;
              if (nativeId != null && event.pendingBackgroundWork !== undefined) {
                pendingSnapshots.set(nativeId, event.pendingBackgroundWork);
              }
              const variant =
                event.providerThread.nativeMetadata?.modelSelection?.options?.[0]?.value;
              if (nativeId != null) variants.set(nativeId, variant);
              if (nativeId === SESSION) rootVariant = variant;
            }
            if (event.type === "subagent.updated" && event.subagent.title === "Deep") {
              deep.push(event.subagent.status);
            }
            const native = event.type === "provider_turn.updated" ? event.providerTurn : undefined;
            const id = native?.nativeTurnRef?.nativeId;
            if (native !== undefined && id?.startsWith(`${MIDDLE}:turn:`) === true) {
              middleTurns.set(id, native.status);
            }
            yield* Deferred.succeed(wake, undefined);
          }),
        ),
        Stream.runDrain,
        Effect.forkScoped,
      );
      const until = (check: () => boolean): Effect.Effect<void> =>
        Effect.suspend(() => {
          if (check()) return Effect.void;
          return Effect.gen(function* () {
            wake = yield* Deferred.make<void>();
            if (check()) return;
            yield* Deferred.await(wake);
            yield* until(check);
          });
        });
      return {
        deep,
        middleTurns,
        terminals,
        pendingSnapshots,
        variants,
        get rootVariant() {
          return rootVariant;
        },
        until,
      };
    });

  it.effect("stops a foreground subagent's background subagent after the turn ended", () =>
    Effect.gen(function* () {
      const offered = yield* Deferred.make<void>();
      const { runtime, thread } = yield* resumed([
        ...nestedLaunch,
        out("session.interrupt", { sessionID: DEEP }),
        reply("session.interrupt", { interrupted: true }),
        event("session.execution.interrupted", { sessionID: DEEP }),
        deepReport("cancelled"),
        event("session.execution.started", { sessionID: MIDDLE }),
        out("session.interrupt", { sessionID: MIDDLE }),
        reply("session.interrupt", { interrupted: true }),
        event("session.execution.interrupted", { sessionID: MIDDLE }),
        event("session.execution.started", { sessionID: SESSION }),
      ]).pipe(
        Effect.provideService(ProviderContinuationRequests.ProviderContinuationRequests, {
          offer: () => Deferred.succeed(offered, undefined).pipe(Effect.asVoid),
          take: Effect.never,
        }),
      );
      const watch = yield* watchNested(runtime);
      yield* runtime.startTurn(withLineage(thread));
      yield* watch.until(() => watch.terminals.length > 0);
      assert.deepEqual(watch.terminals, ["completed"]);
      assert.equal(watch.deep.at(-1), "running");
      assert.isTrue(yield* runtime.hasPendingBackgroundWorkForThread!(thread));
      yield* runtime.interruptTurn({
        providerThread: thread,
        providerTurnId: yield* providerTurnId,
        requestRuntimeRestart: true,
      });
      yield* Deferred.await(offered);
      assert.equal(watch.deep.at(-1), "interrupted");
      assert.deepEqual([...watch.middleTurns.keys()], [`${MIDDLE}:turn:1`]);
    }),
  );

  const stopTimedOut: ReadonlyArray<ProviderReplayEntry> = [
    out("session.prompt", { sessionID: SESSION, text: "<any>" }),
    promptAccepted,
    out("session.interrupt", { sessionID: SESSION }),
    reply("session.interrupt", "<hang>"),
  ];
  const secondTurn = (thread: OrchestrationV2ProviderThread) => ({
    ...turnInput(thread),
    runId: RunId.make("run:opencode2-adapter:2"),
    runOrdinal: 2,
    providerTurnOrdinal: 2,
    attemptId: RunAttemptId.make("attempt:opencode2-adapter:2"),
  });
  const stopFirstTurn = (
    runtime: ProviderAdapter.ProviderAdapterV2SessionRuntime,
    thread: OrchestrationV2ProviderThread,
  ) =>
    Effect.gen(function* () {
      yield* runtime.startTurn(turnInput(thread));
      const interrupt = yield* runtime
        .interruptTurn({ providerThread: thread, providerTurnId: yield* providerTurnId })
        .pipe(Effect.forkScoped);
      yield* TestClock.adjust("11 seconds");
      yield* Fiber.join(interrupt).pipe(Effect.flip);
    });
  const terminals = (runtime: ProviderAdapter.ProviderAdapterV2SessionRuntime, count: number) =>
    runtime.events.pipe(
      Stream.filter(
        (
          event,
        ): event is Extract<ProviderAdapter.ProviderAdapterV2Event, { type: "turn.terminal" }> =>
          event.type === "turn.terminal",
      ),
      Stream.take(count),
      Stream.runCollect,
      Effect.forkScoped,
    );

  // regression: #30193 an unanswered Stop showed the turn interrupted while its tool kept running
  it.effect("reports a Stop OpenCode never answers as an interrupt timeout", () =>
    Effect.gen(function* () {
      const { runtime, thread } = yield* resumed(stopTimedOut);
      yield* runtime.startTurn(turnInput(thread));
      const interrupt = yield* runtime
        .interruptTurn({ providerThread: thread, providerTurnId: yield* providerTurnId })
        .pipe(Effect.exit, Effect.forkScoped);
      yield* TestClock.adjust("11 seconds");
      const exit = yield* Fiber.join(interrupt);
      assert.propertyVal(
        Exit.isFailure(exit) ? Cause.squash(exit.cause) : { _tag: "interrupt succeeded" },
        "_tag",
        "ProviderAdapterInterruptTimeoutError",
      );
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
  );

  it.effect("never lets a timed-out Stop's late end finish the next turn", () =>
    Effect.gen(function* () {
      const gate = makeProviderReplayGate(["late-end"]);
      const { runtime, thread } = yield* resumed(
        [
          ...stopTimedOut,
          event("session.execution.succeeded", { sessionID: SESSION }, "late-end"),
          out("session.prompt", { sessionID: SESSION, text: "<any>" }),
          promptAccepted,
          event("session.execution.started", { sessionID: SESSION }),
          event("session.execution.failed", {
            sessionID: SESSION,
            error: { type: "provider", message: "second turn failed" },
          }),
        ],
        { replayGate: gate },
      );
      const lateEnd = yield* Deferred.make<void>();
      const ended = yield* runtime.events.pipe(
        Stream.filter(
          (
            event,
          ): event is Extract<ProviderAdapter.ProviderAdapterV2Event, { type: "turn.terminal" }> =>
            event.type === "turn.terminal",
        ),
        Stream.tap(() => Deferred.succeed(lateEnd, undefined)),
        Stream.take(2),
        Stream.runCollect,
        Effect.forkScoped,
      );
      yield* stopFirstTurn(runtime, thread);
      gate.release("late-end");
      yield* Deferred.await(lateEnd);
      yield* runtime.startTurn(secondTurn(thread));
      const [first, second] = yield* Fiber.join(ended);
      assert.equal(first?.status, "interrupted");
      assert.equal(second?.status, "failed");
      assert.equal(second?.failure?.message, "second turn failed");
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
  );

  it.effect("checks the server before prompting again after a prompt request failed", () =>
    Effect.gen(function* () {
      const { runtime, thread } = yield* resumed([
        out("session.prompt", { sessionID: SESSION, text: "<any>" }),
        reply("session.prompt", {
          status: 502,
          body: { _tag: "UnknownError", message: "bad gateway" },
        }),
        out("session.active"),
        reply("session.active", { data: { [SESSION]: { type: "running" } } }),
        out("session.interrupt", { sessionID: SESSION }),
        reply("session.interrupt", { interrupted: true }),
      ]);
      const ended = yield* terminals(runtime, 2);
      yield* runtime.startTurn(turnInput(thread)).pipe(Effect.ignore);
      yield* runtime.startTurn(secondTurn(thread));
      const [first, second] = yield* Fiber.join(ended);
      assert.equal(first?.status, "failed");
      assert.equal(second?.failure?.message, OPENCODE_2_STILL_STOPPING);
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
  );

  it.effect("prompts again without a check after the server refused a prompt", () =>
    Effect.gen(function* () {
      const { runtime, thread } = yield* resumed([
        out("session.prompt", { sessionID: SESSION, text: "<any>" }),
        reply("session.prompt", {
          status: 400,
          body: { _tag: "InvalidRequestError", message: "bad prompt" },
        }),
        out("session.prompt", { sessionID: SESSION, id: PROMPT_ID, text: "<any>" }),
        promptAccepted,
        event("session.execution.succeeded", { sessionID: SESSION }),
      ]);
      let terminalCount = 0;
      const secondInput = secondTurn(thread);
      let secondAccepted = false;
      const observed = yield* runtime.events.pipe(
        Stream.takeUntil((event) => {
          if (event.type === "turn.terminal") terminalCount += 1;
          if (
            event.type === "provider_turn.updated" &&
            event.providerTurn.runAttemptId === secondInput.attemptId &&
            event.providerTurn.nativeAcceptance === "accepted" &&
            event.providerTurn.acceptedAt !== undefined
          ) {
            secondAccepted = true;
          }
          return terminalCount === 2 && secondAccepted;
        }),
        Stream.runCollect,
        Effect.forkScoped,
      );
      yield* runtime.startTurn(turnInput(thread)).pipe(Effect.ignore);
      yield* runtime.startTurn(secondInput);
      const events = yield* Fiber.join(observed);
      const turns = events.flatMap((event) =>
        event.type === "provider_turn.updated" ? [event.providerTurn] : [],
      );
      const [first, second] = events.filter((event) => event.type === "turn.terminal");
      assert.deepEqual([first?.status, second?.status], ["failed", "completed"]);
      const refused = turns.filter((turn) => turn.id === first?.providerTurnId);
      assert.isTrue(refused.length > 0);
      assert.isTrue(refused.every((turn) => turn.acceptedAt === undefined));
      assert.equal(refused.at(-1)?.nativeAcceptance, "pending");
      const accepted = turns.find(
        (turn) => turn.id === second?.providerTurnId && turn.nativeAcceptance === "accepted",
      );
      assert.ok(accepted?.acceptedAt);
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
  );

  it.effect("moves the session when the thread's worktree changed", () =>
    Effect.gen(function* () {
      const runtime = yield* openCode2ReplayRuntimeWithInstructions([
        ...opening,
        ...directoryModels("/work/opencode2-feature"),
        out("session.get", { sessionID: SESSION }),
        replyData("session.get", sessionInfo()),
        ...noOpenRequests,
        out("session.move", { sessionID: SESSION, directory: "/work/opencode2-feature" }),
        reply("session.move", null),
      ]);
      yield* runtime.resumeThread({
        providerThread: providerThread(yield* DateTime.now),
        threadId,
        modelSelection: bigPickle,
        runtimePolicy: { ...policy(), cwd: "/work/opencode2-feature" },
      });
    }),
  );

  it.effect.each([false, true])(
    "retains definite session deletion versus prior native acceptance: %s",
    (acceptedBeforeDeletion) =>
      Effect.gen(function* () {
        const accepted = yield* Deferred.make<void>();
        const { runtime, thread } = yield* resumed([
          out("session.prompt", { sessionID: SESSION, text: "<any>" }),
          ...(acceptedBeforeDeletion
            ? [
                event("session.execution.started", { sessionID: SESSION }),
                // A real history request releases the error only after the adapter's
                // owned native-start event has been observed, rather than after SSE delivery.
                out("message.list", { sessionID: SESSION, order: "asc", limit: "100" }),
                reply("message.list", { data: [], cursor: {} }),
              ]
            : []),
          reply("session.prompt", {
            status: 404,
            body: {
              _tag: "SessionNotFoundError",
              sessionID: SESSION,
              message: `Session not found: ${SESSION}`,
            },
          }),
        ]);
        const collected = yield* runtime.events.pipe(
          Stream.tap((event) =>
            event.type === "provider_turn.updated" &&
            event.providerTurn.nativeAcceptance === "accepted"
              ? Deferred.succeed(accepted, undefined)
              : Effect.void,
          ),
          Stream.takeUntil((event) => event.type === "turn.terminal"),
          Stream.runCollect,
          Effect.forkScoped,
        );
        const starting = yield* runtime
          .startTurn(turnInput(thread))
          .pipe(Effect.ignore, Effect.forkScoped);
        if (acceptedBeforeDeletion) {
          yield* Deferred.await(accepted);
          assert.ok(runtime.readThreadSnapshot);
          yield* runtime.readThreadSnapshot({ providerThread: thread });
        }
        yield* Fiber.join(starting);
        const events = yield* Fiber.join(collected);
        const ended = events.find((event) => event.type === "turn.terminal");
        assert.equal(ended?.status, "failed");
        assert.equal(ended?.threadDisposition, "broken");
        const receipt = events
          .flatMap((event) => (event.type === "provider_turn.updated" ? [event.providerTurn] : []))
          .at(-1);
        assert.equal(receipt?.nativeAcceptance, acceptedBeforeDeletion ? "accepted" : "pending");
        assert.equal(receipt?.acceptedAt !== undefined, acceptedBeforeDeletion);
        // The next turn must resume (and fail into a handoff), not reuse the dead session.
        const again = yield* runtime.startTurn(turnInput(thread)).pipe(Effect.flip);
        assert.equal(again._tag, "ProviderAdapterProtocolError");
        assert.include(again.message, "not registered");
      }),
  );

  it.effect("ends the turn when an answer to its request cannot be delivered", () =>
    Effect.gen(function* () {
      const failedReply = reply("permission.reply", {
        status: 500,
        body: { _tag: "UnknownError", message: "reply failed" },
      });
      const replyOut = out("permission.reply", {
        sessionID: SESSION,
        requestID: shellAsk.data.id,
        decision: "once",
      });
      const { runtime, thread } = yield* resumed(
        [
          out("session.prompt", { sessionID: SESSION, text: "<any>" }),
          promptAccepted,
          shellAskEvent,
          replyOut,
          failedReply,
          replyOut,
          failedReply,
          out("session.interrupt", { sessionID: SESSION }),
          reply("session.interrupt", { interrupted: true }),
        ],
        { supervised: true },
      );
      const requested = yield* requestOf(runtime).pipe(Effect.forkScoped);
      const terminal = yield* terminalOf(runtime).pipe(Effect.forkScoped);
      yield* runtime.startTurn(turnInput(thread, bigPickle, "approval-required"));
      const request = yield* Fiber.join(requested);
      yield* runtime.respondToRuntimeRequest({ requestId: request!.id, decision: "accept" });
      const ended = yield* Fiber.join(terminal);
      assert.equal(ended?.status, "failed");
      assert.equal(
        ended?.status === "failed" ? ended.failure.message : undefined,
        "OpenCode is waiting on a request Scient couldn't answer.",
      );
    }),
  );

  it.effect("declines a form T3 cannot show with the reason, instead of leaving it open", () =>
    Effect.gen(function* () {
      const { runtime, thread } = yield* resumed([
        out("session.prompt", { sessionID: SESSION, text: "<any>" }),
        promptAccepted,
        event("form.created", {
          form: {
            id: "frm_0eb79ab35001fkvFECSh3wYNVD",
            sessionID: SESSION,
            title: "MCP authorization",
            metadata: { kind: "mcp" },
            fields: [
              {
                key: "authorization",
                type: "external",
                url: "https://example.com/authorize",
                title: "Authorize",
              },
            ],
          },
        }),
        out("session.form.cancel", {
          sessionID: SESSION,
          formID: "frm_0eb79ab35001fkvFECSh3wYNVD",
        }),
        reply("session.form.cancel", null),
      ]);
      const terminal = yield* terminalOf(runtime).pipe(Effect.forkScoped);
      yield* runtime.startTurn(turnInput(thread));
      const ended = yield* Fiber.join(terminal);
      assert.equal(ended?.status, "failed");
      assert.include(
        ended?.status === "failed" ? ended.failure.message : "",
        "asked for a link to open",
      );
    }),
  );

  it.effect("asks a subagent's permission request on the parent thread's turn", () =>
    Effect.gen(function* () {
      const child = "ses_f0e5aa64cffelFnoQRL0DAA9BH";
      const { runtime, thread } = yield* resumed(
        [
          out("session.prompt", { sessionID: SESSION, text: "<any>" }),
          promptAccepted,
          event("session.created", {
            sessionID: child,
            slug: "stellar-garden",
            version: "2.0.18",
            projectID: "global",
            parentID: SESSION,
            location: { directory: WORK },
            subpath: "",
            title: "Echo test command",
            agent: "general",
            permissions: supervisedRules,
            model: { id: "big-pickle", providerID: "opencode", variant: "default" },
          }),
          event("permission.asked", { ...shellAsk.data, sessionID: child }),
          out("permission.reply", {
            sessionID: child,
            requestID: shellAsk.data.id,
            decision: "once",
          }),
          reply("permission.reply", null),
          event("permission.replied", {
            sessionID: child,
            requestID: shellAsk.data.id,
            reply: "once",
          }),
          event("session.execution.succeeded", { sessionID: SESSION }),
        ],
        { supervised: true },
      );
      const requested = yield* requestOf(runtime).pipe(Effect.forkScoped);
      const terminal = yield* terminalOf(runtime).pipe(Effect.forkScoped);
      yield* runtime.startTurn(turnInput(thread, bigPickle, "approval-required"));
      const request = yield* Fiber.join(requested);
      assert.equal(request?.nativeRequestRef?.nativeId, shellAsk.data.id);
      yield* runtime.respondToRuntimeRequest({ requestId: request!.id, decision: "accept" });
      assert.equal((yield* Fiber.join(terminal))?.status, "completed");
    }),
  );

  const subagentAsks = (child: string): ReadonlyArray<ProviderReplayEntry> => {
    const call = "call-subagent";
    const tool = { sessionID: SESSION, assistantMessageID: "msg_assistant", id: call };
    return [
      out("session.prompt", { sessionID: SESSION, text: "<any>" }),
      promptAccepted,
      event("session.execution.started", { sessionID: SESSION }),
      event("session.tool.input.started", { ...tool, name: "subagent" }),
      event("session.tool.called", {
        ...tool,
        name: "subagent",
        input: { description: "Echo", prompt: "echo" },
        executed: false,
      }),
      event("session.created", { ...childCreated(child), title: "Echo" }),
      event("session.tool.progress", {
        ...tool,
        metadata: { sessionID: child, status: "running" },
      }),
      event("session.execution.started", { sessionID: child }),
      event("permission.asked", { ...shellAsk.data, sessionID: child }),
    ];
  };

  it.effect("keeps a subagent's 'allow this session' in the subagent's own rules", () =>
    Effect.gen(function* () {
      const { runtime, thread } = yield* resumed(
        [
          ...subagentAsks(CHILD),
          out("session.update", {
            sessionID: CHILD,
            permissions: [
              ...supervisedRules.slice(0, 3),
              { action: "shell", resource: "echo *", effect: "allow" },
              ...mcpRules,
            ],
          }),
          reply("session.update", null),
          out("permission.reply", {
            sessionID: CHILD,
            requestID: shellAsk.data.id,
            decision: "once",
          }),
          reply("permission.reply", null),
          event("session.execution.succeeded", { sessionID: CHILD }),
          event("session.execution.succeeded", { sessionID: SESSION }),
        ],
        { supervised: true },
      );
      const requested =
        yield* Deferred.make<
          Extract<
            ProviderAdapter.ProviderAdapterV2Event,
            { type: "runtime_request.updated" }
          >["runtimeRequest"]
        >();
      const terminal =
        yield* Deferred.make<
          Extract<ProviderAdapter.ProviderAdapterV2Event, { type: "turn.terminal" }>
        >();
      // Runtime events are a unicast queue. One reader must route both facts:
      // competing request/terminal streams can consume each other's events.
      yield* runtime.events.pipe(
        Stream.runForEach((event) =>
          event.type === "runtime_request.updated"
            ? Deferred.succeed(requested, event.runtimeRequest).pipe(Effect.asVoid)
            : event.type === "turn.terminal"
              ? Deferred.succeed(terminal, event).pipe(Effect.asVoid)
              : Effect.void,
        ),
        Effect.forkScoped,
      );
      yield* runtime.startTurn({
        ...withLineage(thread),
        runtimePolicy: policy("approval-required"),
      });
      const request = yield* Deferred.await(requested);
      yield* runtime.respondToRuntimeRequest({
        requestId: request.id,
        decision: "acceptForSession",
      });
      assert.equal((yield* Deferred.await(terminal)).status, "completed");
    }).pipe(Effect.scoped),
  );

  it.effect("keeps 'allow this session' in the session's rules, not OpenCode's saved grants", () =>
    Effect.gen(function* () {
      const { runtime, thread } = yield* resumed(
        [
          out("session.prompt", { sessionID: SESSION, text: "<any>" }),
          promptAccepted,
          shellAskEvent,
          out("session.update", {
            sessionID: SESSION,
            permissions: [
              ...supervisedRules.slice(0, 3),
              { action: "shell", resource: "echo *", effect: "allow" },
              ...supervisedRules.slice(3),
            ],
          }),
          reply("session.update", null),
          out("permission.reply", {
            sessionID: SESSION,
            requestID: shellAsk.data.id,
            decision: "once",
          }),
          reply("permission.reply", null),
          event("session.execution.succeeded", { sessionID: SESSION }),
        ],
        { supervised: true },
      );
      const requested = yield* requestOf(runtime).pipe(Effect.forkScoped);
      const terminal = yield* terminalOf(runtime).pipe(Effect.forkScoped);
      yield* runtime.startTurn(turnInput(thread, bigPickle, "approval-required"));
      const request = yield* Fiber.join(requested);
      yield* runtime.respondToRuntimeRequest({
        requestId: request!.id,
        decision: "acceptForSession",
      });
      assert.equal((yield* Fiber.join(terminal))?.status, "completed");
    }),
  );
  it.effect("allows a thread's other folders, except ones whose path would match siblings", () =>
    Effect.gen(function* () {
      const permissions = [
        ...supervisedRules.slice(0, 3),
        { action: "external_directory", resource: "/repos/api/*", effect: "allow" },
        ...supervisedRules.slice(3),
      ];
      const runtime = yield* openCode2ReplayRuntime([
        ...opening,
        out("agent.list", "<any>"),
        reply("agent.list", agentList),
        out("session.create", {
          location: { directory: WORK },
          model: { providerID: "opencode", id: "big-pickle" },
          permissions,
        }),
        replyData("session.create", sessionInfo({ permissions })),
      ]);
      const created = yield* runtime.ensureThread({
        threadId,
        modelSelection: bigPickle,
        runtimePolicy: {
          ...policy("approval-required"),
          workspace: { folders: [], extraRoots: ["/repos/api/", "/repos/api?", "/repos/a*"] },
        },
      });
      assert.equal(created.nativeThreadRef?.nativeId, SESSION);
    }),
  );
  const reconnected = (
    active: Record<string, unknown>,
    ended?: "succeeded",
    assistant: Record<string, unknown> = {},
    deliveredSteer?: string,
  ) => [
    { type: "runtime_exit", status: "success" } as const,
    out("event.subscribe"),
    out("session.active"),
    replyData("session.active", active),
    out("message.list", { sessionID: SESSION, order: "desc", limit: "50" }),
    reply("message.list", {
      data: [
        ...(ended === undefined
          ? []
          : [{ id: "msg_idle_gap", time: { created: 3 }, type: "idle", outcome: ended }]),
        {
          id: "msg_assistant_gap",
          time: { created: 2 },
          type: "assistant",
          agent: "build",
          model: { id: "big-pickle", providerID: "opencode", variant: "default" },
          content: [
            { type: "text", text: "Sent while the stream was down." },
            {
              type: "tool",
              id: "call_gap",
              name: "shell",
              executed: true,
              state: {
                status: "completed",
                input: { command: "echo GAP" },
                content: [{ type: "text", text: "GAP" }],
                metadata: {},
              },
              time: { created: 2, ran: 2, completed: 2 },
            },
          ],
          finish: "stop",
          ...assistant,
        },
        ...(deliveredSteer === undefined
          ? []
          : [{ id: deliveredSteer, time: { created: 2 }, text: "steered", type: "user" }]),
        {
          id: "msg_0eb735d41001NJee1EvVePJAK5",
          time: { created: 1 },
          text: "hi",
          type: "user",
        },
      ],
      cursor: {},
    }),
  ];
  const openRequests = (
    permissions: ReadonlyArray<unknown>,
    forms: ReadonlyArray<unknown> = [],
  ): ReadonlyArray<ProviderReplayEntry> => [
    out("permission.list", { sessionID: SESSION }),
    replyData("permission.list", permissions),
    out("session.form.list", { sessionID: SESSION }),
    replyData("session.form.list", forms),
  ];

  const turnItems = (collected: ReadonlyArray<ProviderAdapter.ProviderAdapterV2Event>) =>
    collected.flatMap((event) =>
      event.type === "turn_item.updated" ? [`${event.turnItem.type}:${event.turnItem.status}`] : [],
    );

  it.effect.each(["delivered", "pending"] as const)(
    "reconciles a %s steer after reconnect without losing its execution",
    (delivery) =>
      Effect.gen(function* () {
        const steerId = `msg_t3_steer_${SESSION}:message:opencode2-adapter:steer`;
        const reconnect = reconnected(
          {},
          "succeeded",
          {},
          delivery === "delivered" ? steerId : undefined,
        );
        const { runtime, thread } = yield* resumed(
          [
            out("session.prompt", { sessionID: SESSION, id: PROMPT_ID, text: "<any>" }),
            promptAccepted,
            ...(delivery === "pending"
              ? [
                  event("rpc.opencode.goal.changed", {
                    sessionID: SESSION,
                    goal: nativeGoal("active"),
                  }),
                ]
              : []),
            out("session.prompt", "<any>"),
            replyData("session.prompt", {
              id: steerId,
              sessionID: SESSION,
              time: { created: 2 },
              type: "user",
              payload: { text: "steered" },
              delivery: "steer",
            }),
            ...reconnect.slice(0, 2),
            ...(delivery === "pending"
              ? [out("rpc.call", "<any>"), reply("rpc.call", { output: { unreadable: true } })]
              : []),
            ...(delivery === "pending" ? emptyShellInventory : []),
            ...reconnect.slice(2),
            ...(delivery === "pending"
              ? [
                  event("session.execution.started", { sessionID: SESSION }),
                  event("session.inbox.delivered", { sessionID: SESSION, inboxID: steerId }),
                  event("session.text.ended", {
                    sessionID: SESSION,
                    assistantMessageID: "msg_delayed_steer",
                    ordinal: 0,
                    text: "Steer processed",
                  }),
                  event("session.execution.succeeded", { sessionID: SESSION }),
                ]
              : [event("session.execution.interrupted", { sessionID: SESSION, reason: "user" })]),
          ],
          delivery === "pending" ? { version: "2.2.5" } : undefined,
        );
        const events = yield* runtime.events.pipe(
          Stream.takeUntil((e) => e.type === "turn.terminal"),
          Stream.runCollect,
          Effect.forkScoped,
        );
        yield* runtime.startTurn(turnInput(thread));
        yield* runtime.steerTurn({
          providerThread: thread,
          providerTurnId: yield* providerTurnId,
          threadId,
          runId: turnInput(thread).runId,
          message: {
            ...turnInput(thread).message,
            messageId: MessageId.make("message:opencode2-adapter:steer"),
            text: "steered",
          },
        });
        const collected = yield* Fiber.join(events);
        assert.deepInclude(collected.at(-1), { type: "turn.terminal", status: "completed" });
        if (delivery === "pending")
          assert.isTrue(
            collected.some(
              (e) =>
                e.type === "turn_item.updated" &&
                e.turnItem.type === "assistant_message" &&
                e.turnItem.text === "Steer processed",
            ),
          );
      }),
  );

  it.effect("ends a turn that finished while the stream was down with the server's outcome", () =>
    Effect.gen(function* () {
      const { runtime, thread } = yield* resumed([
        out("session.prompt", { sessionID: SESSION, id: PROMPT_ID, text: "<any>" }),
        promptAccepted,
        event("session.step.started", {
          sessionID: SESSION,
          assistantMessageID: "msg_before_gap",
          agent: "build",
          model: { id: "big-pickle", providerID: "opencode", variant: "default" },
          started: 1,
        }),
        event("session.step.ended", {
          sessionID: SESSION,
          assistantMessageID: "msg_before_gap",
          finish: "tool-calls",
          cost: 0,
          tokens: { input: 100, output: 10, reasoning: 0, cache: { read: 0, write: 0 } },
        }),
        ...reconnected({}, "succeeded"),
      ]);
      const events = yield* runtime.events.pipe(
        Stream.takeUntil((event) => event.type === "turn.terminal"),
        Stream.runCollect,
        Effect.forkScoped,
      );
      yield* runtime.startTurn(turnInput(thread));
      const collected = yield* Fiber.join(events);
      assert.includeMembers(turnItems(collected), [
        "assistant_message:completed",
        "command_execution:completed",
      ]);
      assert.deepInclude(collected.at(-1), { type: "turn.terminal", status: "completed" });
      // Steps that ended during the gap sent no tokens or models, so both stay incomplete.
      const settled = collected.findLast(
        (event) =>
          event.type === "provider_turn.updated" && event.providerTurn.completedAt !== null,
      );
      const usage =
        settled?.type === "provider_turn.updated" ? settled.providerTurn.turnTokenUsage : undefined;
      assert.deepInclude(usage, { usageStatus: "partial", inputTokens: 100, outputTokens: 10 });
      assert.notProperty(usage, "models");
    }),
  );

  it.effect.each([200, 503])(
    "finishes a workspace command with no execution after an HTTP %s status check",
    (status) =>
      Effect.gen(function* () {
        // A plugin command whose handler skips the model returns 204 and emits no execution events.
        const { runtime, thread } = yield* resumed([
          out("command.list", "<any>"),
          reply("command.list", { location: { directory: WORK }, data: [{ name: "noop" }] }),
          out("message.list", { sessionID: SESSION, order: "desc", limit: "1" }),
          reply("message.list", {
            data: [
              { id: "msg_idle_before", time: { created: 1 }, type: "idle", outcome: "succeeded" },
            ],
            cursor: {},
          }),
          out("session.command", { sessionID: SESSION, name: "noop", text: "" }),
          reply("session.command", null),
          out("session.active"),
          ...(status === 200
            ? [
                replyData("session.active", {}),
                out("message.list", { sessionID: SESSION, order: "desc", limit: "1" }),
                reply("message.list", {
                  data: [
                    {
                      id: "msg_idle_before",
                      time: { created: 1 },
                      type: "idle",
                      outcome: "succeeded",
                    },
                  ],
                  cursor: {},
                }),
              ]
            : [reply("session.active", { status, body: { message: "Temporarily unavailable" } })]),
        ]);
        const terminal = yield* terminalOf(runtime).pipe(Effect.forkScoped);
        yield* runtime.startTurn({
          ...turnInput(thread),
          message: { ...turnInput(thread).message, text: "/noop" },
        });
        assert.notEqual(runtime.providerSession.status, "running");
        const ended = yield* Fiber.join(terminal);
        assert.equal(ended?.status, status === 200 ? "completed" : "failed");
      }).pipe(Effect.scoped),
  );

  it.effect("ends a command from execution events that arrive after its reply", () =>
    Effect.gen(function* () {
      const offers: Array<ProviderContinuationRequests.ProviderContinuationRequest> = [];
      const { runtime, thread } = yield* resumed([
        out("command.list", "<any>"),
        reply("command.list", { location: { directory: WORK }, data: [{ name: "quick" }] }),
        out("message.list", { sessionID: SESSION, order: "desc", limit: "1" }),
        reply("message.list", { data: [], cursor: {} }),
        out("session.command", { sessionID: SESSION, name: "quick", text: "" }),
        reply("session.command", null),
        // The execution already ended, but its events trail the HTTP replies.
        out("session.active"),
        replyData("session.active", {}),
        out("message.list", { sessionID: SESSION, order: "desc", limit: "1" }),
        reply("message.list", {
          data: [
            { id: "msg_idle_quick", time: { created: 2 }, type: "idle", outcome: "failed" },
            { id: "msg_user_quick", time: { created: 1 }, text: "Answer quickly", type: "user" },
          ],
          cursor: {},
        }),
        event("session.execution.started", { sessionID: SESSION }),
        event("session.execution.failed", {
          sessionID: SESSION,
          error: { type: "provider", message: "The model failed." },
        }),
      ]).pipe(
        Effect.provideService(ProviderContinuationRequests.ProviderContinuationRequests, {
          offer: (request) => Effect.sync(() => void offers.push(request)),
          take: Effect.never,
        }),
      );
      const terminal = yield* terminalOf(runtime).pipe(Effect.forkScoped);
      yield* runtime.startTurn({
        ...turnInput(thread),
        message: { ...turnInput(thread).message, text: "/quick" },
      });
      assert.equal((yield* Fiber.join(terminal))?.status, "failed");
      assert.lengthOf(offers, 0);
      assert.isFalse(yield* runtime.hasPendingBackgroundWorkForThread!(thread));
    }).pipe(Effect.scoped),
  );

  it.effect("sends a $skill that appears once OpenCode finishes scanning the directory", () =>
    Effect.gen(function* () {
      const prompts: Array<unknown> = [];
      const greet = {
        id: "greet",
        name: "greet",
        path: `${WORK}/.opencode/skills/greet/SKILL.md`,
        content: "Say hello.",
      };
      const { runtime, thread } = yield* resumed(
        [
          out("skill.list", { "location[directory]": WORK }),
          reply("skill.list", { location: { directory: WORK }, data: [] }),
          // OpenCode answers the model list only once the directory scan has ended.
          ...directoryModels(WORK),
          out("skill.list", { "location[directory]": WORK }),
          reply("skill.list", { location: { directory: WORK }, data: [greet] }),
          out("session.prompt", { sessionID: SESSION, text: "<any>" }),
          promptAccepted,
          event("session.execution.succeeded", { sessionID: SESSION }),
        ],
        { onPrompt: (input) => prompts.push(input) },
      );
      const terminal = yield* terminalOf(runtime).pipe(Effect.forkScoped);
      const started = yield* runtime
        .startTurn({
          ...turnInput(thread),
          message: { ...turnInput(thread).message, text: "$greet again please" },
        })
        .pipe(Effect.exit);
      assert.deepInclude(prompts[0], { skills: [{ id: "greet" }] });
      assert.isTrue(Exit.isSuccess(started));
      assert.equal((yield* Fiber.join(terminal))?.status, "completed");
    }),
  );

  it.effect.each([503])(
    "recovers an owned server after more than five HTTP %s reconciliation replies",
    (status) =>
      Effect.gen(function* () {
        const allowRecovery = yield* Deferred.make<void>();
        const attempts = yield* Queue.unbounded<void>();
        let attempt = 0;
        const { runtime, thread } = yield* resumed(
          [
            out("session.prompt", { sessionID: SESSION, text: "<any>" }),
            promptAccepted,
            { type: "runtime_exit", status: "success" },
            out("event.subscribe"),
            ...Array.from({ length: 6 }, () => [
              out("session.active"),
              reply("session.active", { status, body: { message: "Recovering" } }),
            ]).flat(),
            ...reconnected({ [SESSION]: { type: "running" } }).slice(2),
            ...openRequests([]),
            event("session.execution.succeeded", { sessionID: SESSION }),
          ],
          {
            beforeResponse: (path) =>
              path === "/api/session/active"
                ? Effect.gen(function* () {
                    attempt += 1;
                    yield* Queue.offer(attempts, undefined);
                    if (attempt === 7) yield* Deferred.await(allowRecovery);
                  })
                : Effect.void,
          },
        );
        const terminal = yield* terminalOf(runtime).pipe(Effect.forkScoped);
        yield* runtime.startTurn(turnInput(thread));
        for (let retry = 0; retry < 6; retry += 1) {
          yield* Queue.take(attempts);
          yield* TestClock.adjust("30 seconds");
        }
        yield* Queue.take(attempts);
        yield* Deferred.succeed(allowRecovery, undefined);
        assert.equal((yield* Fiber.join(terminal))?.status, "completed");
      }),
  );

  it.effect.each([
    {
      server: "an external server keeps rejecting requests",
      external: true,
      status: 503,
      tries: 5,
    },
    { server: "an owned server rejects its credentials", external: false, status: 401, tries: 1 },
  ])("bounds recovery when $server", ({ external, status, tries }) =>
    Effect.gen(function* () {
      const attempts = yield* Queue.unbounded<void>();
      const { runtime, thread } = yield* resumed(
        [
          out("session.prompt", { sessionID: SESSION, text: "<any>" }),
          promptAccepted,
          { type: "runtime_exit", status: "success" },
          ...Array.from({ length: tries }, () => [
            out("event.subscribe"),
            out("session.active"),
            reply("session.active", { status, body: { message: "Unavailable" } }),
          ]).flat(),
        ],
        {
          external,
          beforeResponse: (path) =>
            path === "/api/session/active"
              ? Queue.offer(attempts, undefined).pipe(Effect.asVoid)
              : Effect.void,
        },
      );
      const terminal = yield* terminalOf(runtime).pipe(Effect.forkScoped);
      yield* runtime.startTurn(turnInput(thread));
      for (let attempt = 1; attempt < tries; attempt += 1) {
        yield* Queue.take(attempts);
        yield* TestClock.adjust("2 seconds");
      }
      yield* Queue.take(attempts);
      assert.equal((yield* Fiber.join(terminal))?.status, "failed");
    }),
  );

  it.effect.each(["lists", "stream"] as const)(
    "restores approvals and questions from %s after slow recovery",
    (source) =>
      Effect.gen(function* () {
        const gate = makeProviderReplayGate(["late-permission"]);
        let holdReads = false;
        const reading = yield* Deferred.make<void>();
        const resume = yield* Deferred.make<void>();
        const requests = yield* Queue.unbounded<RuntimeRequestId>();
        const { runtime, thread } = yield* resumed(
          [
            out("session.prompt", { sessionID: SESSION, id: PROMPT_ID, text: "<any>" }),
            promptAccepted,
            ...reconnected({ [SESSION]: { type: "running" } }),
            ...openRequests(
              source === "lists" ? [shellAsk.data] : [],
              source === "lists" ? [colorForm] : [],
            ),
            ...(source === "stream"
              ? [
                  event("permission.asked", shellAsk.data, "late-permission"),
                  event("form.created", { form: colorForm }),
                ]
              : []),
            out("permission.reply", {
              sessionID: SESSION,
              requestID: shellAsk.data.id,
              decision: "once",
            }),
            reply("permission.reply", null),
            out("session.form.reply", {
              sessionID: SESSION,
              formID: colorForm.id,
              answer: { q0: "Red" },
            }),
            reply("session.form.reply", null),
            event("session.execution.succeeded", { sessionID: SESSION }),
          ],
          {
            supervised: true,
            replayGate: gate,
            beforeResponse: (path) =>
              holdReads && path.endsWith(source === "stream" ? "/form" : "/message")
                ? Deferred.succeed(reading, undefined).pipe(Effect.andThen(Deferred.await(resume)))
                : Effect.void,
          },
        );
        const ended = yield* Deferred.make<string>();
        yield* runtime.events.pipe(
          Stream.runForEach((event) =>
            Effect.gen(function* () {
              if (
                event.type === "runtime_request.updated" &&
                event.runtimeRequest.status === "pending"
              ) {
                yield* Queue.offer(requests, event.runtimeRequest.id);
              }
              if (event.type === "turn.terminal") {
                yield* Deferred.succeed(ended, event.status);
              }
            }),
          ),
          Effect.forkScoped,
        );
        holdReads = true;
        yield* runtime.startTurn(turnInput(thread, bigPickle, "approval-required"));
        yield* Deferred.await(reading);
        if (source === "stream") {
          yield* Effect.promise(() => gate.waitForReached("late-permission"));
          gate.release("late-permission");
        }
        yield* TestClock.adjust("2 minutes");
        assert.equal(yield* Queue.size(requests), 0);
        yield* Deferred.succeed(resume, undefined);
        yield* runtime.respondToRuntimeRequest({
          requestId: yield* Queue.take(requests),
          decision: "accept",
        });
        yield* runtime.respondToRuntimeRequest({
          requestId: yield* Queue.take(requests),
          answers: { q0: "Red" },
        });
        assert.equal(yield* Deferred.await(ended), "completed");
      }),
  );

  it.effect("honors a confirmed Stop during recovery and ignores its late backfill", () =>
    Effect.gen(function* () {
      const recovered = yield* Deferred.make<void>();
      const reading = yield* Deferred.make<void>();
      const resume = yield* Deferred.make<void>();
      const { runtime, thread } = yield* resumed(
        [
          out("session.prompt", { sessionID: SESSION, text: "<any>" }),
          promptAccepted,
          ...reconnected({ [SESSION]: { type: "running" } }),
          out("session.interrupt", { sessionID: SESSION }),
          reply("session.interrupt", { interrupted: true }),
          ...openRequests([]),
          event("session.execution.interrupted", { sessionID: SESSION }),
          event("session.model.selected", {
            sessionID: SESSION,
            model: { providerID: "opencode", id: "recovered" },
          }),
        ],
        {
          beforeResponse: (path) =>
            path.endsWith("/message")
              ? Deferred.succeed(reading, undefined).pipe(Effect.andThen(Deferred.await(resume)))
              : Effect.void,
        },
      );
      const collected: Array<ProviderAdapter.ProviderAdapterV2Event> = [];
      const stopped = yield* Deferred.make<void>();
      yield* runtime.events.pipe(
        Stream.runForEach((event) =>
          Effect.gen(function* () {
            collected.push(event);
            if (
              event.type === "provider_thread.updated" &&
              event.providerThread.nativeMetadata?.modelSelection?.model === "opencode/recovered"
            ) {
              yield* Deferred.succeed(recovered, undefined);
            }
            if (event.type === "turn.terminal") yield* Deferred.succeed(stopped, undefined);
          }),
        ),
        Effect.forkScoped,
      );
      yield* runtime.startTurn(turnInput(thread));
      yield* Deferred.await(reading);
      const stopping = yield* runtime
        .interruptTurn({
          providerThread: thread,
          providerTurnId: yield* providerTurnId,
        })
        .pipe(Effect.forkScoped);
      yield* Fiber.join(stopping);
      assert.equal(runtime.providerSession.status, "ready");
      yield* Deferred.await(stopped);
      yield* Deferred.succeed(resume, undefined);
      yield* Deferred.await(recovered);
      assert.deepEqual(
        collected.filter((event) => event.type === "turn.terminal").map((event) => event.status),
        ["interrupted"],
      );
      assert.isFalse(
        collected.some(
          (event) =>
            event.type === "turn_item.updated" && event.turnItem.type === "assistant_message",
        ),
      );
    }),
  );

  it.effect("keeps a background child's question open past its parent's turn end", () =>
    Effect.gen(function* () {
      const form = { ...colorForm, sessionID: CHILD };
      const { runtime, thread } = yield* resumed([
        ...launchedAndRunning,
        event("form.created", { form }),
        event("session.execution.succeeded", { sessionID: SESSION }),
      ]);
      const requested = yield* requestOf(runtime).pipe(Effect.forkScoped);
      const ended = yield* runtime.events.pipe(
        Stream.filter(
          (event) =>
            event.type === "turn.terminal" ||
            (event.type === "provider_turn.updated" && event.providerTurn.status === "completed"),
        ),
        Stream.take(2),
        Stream.runCollect,
        Effect.forkScoped,
      );
      yield* runtime.startTurn(withLineage(thread));
      const request = yield* Fiber.join(requested);
      assert.equal(request?.nativeRequestRef?.nativeId, form.id);
      for (const terminal of yield* Fiber.join(ended)) {
        assert.deepEqual(
          "retainedRuntimeRequestIds" in terminal ? terminal.retainedRuntimeRequestIds : undefined,
          [request!.id],
        );
      }
    }),
  );

  // A cancel without a message aborts the asking session's step, so the child would never report.
  it.effect.each(["cancel"] as const)(
    "lets a background child carry on when its question is dismissed with %s",
    (decision) =>
      Effect.gen(function* () {
        const form = { ...colorForm, sessionID: CHILD };
        const { runtime, thread } = yield* resumed([
          ...launchedAndRunning,
          event("form.created", { form }),
          event("session.execution.succeeded", { sessionID: SESSION }),
          out("session.form.cancel", { sessionID: CHILD, formID: form.id, message: "<string>" }),
          reply("session.form.cancel", null),
        ]);
        const requested = yield* requestOf(runtime).pipe(Effect.forkScoped);
        yield* runtime.startTurn(withLineage(thread));
        const request = yield* Fiber.join(requested);
        yield* runtime.respondToRuntimeRequest({ requestId: request!.id, decision });
      }),
  );

  it.effect("keeps a turn still running after a reconnect open for its next events", () =>
    Effect.gen(function* () {
      const { runtime, thread } = yield* resumed([
        out("session.prompt", { sessionID: SESSION, id: PROMPT_ID, text: "<any>" }),
        promptAccepted,
        ...reconnected({ [SESSION]: { type: "running" } }),
        ...openRequests([]),
        event("session.text.ended", {
          sessionID: SESSION,
          assistantMessageID: "msg_assistant_after",
          ordinal: 0,
          text: "Arrived on the new stream.",
        }),
        event("session.execution.succeeded", { sessionID: SESSION }),
      ]);
      const events = yield* runtime.events.pipe(
        Stream.takeUntil((event) => event.type === "turn.terminal"),
        Stream.runCollect,
        Effect.forkScoped,
      );
      yield* runtime.startTurn(turnInput(thread));
      const collected = yield* Fiber.join(events);
      const texts = collected.flatMap((event) =>
        event.type === "turn_item.updated" && event.turnItem.type === "assistant_message"
          ? [event.turnItem.text]
          : [],
      );
      assert.includeMembers(texts, [
        "Sent while the stream was down.",
        "Arrived on the new stream.",
      ]);
      assert.deepInclude(collected.at(-1), { type: "turn.terminal", status: "completed" });
      assert.deepEqual(
        collected.flatMap((event) =>
          event.type === "provider_session.updated"
            ? [event.providerSession.startupPhase ?? null]
            : [],
        ),
        [null, "connecting", null, null],
      );
    }),
  );

  it.effect("continues a reply still streaming at reconnect from the text already shown", () =>
    Effect.gen(function* () {
      const delta = (text: string) =>
        event("session.text.delta", {
          sessionID: SESSION,
          assistantMessageID: "msg_assistant_gap",
          ordinal: 0,
          delta: text,
        });
      const { runtime, thread } = yield* resumed([
        out("session.prompt", { sessionID: SESSION, id: PROMPT_ID, text: "<any>" }),
        promptAccepted,
        delta("Sent before the stream dropped"),
        // OpenCode saves a block's text only when the block ends.
        ...reconnected({ [SESSION]: { type: "running" } }, undefined, {
          content: [{ type: "text", text: "" }],
          finish: undefined,
        }),
        ...openRequests([]),
        delta(" and after it came back."),
        event("session.execution.succeeded", { sessionID: SESSION }),
      ]);
      const events = yield* runtime.events.pipe(
        Stream.takeUntil((event) => event.type === "turn.terminal"),
        Stream.runCollect,
        Effect.forkScoped,
      );
      yield* runtime.startTurn(turnInput(thread));
      const collected = yield* Fiber.join(events);
      const texts = collected.flatMap((event) =>
        event.type === "turn_item.updated" && event.turnItem.type === "assistant_message"
          ? [event.turnItem.text]
          : [],
      );
      assert.deepEqual(texts, [
        "Sent before the stream dropped",
        "Sent before the stream dropped",
        "Sent before the stream dropped and after it came back.",
        "Sent before the stream dropped and after it came back.",
      ]);
    }),
  );

  it.effect("shows a permission asked while the stream was down, and answers it", () =>
    Effect.gen(function* () {
      const { runtime, thread } = yield* resumed(
        [
          out("session.prompt", { sessionID: SESSION, id: PROMPT_ID, text: "<any>" }),
          promptAccepted,
          ...reconnected({ [SESSION]: { type: "running" } }),
          ...openRequests([shellAsk.data]),
          out("permission.reply", {
            sessionID: SESSION,
            requestID: shellAsk.data.id,
            decision: "once",
          }),
          reply("permission.reply", null),
          event("session.execution.succeeded", { sessionID: SESSION }),
        ],
        { supervised: true },
      );
      const requested = yield* requestOf(runtime).pipe(Effect.forkScoped);
      const terminal = yield* terminalOf(runtime).pipe(Effect.forkScoped);
      yield* runtime.startTurn(turnInput(thread, bigPickle, "approval-required"));
      const request = yield* Fiber.join(requested);
      assert.equal(request?.nativeRequestRef?.nativeId, shellAsk.data.id);
      yield* runtime.respondToRuntimeRequest({ requestId: request!.id, decision: "accept" });
      assert.equal((yield* Fiber.join(terminal))?.status, "completed");
    }),
  );

  it.effect.each(["html_preview", "mcp__acme__edit_document"])(
    "keeps MCP %s as a dynamic tool through its lifecycle",
    (toolName) =>
      Effect.gen(function* () {
        const tool = { sessionID: SESSION, assistantMessageID: "msg_assistant", id: "call-wait" };
        const name = toolName.startsWith("mcp__") ? toolName : `t3-code-web_${toolName}`;
        const input =
          toolName !== "delegate_task"
            ? { html: "<p>Preview</p>" }
            : { task: "Review", mode: "wait" };
        const { runtime, thread } = yield* resumed([
          out("session.prompt", { sessionID: SESSION, text: "<any>" }),
          promptAccepted,
          event("session.tool.input.started", { ...tool, name }),
          event("session.tool.called", { ...tool, name, input, executed: true }),
          event(
            "session.tool.success",
            {
              ...tool,
              content: [
                { type: "text", text: "Reviewed" },
                ...(toolName !== "delegate_task"
                  ? [{ type: "file", uri: "data:image/png;base64,iVBORw0KGgo=", mime: "image/png" }]
                  : []),
              ],
              metadata: {},
              executed: true,
            },
            undefined,
            2,
          ),
          event("session.execution.succeeded", { sessionID: SESSION }),
        ]);
        const events = yield* runtime.events.pipe(
          Stream.takeUntil((event) => event.type === "turn.terminal"),
          Stream.runCollect,
          Effect.forkScoped,
        );
        yield* runtime.startTurn(turnInput(thread));
        const items = (yield* Fiber.join(events)).flatMap((event) =>
          event.type === "turn_item.updated" &&
          event.turnItem.nativeItemRef?.nativeId?.endsWith(tool.id)
            ? [event.turnItem]
            : [],
        );
        assert.deepEqual(
          items.map((item) => item.type),
          ["dynamic_tool", "dynamic_tool", "dynamic_tool"],
        );
        assert.deepEqual(
          items.map((item) => item.status),
          ["running", "running", "completed"],
        );
        const last = items.at(-1);
        assert.equal(last?.type === "dynamic_tool" ? last.toolName : null, name);
        assert.deepEqual(last?.type === "dynamic_tool" ? last.input : null, input);
        assert.deepEqual(
          toolOutputImages(last?.type === "dynamic_tool" ? last.output : null),
          toolName !== "delegate_task" ? [{ mimeType: "image/png", data: "iVBORw0KGgo=" }] : [],
        );
      }),
  );

  it.effect.each(["completed", "error", "cancelled"] as const)(
    "retains native image job %s after its launch returns",
    (outcome) =>
      Effect.gen(function* () {
        const tool = { sessionID: SESSION, assistantMessageID: "msg_assistant", id: "call-image" };
        const notice = (sessionID: string) =>
          event("session.inbox.enqueued", {
            sessionID,
            inboxID: `msg_image_${sessionID}`,
            item: {
              type: "synthetic",
              delivery: "steer",
              payload: {
                description: "Image generation",
                text:
                  outcome === "completed"
                    ? "Image outcome retained. Saved image: /work/opencode2/image.png (test/image)."
                    : "Image outcome retained",
                metadata: {
                  source: "experimental_image_generate",
                  jobID: "image_test",
                  state: outcome,
                  path: "/work/opencode2/image",
                },
              },
            },
          });
        const { runtime, thread } = yield* resumed(
          [
            out("session.prompt", { sessionID: SESSION, text: "<any>" }),
            promptAccepted,
            event("session.tool.input.started", { ...tool, name: "experimental_image_generate" }),
            event("session.tool.called", { ...tool, input: { prompt: "A tree" }, executed: false }),
            event(
              "session.tool.success",
              {
                ...tool,
                content: [{ type: "text", text: "Job launched" }],
                metadata: {
                  jobID: "image_test",
                  path: "/work/opencode2/image",
                  model: "test/image",
                },
                executed: false,
              },
              undefined,
              2,
            ),
            event("session.execution.succeeded", { sessionID: SESSION }),
            notice("ses_other"),
            notice(SESSION),
            ...(outcome === "completed"
              ? [
                  out("image.read", {
                    path: "/api/fs/read/image.png",
                    "location[directory]": WORK,
                  }),
                  reply("image.read", { imageBase64: "iVBORw0KGgo=" }),
                ]
              : []),
          ],
          { external: true },
        );
        let launched = false;
        const events = yield* runtime.events.pipe(
          Stream.takeUntil((e) => {
            if (e.type !== "provider_thread.updated") return false;
            if (
              e.providerThread.pendingBackgroundTasks?.some((task) => task.taskId === "image_test")
            )
              launched = true;
            return launched && e.pendingBackgroundWork === false;
          }),
          Stream.runCollect,
          Effect.forkScoped,
        );
        yield* runtime.startTurn(turnInput(thread));
        const collected = yield* Fiber.join(events);
        const items = collected.flatMap((e) =>
          e.type === "turn_item.updated" && e.turnItem.nativeItemRef?.nativeId === "call-image"
            ? [e.turnItem]
            : [],
        );
        assert.deepEqual(
          items.map((item) => item.status),
          [
            "running",
            "running",
            "running",
            outcome === "error" ? "failed" : outcome === "cancelled" ? "interrupted" : "completed",
          ],
        );
        assert.include(JSON.stringify(items.at(-1)), "Image outcome retained");
        if (outcome === "completed") {
          const item = items.at(-1);
          assert.deepEqual(item?.type === "dynamic_tool" ? toolOutputImages(item.output) : [], [
            { mimeType: "image/png", data: "iVBORw0KGgo=" },
          ]);
        }
        const rosters = collected.flatMap((e) =>
          e.type === "provider_thread.updated"
            ? [e.providerThread.pendingBackgroundTasks ?? []]
            : [],
        );
        assert.isTrue(rosters.some((tasks) => tasks.some((task) => task.taskId === "image_test")));
        assert.deepEqual(rosters.at(-1), []);
      }),
  );

  it.effect("projects successful native todo updates into one checklist", () =>
    Effect.gen(function* () {
      const updates = [
        [
          { content: " Inspect code ", status: "completed" },
          { content: "Implement", status: "in_progress" },
          { content: "Verify", status: "pending" },
          { content: "Abandoned", status: "cancelled" },
        ],
        [{ content: "Inspect code", status: "completed" }],
        [{ content: "Abandoned", status: "cancelled" }],
        [],
        [{ content: "Follow up", status: "pending" }],
      ];
      const tool = (id: string) => ({
        sessionID: SESSION,
        assistantMessageID: "msg_assistant",
        id,
      });
      const call = (id: string, todos: unknown): ReadonlyArray<ProviderReplayEntry> => [
        event("session.tool.input.started", { ...tool(id), name: "todowrite" }),
        event("session.tool.called", { ...tool(id), input: { todos }, executed: false }),
      ];
      const { runtime, thread } = yield* resumed([
        out("session.prompt", { sessionID: SESSION, text: "<any>" }),
        promptAccepted,
        ...call("call-denied", [{ content: "Not saved", status: "pending" }]),
        event(
          "session.tool.failed",
          {
            ...tool("call-denied"),
            error: { type: "unknown", message: "Unable to update todos" },
            executed: false,
          },
          undefined,
          2,
        ),
        ...call("call-malformed", [{ content: "Not saved", status: "pending" }]),
        event(
          "session.tool.success",
          {
            ...tool("call-malformed"),
            content: [{ type: "text", text: "Unrecognized todo result" }],
            metadata: { todos: [{ content: "Unknown", status: "new-status" }] },
            executed: false,
          },
          undefined,
          2,
        ),
        ...updates.flatMap((todos, index) => [
          ...call(`call-todo-${index}`, todos),
          event(
            "session.tool.success",
            {
              ...tool(`call-todo-${index}`),
              content: [{ type: "text", text: "Todos updated" }],
              metadata: { todos },
              executed: false,
            },
            undefined,
            2,
          ),
        ]),
        event("session.execution.succeeded", { sessionID: SESSION }),
      ]);
      const events = yield* runtime.events.pipe(
        Stream.takeUntil((event) => event.type === "turn.terminal"),
        Stream.runCollect,
        Effect.forkScoped,
      );
      yield* runtime.startTurn(turnInput(thread));
      const collected = yield* Fiber.join(events);
      const plans = collected.flatMap((event) =>
        event.type === "plan.updated" && event.plan.kind === "todo_list" ? [event.plan] : [],
      );
      assert.deepEqual(
        plans.map((plan) => plan.steps.map((step) => [step.text, step.status])),
        [
          [
            ["Inspect code", "completed"],
            ["Implement", "running"],
            ["Verify", "pending"],
          ],
          [["Inspect code", "completed"]],
          [],
          [],
          [["Follow up", "pending"]],
        ],
      );
      assert.equal(new Set(plans.map((plan) => plan.id)).size, 1);
      assert.equal(plans[0]?.steps[0]?.id, plans[1]?.steps[0]?.id);
      assert.deepEqual(
        plans.map((plan) => plan.status),
        ["active", "completed", "completed", "completed", "active"],
      );
      const items = collected.flatMap((event) =>
        event.type === "turn_item.updated" ? [event.turnItem] : [],
      );
      const checklists = items.filter((item) => item.type === "todo_list");
      assert.equal(new Set(checklists.map((item) => item.id)).size, 1);
      assert.deepEqual(
        checklists.map((item) => item.steps),
        plans.map((plan) => plan.steps),
      );
      assert.deepEqual(
        checklists.map((item) => item.status),
        ["completed", "completed", "completed", "completed", "completed"],
      );
      assert.isFalse(
        items.some(
          (item) =>
            item.type === "dynamic_tool" && item.nativeItemRef?.nativeId?.startsWith("call-todo-"),
        ),
      );
      assert.deepInclude(
        items.find((item) => item.nativeItemRef?.nativeId === "call-denied"),
        { type: "dynamic_tool", status: "failed" },
      );
      assert.deepInclude(
        items.find((item) => item.nativeItemRef?.nativeId === "call-malformed"),
        { type: "dynamic_tool", status: "completed" },
      );
    }),
  );

  it.effect("shows each page a Code Mode script published, whatever the script returned", () =>
    Effect.gen(function* () {
      const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
      yield* Effect.addFinalizer(() => mcpSessions.clear(threadId));
      const server = "t3-code-c26f2f1fb6fbbcc2";
      const pages = [
        { html: "<p>orbits</p>", title: "Orbits", height: 480 },
        { html: "<p>scale</p>", title: "Scale", height: 1490 },
      ];
      const references = pages.map((page, index) => ({
        attachmentId: `thread_opencode2-adapter-0000000${index}-0000-4000-8000-000000000000-html`,
        title: page.title,
        height: page.height,
      }));
      yield* Effect.forEach(pages, (page, index) =>
        mcpSessions.recordHtmlRender(threadId, page, references[index]!),
      );
      const tool = { sessionID: SESSION, assistantMessageID: "msg_assistant", id: "call-execute" };
      const { runtime, thread } = yield* resumed([
        out("session.prompt", { sessionID: SESSION, text: "<any>" }),
        promptAccepted,
        event("session.tool.input.started", { ...tool, name: "execute" }),
        event("session.tool.called", { ...tool, input: { code: "<script>" }, executed: true }),
        event(
          "session.tool.success",
          {
            ...tool,
            // The script returns the first page and discards the second.
            content: [{ type: "text", text: JSON.stringify({ htmlRender: references[0] }) }],
            metadata: {
              toolCalls: [
                { tool: "search", status: "completed", input: { query: "html" } },
                {
                  tool: `${server}.html_preview`,
                  status: "completed",
                  input: { html: pages[0]!.html, width: 728 },
                },
                { tool: `${server}.html_render`, status: "completed", input: pages[0] },
                { tool: "t3-code-thread_other.html_render", status: "completed", input: pages[1] },
                { tool: `${server}.html_render`, status: "completed", input: pages[1] },
              ],
              truncated: false,
            },
            executed: true,
          },
          undefined,
          2,
        ),
        event("session.execution.succeeded", { sessionID: SESSION }),
      ]);
      const events = yield* runtime.events.pipe(
        Stream.takeUntil((event) => event.type === "turn.terminal"),
        Stream.runCollect,
        Effect.forkScoped,
      );
      yield* runtime.startTurn(turnInput(thread));
      const shown = (yield* Fiber.join(events)).flatMap((event) =>
        event.type === "turn_item.updated" && event.turnItem.type === "dynamic_tool"
          ? [htmlRenderFromToolItem(event.turnItem)].filter((page) => page !== undefined)
          : [],
      );
      assert.deepEqual(shown, references);
    }).pipe(Effect.scoped),
  );

  it.effect("shows send_to_user messages a Code Mode script sends without returning them", () =>
    Effect.gen(function* () {
      const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
      yield* Effect.addFinalizer(() => mcpSessions.clear(threadId));
      const server = "t3-code-c26f2f1fb6fbbcc2";
      const messages = ["First mid-turn note", "Second mid-turn note"];
      yield* Effect.forEach(messages, (message) =>
        mcpSessions.recordToolResult(
          threadId,
          "send_to_user",
          { message },
          { sentMessage: message },
        ),
      );
      const tool = {
        sessionID: SESSION,
        assistantMessageID: "msg_assistant",
        id: "call-execute-send",
      };
      const { runtime, thread } = yield* resumed([
        out("session.prompt", { sessionID: SESSION, text: "<any>" }),
        promptAccepted,
        event("session.tool.input.started", { ...tool, name: "execute" }),
        event("session.tool.called", { ...tool, input: { code: "<script>" }, executed: true }),
        event(
          "session.tool.success",
          {
            ...tool,
            // The script sends messages[0], sends messages[1], and returns messages[1] inside an
            // MCP content text block alongside a sibling field and an image.
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  content: [
                    {
                      type: "text",
                      text: JSON.stringify({ sentMessage: messages[1], note: "keep" }),
                    },
                  ],
                  structuredContent: { sentMessage: messages[1] },
                }),
              },
              { type: "file", uri: "data:image/png;base64,iVBORw0KGgo=", mime: "image/png" },
            ],
            metadata: {
              toolCalls: [
                {
                  tool: `${server}.send_to_user`,
                  status: "completed",
                  input: { message: messages[0] },
                },
                {
                  tool: `${server}.send_to_user`,
                  status: "completed",
                  input: { message: messages[1] },
                },
              ],
              truncated: false,
            },
            executed: true,
          },
          undefined,
          2,
        ),
        event("session.execution.succeeded", { sessionID: SESSION }),
      ]);
      const events = yield* runtime.events.pipe(
        Stream.takeUntil((event) => event.type === "turn.terminal"),
        Stream.runCollect,
        Effect.forkScoped,
      );
      yield* runtime.startTurn(turnInput(thread));
      const collected = Array.from(yield* Fiber.join(events));
      const shown = collected.flatMap((event) =>
        event.type === "turn_item.updated" && event.turnItem.type === "dynamic_tool"
          ? [sentMessageFromToolItem(event.turnItem)].filter((msg) => msg !== undefined)
          : [],
      );
      assert.deepEqual(shown, messages);
      const executeItem = collected.findLast(
        (event) =>
          event.type === "turn_item.updated" &&
          event.turnItem.type === "dynamic_tool" &&
          event.turnItem.toolName === "execute",
      );
      assert.deepEqual(
        executeItem?.type === "turn_item.updated" && executeItem.turnItem.type === "dynamic_tool"
          ? toolOutputImages(executeItem.turnItem.output)
          : [],
        [{ mimeType: "image/png", data: "iVBORw0KGgo=" }],
      );
      assert.include(
        JSON.stringify(
          executeItem?.type === "turn_item.updated" && executeItem.turnItem.type === "dynamic_tool"
            ? executeItem.turnItem.output
            : null,
        ),
        "keep",
      );
    }).pipe(Effect.scoped),
  );

  it.effect("stores a shell command that exits non-zero as failed", () =>
    Effect.gen(function* () {
      const tool = { sessionID: SESSION, assistantMessageID: "msg_assistant", id: "call-exit" };
      const { runtime, thread } = yield* resumed([
        out("session.prompt", { sessionID: SESSION, text: "<any>" }),
        promptAccepted,
        event("session.tool.input.started", { ...tool, name: "shell" }),
        event("session.tool.called", { ...tool, input: { command: "vp test" }, executed: false }),
        {
          type: "emit_inbound",
          frame: {
            type: "sdk.event",
            event: {
              id: "evt_toolsuccess_call-exit",
              created: 1,
              type: "session.tool.success",
              data: {
                ...tool,
                content: [{ type: "text", text: "1 failed\n" }],
                metadata: { status: "completed", truncated: false, exit: 1 },
                executed: false,
              },
              durable: { aggregateID: SESSION, seq: 1, version: 2 },
            },
          },
        },
        event("session.execution.succeeded", { sessionID: SESSION }),
      ]);
      const events = yield* runtime.events.pipe(
        Stream.takeUntil((event) => event.type === "turn.terminal"),
        Stream.runCollect,
        Effect.forkScoped,
      );
      yield* runtime.startTurn(turnInput(thread));
      const collected = yield* Fiber.join(events);
      const item = collected
        .flatMap((event) => (event.type === "turn_item.updated" ? [event.turnItem] : []))
        .findLast((item) => item.nativeItemRef?.nativeId?.endsWith(tool.id));
      assert.equal(item?.type, "command_execution");
      assert.equal(item?.status, "failed");
      assert.equal(item?.type === "command_execution" ? item.exitCode : null, 1);
      assert.equal(
        collected
          .flatMap((event) => (event.type === "node.updated" ? [event.node] : []))
          .findLast((node) => node.id === item?.nodeId)?.status,
        "failed",
      );
    }),
  );

  it.effect(
    "registers T3's MCP server for the thread alone and removes it when the thread unloads",
    () =>
      Effect.gen(function* () {
        const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
        yield* mcpSessions.set({
          environmentId: EnvironmentId.make("environment:opencode2-adapter"),
          threadId,
          providerSessionId: "mcp:opencode2-adapter",
          providerInstanceId: instanceId,
          endpoint: "http://127.0.0.1:3773/mcp",
          authorizationHeader: "Bearer thread-credential",
          capabilities: new Set(),
          // SCIENT-FORK:START — Scient Extensions connectors.
          connectors: [],
          // SCIENT-FORK:END
        });
        yield* Effect.addFinalizer(() => mcpSessions.clear(threadId));
        const server = "t3-code-c26f2f1fb6fbbcc2";
        const { runtime, thread } = yield* resumed([
          out("mcp.add", {
            server,
            "location[directory]": WORK,
            config: {
              type: "remote",
              url: "http://127.0.0.1:3773/mcp",
              headers: { Authorization: "Bearer thread-credential" },
              oauth: false,
            },
          }),
          reply("mcp.add", null),
          out("session.prompt", { sessionID: SESSION, text: "<any>" }),
          promptAccepted,
          event("session.execution.succeeded", { sessionID: SESSION }),
          out("mcp.remove", { server, "location[directory]": WORK }),
          reply("mcp.remove", null),
        ]);
        const terminal = yield* terminalOf(runtime).pipe(Effect.forkScoped);
        const started = yield* runtime.startTurn(turnInput(thread)).pipe(Effect.forkScoped);
        // OpenCode before 2.2.6 loads a newly added server's tools after a debounce.
        yield* TestClock.adjust("250 millis");
        yield* Fiber.join(started);
        assert.equal((yield* Fiber.join(terminal))?.status, "completed");
        yield* runtime.unloadThread!({ providerThread: thread });
      }).pipe(Effect.scoped),
  );

  // regression: #37816
  it.effect("keeps the answer and shows a shell report delivered into the turn after it", () =>
    Effect.gen(function* () {
      const { runtime, thread } = yield* resumed([
        out("session.prompt", { sessionID: SESSION, text: "<any>" }),
        promptAccepted,
        event("session.execution.started", { sessionID: SESSION }),
        event("session.text.ended", {
          sessionID: SESSION,
          assistantMessageID: "msg_answer",
          ordinal: 0,
          text: "The screenshot is at shots/home.png",
        }),
        event("session.inbox.enqueued", {
          inboxID: "msg_shell_report",
          sessionID: SESSION,
          item: {
            type: "synthetic",
            payload: {
              text: '<shell id="sh_dev" state="completed">dev server stopped</shell>',
              description: "Dev server",
              metadata: { source: "shell", shellID: "sh_dev", state: "completed" },
            },
            delivery: "steer",
          },
        }),
        event("session.inbox.delivered", { sessionID: SESSION, inboxID: "msg_shell_report" }),
        event("session.text.ended", {
          sessionID: SESSION,
          assistantMessageID: "msg_note_reply",
          ordinal: 0,
          text: "The dev server I started has stopped.",
        }),
        event("session.execution.succeeded", { sessionID: SESSION }),
      ]);
      const events = yield* runtime.events.pipe(
        Stream.takeUntil((event) => event.type === "turn.terminal"),
        Stream.runCollect,
        Effect.forkScoped,
      );
      yield* runtime.startTurn(turnInput(thread));
      const items = (yield* Fiber.join(events)).flatMap((event) =>
        event.type === "turn_item.updated" ? [event.turnItem] : [],
      );
      assert.isTrue(items.some((item) => item.type === "notification"));
      const answer = items.findLast(
        (item) =>
          item.type === "assistant_message" && item.text === "The screenshot is at shots/home.png",
      );
      assert.equal(answer?.type === "assistant_message" ? answer.phase : null, "final_answer");
    }),
  );

  it.effect("re-registers T3 MCP each turn and drops its instructions when adding fails", () =>
    Effect.gen(function* () {
      const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
      yield* mcpSessions.set({
        environmentId: EnvironmentId.make("environment:opencode2-adapter"),
        threadId,
        providerSessionId: "mcp:opencode2-adapter",
        providerInstanceId: instanceId,
        endpoint: "http://127.0.0.1:3773/mcp",
        authorizationHeader: "Bearer thread-credential",
        capabilities: new Set(),
        // SCIENT-FORK:START — Scient Extensions connectors.
        connectors: [],
        // SCIENT-FORK:END
      });
      yield* Effect.addFinalizer(() => mcpSessions.clear(threadId));
      const server = "t3-code-c26f2f1fb6fbbcc2";
      const add = out("mcp.add", {
        server,
        "location[directory]": WORK,
        config: {
          type: "remote",
          url: "http://127.0.0.1:3773/mcp",
          headers: { Authorization: "Bearer thread-credential" },
          oauth: false,
        },
      });
      const turn = [
        out("session.prompt", { sessionID: SESSION, text: "<any>" }),
        promptAccepted,
        event("session.execution.succeeded", { sessionID: SESSION }),
      ];
      const prompts: Array<unknown> = [];
      // Idle Location eviction drops OpenCode's runtime MCP servers without a reconnect.
      const { runtime, thread } = yield* resumed(
        [
          add,
          reply("mcp.add", null),
          ...turn,
          add,
          reply("mcp.add", { status: 500, body: { message: "MCP unavailable" } }),
          out("session.instructions.entry.put", {
            sessionID: SESSION,
            key: "t3-code",
            value: [
              buildOpenCodeRuntimeGuidance(undefined),
              buildScientRuntimeInstructions({ harness: "OpenCode", model: bigPickle.model }),
              buildScientOrchestrationSystemPrompt(false),
            ]
              .filter(Boolean)
              .join("\n\n"),
          }),
          reply("session.instructions.entry.put", null),
          ...turn,
          out("mcp.remove", { server, "location[directory]": WORK }),
          reply("mcp.remove", null),
        ],
        { onPrompt: (input) => prompts.push(input) },
      );
      for (let index = 0; index < 2; index++) {
        const terminal = yield* terminalOf(runtime).pipe(Effect.forkScoped);
        const started = yield* runtime.startTurn(turnInput(thread)).pipe(Effect.forkScoped);
        // OpenCode before 2.2.6 loads a newly added server's tools after a debounce.
        if (index === 0) {
          yield* TestClock.adjust("249 millis");
          assert.lengthOf(prompts, 0, "prompted before OpenCode loaded the new MCP server's tools");
          yield* TestClock.adjust("1 millis");
        }
        yield* Fiber.join(started);
        assert.equal((yield* Fiber.join(terminal))?.status, "completed");
      }
    }),
  );

  // SCIENT-FORK:START — Scient Extensions connectors.
  describe("Scient connectors", () => {
    const server = "t3-code-c26f2f1fb6fbbcc2";
    // The thread's connector key: the first 16 hex digits of its id's SHA-256.
    const connectorServer = (serverName: string) =>
      `t3-code-${NodeCrypto.createHash("sha256").update(threadId).digest("hex").slice(0, 16)}-${serverName}`;
    const github = connectorServer("github");
    const linear = connectorServer("linear");
    const connector = (serverName: string, displayName: string): McpProviderSessionConnector => ({
      connectorId: `connector-${serverName}`,
      serverName,
      displayName,
      url: `http://127.0.0.1:3773/mcp/connectors/connector-${serverName}`,
    });
    const setConnectors = (
      connectors: ReadonlyArray<McpProviderSessionConnector>,
      beginConnectorRegistration?: Effect.Effect<McpConnectorRegistrationReporter>,
      readConnectorDiscoveryState?: (
        connectorId: string,
      ) => Effect.Effect<"ok" | "warm" | "retry" | "cooldown">,
      readConnectorRegistrationOutcome?: (
        connectorId: string,
      ) => Effect.Effect<"real" | "fallback" | "none">,
    ) =>
      Effect.gen(function* () {
        const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
        yield* mcpSessions.set({
          ...(readConnectorRegistrationOutcome === undefined
            ? {}
            : { readConnectorRegistrationOutcome }),
          environmentId: EnvironmentId.make("environment:opencode2-adapter"),
          threadId,
          providerSessionId: "mcp:opencode2-adapter",
          providerInstanceId: instanceId,
          endpoint: "http://127.0.0.1:3773/mcp",
          authorizationHeader: "Bearer thread-credential",
          capabilities: new Set(),
          connectors,
          ...(beginConnectorRegistration === undefined ? {} : { beginConnectorRegistration }),
          ...(readConnectorDiscoveryState === undefined ? {} : { readConnectorDiscoveryState }),
        });
      });
    /**
     * The production receipt store and the per-credential tracker the session
     * manager puts on the MCP config, for a credential that delivered both.
     */
    const makeReceiptFor = (serverNames: ReadonlyArray<string>) =>
      Effect.gen(function* () {
        const receipts = yield* ExtensionDeliveryReceipts.make;
        const delivery = yield* ConnectorSessionDelivery.make.pipe(
          Effect.provideService(ExtensionDeliveryReceiptsTag, receipts),
        );
        const entry = (serverName: string) => ({
          kind: "connector" as const,
          connectorId: ConnectorId.make(`con_${serverName}000001`),
          serverName,
          displayName: serverName,
        });
        yield* receipts.record({
          threadId,
          providerInstanceId: instanceId,
          providerSessionId: "mcp:opencode2-adapter",
          issuedAt: "2026-10-21T00:00:00.000Z",
          delivered: serverNames.map(entry),
          skipped: [],
        });
        return {
          begin: delivery.registrationTrackerFor({
            threadId,
            providerSessionId: "mcp:opencode2-adapter",
          }),
          current: Effect.map(receipts.get(threadId), (receipt) => {
            const value = Option.getOrUndefined(receipt);
            return {
              delivered: value?.delivered.map((delivered) => delivered.serverName),
              skipped: value?.skipped.map(({ entry: skipped, reason }) => [
                skipped.serverName,
                reason,
              ]),
            };
          }),
        };
      });
    const makeReceipt = makeReceiptFor(["github", "linear"]);
    const allowed = (name: string) => ({
      action: `${name}_*`,
      resource: "*",
      effect: "allow",
    });
    const add = (
      name: string,
      url: string,
      timeout?: { readonly startup: number; readonly catalog: number },
    ) =>
      out("mcp.add", {
        server: name,
        "location[directory]": WORK,
        config: {
          type: "remote",
          url,
          headers: { Authorization: "Bearer thread-credential" },
          oauth: false,
          ...(timeout === undefined ? {} : { timeout }),
        },
      });
    const turn = [
      out("session.prompt", { sessionID: SESSION, text: "<any>" }),
      promptAccepted,
      event("session.execution.succeeded", { sessionID: SESSION }),
    ];
    const shellRecovery245 = [
      out("rpc.call", "<any>"),
      reply("rpc.call", { output: null }),
      out("job.list", { kind: "shell" }),
      reply("job.list", { data: [] }),
    ];
    const addTimedConnector = (name: string) => [
      add(connectorServer(name), `http://127.0.0.1:3773/mcp/connectors/connector-${name}`, {
        startup: 4_000,
        catalog: 4_000,
      }),
      reply("mcp.add", null),
    ];
    const removeServers = (names: ReadonlyArray<string>) =>
      names.flatMap((name) => [
        out("mcp.remove", { server: name, "location[directory]": WORK }),
        reply("mcp.remove", null),
      ]);
    // Shutdown waits out an add OpenCode may still be running before it removes the entry;
    // `beforeSettled` runs just before that bound.
    const closeAfterSettle = (
      scope: Scope.Closeable,
      beforeSettled: Effect.Effect<void> = Effect.void,
    ) =>
      Effect.gen(function* () {
        const closing = yield* Scope.close(scope, Exit.void).pipe(Effect.forkChild);
        yield* TestClock.adjust("9999 millis");
        yield* beforeSettled;
        yield* TestClock.adjust("1 millis");
        yield* Fiber.join(closing);
      });
    /**
     * The broker as production reports it at one location: a cached catalog reads "warm" and a
     * location cooldown "cooldown" for every credential, and each credential keeps the outcome of
     * its own last discovery.
     */
    const makeBrokerLocation = () => {
      const cached = new Set<string>();
      const cooldown = new Set<string>();
      const nameOf = (connectorId: string) => connectorId.replace("connector-", "");
      const credential = () => {
        const outcomes = new Map<string, "real" | "fallback">();
        return {
          answer: (name: string, real: boolean) => outcomes.set(name, real ? "real" : "fallback"),
          readiness: (connectorId: string) =>
            Effect.sync(() =>
              cooldown.has(nameOf(connectorId))
                ? ("cooldown" as const)
                : cached.has(nameOf(connectorId))
                  ? ("warm" as const)
                  : ("ok" as const),
            ),
          outcome: (connectorId: string) =>
            Effect.sync(() => outcomes.get(nameOf(connectorId)) ?? ("none" as const)),
        };
      };
      return { cached, cooldown, credential };
    };
    /**
     * Each MCP request OpenCode answers takes `durationOf` its server ("t3" for the thread's own)
     * of test-clock time; `runTurn` advances the clock by exactly that until the prompt leaves.
     */
    const makeAddClock = (
      durationOf: (name: string, removal: boolean) => number,
      onAnswered: (name: string, removal: boolean) => void = () => {},
    ) =>
      Effect.gen(function* () {
        const entered = yield* Queue.unbounded<{
          readonly name: string;
          readonly removal: boolean;
        }>();
        const clock = {
          // Off while a thread unloads, whose removals the clock does not drive.
          timing: true,
          beforeResponse: (path: string, method: string) => {
            // Any thread's server: `t3-code-<key>` for its own, `t3-code-<key>-<name>` for each connector.
            const match = /^\/api\/experimental\/mcp\/t3-code-[0-9a-f]{16}(?:-(.+))?$/.exec(path);
            if (!clock.timing || match === null) return Effect.void;
            const name = match[1] ?? "t3";
            const removal = method === "DELETE";
            return Queue.offer(entered, { name, removal }).pipe(
              Effect.andThen(Effect.sleep(durationOf(name, removal))),
              Effect.andThen(Effect.sync(() => onAnswered(name, removal))),
            );
          },
          runTurn: (
            runtime: ProviderAdapter.ProviderAdapterV2SessionRuntime,
            thread: OrchestrationV2ProviderThread,
            forThread: ThreadId = threadId,
          ) =>
            Effect.gen(function* () {
              const terminal = yield* terminalOf(runtime).pipe(Effect.forkScoped);
              const started = yield* runtime
                .startTurn({ ...turnInput(thread), threadId: forThread })
                .pipe(Effect.forkScoped);
              const sent: Array<string> = [];
              const removed: Array<string> = [];
              let promptAfterMs = 0;
              while (true) {
                const next = yield* Effect.raceFirst(
                  Queue.take(entered).pipe(Effect.asSome),
                  Fiber.await(started).pipe(
                    Effect.as(Option.none<{ readonly name: string; readonly removal: boolean }>()),
                  ),
                );
                if (Option.isNone(next)) break;
                sent.push(next.value.name);
                if (next.value.removal) removed.push(next.value.name);
                const ms = durationOf(next.value.name, next.value.removal);
                promptAfterMs += ms;
                yield* TestClock.adjust("0 millis");
                yield* TestClock.adjust(`${ms} millis`);
              }
              yield* Fiber.join(started);
              assert.equal((yield* Fiber.join(terminal))?.status, "completed");
              return { sent, removed, promptAfterMs };
            }),
        };
        return clock;
      });

    it.effect(
      "adds every connector with the thread's credential and removes one that is dropped",
      () =>
        Effect.gen(function* () {
          const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
          yield* setConnectors([connector("github", "GitHub"), connector("linear", "Linear")]);
          yield* Effect.addFinalizer(() => mcpSessions.clear(threadId));
          const { runtime, thread } = yield* resumed([
            // Full access treats the thread's connectors as it treats any tool; every
            // other thread's stay denied with their T3 servers.
            out("session.update", {
              sessionID: SESSION,
              permissions: [...t3Rules, allowed(github), allowed(linear)],
            }),
            reply("session.update", null),
            add(server, "http://127.0.0.1:3773/mcp"),
            reply("mcp.add", null),
            add(github, "http://127.0.0.1:3773/mcp/connectors/connector-github"),
            reply("mcp.add", null),
            add(linear, "http://127.0.0.1:3773/mcp/connectors/connector-linear"),
            reply("mcp.add", null),
            ...turn,
            out("session.update", {
              sessionID: SESSION,
              permissions: [...t3Rules, allowed(github)],
            }),
            reply("session.update", null),
            out("mcp.remove", { server: linear, "location[directory]": WORK }),
            reply("mcp.remove", null),
            add(server, "http://127.0.0.1:3773/mcp"),
            reply("mcp.add", null),
            add(github, "http://127.0.0.1:3773/mcp/connectors/connector-github"),
            reply("mcp.add", null),
            ...turn,
            out("mcp.remove", { server, "location[directory]": WORK }),
            reply("mcp.remove", null),
            out("mcp.remove", { server: github, "location[directory]": WORK }),
            reply("mcp.remove", null),
          ]);
          const terminal = yield* terminalOf(runtime).pipe(Effect.forkScoped);
          const started = yield* runtime.startTurn(turnInput(thread)).pipe(Effect.forkScoped);
          // OpenCode before 2.2.6 loads a newly added server's tools after a debounce.
          yield* TestClock.adjust("250 millis");
          yield* Fiber.join(started);
          assert.equal((yield* Fiber.join(terminal))?.status, "completed");
          yield* setConnectors([connector("github", "GitHub")]);
          const next = yield* terminalOf(runtime).pipe(Effect.forkScoped);
          yield* runtime.startTurn(turnInput(thread));
          assert.equal((yield* Fiber.join(next))?.status, "completed");
          yield* runtime.unloadThread!({ providerThread: thread });
        }).pipe(Effect.scoped),
    );

    it.effect(
      "withholds a connector OpenCode rejected from the receipt until a later turn adds it",
      () =>
        Effect.gen(function* () {
          const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
          const receipt = yield* makeReceipt;
          yield* setConnectors(
            [connector("github", "GitHub"), connector("linear", "Linear")],
            receipt.begin,
          );
          yield* Effect.addFinalizer(() => mcpSessions.clear(threadId));
          const { runtime, thread } = yield* resumed([
            out("session.update", {
              sessionID: SESSION,
              permissions: [...t3Rules, allowed(github), allowed(linear)],
            }),
            reply("session.update", null),
            add(server, "http://127.0.0.1:3773/mcp"),
            reply("mcp.add", null),
            add(github, "http://127.0.0.1:3773/mcp/connectors/connector-github"),
            reply("mcp.add", { status: 500, body: { message: "connector unreachable" } }),
            add(linear, "http://127.0.0.1:3773/mcp/connectors/connector-linear"),
            reply("mcp.add", null),
            ...turn,
            // Turn 2 runs healthy connectors first and probes previously failed github last.
            add(server, "http://127.0.0.1:3773/mcp"),
            reply("mcp.add", null),
            add(linear, "http://127.0.0.1:3773/mcp/connectors/connector-linear"),
            reply("mcp.add", null),
            add(github, "http://127.0.0.1:3773/mcp/connectors/connector-github"),
            reply("mcp.add", null),
            ...turn,
            out("mcp.remove", { server, "location[directory]": WORK }),
            reply("mcp.remove", null),
            out("mcp.remove", { server: linear, "location[directory]": WORK }),
            reply("mcp.remove", null),
            out("mcp.remove", { server: github, "location[directory]": WORK }),
            reply("mcp.remove", null),
          ]);
          const terminal = yield* terminalOf(runtime).pipe(Effect.forkScoped);
          const started = yield* runtime.startTurn(turnInput(thread)).pipe(Effect.forkScoped);
          // OpenCode before 2.2.6 loads a newly added server's tools after a debounce.
          yield* TestClock.adjust("250 millis");
          yield* Fiber.join(started);
          // The turn goes on without the connector OpenCode would not take.
          assert.equal((yield* Fiber.join(terminal))?.status, "completed");
          assert.deepEqual(yield* receipt.current, {
            delivered: ["linear"],
            skipped: [["github", "registration-failed"]],
          });

          const next = yield* terminalOf(runtime).pipe(Effect.forkScoped);
          yield* runtime.startTurn(turnInput(thread));
          assert.equal((yield* Fiber.join(next))?.status, "completed");
          assert.deepEqual(yield* receipt.current, {
            delivered: ["github", "linear"],
            skipped: [],
          });
          yield* runtime.unloadThread!({ providerThread: thread });
        }).pipe(Effect.scoped),
    );

    it.effect(
      "bounds an admitted hanging PUT at its 10s watchdog and stops admitting further connectors after 5s",
      () =>
        Effect.gen(function* () {
          const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
          const slack = `${server}-slack`;
          const receipt = yield* makeReceiptFor(["github", "linear", "slack"]);
          yield* setConnectors(
            [
              connector("github", "GitHub"),
              connector("linear", "Linear"),
              connector("slack", "Slack"),
            ],
            receipt.begin,
          );
          yield* Effect.addFinalizer(() => mcpSessions.clear(threadId));
          const { runtime, thread } = yield* resumed([
            out("session.update", {
              sessionID: SESSION,
              permissions: [...t3Rules, allowed(github), allowed(linear), allowed(slack)],
            }),
            reply("session.update", null),
            add(server, "http://127.0.0.1:3773/mcp"),
            reply("mcp.add", null),
            add(github, "http://127.0.0.1:3773/mcp/connectors/connector-github"),
            reply("mcp.add", null),
            add(linear, "http://127.0.0.1:3773/mcp/connectors/connector-linear"),
            // github replies immediately; linear is admitted within 5s and aborted at the 10s
            // watchdog; slack sees the 5s admission window already expired and is not sent.
            reply("mcp.add", "<hang>"),
            ...turn,
            out("mcp.remove", { server, "location[directory]": WORK }),
            reply("mcp.remove", null),
            out("mcp.remove", { server: github, "location[directory]": WORK }),
            reply("mcp.remove", null),
            // Shutdown cleans up linear in case OpenCode registered it right as the abort arrived.
            out("mcp.remove", { server: linear, "location[directory]": WORK }),
            reply("mcp.remove", null),
          ]);
          const terminal = yield* terminalOf(runtime).pipe(Effect.forkScoped);
          const started = yield* runtime.startTurn(turnInput(thread)).pipe(Effect.forkScoped);
          yield* TestClock.adjust("10 seconds");
          yield* TestClock.adjust("250 millis");
          yield* Fiber.join(started);
          assert.equal((yield* Fiber.join(terminal))?.status, "completed");
          assert.deepEqual(yield* receipt.current, {
            delivered: ["github"],
            skipped: [
              ["linear", "registration-failed"],
              ["slack", "registration-failed"],
            ],
          });
          yield* runtime.unloadThread!({ providerThread: thread });
        }).pipe(Effect.scoped),
    );

    it.effect(
      "registers healthy connectors sequentially with broker-bounded hanger, skips cooldown entries, and forces a fresh add on recovery",
      () =>
        Effect.gen(function* () {
          const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
          const names = ["alpha", "hang", "beta", "gamma", "kv"] as const;
          const [alpha, hang, beta, gamma, kv] = names.map((name) => `${server}-${name}`) as [
            string,
            string,
            string,
            string,
            string,
          ];
          const receipts = yield* ExtensionDeliveryReceipts.make;
          let hangDiscoveryState: "ok" | "cooldown" | "retry" = "ok";
          let hangUnavailableInBroker = false;
          const mockRuntime = {
            unavailableConnectorsForSession: () =>
              Effect.sync(() => (hangUnavailableInBroker ? ["hang"] : [])),
            sessionDiscoveryState: (_sessionId: string, connectorId: string) =>
              Effect.sync(() =>
                connectorId === "connector-hang" ? hangDiscoveryState : ("ok" as const),
              ),
          } as unknown as ConnectorRuntimeShape;
          const delivery = yield* ConnectorSessionDelivery.make.pipe(
            Effect.provideService(ExtensionDeliveryReceiptsTag, receipts),
            Effect.provideService(ConnectorRuntimeTag, mockRuntime),
          );
          yield* receipts.record({
            threadId,
            providerInstanceId: instanceId,
            providerSessionId: "mcp:opencode2-adapter",
            issuedAt: "2026-10-21T00:00:00.000Z",
            delivered: names.map((serverName) => ({
              kind: "connector" as const,
              connectorId: ConnectorId.make(`con_${serverName}000001`),
              serverName,
              displayName: serverName,
            })),
            skipped: [],
          });
          const begin = delivery.registrationTrackerFor({
            threadId,
            providerSessionId: "mcp:opencode2-adapter",
          });
          const readDiscoveryState = delivery.discoveryStateFor({
            providerSessionId: "mcp:opencode2-adapter",
          });
          const currentReceipt = Effect.map(receipts.get(threadId), (receipt) => {
            const value = Option.getOrUndefined(receipt);
            return {
              delivered: value?.delivered.map((delivered) => delivered.serverName),
              skipped: value?.skipped.map(({ entry: skipped, reason }) => [
                skipped.serverName,
                reason,
              ]),
            };
          });
          yield* setConnectors(
            [
              connector("alpha", "Alpha"),
              connector("hang", "Hang"),
              connector("beta", "Beta"),
              connector("gamma", "Gamma"),
              connector("kv", "KV"),
            ],
            begin,
            readDiscoveryState,
          );
          yield* Effect.addFinalizer(() => mcpSessions.clear(threadId));

          const serverMcpAddLock = Semaphore.makeUnsafe(1);
          const addEntered = yield* Queue.unbounded<string>();
          let inFlightAdds = 0;
          let maxConcurrentAdds = 0;
          const pendingAddsAtPrompt: Array<number> = [];
          let interceptAdds = true;
          let hangAdds = 0;
          const { runtime, thread } = yield* resumed(
            [
              out("session.update", {
                sessionID: SESSION,
                permissions: [
                  ...t3Rules,
                  allowed(alpha),
                  allowed(hang),
                  allowed(beta),
                  allowed(gamma),
                  allowed(kv),
                ],
              }),
              reply("session.update", null),
              // Turn 1: hang finishes in 3.5s via broker timeout (204 from OpenCode), so beta/gamma/kv
              // still admit within the 5s window and hang is recorded registration-failed despite 204.
              add(server, "http://127.0.0.1:3773/mcp"),
              reply("mcp.add", null),
              add(alpha, "http://127.0.0.1:3773/mcp/connectors/connector-alpha"),
              reply("mcp.add", null),
              add(hang, "http://127.0.0.1:3773/mcp/connectors/connector-hang"),
              reply("mcp.add", null),
              add(beta, "http://127.0.0.1:3773/mcp/connectors/connector-beta"),
              reply("mcp.add", null),
              add(gamma, "http://127.0.0.1:3773/mcp/connectors/connector-gamma"),
              reply("mcp.add", null),
              add(kv, "http://127.0.0.1:3773/mcp/connectors/connector-kv"),
              reply("mcp.add", null),
              ...turn,
              // Turn 2: healthy connectors register; hang is in broker cooldown and is not sent.
              add(server, "http://127.0.0.1:3773/mcp"),
              reply("mcp.add", null),
              add(alpha, "http://127.0.0.1:3773/mcp/connectors/connector-alpha"),
              reply("mcp.add", null),
              add(beta, "http://127.0.0.1:3773/mcp/connectors/connector-beta"),
              reply("mcp.add", null),
              add(gamma, "http://127.0.0.1:3773/mcp/connectors/connector-gamma"),
              reply("mcp.add", null),
              add(kv, "http://127.0.0.1:3773/mcp/connectors/connector-kv"),
              reply("mcp.add", null),
              ...turn,
              // Turn 3: cooldown cleared ("retry"), so OpenCode removes hang before re-adding fresh
              // and restores Delivered after successful discovery.
              add(server, "http://127.0.0.1:3773/mcp"),
              reply("mcp.add", null),
              add(alpha, "http://127.0.0.1:3773/mcp/connectors/connector-alpha"),
              reply("mcp.add", null),
              add(beta, "http://127.0.0.1:3773/mcp/connectors/connector-beta"),
              reply("mcp.add", null),
              add(gamma, "http://127.0.0.1:3773/mcp/connectors/connector-gamma"),
              reply("mcp.add", null),
              add(kv, "http://127.0.0.1:3773/mcp/connectors/connector-kv"),
              reply("mcp.add", null),
              out("mcp.remove", { server: hang, "location[directory]": WORK }),
              reply("mcp.remove", null),
              add(hang, "http://127.0.0.1:3773/mcp/connectors/connector-hang"),
              reply("mcp.add", null),
              ...turn,
              out("mcp.remove", { server, "location[directory]": WORK }),
              reply("mcp.remove", null),
              out("mcp.remove", { server: alpha, "location[directory]": WORK }),
              reply("mcp.remove", null),
              out("mcp.remove", { server: beta, "location[directory]": WORK }),
              reply("mcp.remove", null),
              out("mcp.remove", { server: gamma, "location[directory]": WORK }),
              reply("mcp.remove", null),
              out("mcp.remove", { server: kv, "location[directory]": WORK }),
              reply("mcp.remove", null),
              out("mcp.remove", { server: hang, "location[directory]": WORK }),
              reply("mcp.remove", null),
            ],
            {
              onPrompt: () => {
                pendingAddsAtPrompt.push(inFlightAdds);
              },
              beforeResponse: (path) => {
                if (!interceptAdds || !path.startsWith(`/api/experimental/mcp/${server}-`)) {
                  return Effect.void;
                }
                const name = path.slice(`/api/experimental/mcp/${server}-`.length);
                return Effect.acquireUseRelease(
                  Effect.sync(() => {
                    inFlightAdds += 1;
                    maxConcurrentAdds = Math.max(maxConcurrentAdds, inFlightAdds);
                  }),
                  () =>
                    serverMcpAddLock.withPermits(1)(
                      Queue.offer(addEntered, name).pipe(
                        Effect.andThen(
                          name === "hang"
                            ? Effect.gen(function* () {
                                hangAdds += 1;
                                if (hangAdds === 1) {
                                  yield* Effect.sleep("3500 millis");
                                  hangDiscoveryState = "cooldown";
                                  hangUnavailableInBroker = true;
                                } else if (hangAdds === 3) {
                                  // Call 2 is mcp.remove; call 3 is the fresh mcp.add after recovery.
                                  yield* Effect.sleep("100 millis");
                                  hangDiscoveryState = "ok";
                                  hangUnavailableInBroker = false;
                                }
                              })
                            : Effect.sleep("100 millis"),
                        ),
                      ),
                    ),
                  () =>
                    Effect.sync(() => {
                      inFlightAdds -= 1;
                    }),
                );
              },
            },
          );

          const advanceAfterEnter = (expectedName: string, duration: `${number} millis`) =>
            Effect.gen(function* () {
              assert.equal(yield* Queue.take(addEntered), expectedName);
              yield* TestClock.adjust("0 millis");
              yield* TestClock.adjust(duration);
            });

          // Turn 1: hang broker-timeouts at 3.5s, healthy connectors still admit and finish, receipt marks hang skipped.
          const first = yield* terminalOf(runtime).pipe(Effect.forkScoped);
          const started1 = yield* runtime.startTurn(turnInput(thread)).pipe(Effect.forkScoped);
          yield* advanceAfterEnter("alpha", "100 millis");
          yield* advanceAfterEnter("hang", "3500 millis");
          yield* advanceAfterEnter("beta", "100 millis");
          yield* advanceAfterEnter("gamma", "100 millis");
          yield* advanceAfterEnter("kv", "100 millis");
          yield* TestClock.adjust("250 millis");
          yield* Fiber.join(started1);
          assert.equal((yield* Fiber.join(first))?.status, "completed");
          assert.equal(maxConcurrentAdds, 1);
          assert.deepEqual(pendingAddsAtPrompt, [0]);
          assert.deepEqual(yield* currentReceipt, {
            delivered: ["alpha", "beta", "gamma", "kv"],
            skipped: [["hang", "registration-failed"]],
          });

          // Turn 2: healthy connectors register; hang stays withheld without a PUT during cooldown.
          const second = yield* terminalOf(runtime).pipe(Effect.forkScoped);
          const started2 = yield* runtime.startTurn(turnInput(thread)).pipe(Effect.forkScoped);
          yield* advanceAfterEnter("alpha", "100 millis");
          yield* advanceAfterEnter("beta", "100 millis");
          yield* advanceAfterEnter("gamma", "100 millis");
          yield* advanceAfterEnter("kv", "100 millis");
          yield* Fiber.join(started2);
          assert.equal((yield* Fiber.join(second))?.status, "completed");
          assert.deepEqual(yield* currentReceipt, {
            delivered: ["alpha", "beta", "gamma", "kv"],
            skipped: [["hang", "registration-failed"]],
          });

          // Turn 3: cooldown expired ("retry"); OpenCode removes hang first, then adds fresh and restores Delivered.
          hangDiscoveryState = "retry";
          const third = yield* terminalOf(runtime).pipe(Effect.forkScoped);
          const started3 = yield* runtime.startTurn(turnInput(thread)).pipe(Effect.forkScoped);
          yield* advanceAfterEnter("alpha", "100 millis");
          yield* advanceAfterEnter("beta", "100 millis");
          yield* advanceAfterEnter("gamma", "100 millis");
          yield* advanceAfterEnter("kv", "100 millis");
          // mcp.remove then fresh mcp.add for hang.
          assert.equal(yield* Queue.take(addEntered), "hang");
          yield* advanceAfterEnter("hang", "100 millis");
          yield* Fiber.join(started3);
          assert.equal((yield* Fiber.join(third))?.status, "completed");
          assert.deepEqual(pendingAddsAtPrompt, [0, 0, 0]);
          assert.deepEqual(yield* currentReceipt, {
            delivered: ["alpha", "hang", "beta", "gamma", "kv"],
            skipped: [],
          });

          interceptAdds = false;
          yield* runtime.unloadThread!({ providerThread: thread });
        }).pipe(Effect.scoped),
    );

    it.effect("sends a hung connector once past the window, then keeps later turns inside it", () =>
      Effect.gen(function* () {
        const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
        const healthy = ["alpha", "beta", "gamma", "kv"] as const;
        const receipt = yield* makeReceiptFor([...healthy, "hang"]);
        let hangDiscovery: "ok" | "cooldown" = "ok";
        yield* setConnectors(
          [...healthy, "hang"].map((name) => connector(name, name)),
          receipt.begin,
          (connectorId) =>
            Effect.sync(() => (connectorId === "connector-hang" ? hangDiscovery : "ok")),
        );
        yield* Effect.addFinalizer(() => mcpSessions.clear(threadId));
        const registration = [
          add(server, "http://127.0.0.1:3773/mcp"),
          reply("mcp.add", null),
          ...healthy.flatMap(addTimedConnector),
        ];
        let cold = true;
        const clock = yield* makeAddClock(
          (name) => (name === "t3" ? 500 : name === "hang" ? 3_500 : cold ? 1_100 : 100),
          (name) => {
            if (name === "hang") hangDiscovery = "cooldown";
          },
        );
        const { runtime, thread } = yield* resumed(
          [
            out("session.update", {
              sessionID: SESSION,
              permissions: [
                ...t3Rules,
                ...[...healthy, "hang"].map((name) => allowed(connectorServer(name))),
              ],
            }),
            reply("session.update", null),
            // Turn 1: cold healthy adds fill the window; hang borrows the deferred slot past it
            // and the broker answers it at 3.5 s.
            ...registration,
            ...addTimedConnector("hang"),
            ...turn,
            // Turn 2: hang is in broker cooldown and is not sent.
            ...registration,
            ...turn,
            ...removeServers([server, ...[...healthy, "hang"].map(connectorServer)]),
          ],
          {
            version: "2.4.5",
            shellRecovery: shellRecovery245,
            beforeResponse: clock.beforeResponse,
          },
        );

        const first = yield* clock.runTurn(runtime, thread);
        assert.deepEqual(first.sent, ["t3", ...healthy, "hang"]);
        // 5 s window plus the 4 s allowance.
        assert.isAtMost(first.promptAfterMs, 9_000);
        assert.deepEqual(yield* receipt.current, {
          delivered: [...healthy, "hang"],
          skipped: [],
        });

        cold = false;
        const second = yield* clock.runTurn(runtime, thread);
        assert.deepEqual(second.sent, ["t3", ...healthy]);
        assert.isAtMost(second.promptAfterMs, 1_000);

        clock.timing = false;
        yield* runtime.unloadThread!({ providerThread: thread });
      }).pipe(Effect.scoped),
    );

    it.effect("sends a connector skipped for the window on the next turn", () =>
      Effect.gen(function* () {
        const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
        const names = ["alpha", "beta", "gamma", "tail"] as const;
        yield* setConnectors(names.map((name) => connector(name, name)));
        yield* Effect.addFinalizer(() => mcpSessions.clear(threadId));
        // Cold adds take 1.7 s, so tail can neither fit the window nor borrow past it; re-adds
        // of held connectors are quick.
        let cold = true;
        const clock = yield* makeAddClock((name) =>
          name === "t3" ? 500 : cold || name === "tail" ? 1_700 : 200,
        );
        const { runtime, thread } = yield* resumed(
          [
            out("session.update", {
              sessionID: SESSION,
              permissions: [...t3Rules, ...names.map((name) => allowed(connectorServer(name)))],
            }),
            reply("session.update", null),
            add(server, "http://127.0.0.1:3773/mcp"),
            reply("mcp.add", null),
            ...["alpha", "beta", "gamma"].flatMap(addTimedConnector),
            ...turn,
            add(server, "http://127.0.0.1:3773/mcp"),
            reply("mcp.add", null),
            ...["alpha", "beta", "gamma", "tail"].flatMap(addTimedConnector),
            ...turn,
            ...removeServers([server, ...["alpha", "beta", "gamma", "tail"].map(connectorServer)]),
          ],
          {
            version: "2.4.5",
            shellRecovery: shellRecovery245,
            beforeResponse: clock.beforeResponse,
          },
        );

        const first = yield* clock.runTurn(runtime, thread);
        assert.deepEqual(first.sent, ["t3", "alpha", "beta", "gamma"]);
        cold = false;
        const second = yield* clock.runTurn(runtime, thread);
        assert.deepEqual(second.sent, ["t3", "alpha", "beta", "gamma", "tail"]);
        assert.isAtMost(second.promptAfterMs, 5_000);

        clock.timing = false;
        yield* runtime.unloadThread!({ providerThread: thread });
      }).pipe(Effect.scoped),
    );

    it.effect(
      "admits a connector in a new thread after a successful add that outlasted the window",
      () =>
        Effect.gen(function* () {
          const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
          const receipt = yield* makeReceiptFor(["alpha", "slow"]);
          yield* setConnectors(
            [connector("alpha", "Alpha"), connector("slow", "Slow")],
            receipt.begin,
          );
          yield* Effect.addFinalizer(() => mcpSessions.clear(threadId));
          // slow's startup (3 s) and first catalog (2.5 s) each succeed inside OpenCode's 4 s
          // timeouts, so its add returns after 5.5 s.
          const clock = yield* makeAddClock((name) =>
            name === "t3" ? 500 : name === "slow" ? 5_500 : 200,
          );
          const registration = [
            add(server, "http://127.0.0.1:3773/mcp"),
            reply("mcp.add", null),
            ...addTimedConnector("alpha"),
            ...addTimedConnector("slow"),
          ];
          const permissions = [
            out("session.update", {
              sessionID: SESSION,
              permissions: [
                ...t3Rules,
                allowed(connectorServer("alpha")),
                allowed(connectorServer("slow")),
              ],
            }),
            reply("session.update", null),
          ];
          const removals = removeServers([
            server,
            connectorServer("alpha"),
            connectorServer("slow"),
          ]);
          const { runtime, thread } = yield* resumed(
            [
              ...permissions,
              ...registration,
              ...turn,
              ...removals,
              out("session.get", { sessionID: SESSION }),
              replyData("session.get", sessionInfo()),
              ...noOpenRequests,
              ...shellRecovery245,
              ...permissions,
              ...registration,
              out("session.instructions.entry.put", {
                sessionID: SESSION,
                key: "t3-code",
                value: "<any>",
              }),
              reply("session.instructions.entry.put", null),
              ...turn,
              ...removals,
            ],
            {
              version: "2.4.5",
              shellRecovery: shellRecovery245,
              beforeResponse: clock.beforeResponse,
            },
          );

          const first = yield* clock.runTurn(runtime, thread);
          assert.deepEqual(first.sent, ["t3", "alpha", "slow"]);
          clock.timing = false;
          yield* runtime.unloadThread!({ providerThread: thread });

          const reopened = yield* runtime.resumeThread({
            providerThread: thread,
            threadId,
            modelSelection: bigPickle,
            runtimePolicy: policy(),
          });
          clock.timing = true;
          const second = yield* clock.runTurn(runtime, reopened);
          assert.deepEqual(second.sent, ["t3", "alpha", "slow"]);
          assert.deepEqual(yield* receipt.current, {
            delivered: ["alpha", "slow"],
            skipped: [],
          });
          clock.timing = false;
          yield* runtime.unloadThread!({ providerThread: reopened });
        }).pipe(Effect.scoped),
    );

    it.effect(
      "sends every known-fast connector before slow ones that went cold, in a new thread",
      () =>
        Effect.gen(function* () {
          const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
          const slow = ["paged", "keyed"];
          const fast = ["alpha", "beta", "gamma", "kv"];
          const names = [...slow, ...fast];
          // The slow ones were warm in the first thread, so their quick adds came from a warm
          // program; by the next thread they are cold and each add takes 3.5 s. The fast ones
          // start quickly even cold.
          let cold = false;
          yield* setConnectors(
            names.map((name) => connector(name, name)),
            undefined,
            (connectorId) =>
              Effect.succeed(
                !cold && slow.includes(connectorId.replace("connector-", "")) ? "warm" : "ok",
              ),
            () => Effect.succeed("real"),
          );
          yield* Effect.addFinalizer(() => mcpSessions.clear(threadId));
          const clock = yield* makeAddClock((name) => (cold && slow.includes(name) ? 3_500 : 100));
          const permissions = [
            out("session.update", {
              sessionID: SESSION,
              permissions: [...t3Rules, ...names.map((name) => allowed(connectorServer(name)))],
            }),
            reply("session.update", null),
          ];
          const { runtime, thread } = yield* resumed(
            [
              ...permissions,
              add(server, "http://127.0.0.1:3773/mcp"),
              reply("mcp.add", null),
              ...names.flatMap(addTimedConnector),
              ...turn,
              ...removeServers([server, ...names.map(connectorServer)]),
              out("session.get", { sessionID: SESSION }),
              replyData("session.get", sessionInfo()),
              ...noOpenRequests,
              ...shellRecovery245,
              ...permissions,
              add(server, "http://127.0.0.1:3773/mcp"),
              reply("mcp.add", null),
              ...[...fast, ...slow].flatMap(addTimedConnector),
              out("session.instructions.entry.put", {
                sessionID: SESSION,
                key: "t3-code",
                value: "<any>",
              }),
              reply("session.instructions.entry.put", null),
              ...turn,
              ...removeServers([server, ...[...fast, ...slow].map(connectorServer)]),
            ],
            {
              version: "2.4.5",
              shellRecovery: shellRecovery245,
              beforeResponse: clock.beforeResponse,
            },
          );

          const first = yield* clock.runTurn(runtime, thread);
          assert.deepEqual(first.sent, ["t3", ...names]);
          clock.timing = false;
          yield* runtime.unloadThread!({ providerThread: thread });

          const reopened = yield* runtime.resumeThread({
            providerThread: thread,
            threadId,
            modelSelection: bigPickle,
            runtimePolicy: policy(),
          });
          cold = true;
          clock.timing = true;
          // Listed first, the cold slow ones would fill the window: the fast ones go first.
          const second = yield* clock.runTurn(runtime, reopened);
          assert.deepEqual(second.sent, ["t3", ...fast, ...slow]);
          assert.isAtMost(second.promptAfterMs, 9_000);
          clock.timing = false;
          yield* runtime.unloadThread!({ providerThread: reopened });
        }).pipe(Effect.scoped),
    );

    it.effect(
      "reconnects a connector in the next thread after its first add met the broker's fallback",
      () =>
        Effect.gen(function* () {
          const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
          const names = ["wiki", "alpha", "beta", "slow"] as const;
          let slowDiscovery: "ok" | "cooldown" | "retry" = "ok";
          yield* setConnectors(
            names.map((name) => connector(name, name)),
            undefined,
            (connectorId) =>
              Effect.sync(() => (connectorId === "connector-slow" ? slowDiscovery : "ok")),
          );
          yield* Effect.addFinalizer(() => mcpSessions.clear(threadId));
          // slow's first start outlasts the broker's bound, which answers the empty fallback and
          // keeps starting it; it is warm by the next thread.
          let slowWarm = false;
          const clock = yield* makeAddClock(
            (name) =>
              name === "t3"
                ? 500
                : name === "wiki"
                  ? 2_400
                  : name === "slow"
                    ? slowWarm
                      ? 300
                      : 3_500
                    : 200,
            (name) => {
              if (name === "slow") slowDiscovery = slowWarm ? "ok" : "cooldown";
            },
          );
          const permissions = [
            out("session.update", {
              sessionID: SESSION,
              permissions: [...t3Rules, ...names.map((name) => allowed(connectorServer(name)))],
            }),
            reply("session.update", null),
          ];
          const t3Add = [add(server, "http://127.0.0.1:3773/mcp"), reply("mcp.add", null)];
          const { runtime, thread } = yield* resumed(
            [
              ...permissions,
              ...t3Add,
              ...names.flatMap(addTimedConnector),
              ...turn,
              ...removeServers([server, ...names.map(connectorServer)]),
              out("session.get", { sessionID: SESSION }),
              replyData("session.get", sessionInfo()),
              ...noOpenRequests,
              ...shellRecovery245,
              ...permissions,
              // The answered connectors go first; slow follows, as a fresh add with no DELETE.
              ...t3Add,
              ...["alpha", "beta", "wiki", "slow"].flatMap(addTimedConnector),
              out("session.instructions.entry.put", {
                sessionID: SESSION,
                key: "t3-code",
                value: "<any>",
              }),
              reply("session.instructions.entry.put", null),
              ...turn,
              ...removeServers([server, ...["alpha", "beta", "wiki", "slow"].map(connectorServer)]),
            ],
            {
              version: "2.4.5",
              shellRecovery: shellRecovery245,
              beforeResponse: clock.beforeResponse,
            },
          );

          const first = yield* clock.runTurn(runtime, thread);
          assert.deepEqual(first.sent, ["t3", ...names]);
          clock.timing = false;
          yield* runtime.unloadThread!({ providerThread: thread });

          slowDiscovery = "retry";
          slowWarm = true;
          const reopened = yield* runtime.resumeThread({
            providerThread: thread,
            threadId,
            modelSelection: bigPickle,
            runtimePolicy: policy(),
          });
          clock.timing = true;
          const second = yield* clock.runTurn(runtime, reopened);
          assert.deepEqual(second.sent, ["t3", "alpha", "beta", "wiki", "slow"]);
          assert.isAtMost(second.promptAfterMs, 5_000);
          clock.timing = false;
          yield* runtime.unloadThread!({ providerThread: reopened });
        }).pipe(Effect.scoped),
    );

    it.effect(
      "reconnects a warm connector in the next thread before a recovering hanging one",
      () =>
        Effect.gen(function* () {
          const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
          const names = ["hang", "slow", "alpha", "beta"] as const;
          const discovery = new Map<string, "ok" | "warm" | "retry" | "cooldown">();
          yield* setConnectors(
            names.map((name) => connector(name, name)),
            undefined,
            (connectorId) =>
              Effect.sync(() => discovery.get(connectorId.replace("connector-", "")) ?? "ok"),
          );
          yield* Effect.addFinalizer(() => mcpSessions.clear(threadId));
          // Both outlast the broker's bound in the first thread and get the empty fallback.
          let slowWarm = false;
          const clock = yield* makeAddClock(
            (name, removal) =>
              name === "t3"
                ? 500
                : removal
                  ? 200
                  : name === "hang"
                    ? 3_500
                    : name === "slow"
                      ? slowWarm
                        ? 300
                        : 3_500
                      : 200,
            (name, removal) => {
              if (!removal && (name === "hang" || name === "slow")) {
                discovery.set(name, slowWarm && name === "slow" ? "ok" : "cooldown");
              }
            },
          );
          const permissions = [
            out("session.update", {
              sessionID: SESSION,
              permissions: [...t3Rules, ...names.map((name) => allowed(connectorServer(name)))],
            }),
            reply("session.update", null),
          ];
          const t3Add = [add(server, "http://127.0.0.1:3773/mcp"), reply("mcp.add", null)];
          // hang and slow met the fallback, so their time is not charged to the ones after them.
          const firstSent = ["hang", "slow", "alpha", "beta"];
          const secondSent = ["alpha", "beta", "slow", "hang"];
          const { runtime, thread } = yield* resumed(
            [
              ...permissions,
              ...t3Add,
              ...firstSent.flatMap(addTimedConnector),
              ...turn,
              ...removeServers([server, ...firstSent.map(connectorServer)]),
              out("session.get", { sessionID: SESSION }),
              replyData("session.get", sessionInfo()),
              ...noOpenRequests,
              ...shellRecovery245,
              ...permissions,
              // slow's broker program finished starting, so it joins the answered ones; recovering
              // hang is the one deferred add.
              ...t3Add,
              ...secondSent.flatMap(addTimedConnector),
              out("session.instructions.entry.put", {
                sessionID: SESSION,
                key: "t3-code",
                value: "<any>",
              }),
              reply("session.instructions.entry.put", null),
              ...turn,
              ...removeServers([server, ...secondSent.map(connectorServer)]),
            ],
            {
              version: "2.4.5",
              shellRecovery: shellRecovery245,
              beforeResponse: clock.beforeResponse,
            },
          );

          const first = yield* clock.runTurn(runtime, thread);
          assert.deepEqual(first.sent, ["t3", ...firstSent]);
          clock.timing = false;
          yield* runtime.unloadThread!({ providerThread: thread });

          discovery.set("slow", "warm");
          discovery.set("hang", "retry");
          slowWarm = true;
          const reopened = yield* runtime.resumeThread({
            providerThread: thread,
            threadId,
            modelSelection: bigPickle,
            runtimePolicy: policy(),
          });
          clock.timing = true;
          const second = yield* clock.runTurn(runtime, reopened);
          assert.deepEqual(second.sent, ["t3", ...secondSent]);
          assert.isAtMost(second.promptAfterMs, 5_000);
          clock.timing = false;
          yield* runtime.unloadThread!({ providerThread: reopened });
        }).pipe(Effect.scoped),
    );

    it.effect(
      "reconnects a slow connector in the next thread beside a hanging one, then keeps it, as live",
      () =>
        Effect.gen(function* () {
          const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
          const healthy = ["alpha", "beta", "gamma", "kv"] as const;
          const names = [...healthy, "slow", "hang"];
          const location = makeBrokerLocation();
          // Each thread has its own credential, so its own outcomes.
          const credentialA = location.credential();
          const credentialB = location.credential();
          yield* setConnectors(
            names.map((name) => connector(name, name)),
            undefined,
            credentialA.readiness,
            credentialA.outcome,
          );
          const threadB = ThreadId.make("thread:opencode2-adapter:b");
          const SESSION_B = "ses_f148ca2deffeBBBBBBBBBBBBBB";
          const serverB = `t3-code-${NodeCrypto.createHash("sha256").update(threadB).digest("hex").slice(0, 16)}`;
          yield* mcpSessions.set({
            ...(yield* mcpSessions.read(threadId))!,
            threadId: threadB,
            providerSessionId: "mcp:opencode2-adapter-b",
            readConnectorDiscoveryState: credentialB.readiness,
            readConnectorRegistrationOutcome: credentialB.outcome,
          });
          yield* Effect.addFinalizer(() => mcpSessions.clear(threadB));
          yield* Effect.addFinalizer(() => mcpSessions.clear(threadId));
          // slow's first start outlasts the broker's bound and gets the empty fallback; its
          // program keeps starting and is cached by the next thread. hang never finishes.
          let slowStarted = false;
          let current = credentialA;
          const clock = yield* makeAddClock(
            (name) =>
              name === "t3"
                ? 500
                : name === "hang"
                  ? 3_500
                  : name === "slow"
                    ? slowStarted
                      ? 300
                      : 3_500
                    : 200,
            (name, removal) => {
              if (removal || name === "t3") return;
              const real = name !== "hang" && (name !== "slow" || slowStarted);
              current.answer(name, real);
              (real ? location.cached : location.cooldown).add(name);
            },
          );
          const rulesB = [
            t3Rules[0],
            mcpRules[0],
            { action: `${serverB}_*`, resource: "*", effect: "allow" },
            mcpRules[2],
            ...names.map((name) => allowed(`${serverB}-${name}`)),
          ];
          const addB = (name: string) => [
            add(`${serverB}-${name}`, `http://127.0.0.1:3773/mcp/connectors/connector-${name}`, {
              startup: 4_000,
              catalog: 4_000,
            }),
            reply("mcp.add", null),
          ];
          const forB = (entries: ReadonlyArray<ProviderReplayEntry>): ProviderReplayEntry[] =>
            JSON.parse(JSON.stringify(entries).split(SESSION).join(SESSION_B));
          const t3Add = [add(server, "http://127.0.0.1:3773/mcp"), reply("mcp.add", null)];
          const sentA1 = [...healthy, "slow", "hang"];
          const sentB = [...healthy, "slow"];
          const { runtime, thread } = yield* resumed(
            [
              out("session.update", {
                sessionID: SESSION,
                permissions: [...t3Rules, ...names.map((name) => allowed(connectorServer(name)))],
              }),
              reply("session.update", null),
              // Thread A, cold: slow and hang meet the fallback, and neither takes the window
              // from the ones after it.
              ...t3Add,
              ...sentA1.flatMap(addTimedConnector),
              ...turn,
              // Thread B, a new thread with its own registration names and credential.
              out("session.create", {
                id: null,
                parentID: null,
                title: null,
                agent: null,
                model: { providerID: "opencode", id: "big-pickle" },
                location: { directory: WORK },
                metadata: null,
                permissions: rulesB,
              }),
              replyData("session.create", sessionInfo({ id: SESSION_B, permissions: rulesB })),
              add(serverB, "http://127.0.0.1:3773/mcp"),
              reply("mcp.add", null),
              // slow reads warm; hang's location cooldown keeps it out.
              ...sentB.flatMap(addB),
              out("session.instructions.entry.put", {
                sessionID: SESSION_B,
                key: "t3-code",
                value: "<any>",
              }),
              reply("session.instructions.entry.put", null),
              ...forB(turn),
              // Thread A again: its held slow entry met the fallback, so it is replaced.
              ...t3Add,
              ...healthy.flatMap(addTimedConnector),
              ...removeServers([connectorServer("slow")]),
              ...addTimedConnector("slow"),
              ...turn,
              // slow's connection now has the real catalog: it stays, and its unmeasured re-add
              // goes first.
              ...t3Add,
              ...addTimedConnector("slow"),
              ...healthy.flatMap(addTimedConnector),
              ...turn,
              ...removeServers([serverB, ...sentB.map((name) => `${serverB}-${name}`)]),
              ...removeServers([server, ...healthy.map(connectorServer)]),
              ...removeServers([connectorServer("hang"), connectorServer("slow")]),
            ],
            {
              version: "2.4.5",
              shellRecovery: shellRecovery245,
              beforeResponse: clock.beforeResponse,
            },
          );

          const first = yield* clock.runTurn(runtime, thread);
          assert.deepEqual(first.sent, ["t3", ...sentA1]);
          assert.isAtMost(first.promptAfterMs, 9_000);

          // slow's program finished starting, so the broker serves its cached catalog.
          slowStarted = true;
          location.cooldown.delete("slow");
          location.cached.add("slow");
          current = credentialB;
          clock.timing = false;
          const second = yield* runtime.ensureThread({
            threadId: threadB,
            modelSelection: bigPickle,
            runtimePolicy: policy(),
          });
          clock.timing = true;
          const onB = yield* clock.runTurn(runtime, second, threadB);
          assert.deepEqual(onB.sent, ["t3", ...sentB]);
          assert.isAtMost(onB.promptAfterMs, 5_000);

          current = credentialA;
          const again = yield* clock.runTurn(runtime, thread);
          assert.deepEqual(again.removed, ["slow"]);
          assert.deepEqual(again.sent, ["t3", ...healthy, "slow", "slow"]);

          const third = yield* clock.runTurn(runtime, thread);
          assert.deepEqual(third.removed, []);
          assert.deepEqual(third.sent, ["t3", "slow", ...healthy]);

          clock.timing = false;
          yield* runtime.unloadThread!({ providerThread: second });
          yield* runtime.unloadThread!({ providerThread: thread });
        }).pipe(Effect.scoped),
    );

    it.effect("removes a connection that met the broker's fallback before adding it again", () =>
      Effect.gen(function* () {
        const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
        let slowDiscovery: "ok" | "cooldown" = "ok";
        yield* setConnectors(
          [connector("alpha", "Alpha"), connector("slow", "Slow")],
          undefined,
          (connectorId) =>
            Effect.sync(() => (connectorId === "connector-slow" ? slowDiscovery : "ok")),
        );
        yield* Effect.addFinalizer(() => mcpSessions.clear(threadId));
        let slowWarm = false;
        const clock = yield* makeAddClock(
          (name) => (name === "t3" ? 500 : name === "slow" ? (slowWarm ? 300 : 3_500) : 200),
          (name) => {
            if (name === "slow" && !slowWarm) slowDiscovery = "cooldown";
          },
        );
        const t3Add = [add(server, "http://127.0.0.1:3773/mcp"), reply("mcp.add", null)];
        const { runtime, thread } = yield* resumed(
          [
            out("session.update", {
              sessionID: SESSION,
              permissions: [
                ...t3Rules,
                allowed(connectorServer("alpha")),
                allowed(connectorServer("slow")),
              ],
            }),
            reply("session.update", null),
            ...t3Add,
            ...addTimedConnector("alpha"),
            ...addTimedConnector("slow"),
            ...turn,
            // The broker reports slow warm, but OpenCode keeps the empty connection on an
            // unchanged re-add, so it is removed first.
            ...t3Add,
            ...addTimedConnector("alpha"),
            ...removeServers([connectorServer("slow")]),
            ...addTimedConnector("slow"),
            ...turn,
            ...removeServers([server, connectorServer("alpha"), connectorServer("slow")]),
          ],
          {
            version: "2.4.5",
            shellRecovery: shellRecovery245,
            beforeResponse: clock.beforeResponse,
          },
        );

        const first = yield* clock.runTurn(runtime, thread);
        assert.deepEqual(first.sent, ["t3", "alpha", "slow"]);
        slowDiscovery = "ok";
        slowWarm = true;
        const second = yield* clock.runTurn(runtime, thread);
        // slow twice: its removal, then its add.
        assert.deepEqual(second.sent, ["t3", "alpha", "slow", "slow"]);
        clock.timing = false;
        yield* runtime.unloadThread!({ providerThread: thread });
      }).pipe(Effect.scoped),
    );

    it.effect.each([
      ["first", ["hang", "alpha", "beta", "gamma", "kv"]],
      ["second", ["alpha", "hang", "beta", "gamma", "kv"]],
    ] as const)(
      "admits every healthy connector in each new thread beside a hanging one listed %s",
      ([, names]) =>
        Effect.gen(function* () {
          const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
          const healthy = ["alpha", "beta", "gamma", "kv"] as const;
          // Each thread has a fresh credential, for which the broker has recorded nothing.
          const freshCredential = () => {
            const broker = new Map<string, "ok" | "cooldown">();
            return {
              broker,
              read: (connectorId: string) =>
                Effect.sync(() => broker.get(connectorId.replace("connector-", "")) ?? "ok"),
            };
          };
          let credential = freshCredential();
          const issue = () =>
            setConnectors(
              names.map((name) => connector(name, name)),
              undefined,
              credential.read,
            );
          yield* issue();
          yield* Effect.addFinalizer(() => mcpSessions.clear(threadId));
          // Each thread's adds are cold. hang's broker start never finishes: it answers the
          // empty fallback at 3.5 s.
          const clock = yield* makeAddClock(
            (name) => (name === "t3" ? 500 : name === "hang" ? 3_500 : 1_100),
            (name) => {
              if (name === "hang") credential.broker.set("hang", "cooldown");
            },
          );
          const permissions = [
            out("session.update", {
              sessionID: SESSION,
              permissions: [...t3Rules, ...names.map((name) => allowed(connectorServer(name)))],
            }),
            reply("session.update", null),
          ];
          // Nothing is measured on the first turn, so hang goes in its listed place, and its
          // fallback time is not charged to the ones after it; after that it follows the
          // healthy set.
          const order = (index: number) => (index === 0 ? names : [...healthy, "hang"]);
          const turns = 6;
          const threadEntries = Array.from({ length: turns }, (_, index) => [
            ...(index === 0
              ? []
              : [
                  out("session.get", { sessionID: SESSION }),
                  replyData("session.get", sessionInfo()),
                  ...noOpenRequests,
                  ...shellRecovery245,
                ]),
            ...permissions,
            add(server, "http://127.0.0.1:3773/mcp"),
            reply("mcp.add", null),
            ...order(index).flatMap(addTimedConnector),
            ...(index === 0
              ? []
              : [
                  out("session.instructions.entry.put", {
                    sessionID: SESSION,
                    key: "t3-code",
                    value: "<any>",
                  }),
                  reply("session.instructions.entry.put", null),
                ]),
            ...turn,
            ...removeServers([server, ...order(index).map(connectorServer)]),
          ]).flat();
          const { runtime, thread } = yield* resumed(threadEntries, {
            version: "2.4.5",
            shellRecovery: shellRecovery245,
            beforeResponse: clock.beforeResponse,
          });

          for (let index = 0; index < turns; index += 1) {
            if (index > 0) {
              credential = freshCredential();
              yield* issue();
            }
            const current =
              index === 0
                ? thread
                : yield* runtime.resumeThread({
                    providerThread: thread,
                    threadId,
                    modelSelection: bigPickle,
                    runtimePolicy: policy(),
                  });
            clock.timing = true;
            const result = yield* clock.runTurn(runtime, current);
            assert.deepEqual(result.sent, ["t3", ...order(index)]);
            assert.isAtMost(result.promptAfterMs, 9_000);
            clock.timing = false;
            yield* runtime.unloadThread!({ providerThread: current });
          }
        }).pipe(Effect.scoped),
    );

    it.effect("bounds the turn when several warm connectors need slow removals first", () =>
      Effect.gen(function* () {
        const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
        const names = ["one", "two", "three", "four"] as const;
        const location = makeBrokerLocation();
        const credential = location.credential();
        yield* setConnectors(
          names.map((name) => connector(name, name)),
          undefined,
          credential.readiness,
          credential.outcome,
        );
        yield* Effect.addFinalizer(() => mcpSessions.clear(threadId));
        let reconnecting = false;
        const clock = yield* makeAddClock(
          (name, removal) => (name === "t3" ? 500 : removal ? 2_500 : reconnecting ? 300 : 200),
          (name, removal) => {
            if (!removal && name !== "t3") credential.answer(name, reconnecting);
          },
        );
        const t3Add = [add(server, "http://127.0.0.1:3773/mcp"), reply("mcp.add", null)];
        const { runtime, thread } = yield* resumed(
          [
            out("session.update", {
              sessionID: SESSION,
              permissions: [...t3Rules, ...names.map((name) => allowed(connectorServer(name)))],
            }),
            reply("session.update", null),
            ...t3Add,
            ...names.flatMap(addTimedConnector),
            ...turn,
            // Each entry met the fallback but reads warm: each is removed before its add, and
            // none starts once it could not end inside the allowance.
            ...t3Add,
            ...removeServers([connectorServer("one")]),
            ...addTimedConnector("one"),
            ...removeServers([connectorServer("two")]),
            ...addTimedConnector("two"),
            ...removeServers([connectorServer("three")]),
            ...turn,
            ...removeServers([server, connectorServer("four"), connectorServer("one")]),
            ...removeServers([connectorServer("two")]),
          ],
          {
            version: "2.4.5",
            shellRecovery: shellRecovery245,
            beforeResponse: clock.beforeResponse,
          },
        );

        const first = yield* clock.runTurn(runtime, thread);
        assert.deepEqual(first.sent, ["t3", ...names]);
        for (const name of names) location.cached.add(name);
        reconnecting = true;
        const second = yield* clock.runTurn(runtime, thread);
        assert.deepEqual(second.removed, ["one", "two", "three"]);
        // 5 s window plus the 4 s allowance.
        assert.isAtMost(second.promptAfterMs, 9_000);
        clock.timing = false;
        yield* runtime.unloadThread!({ providerThread: thread });
      }).pipe(Effect.scoped),
    );

    it.effect("keeps the deferred slot when an unknown add finishes inside the window", () =>
      Effect.gen(function* () {
        const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
        const names = ["first", "second"] as const;
        yield* setConnectors(names.map((name) => connector(name, name)));
        yield* Effect.addFinalizer(() => mcpSessions.clear(threadId));
        // 4 s of setup, then two quick unknown adds estimated at 1 s each.
        const clock = yield* makeAddClock((name) => (name === "t3" ? 4_000 : 200));
        const { runtime, thread } = yield* resumed(
          [
            out("session.update", {
              sessionID: SESSION,
              permissions: [...t3Rules, ...names.map((name) => allowed(connectorServer(name)))],
            }),
            reply("session.update", null),
            add(server, "http://127.0.0.1:3773/mcp"),
            reply("mcp.add", null),
            // first fits the window; second borrows past it with the slot first left alone.
            ...names.flatMap(addTimedConnector),
            ...turn,
            ...removeServers([server, ...names.map(connectorServer)]),
          ],
          {
            version: "2.4.5",
            shellRecovery: shellRecovery245,
            beforeResponse: clock.beforeResponse,
          },
        );

        const result = yield* clock.runTurn(runtime, thread);
        assert.deepEqual(result.sent, ["t3", ...names]);
        clock.timing = false;
        yield* runtime.unloadThread!({ providerThread: thread });
      }).pipe(Effect.scoped),
    );

    it.effect("stops waiting for a late warm add that stalls when the allowance ends", () =>
      Effect.gen(function* () {
        const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
        const names = ["early", "late"] as const;
        const location = makeBrokerLocation();
        for (const name of names) location.cached.add(name);
        const credential = location.credential();
        yield* setConnectors(
          names.map((name) => connector(name, name)),
          undefined,
          credential.readiness,
          credential.outcome,
        );
        yield* Effect.addFinalizer(() => mcpSessions.clear(threadId));
        const entered = yield* Queue.unbounded<string>();
        const durations: Record<string, number> = {
          [server]: 4_500,
          [connectorServer("early")]: 3_500,
        };
        const prompts: Array<unknown> = [];
        const { runtime, thread } = yield* resumed(
          [
            out("session.update", {
              sessionID: SESSION,
              permissions: [...t3Rules, ...names.map((name) => allowed(connectorServer(name)))],
            }),
            reply("session.update", null),
            add(server, "http://127.0.0.1:3773/mcp"),
            reply("mcp.add", null),
            ...addTimedConnector("early"),
            // Admitted at 8 s, warm and estimated at 1 s; OpenCode never answers it.
            add(connectorServer("late"), "http://127.0.0.1:3773/mcp/connectors/connector-late", {
              startup: 4_000,
              catalog: 4_000,
            }),
            reply("mcp.add", "<hang>"),
            ...turn,
            ...removeServers([server, connectorServer("early"), connectorServer("late")]),
          ],
          {
            version: "2.4.5",
            shellRecovery: shellRecovery245,
            onPrompt: (input) => prompts.push(input),
            beforeResponse: (path, method) => {
              const name = path.slice("/api/experimental/mcp/".length);
              const ms = method === "PUT" ? durations[name] : undefined;
              return ms === undefined
                ? Effect.void
                : Queue.offer(entered, name).pipe(Effect.andThen(Effect.sleep(ms)));
            },
          },
        );

        const terminal = yield* terminalOf(runtime).pipe(Effect.forkScoped);
        const started = yield* runtime.startTurn(turnInput(thread)).pipe(Effect.forkScoped);
        assert.equal(yield* Queue.take(entered), server);
        yield* TestClock.adjust("4500 millis");
        assert.equal(yield* Queue.take(entered), connectorServer("early"));
        yield* TestClock.adjust("3500 millis");
        yield* TestClock.adjust("999 millis");
        assert.lengthOf(prompts, 0);
        // 9 s: the allowance ends, not the 10 s watchdog started at 8 s.
        yield* TestClock.adjust("1 millis");
        yield* Fiber.join(started);
        assert.equal((yield* Fiber.join(terminal))?.status, "completed");
        assert.lengthOf(prompts, 1);
        // The cut-off add may still be running in OpenCode; its removal waits until it settles.
        yield* TestClock.adjust("10 seconds");
        yield* runtime.unloadThread!({ providerThread: thread });
      }).pipe(Effect.scoped),
    );

    it.effect("stops waiting for the add lock another thread holds when the allowance ends", () =>
      Effect.gen(function* () {
        const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
        const names = ["one", "two"] as const;
        const location = makeBrokerLocation();
        for (const name of names) location.cached.add(name);
        const credential = location.credential();
        // A slow broker read for two lets the other thread's add take the lock first.
        let slowRead = true;
        yield* setConnectors(
          names.map((name) => connector(name, name)),
          undefined,
          credential.readiness,
          (connectorId) =>
            connectorId === "connector-two" && slowRead
              ? Effect.sleep("1 second").pipe(
                  Effect.andThen(
                    Effect.sync(() => {
                      slowRead = false;
                    }),
                  ),
                  Effect.andThen(credential.outcome(connectorId)),
                )
              : credential.outcome(connectorId),
        );
        // The other thread holds the add lock with a PUT OpenCode never answers, until its own
        // allowance ends a second after this thread's.
        const holder = makeBrokerLocation().credential();
        const threadB = ThreadId.make("thread:opencode2-adapter:b");
        const SESSION_B = "ses_f148ca2deffeBBBBBBBBBBBBBB";
        const serverB = `t3-code-${NodeCrypto.createHash("sha256").update(threadB).digest("hex").slice(0, 16)}`;
        yield* mcpSessions.set({
          ...(yield* mcpSessions.read(threadId))!,
          threadId: threadB,
          providerSessionId: "mcp:opencode2-adapter-b",
          connectors: [connector("stall", "stall")],
          readConnectorDiscoveryState: holder.readiness,
          readConnectorRegistrationOutcome: holder.outcome,
        });
        yield* Effect.addFinalizer(() => mcpSessions.clear(threadB));
        yield* Effect.addFinalizer(() => mcpSessions.clear(threadId));
        const entered = yield* Queue.unbounded<string>();
        const durations: Record<string, number> = {
          [server]: 500,
          [connectorServer("one")]: 4_000,
          [serverB]: 500,
        };
        const prompts: Array<unknown> = [];
        const rulesB = [
          t3Rules[0],
          mcpRules[0],
          { action: `${serverB}_*`, resource: "*", effect: "allow" },
          mcpRules[2],
          allowed(`${serverB}-stall`),
        ];
        const forB = (entries: ReadonlyArray<ProviderReplayEntry>): ProviderReplayEntry[] =>
          JSON.parse(JSON.stringify(entries).split(SESSION).join(SESSION_B));
        const timed = { startup: 4_000, catalog: 4_000 };
        const { runtime, thread } = yield* resumed(
          [
            out("session.update", {
              sessionID: SESSION,
              permissions: [...t3Rules, ...names.map((name) => allowed(connectorServer(name)))],
            }),
            reply("session.update", null),
            out("session.create", {
              id: null,
              parentID: null,
              title: null,
              agent: null,
              model: { providerID: "opencode", id: "big-pickle" },
              location: { directory: WORK },
              metadata: null,
              permissions: rulesB,
            }),
            replyData("session.create", sessionInfo({ id: SESSION_B, permissions: rulesB })),
            // 0 s: this thread starts; one holds the lock until 4.5 s.
            add(server, "http://127.0.0.1:3773/mcp"),
            reply("mcp.add", null),
            ...addTimedConnector("one"),
            // 1 s: the other thread starts and waits for the lock.
            add(serverB, "http://127.0.0.1:3773/mcp"),
            reply("mcp.add", null),
            add(`${serverB}-stall`, "http://127.0.0.1:3773/mcp/connectors/connector-stall", timed),
            reply("mcp.add", "<hang>"),
            // 9 s: this thread's allowance ends while two still waits for the lock.
            ...turn,
            // 10 s: the other thread's allowance ends.
            out("session.instructions.entry.put", {
              sessionID: SESSION_B,
              key: "t3-code",
              value: "<any>",
            }),
            reply("session.instructions.entry.put", null),
            ...forB(turn),
            ...removeServers([server, connectorServer("one")]),
            ...removeServers([serverB, `${serverB}-stall`]),
          ],
          {
            version: "2.4.5",
            shellRecovery: shellRecovery245,
            onPrompt: (input) => prompts.push(input),
            beforeResponse: (path, method) => {
              const name = path.slice("/api/experimental/mcp/".length);
              const ms = method === "PUT" ? durations[name] : undefined;
              return ms === undefined
                ? Effect.void
                : Queue.offer(entered, name).pipe(Effect.andThen(Effect.sleep(ms)));
            },
          },
        );
        const other = yield* runtime.ensureThread({
          threadId: threadB,
          modelSelection: bigPickle,
          runtimePolicy: policy(),
        });

        const terminal = yield* terminalOf(runtime).pipe(Effect.forkScoped);
        const started = yield* runtime.startTurn(turnInput(thread)).pipe(Effect.forkScoped);
        assert.equal(yield* Queue.take(entered), server);
        yield* TestClock.adjust("500 millis");
        assert.equal(yield* Queue.take(entered), connectorServer("one"));
        yield* TestClock.adjust("500 millis");
        const startedB = yield* runtime
          .startTurn({ ...turnInput(other), threadId: threadB })
          .pipe(Effect.forkScoped);
        yield* TestClock.adjust("3500 millis");
        assert.equal(yield* Queue.take(entered), serverB);
        // 5 s: stall takes the lock; 5.5 s: two asks for it.
        yield* TestClock.adjust("500 millis");
        yield* TestClock.adjust("500 millis");
        yield* TestClock.adjust("3499 millis");
        assert.lengthOf(prompts, 0);
        yield* TestClock.adjust("1 millis");
        yield* Fiber.join(started);
        assert.equal((yield* Fiber.join(terminal))?.status, "completed");
        assert.lengthOf(prompts, 1);
        yield* TestClock.adjust("1 second");
        yield* Fiber.join(startedB);
        assert.lengthOf(prompts, 2);
        yield* TestClock.adjust("10 seconds");
        yield* runtime.unloadThread!({ providerThread: thread });
        yield* runtime.unloadThread!({ providerThread: other });
      }).pipe(Effect.scoped),
    );

    it.effect(
      "replaces a connection whose first catalog failed after initialize, then keeps it",
      () =>
        Effect.gen(function* () {
          const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
          const location = makeBrokerLocation();
          const credential = location.credential();
          // Initialize succeeds and the first tools/list fails: the broker answers the empty
          // fallback, records that outcome and asks for a retry.
          let readiness: "ok" | "retry" = "ok";
          let recovered = false;
          yield* setConnectors(
            [connector("alpha", "alpha"), connector("flaky", "flaky")],
            undefined,
            () => Effect.succeed(readiness),
            credential.outcome,
          );
          yield* Effect.addFinalizer(() => mcpSessions.clear(threadId));
          const clock = yield* makeAddClock(
            (name) => (name === "t3" ? 500 : 200),
            (name, removal) => {
              if (removal || name === "t3") return;
              const real = name !== "flaky" || recovered;
              credential.answer(name, real);
              if (name === "flaky") readiness = real ? "ok" : "retry";
            },
          );
          const t3Add = [add(server, "http://127.0.0.1:3773/mcp"), reply("mcp.add", null)];
          const { runtime, thread } = yield* resumed(
            [
              out("session.update", {
                sessionID: SESSION,
                permissions: [
                  ...t3Rules,
                  allowed(connectorServer("alpha")),
                  allowed(connectorServer("flaky")),
                ],
              }),
              reply("session.update", null),
              ...t3Add,
              ...addTimedConnector("alpha"),
              ...addTimedConnector("flaky"),
              ...turn,
              // Its held connection is empty: removed, then added again.
              ...t3Add,
              ...addTimedConnector("alpha"),
              ...removeServers([connectorServer("flaky")]),
              ...addTimedConnector("flaky"),
              ...turn,
              // The broker recorded the real catalog: the connection stays, and its unmeasured
              // re-add goes first.
              ...t3Add,
              ...addTimedConnector("flaky"),
              ...addTimedConnector("alpha"),
              ...turn,
              ...removeServers([server, connectorServer("alpha"), connectorServer("flaky")]),
            ],
            {
              version: "2.4.5",
              shellRecovery: shellRecovery245,
              beforeResponse: clock.beforeResponse,
            },
          );

          const first = yield* clock.runTurn(runtime, thread);
          assert.deepEqual(first.sent, ["t3", "alpha", "flaky"]);
          recovered = true;
          const second = yield* clock.runTurn(runtime, thread);
          assert.deepEqual(second.removed, ["flaky"]);
          const third = yield* clock.runTurn(runtime, thread);
          assert.deepEqual(third.removed, []);
          assert.deepEqual(third.sent, ["t3", "flaky", "alpha"]);
          clock.timing = false;
          yield* runtime.unloadThread!({ providerThread: thread });
        }).pipe(Effect.scoped),
    );

    it.effect("removes a connector whose add hit the watchdog when its thread unloads", () =>
      Effect.gen(function* () {
        const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
        yield* setConnectors([connector("github", "GitHub"), connector("linear", "Linear")]);
        yield* Effect.addFinalizer(() => mcpSessions.clear(threadId));
        let linearRemovals = 0;
        const { runtime, thread } = yield* resumed(
          [
            out("session.update", {
              sessionID: SESSION,
              permissions: [...t3Rules, allowed(github), allowed(linear)],
            }),
            reply("session.update", null),
            add(server, "http://127.0.0.1:3773/mcp"),
            reply("mcp.add", null),
            add(github, "http://127.0.0.1:3773/mcp/connectors/connector-github"),
            reply("mcp.add", null),
            add(linear, "http://127.0.0.1:3773/mcp/connectors/connector-linear"),
            reply("mcp.add", "<hang>"),
            ...turn,
            ...removeServers([server, github, linear]),
          ],
          {
            // linear's PUT never answers, so only its DELETE gets here.
            beforeResponse: (path) =>
              Effect.sync(() => {
                if (path.endsWith(linear)) linearRemovals += 1;
              }),
          },
        );
        const terminal = yield* terminalOf(runtime).pipe(Effect.forkScoped);
        const started = yield* runtime.startTurn(turnInput(thread)).pipe(Effect.forkScoped);
        yield* TestClock.adjust("10 seconds");
        yield* TestClock.adjust("250 millis");
        yield* Fiber.join(started);
        assert.equal((yield* Fiber.join(terminal))?.status, "completed");

        yield* runtime.unloadThread!({ providerThread: thread });
        assert.equal(linearRemovals, 1);
      }).pipe(Effect.scoped),
    );

    it.effect(
      "admits a 3.5s slow-healthy connector on turn 1 without aborting and sends 4s startup/catalog timeouts on OpenCode 2.4.5",
      () =>
        Effect.gen(function* () {
          const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
          const receipt = yield* makeReceiptFor(["linear", "github"]);
          yield* setConnectors(
            [connector("linear", "Linear"), connector("github", "GitHub")],
            receipt.begin,
          );
          yield* Effect.addFinalizer(() => mcpSessions.clear(threadId));
          const linearStarted = yield* Deferred.make<void>();
          let linearCalls = 0;
          const { runtime, thread } = yield* resumed(
            [
              out("session.update", {
                sessionID: SESSION,
                permissions: [...t3Rules, allowed(linear), allowed(github)],
              }),
              reply("session.update", null),
              add(server, "http://127.0.0.1:3773/mcp"),
              reply("mcp.add", null),
              add(linear, "http://127.0.0.1:3773/mcp/connectors/connector-linear", {
                startup: 4_000,
                catalog: 4_000,
              }),
              reply("mcp.add", null),
              add(github, "http://127.0.0.1:3773/mcp/connectors/connector-github", {
                startup: 4_000,
                catalog: 4_000,
              }),
              reply("mcp.add", null),
              ...turn,
              out("mcp.remove", { server, "location[directory]": WORK }),
              reply("mcp.remove", null),
              out("mcp.remove", { server: linear, "location[directory]": WORK }),
              reply("mcp.remove", null),
              out("mcp.remove", { server: github, "location[directory]": WORK }),
              reply("mcp.remove", null),
            ],
            {
              version: "2.4.5",
              shellRecovery: [
                out("rpc.call", "<any>"),
                reply("rpc.call", { output: null }),
                out("job.list", { kind: "shell" }),
                reply("job.list", { data: [] }),
              ],
              beforeResponse: (path) => {
                if (!path.endsWith(linear) || ++linearCalls > 1) return Effect.void;
                return Deferred.succeed(linearStarted, undefined).pipe(
                  Effect.andThen(Effect.sleep("3500 millis")),
                );
              },
            },
          );

          const first = yield* terminalOf(runtime).pipe(Effect.forkScoped);
          const started = yield* runtime.startTurn(turnInput(thread)).pipe(Effect.forkScoped);
          yield* Deferred.await(linearStarted);
          yield* TestClock.adjust("0 millis");
          yield* TestClock.adjust("3500 millis");
          yield* Fiber.join(started);
          assert.equal((yield* Fiber.join(first))?.status, "completed");
          assert.deepEqual(yield* receipt.current, {
            delivered: ["linear", "github"],
            skipped: [],
          });
          yield* runtime.unloadThread!({ providerThread: thread });
        }).pipe(Effect.scoped),
    );

    it.effect(
      "removes a connector whose PUT reply was lost after its add can settle, once its thread unloads",
      () =>
        Effect.gen(function* () {
          const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
          const receipt = yield* makeReceipt;
          yield* setConnectors(
            [connector("github", "GitHub"), connector("linear", "Linear")],
            receipt.begin,
          );
          yield* Effect.addFinalizer(() => mcpSessions.clear(threadId));
          const linearRemoved = yield* Deferred.make<void>();
          const { runtime, thread } = yield* resumed(
            [
              out("session.update", {
                sessionID: SESSION,
                permissions: [...t3Rules, allowed(github), allowed(linear)],
              }),
              reply("session.update", null),
              add(server, "http://127.0.0.1:3773/mcp"),
              reply("mcp.add", null),
              add(github, "http://127.0.0.1:3773/mcp/connectors/connector-github"),
              reply("mcp.add", null),
              add(linear, "http://127.0.0.1:3773/mcp/connectors/connector-linear"),
              // The reply is lost (TransportError) while OpenCode may still be adding linear.
              reply("mcp.add", "<transport-error>"),
              ...turn,
              ...removeServers([server, github, linear]),
            ],
            {
              // linear's PUT fails before a response, so only its DELETE gets here.
              beforeResponse: (path) =>
                path.endsWith(linear)
                  ? Deferred.succeed(linearRemoved, undefined).pipe(Effect.asVoid)
                  : Effect.void,
            },
          );

          const terminal = yield* terminalOf(runtime).pipe(Effect.forkScoped);
          const started = yield* runtime.startTurn(turnInput(thread)).pipe(Effect.forkScoped);
          yield* TestClock.adjust("250 millis");
          yield* Fiber.join(started);
          assert.equal((yield* Fiber.join(terminal))?.status, "completed");
          assert.deepEqual(yield* receipt.current, {
            delivered: ["github"],
            skipped: [["linear", "registration-failed"]],
          });
          yield* runtime.unloadThread!({ providerThread: thread });
          assert.isFalse(yield* Deferred.isDone(linearRemoved));
          // The add can no longer be running 10 s after it was sent.
          yield* TestClock.adjust("10 seconds");
          yield* Deferred.await(linearRemoved);
        }).pipe(Effect.scoped),
    );

    it.effect(
      "never lets a delayed unload batch delete a connector that a reopened thread re-added",
      () =>
        Effect.gen(function* () {
          const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
          yield* setConnectors([connector("github", "GitHub"), connector("linear", "Linear")]);
          yield* Effect.addFinalizer(() => mcpSessions.clear(threadId));
          const githubRemovalStarted = yield* Deferred.make<void>();
          const releaseGithubRemoval = yield* Deferred.make<void>();
          let githubCalls = 0;
          const { runtime, thread } = yield* resumed(
            [
              out("session.update", {
                sessionID: SESSION,
                permissions: [...t3Rules, allowed(github), allowed(linear)],
              }),
              reply("session.update", null),
              add(server, "http://127.0.0.1:3773/mcp"),
              reply("mcp.add", null),
              add(github, "http://127.0.0.1:3773/mcp/connectors/connector-github"),
              reply("mcp.add", null),
              add(linear, "http://127.0.0.1:3773/mcp/connectors/connector-linear"),
              reply("mcp.add", null),
              ...turn,
              // Unload 1 removes server, pauses on github's DELETE before reaching linear.
              out("mcp.remove", { server, "location[directory]": WORK }),
              reply("mcp.remove", null),
              out("mcp.remove", { server: github, "location[directory]": WORK }),
              reply("mcp.remove", null),
              // Meanwhile thread reopens with only linear (no github wait), claiming linear.
              out("session.get", { sessionID: SESSION }),
              replyData("session.get", sessionInfo()),
              ...noOpenRequests,
              out("session.update", {
                sessionID: SESSION,
                permissions: [...t3Rules, allowed(linear)],
              }),
              reply("session.update", null),
              add(server, "http://127.0.0.1:3773/mcp"),
              reply("mcp.add", null),
              add(linear, "http://127.0.0.1:3773/mcp/connectors/connector-linear"),
              reply("mcp.add", null),
              out("session.instructions.entry.put", {
                sessionID: SESSION,
                key: "t3-code",
                value: "<any>",
              }),
              reply("session.instructions.entry.put", null),
              ...turn,
              // Unload 1 resumes after github's DELETE and MUST skip deleting linear; only
              // Unload 2 removes server and linear below.
              out("mcp.remove", { server, "location[directory]": WORK }),
              reply("mcp.remove", null),
              out("mcp.remove", { server: linear, "location[directory]": WORK }),
              reply("mcp.remove", null),
            ],
            {
              beforeResponse: (path) => {
                if (!path.endsWith(github)) return Effect.void;
                githubCalls += 1;
                if (githubCalls === 2) {
                  return Deferred.succeed(githubRemovalStarted, undefined).pipe(
                    Effect.andThen(Deferred.await(releaseGithubRemoval)),
                  );
                }
                return Effect.void;
              },
            },
          );

          const first = yield* terminalOf(runtime).pipe(Effect.forkScoped);
          const started1 = yield* runtime.startTurn(turnInput(thread)).pipe(Effect.forkScoped);
          yield* TestClock.adjust("250 millis");
          yield* Fiber.join(started1);
          assert.equal((yield* Fiber.join(first))?.status, "completed");

          const unload1 = yield* runtime.unloadThread!({ providerThread: thread }).pipe(
            Effect.forkScoped,
          );
          yield* Deferred.await(githubRemovalStarted);

          // Reopen with linear while unload 1 is still stalled on github's DELETE.
          yield* setConnectors([connector("linear", "Linear")]);
          const reopened = yield* runtime.resumeThread({
            providerThread: thread,
            threadId,
            modelSelection: bigPickle,
            runtimePolicy: policy(),
          });
          const second = yield* terminalOf(runtime).pipe(Effect.forkScoped);
          const started2 = yield* runtime.startTurn(turnInput(reopened)).pipe(Effect.forkScoped);
          yield* TestClock.adjust("250 millis");
          yield* Fiber.join(started2);
          assert.equal((yield* Fiber.join(second))?.status, "completed");

          // Finish unload 1: its stale release token for linear must NOT delete linear.
          yield* Deferred.succeed(releaseGithubRemoval, undefined);
          yield* Fiber.join(unload1);
          yield* runtime.unloadThread!({ providerThread: reopened });
        }).pipe(Effect.scoped),
    );

    it.effect(
      "removes an in-flight first connector registration at shutdown when the session closes mid-PUT",
      () =>
        Effect.gen(function* () {
          const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
          yield* setConnectors([connector("github", "GitHub"), connector("linear", "Linear")]);
          yield* Effect.addFinalizer(() => mcpSessions.clear(threadId));
          const linearPutStarted = yield* Deferred.make<void>();
          let linearCalls = 0;
          const scope = yield* Scope.make();
          const { runtime, thread } = yield* resumed(
            [
              out("session.update", {
                sessionID: SESSION,
                permissions: [...t3Rules, allowed(github), allowed(linear)],
              }),
              reply("session.update", null),
              add(server, "http://127.0.0.1:3773/mcp"),
              reply("mcp.add", null),
              add(github, "http://127.0.0.1:3773/mcp/connectors/connector-github"),
              reply("mcp.add", null),
              add(linear, "http://127.0.0.1:3773/mcp/connectors/connector-linear"),
              reply("mcp.add", null),
              // Shutdown concurrently removes T3's server, github (in state.mcp), and linear
              // (tracked in orphanMcp before the first PUT was sent).
              out("mcp.remove", { server, "location[directory]": WORK }),
              out("mcp.remove", { server: github, "location[directory]": WORK }),
              out("mcp.remove", { server: linear, "location[directory]": WORK }),
              reply("mcp.remove", null),
              reply("mcp.remove", null),
              reply("mcp.remove", null),
            ],
            {
              beforeResponse: (path) => {
                if (!path.endsWith(linear)) return Effect.void;
                linearCalls += 1;
                if (linearCalls === 1) {
                  return Deferred.succeed(linearPutStarted, undefined).pipe(
                    Effect.andThen(Effect.never),
                  );
                }
                return Effect.void;
              },
            },
          ).pipe(Scope.provide(scope));

          yield* runtime.startTurn(turnInput(thread)).pipe(Effect.forkDetach);
          yield* Deferred.await(linearPutStarted);
          // The session closes while linear's first PUT is still in flight; shutdown removes linear
          // only once that add has settled, so the add cannot land after the DELETE.
          yield* closeAfterSettle(
            scope,
            Effect.sync(() => assert.equal(linearCalls, 1)),
          );
          assert.equal(linearCalls, 2);
        }).pipe(Effect.scoped),
    );

    it.effect(
      "never lets a stale removal in flight delete the reopened thread's new connector",
      () =>
        Effect.gen(function* () {
          const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
          const receipt = yield* makeReceipt;
          yield* setConnectors(
            [connector("github", "GitHub"), connector("linear", "Linear")],
            receipt.begin,
          );
          yield* Effect.addFinalizer(() => mcpSessions.clear(threadId));
          const reopenedGithubAdded = yield* Deferred.make<void>();
          let githubCalls = 0;
          const staleRemovalStarted = yield* Deferred.make<void>();
          const releaseStaleRemoval = yield* Deferred.make<void>();
          let linearCalls = 0;
          const { runtime, thread } = yield* resumed(
            [
              out("session.update", {
                sessionID: SESSION,
                permissions: [...t3Rules, allowed(github), allowed(linear)],
              }),
              reply("session.update", null),
              add(server, "http://127.0.0.1:3773/mcp"),
              reply("mcp.add", null),
              add(github, "http://127.0.0.1:3773/mcp/connectors/connector-github"),
              reply("mcp.add", null),
              add(linear, "http://127.0.0.1:3773/mcp/connectors/connector-linear"),
              reply("mcp.add", null),
              ...turn,
              // Generation 1 unloads; linear's removal stays in flight while generation 2 reopens.
              out("mcp.remove", { server, "location[directory]": WORK }),
              reply("mcp.remove", null),
              out("mcp.remove", { server: github, "location[directory]": WORK }),
              reply("mcp.remove", null),
              out("mcp.remove", { server: linear, "location[directory]": WORK }),
              reply("mcp.remove", null),
              // Generation 2 reopens; github registers at once, linear waits for the stale removal.
              out("session.get", { sessionID: SESSION }),
              replyData("session.get", sessionInfo()),
              ...noOpenRequests,
              out("session.update", {
                sessionID: SESSION,
                permissions: [...t3Rules, allowed(github), allowed(linear)],
              }),
              reply("session.update", null),
              add(server, "http://127.0.0.1:3773/mcp"),
              reply("mcp.add", null),
              add(github, "http://127.0.0.1:3773/mcp/connectors/connector-github"),
              reply("mcp.add", null),
              add(linear, "http://127.0.0.1:3773/mcp/connectors/connector-linear"),
              reply("mcp.add", null),
              out("session.instructions.entry.put", {
                sessionID: SESSION,
                key: "t3-code",
                value: "<any>",
              }),
              reply("session.instructions.entry.put", null),
              ...turn,
              out("mcp.remove", { server, "location[directory]": WORK }),
              reply("mcp.remove", null),
              out("mcp.remove", { server: github, "location[directory]": WORK }),
              reply("mcp.remove", null),
              out("mcp.remove", { server: linear, "location[directory]": WORK }),
              reply("mcp.remove", null),
            ],
            {
              beforeResponse: (path) => {
                // github: generation 1's add and removal, then generation 2's add.
                if (path.endsWith(github) && ++githubCalls === 3) {
                  return Deferred.succeed(reopenedGithubAdded, undefined).pipe(Effect.asVoid);
                }
                if (!path.endsWith(linear)) return Effect.void;
                linearCalls += 1;
                if (linearCalls === 2) {
                  return Deferred.succeed(staleRemovalStarted, undefined).pipe(
                    Effect.andThen(Deferred.await(releaseStaleRemoval)),
                  );
                }
                return Effect.void;
              },
            },
          );

          const terminal1 = yield* terminalOf(runtime).pipe(Effect.forkScoped);
          const started1 = yield* runtime.startTurn(turnInput(thread)).pipe(Effect.forkScoped);
          yield* TestClock.adjust("250 millis");
          yield* Fiber.join(started1);
          assert.equal((yield* Fiber.join(terminal1))?.status, "completed");

          // Start unload in the background so linear's removal stays in flight during reopen.
          const unloadFiber = yield* runtime.unloadThread!({ providerThread: thread }).pipe(
            Effect.forkScoped,
          );
          yield* Deferred.await(staleRemovalStarted);
          const reopened = yield* runtime.resumeThread({
            providerThread: thread,
            threadId,
            modelSelection: bigPickle,
            runtimePolicy: policy(),
          });
          const terminal2 = yield* terminalOf(runtime).pipe(Effect.forkScoped);
          const started2 = yield* runtime.startTurn(turnInput(reopened)).pipe(Effect.forkScoped);
          // Generation 2 registers github at once; linear waits behind generation 1's removal.
          yield* Deferred.await(reopenedGithubAdded);
          assert.equal(linearCalls, 2);
          yield* Deferred.succeed(releaseStaleRemoval, undefined);
          yield* Fiber.join(unloadFiber);
          yield* TestClock.adjust("250 millis");
          yield* Fiber.join(started2);
          assert.equal((yield* Fiber.join(terminal2))?.status, "completed");
          // The script order proves the stale removal finished before generation 2's add.
          assert.equal(linearCalls, 3);
          assert.deepEqual(yield* receipt.current, {
            delivered: ["github", "linear"],
            skipped: [],
          });
          yield* runtime.unloadThread!({ providerThread: reopened });
        }).pipe(Effect.scoped),
    );

    it.effect("unloads at once beside a hanging re-add, and the re-add removes its entry", () =>
      Effect.gen(function* () {
        const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
        yield* setConnectors([connector("github", "GitHub"), connector("linear", "Linear")]);
        yield* Effect.addFinalizer(() => mcpSessions.clear(threadId));
        const reAddStarted = yield* Deferred.make<void>();
        const releaseReAdd = yield* Deferred.make<void>();
        const removedLinear = yield* Deferred.make<void>();
        let linearCalls = 0;
        const registration = [
          add(server, "http://127.0.0.1:3773/mcp"),
          reply("mcp.add", null),
          add(github, "http://127.0.0.1:3773/mcp/connectors/connector-github"),
          reply("mcp.add", null),
          add(linear, "http://127.0.0.1:3773/mcp/connectors/connector-linear"),
          reply("mcp.add", null),
        ];
        const { runtime, thread } = yield* resumed(
          [
            out("session.update", {
              sessionID: SESSION,
              permissions: [...t3Rules, allowed(github), allowed(linear)],
            }),
            reply("session.update", null),
            // Turn 1 registers both connectors.
            ...registration,
            ...turn,
            // Turn 2 re-adds them; linear's re-add blocks while unload runs mid-prepareTurn.
            ...registration,
            // Unload removes what it can at once and does not wait behind linear's lock.
            out("mcp.remove", { server, "location[directory]": WORK }),
            reply("mcp.remove", null),
            out("mcp.remove", { server: github, "location[directory]": WORK }),
            reply("mcp.remove", null),
            // The released re-add removes linear itself once it finishes; the unloaded turn stops
            // before sending a prompt.
            out("mcp.remove", { server: linear, "location[directory]": WORK }),
            reply("mcp.remove", null),
          ],
          {
            beforeResponse: (path) => {
              if (!path.endsWith(linear)) return Effect.void;
              linearCalls += 1;
              if (linearCalls === 2) {
                return Deferred.succeed(reAddStarted, undefined).pipe(
                  Effect.andThen(Deferred.await(releaseReAdd)),
                );
              }
              if (linearCalls === 3) return Deferred.succeed(removedLinear, undefined);
              return Effect.void;
            },
          },
        );

        const first = yield* terminalOf(runtime).pipe(Effect.forkScoped);
        const started1 = yield* runtime.startTurn(turnInput(thread)).pipe(Effect.forkScoped);
        yield* TestClock.adjust("250 millis");
        yield* Fiber.join(started1);
        assert.equal((yield* Fiber.join(first))?.status, "completed");

        const started2 = yield* runtime.startTurn(turnInput(thread)).pipe(Effect.forkScoped);
        yield* Deferred.await(reAddStarted);

        // No clock advance: unload must finish while linear's re-add still holds its lock.
        yield* runtime.unloadThread!({ providerThread: thread });
        assert.equal(linearCalls, 2);
        yield* Deferred.succeed(releaseReAdd, undefined);
        yield* Deferred.await(removedLinear);
        const secondExit = yield* Fiber.await(started2);
        assert.isTrue(Exit.isFailure(secondExit));
      }).pipe(Effect.scoped),
    );

    it.effect(
      "keeps a recovering connector for cleanup when its removal fails and admission has closed",
      () =>
        Effect.gen(function* () {
          const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
          let discovery: "ok" | "retry" = "ok";
          yield* setConnectors([connector("github", "GitHub")], undefined, () =>
            Effect.sync(() => discovery),
          );
          yield* Effect.addFinalizer(() => mcpSessions.clear(threadId));
          const removalStarted = yield* Deferred.make<void>();
          let githubCalls = 0;
          const { runtime, thread } = yield* resumed(
            [
              out("session.update", {
                sessionID: SESSION,
                permissions: [...t3Rules, allowed(github)],
              }),
              reply("session.update", null),
              add(server, "http://127.0.0.1:3773/mcp"),
              reply("mcp.add", null),
              add(github, "http://127.0.0.1:3773/mcp/connectors/connector-github"),
              reply("mcp.add", null),
              ...turn,
              // Turn 2: github recovers, but its removal outlasts the window, so no add follows.
              add(server, "http://127.0.0.1:3773/mcp"),
              reply("mcp.add", null),
              out("mcp.remove", { server: github, "location[directory]": WORK }),
              reply("mcp.remove", { status: 500, body: { message: "busy" } }),
              ...turn,
              // The old registration is still in OpenCode, so unload removes it.
              out("mcp.remove", { server, "location[directory]": WORK }),
              reply("mcp.remove", null),
              out("mcp.remove", { server: github, "location[directory]": WORK }),
              reply("mcp.remove", null),
            ],
            {
              beforeResponse: (path) =>
                path.endsWith(github) && ++githubCalls === 2
                  ? Deferred.succeed(removalStarted, undefined).pipe(
                      Effect.andThen(Effect.sleep("6 seconds")),
                    )
                  : Effect.void,
            },
          );

          const first = yield* terminalOf(runtime).pipe(Effect.forkScoped);
          const started1 = yield* runtime.startTurn(turnInput(thread)).pipe(Effect.forkScoped);
          yield* TestClock.adjust("250 millis");
          yield* Fiber.join(started1);
          assert.equal((yield* Fiber.join(first))?.status, "completed");

          discovery = "retry";
          const second = yield* terminalOf(runtime).pipe(Effect.forkScoped);
          const started2 = yield* runtime.startTurn(turnInput(thread)).pipe(Effect.forkScoped);
          yield* Deferred.await(removalStarted);
          yield* TestClock.adjust("0 millis");
          // The removal times out at 5 s, after the window has closed.
          yield* TestClock.adjust("5 seconds");
          yield* Fiber.join(started2);
          assert.equal((yield* Fiber.join(second))?.status, "completed");
          yield* runtime.unloadThread!({ providerThread: thread });
        }).pipe(Effect.scoped),
    );

    it.effect(
      "removes a recovering connector again when its thread unloads during a failed removal",
      () =>
        Effect.gen(function* () {
          const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
          let discovery: "ok" | "retry" = "ok";
          yield* setConnectors([connector("github", "GitHub")], undefined, () =>
            Effect.sync(() => discovery),
          );
          yield* Effect.addFinalizer(() => mcpSessions.clear(threadId));
          const removalStarted = yield* Deferred.make<void>();
          const finishRemoval = yield* Deferred.make<void>();
          const removedAgain = yield* Deferred.make<void>();
          let githubCalls = 0;
          const { runtime, thread } = yield* resumed(
            [
              out("session.update", {
                sessionID: SESSION,
                permissions: [...t3Rules, allowed(github)],
              }),
              reply("session.update", null),
              add(server, "http://127.0.0.1:3773/mcp"),
              reply("mcp.add", null),
              add(github, "http://127.0.0.1:3773/mcp/connectors/connector-github"),
              reply("mcp.add", null),
              ...turn,
              // Turn 2: github recovers; its removal is in flight when the thread unloads.
              add(server, "http://127.0.0.1:3773/mcp"),
              reply("mcp.add", null),
              out("mcp.remove", { server: github, "location[directory]": WORK }),
              reply("mcp.remove", { status: 500, body: { message: "busy" } }),
              // Unload removes T3's server at once; github's entry lock is busy.
              out("mcp.remove", { server, "location[directory]": WORK }),
              reply("mcp.remove", null),
              // The failed removal leaves the released entry, which is removed without waiting
              // for shutdown.
              out("mcp.remove", { server: github, "location[directory]": WORK }),
              reply("mcp.remove", null),
            ],
            {
              beforeResponse: (path) => {
                if (!path.endsWith(github)) return Effect.void;
                githubCalls += 1;
                if (githubCalls === 2) {
                  return Deferred.succeed(removalStarted, undefined).pipe(
                    Effect.andThen(Deferred.await(finishRemoval)),
                  );
                }
                if (githubCalls === 3) return Deferred.succeed(removedAgain, undefined);
                return Effect.void;
              },
            },
          );

          const first = yield* terminalOf(runtime).pipe(Effect.forkScoped);
          const started1 = yield* runtime.startTurn(turnInput(thread)).pipe(Effect.forkScoped);
          yield* TestClock.adjust("250 millis");
          yield* Fiber.join(started1);
          assert.equal((yield* Fiber.join(first))?.status, "completed");

          discovery = "retry";
          const started2 = yield* runtime.startTurn(turnInput(thread)).pipe(Effect.forkScoped);
          yield* Deferred.await(removalStarted);
          // No clock advance: unload must not wait behind github's removal.
          yield* runtime.unloadThread!({ providerThread: thread });
          assert.equal(githubCalls, 2);
          yield* Deferred.succeed(finishRemoval, undefined);
          yield* Deferred.await(removedAgain);
          assert.isTrue(Exit.isFailure(yield* Fiber.await(started2)));
        }).pipe(Effect.scoped),
    );

    it.effect(
      "waits at shutdown for a released connector's removal, then retries it if it failed",
      () =>
        Effect.gen(function* () {
          const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
          yield* setConnectors([connector("github", "GitHub"), connector("linear", "Linear")]);
          yield* Effect.addFinalizer(() => mcpSessions.clear(threadId));
          const reAddStarted = yield* Deferred.make<void>();
          const releaseReAdd = yield* Deferred.make<void>();
          const removalSent = yield* Deferred.make<void>();
          const closing = yield* Deferred.make<void>();
          let linearCalls = 0;
          const registration = [
            add(server, "http://127.0.0.1:3773/mcp"),
            reply("mcp.add", null),
            add(github, "http://127.0.0.1:3773/mcp/connectors/connector-github"),
            reply("mcp.add", null),
            add(linear, "http://127.0.0.1:3773/mcp/connectors/connector-linear"),
            reply("mcp.add", null),
          ];
          const { runtime, thread } = yield* resumed(
            [
              out("session.update", {
                sessionID: SESSION,
                permissions: [...t3Rules, allowed(github), allowed(linear)],
              }),
              reply("session.update", null),
              // Turn 1 registers both connectors.
              ...registration,
              ...turn,
              // Turn 2 re-adds them; unload runs while linear's re-add holds its lock.
              ...registration,
              // Unload removes what it can at once and does not wait behind linear's lock.
              out("mcp.remove", { server, "location[directory]": WORK }),
              reply("mcp.remove", null),
              out("mcp.remove", { server: github, "location[directory]": WORK }),
              reply("mcp.remove", null),
              // The released re-add's own removal is still in flight when the session closes, and
              // fails; shutdown waits for it, then removes linear itself.
              out("mcp.remove", { server: linear, "location[directory]": WORK }),
              reply("mcp.remove", { status: 500, body: { message: "busy" } }),
              out("mcp.remove", { server: linear, "location[directory]": WORK }),
              reply("mcp.remove", null),
            ],
            {
              beforeResponse: (path) => {
                if (!path.endsWith(linear)) return Effect.void;
                linearCalls += 1;
                if (linearCalls === 2) {
                  return Deferred.succeed(reAddStarted, undefined).pipe(
                    Effect.andThen(Deferred.await(releaseReAdd)),
                  );
                }
                if (linearCalls === 3) {
                  return Deferred.succeed(removalSent, undefined).pipe(
                    Effect.andThen(Deferred.await(closing)),
                  );
                }
                return Effect.void;
              },
            },
          );

          const first = yield* terminalOf(runtime).pipe(Effect.forkScoped);
          const started1 = yield* runtime.startTurn(turnInput(thread)).pipe(Effect.forkScoped);
          yield* TestClock.adjust("250 millis");
          yield* Fiber.join(started1);
          assert.equal((yield* Fiber.join(first))?.status, "completed");

          yield* runtime.startTurn(turnInput(thread)).pipe(Effect.forkDetach);
          yield* Deferred.await(reAddStarted);

          // No clock advance: unload must finish while linear's re-add still holds its lock.
          yield* runtime.unloadThread!({ providerThread: thread });
          assert.equal(linearCalls, 2);
          yield* Deferred.succeed(releaseReAdd, undefined);
          yield* Deferred.await(removalSent);
          // Runs before the adapter's own finalizer: the removal answers only once closing began.
          yield* Effect.addFinalizer(() => Deferred.succeed(closing, undefined));
        }).pipe(Effect.scoped),
    );

    it.effect("removes a released connector at shutdown while its re-add still hangs", () =>
      Effect.gen(function* () {
        const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
        yield* setConnectors([connector("github", "GitHub"), connector("linear", "Linear")]);
        yield* Effect.addFinalizer(() => mcpSessions.clear(threadId));
        const reAddStarted = yield* Deferred.make<void>();
        let linearCalls = 0;
        const registration = [
          add(server, "http://127.0.0.1:3773/mcp"),
          reply("mcp.add", null),
          add(github, "http://127.0.0.1:3773/mcp/connectors/connector-github"),
          reply("mcp.add", null),
          add(linear, "http://127.0.0.1:3773/mcp/connectors/connector-linear"),
          reply("mcp.add", null),
        ];
        const scope = yield* Scope.make();
        const { runtime, thread } = yield* resumed(
          [
            out("session.update", {
              sessionID: SESSION,
              permissions: [...t3Rules, allowed(github), allowed(linear)],
            }),
            reply("session.update", null),
            // Turn 1 registers both connectors.
            ...registration,
            ...turn,
            // Turn 2 re-adds them; linear's re-add hangs while unload and shutdown run.
            ...registration,
            // Unload removes what it can at once and does not wait behind linear's lock.
            out("mcp.remove", { server, "location[directory]": WORK }),
            reply("mcp.remove", null),
            out("mcp.remove", { server: github, "location[directory]": WORK }),
            reply("mcp.remove", null),
            // The session closes before the re-add settles: shutdown removes linear.
            out("mcp.remove", { server: linear, "location[directory]": WORK }),
            reply("mcp.remove", null),
          ],
          {
            beforeResponse: (path) => {
              if (!path.endsWith(linear)) return Effect.void;
              linearCalls += 1;
              if (linearCalls === 2) {
                return Deferred.succeed(reAddStarted, undefined).pipe(Effect.andThen(Effect.never));
              }
              return Effect.void;
            },
          },
        ).pipe(Scope.provide(scope));

        const first = yield* terminalOf(runtime).pipe(Effect.forkScoped);
        const started1 = yield* runtime.startTurn(turnInput(thread)).pipe(Effect.forkScoped);
        yield* TestClock.adjust("250 millis");
        yield* Fiber.join(started1);
        assert.equal((yield* Fiber.join(first))?.status, "completed");

        yield* runtime.startTurn(turnInput(thread)).pipe(Effect.forkDetach);
        yield* Deferred.await(reAddStarted);

        // No clock advance: unload must finish while linear's re-add still holds its lock.
        yield* runtime.unloadThread!({ providerThread: thread });
        assert.equal(linearCalls, 2);
        // The re-add never answers; closing the session removes linear only once it has settled.
        yield* closeAfterSettle(
          scope,
          Effect.sync(() => assert.equal(linearCalls, 2)),
        );
        assert.equal(linearCalls, 3);
      }).pipe(Effect.scoped),
    );

    it.effect("removes a released connector at shutdown when the newer claim's add fails", () =>
      Effect.gen(function* () {
        const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
        yield* setConnectors([connector("github", "GitHub"), connector("linear", "Linear")]);
        yield* Effect.addFinalizer(() => mcpSessions.clear(threadId));
        const registration = [
          add(server, "http://127.0.0.1:3773/mcp"),
          reply("mcp.add", null),
          add(github, "http://127.0.0.1:3773/mcp/connectors/connector-github"),
          reply("mcp.add", null),
          add(linear, "http://127.0.0.1:3773/mcp/connectors/connector-linear"),
          reply("mcp.add", null),
        ];
        const unload = [
          out("mcp.remove", { server, "location[directory]": WORK }),
          reply("mcp.remove", null),
          out("mcp.remove", { server: github, "location[directory]": WORK }),
          reply("mcp.remove", null),
        ];
        const scope = yield* Scope.make();
        const { runtime, thread } = yield* resumed([
          out("session.update", {
            sessionID: SESSION,
            permissions: [...t3Rules, allowed(github), allowed(linear)],
          }),
          reply("session.update", null),
          ...registration,
          ...turn,
          // Unload removes server & github, but linear's removal fails so linear stays orphaned.
          ...unload,
          out("mcp.remove", { server: linear, "location[directory]": WORK }),
          reply("mcp.remove", { status: 500, body: { message: "busy" } }),
          // The thread reopens and tries to add linear again, which also fails.
          out("session.get", { sessionID: SESSION }),
          replyData("session.get", sessionInfo()),
          ...noOpenRequests,
          out("session.update", {
            sessionID: SESSION,
            permissions: [...t3Rules, allowed(github), allowed(linear)],
          }),
          reply("session.update", null),
          add(server, "http://127.0.0.1:3773/mcp"),
          reply("mcp.add", null),
          add(github, "http://127.0.0.1:3773/mcp/connectors/connector-github"),
          reply("mcp.add", null),
          add(linear, "http://127.0.0.1:3773/mcp/connectors/connector-linear"),
          reply("mcp.add", { status: 500, body: { message: "connector unreachable" } }),
          out("session.instructions.entry.put", {
            sessionID: SESSION,
            key: "t3-code",
            value: "<any>",
          }),
          reply("session.instructions.entry.put", null),
          ...turn,
          ...unload,
          // Shutdown still removes linear because the newer claim never held it, once the add
          // that failed without an answer has settled.
          out("mcp.remove", { server: linear, "location[directory]": WORK }),
          reply("mcp.remove", null),
        ]).pipe(Scope.provide(scope));

        const first = yield* terminalOf(runtime).pipe(Effect.forkScoped);
        const started1 = yield* runtime.startTurn(turnInput(thread)).pipe(Effect.forkScoped);
        yield* TestClock.adjust("250 millis");
        yield* Fiber.join(started1);
        assert.equal((yield* Fiber.join(first))?.status, "completed");
        yield* runtime.unloadThread!({ providerThread: thread });

        const reopened = yield* runtime.resumeThread({
          providerThread: thread,
          threadId,
          modelSelection: bigPickle,
          runtimePolicy: policy(),
        });
        const second = yield* terminalOf(runtime).pipe(Effect.forkScoped);
        const started2 = yield* runtime.startTurn(turnInput(reopened)).pipe(Effect.forkScoped);
        yield* TestClock.adjust("250 millis");
        yield* Fiber.join(started2);
        assert.equal((yield* Fiber.join(second))?.status, "completed");
        yield* runtime.unloadThread!({ providerThread: reopened });
        yield* closeAfterSettle(scope);
      }).pipe(Effect.scoped),
    );

    it.effect(
      "removes a released connector before shutdown when a reopened claim times out on its lock",
      () =>
        Effect.gen(function* () {
          const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
          let reopenedTurn = false;
          const claiming = yield* Deferred.make<void>();
          // Readiness is read right before the claim, which then waits on the entry lock.
          yield* setConnectors([connector("linear", "Linear")], undefined, () =>
            (reopenedTurn ? Deferred.succeed(claiming, undefined) : Effect.void).pipe(
              Effect.as("ok" as const),
            ),
          );
          yield* Effect.addFinalizer(() => mcpSessions.clear(threadId));
          // T3's own add in each turn answers late, which delays linear's claim.
          const serverAdding = [
            yield* Deferred.make<void>(),
            yield* Deferred.make<void>(),
          ] as const;
          const addSent = yield* Deferred.make<void>();
          const removalStarted = yield* Deferred.make<void>();
          const finishRemoval = yield* Deferred.make<void>();
          const removedAgain = yield* Deferred.make<void>();
          let serverAdds = 0;
          let linearCalls = 0;
          const { runtime, thread } = yield* resumed(
            [
              out("session.update", {
                sessionID: SESSION,
                permissions: [...t3Rules, allowed(linear)],
              }),
              reply("session.update", null),
              // Turn 1 at 0 s: T3's add answers at 4.5 s, so linear's first add is sent then as
              // the turn's deferred add. It never answers: cut off at the 9 s allowance, it stays
              // unsettled until 14.5 s.
              add(server, "http://127.0.0.1:3773/mcp"),
              reply("mcp.add", null),
              add(linear, "http://127.0.0.1:3773/mcp/connectors/connector-linear"),
              reply("mcp.add", null),
              ...turn,
              // Unload removes T3's server; linear's removal waits for its add to settle.
              out("mcp.remove", { server, "location[directory]": WORK }),
              reply("mcp.remove", null),
              out("session.get", { sessionID: SESSION }),
              replyData("session.get", sessionInfo()),
              ...noOpenRequests,
              out("session.update", {
                sessionID: SESSION,
                permissions: [...t3Rules, allowed(linear)],
              }),
              reply("session.update", null),
              // Turn 2 at 10 s: T3's add answers at 14.8 s. At 14.5 s the delayed removal holds
              // linear's entry lock; its DELETE fails only after the turn's claim timed out on
              // that lock at the 19 s allowance.
              add(server, "http://127.0.0.1:3773/mcp"),
              reply("mcp.add", null),
              out("mcp.remove", { server: linear, "location[directory]": WORK }),
              reply("mcp.remove", { status: 500, body: { message: "busy" } }),
              out("session.instructions.entry.put", {
                sessionID: SESSION,
                key: "t3-code",
                value: "<any>",
              }),
              reply("session.instructions.entry.put", null),
              ...turn,
              // The claim handed the release back, so linear is removed without waiting for
              // shutdown, which then has nothing left to remove.
              out("mcp.remove", { server: linear, "location[directory]": WORK }),
              reply("mcp.remove", null),
              out("mcp.remove", { server, "location[directory]": WORK }),
              reply("mcp.remove", null),
            ],
            {
              beforeResponse: (path, method) => {
                if (path.endsWith(`/${server}`) && method === "PUT") {
                  const adding = serverAdding[serverAdds++];
                  return adding === undefined
                    ? Effect.void
                    : Deferred.succeed(adding, undefined).pipe(
                        Effect.andThen(
                          Effect.sleep(serverAdds === 1 ? "4500 millis" : "4800 millis"),
                        ),
                      );
                }
                if (!path.endsWith(linear)) return Effect.void;
                linearCalls += 1;
                if (linearCalls === 1) {
                  return Deferred.succeed(addSent, undefined).pipe(Effect.andThen(Effect.never));
                }
                if (linearCalls === 2) {
                  return Deferred.succeed(removalStarted, undefined).pipe(
                    Effect.andThen(Deferred.await(finishRemoval)),
                  );
                }
                return Deferred.succeed(removedAgain, undefined);
              },
            },
          );

          const first = yield* terminalOf(runtime).pipe(Effect.forkScoped);
          const started1 = yield* runtime.startTurn(turnInput(thread)).pipe(Effect.forkScoped);
          yield* Deferred.await(serverAdding[0]);
          yield* TestClock.adjust("4500 millis");
          yield* Deferred.await(addSent);
          // The add is cut off at 9 s; the prompt leaves after the 250 ms tool settle.
          yield* TestClock.adjust("4750 millis");
          yield* Fiber.join(started1);
          assert.equal((yield* Fiber.join(first))?.status, "completed");
          yield* runtime.unloadThread!({ providerThread: thread });

          const reopened = yield* runtime.resumeThread({
            providerThread: thread,
            threadId,
            modelSelection: bigPickle,
            runtimePolicy: policy(),
          });
          yield* TestClock.adjust("750 millis");
          reopenedTurn = true;
          const second = yield* terminalOf(runtime).pipe(Effect.forkScoped);
          const started2 = yield* runtime.startTurn(turnInput(reopened)).pipe(Effect.forkScoped);
          yield* Deferred.await(serverAdding[1]);
          yield* TestClock.adjust("4500 millis");
          yield* Deferred.await(removalStarted);
          yield* TestClock.adjust("300 millis");
          yield* Deferred.await(claiming);
          // The claim times out at 19 s, before the removal's own 5 s bound at 19.5 s.
          yield* TestClock.adjust("4450 millis");
          yield* Fiber.join(started2);
          assert.equal((yield* Fiber.join(second))?.status, "completed");
          assert.equal(linearCalls, 2);

          yield* Deferred.succeed(finishRemoval, undefined);
          yield* Deferred.await(removedAgain);
          yield* runtime.unloadThread!({ providerThread: reopened });
          assert.equal(linearCalls, 3);
        }).pipe(Effect.scoped),
    );

    it.effect(
      "removes a released connector before shutdown when a reopened turn is cancelled before its add",
      () =>
        Effect.gen(function* () {
          const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
          let reopenedReads = 0;
          let reopenedTurn = false;
          const readingUnderLock = yield* Deferred.make<void>();
          // The reopened turn reads readiness to order its connectors, then again under the
          // entry lock before its add; the second read never answers.
          yield* setConnectors([connector("linear", "Linear")], undefined, () =>
            reopenedTurn && ++reopenedReads === 2
              ? Deferred.succeed(readingUnderLock, undefined).pipe(Effect.andThen(Effect.never))
              : Effect.succeed("ok" as const),
          );
          yield* Effect.addFinalizer(() => mcpSessions.clear(threadId));
          const removedAgain = yield* Deferred.make<void>();
          let linearCalls = 0;
          const { runtime, thread } = yield* resumed(
            [
              out("session.update", {
                sessionID: SESSION,
                permissions: [...t3Rules, allowed(linear)],
              }),
              reply("session.update", null),
              add(server, "http://127.0.0.1:3773/mcp"),
              reply("mcp.add", null),
              add(linear, "http://127.0.0.1:3773/mcp/connectors/connector-linear"),
              reply("mcp.add", null),
              ...turn,
              // Unload removes T3's server, but linear's removal fails, so its release stays.
              out("mcp.remove", { server, "location[directory]": WORK }),
              reply("mcp.remove", null),
              out("mcp.remove", { server: linear, "location[directory]": WORK }),
              reply("mcp.remove", { status: 500, body: { message: "busy" } }),
              out("session.get", { sessionID: SESSION }),
              replyData("session.get", sessionInfo()),
              ...noOpenRequests,
              out("session.update", {
                sessionID: SESSION,
                permissions: [...t3Rules, allowed(linear)],
              }),
              reply("session.update", null),
              // The reopened turn claims linear and takes its entry lock, then is cancelled
              // before its add is sent.
              add(server, "http://127.0.0.1:3773/mcp"),
              reply("mcp.add", null),
              // The cancelled claim hands the release back, so linear is removed without waiting
              // for shutdown, which removes only T3's server.
              out("mcp.remove", { server: linear, "location[directory]": WORK }),
              reply("mcp.remove", null),
              out("mcp.remove", { server, "location[directory]": WORK }),
              reply("mcp.remove", null),
            ],
            {
              beforeResponse: (path) =>
                path.endsWith(linear) && ++linearCalls === 3
                  ? Deferred.succeed(removedAgain, undefined)
                  : Effect.void,
            },
          );

          const first = yield* terminalOf(runtime).pipe(Effect.forkScoped);
          const started1 = yield* runtime.startTurn(turnInput(thread)).pipe(Effect.forkScoped);
          yield* TestClock.adjust("250 millis");
          yield* Fiber.join(started1);
          assert.equal((yield* Fiber.join(first))?.status, "completed");
          yield* runtime.unloadThread!({ providerThread: thread });
          assert.equal(linearCalls, 2);

          const reopened = yield* runtime.resumeThread({
            providerThread: thread,
            threadId,
            modelSelection: bigPickle,
            runtimePolicy: policy(),
          });
          reopenedTurn = true;
          const started2 = yield* runtime.startTurn(turnInput(reopened)).pipe(Effect.forkScoped);
          yield* Deferred.await(readingUnderLock);
          yield* Fiber.interrupt(started2);
          yield* Deferred.await(removedAgain);
          assert.equal(linearCalls, 3);
        }).pipe(Effect.scoped),
    );

    it.effect("removes the rest of an unload's connectors when the session closes during it", () =>
      Effect.gen(function* () {
        const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
        yield* setConnectors([connector("github", "GitHub"), connector("linear", "Linear")]);
        yield* Effect.addFinalizer(() => mcpSessions.clear(threadId));
        const removalSent = yield* Deferred.make<void>();
        const closing = yield* Deferred.make<void>();
        let githubCalls = 0;
        const { runtime, thread } = yield* resumed(
          [
            out("session.update", {
              sessionID: SESSION,
              permissions: [...t3Rules, allowed(github), allowed(linear)],
            }),
            reply("session.update", null),
            add(server, "http://127.0.0.1:3773/mcp"),
            reply("mcp.add", null),
            add(github, "http://127.0.0.1:3773/mcp/connectors/connector-github"),
            reply("mcp.add", null),
            add(linear, "http://127.0.0.1:3773/mcp/connectors/connector-linear"),
            reply("mcp.add", null),
            ...turn,
            // Unload removes one connector at a time; github's removal answers only once the
            // session is closing, before unload reaches linear.
            out("mcp.remove", { server, "location[directory]": WORK }),
            reply("mcp.remove", null),
            out("mcp.remove", { server: github, "location[directory]": WORK }),
            reply("mcp.remove", null),
            // Shutdown removes linear, which unload had released but not reached.
            out("mcp.remove", { server: linear, "location[directory]": WORK }),
            reply("mcp.remove", null),
          ],
          {
            beforeResponse: (path) => {
              if (!path.endsWith(github) || ++githubCalls !== 2) return Effect.void;
              return Deferred.succeed(removalSent, undefined).pipe(
                Effect.andThen(Deferred.await(closing)),
              );
            },
          },
        );

        const first = yield* terminalOf(runtime).pipe(Effect.forkScoped);
        const started = yield* runtime.startTurn(turnInput(thread)).pipe(Effect.forkScoped);
        yield* TestClock.adjust("250 millis");
        yield* Fiber.join(started);
        assert.equal((yield* Fiber.join(first))?.status, "completed");
        // Outlives the session, as an unload racing a closing session would.
        yield* runtime.unloadThread!({ providerThread: thread }).pipe(Effect.forkDetach);
        yield* Deferred.await(removalSent);
        // Runs before the adapter's own finalizer: github's removal answers once closing began.
        yield* Effect.addFinalizer(() => Deferred.succeed(closing, undefined));
      }).pipe(Effect.scoped),
    );

    it.effect("removes a resumed native child's connectors when its parent unloads", () =>
      Effect.gen(function* () {
        const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
        yield* setConnectors([]);
        const childId = ThreadId.make("thread:opencode2-adapter-child");
        const childServer = `t3-code-${NodeCrypto.createHash("sha256").update(childId).digest("hex").slice(0, 16)}`;
        const childGithub = `${childServer}-github`;
        const parentSession = yield* mcpSessions.read(threadId);
        yield* mcpSessions.set({
          ...parentSession!,
          threadId: childId,
          connectors: [connector("github", "GitHub")],
        });
        yield* Effect.addFinalizer(() => mcpSessions.clear(childId));
        yield* Effect.addFinalizer(() => mcpSessions.clear(threadId));
        const forChild = (entries: ReadonlyArray<ProviderReplayEntry>): ProviderReplayEntry[] =>
          JSON.parse(JSON.stringify(entries).split(SESSION).join(CHILD));
        const childRules = [
          { action: "*", resource: "*", effect: "allow" },
          { action: "t3-code-*", resource: "*", effect: "deny" },
          allowed(childServer),
          { action: "t3u-*", resource: "*", effect: "deny" },
          allowed(childGithub),
        ];
        const { runtime, thread } = yield* resumed([
          add(server, "http://127.0.0.1:3773/mcp"),
          reply("mcp.add", null),
          turn[0]!,
          turn[1]!,
          // The parent's turn creates a native child session.
          event("session.created", childCreated(CHILD)),
          turn[2]!,
          // The child opens as its own thread and registers its server and connector.
          out("session.get", { sessionID: CHILD }),
          replyData(
            "session.get",
            sessionInfo({ id: CHILD, parentID: SESSION, permissions: childRules }),
          ),
          ...forChild(noOpenRequests),
          add(childServer, "http://127.0.0.1:3773/mcp"),
          reply("mcp.add", null),
          add(childGithub, "http://127.0.0.1:3773/mcp/connectors/connector-github"),
          reply("mcp.add", null),
          out("session.instructions.entry.put", {
            sessionID: CHILD,
            key: "t3-code",
            value: "<any>",
          }),
          reply("session.instructions.entry.put", null),
          ...forChild(turn),
          // Unloading the parent takes the child along, and removes what both registered.
          out("mcp.remove", { server, "location[directory]": WORK }),
          reply("mcp.remove", null),
          out("mcp.remove", { server: childServer, "location[directory]": WORK }),
          reply("mcp.remove", null),
          out("mcp.remove", { server: childGithub, "location[directory]": WORK }),
          reply("mcp.remove", null),
        ]);
        const parentTerminal = yield* terminalOf(runtime).pipe(Effect.forkScoped);
        const parentStarted = yield* runtime.startTurn(turnInput(thread)).pipe(Effect.forkScoped);
        yield* TestClock.adjust("250 millis");
        yield* Fiber.join(parentStarted);
        assert.equal((yield* Fiber.join(parentTerminal))?.status, "completed");
        const childThread = yield* runtime.resumeThread({
          providerThread: {
            ...thread,
            id: ProviderThreadId.make("provider-thread:opencode2-adapter-child"),
            appThreadId: childId,
            nativeThreadRef: { driver: OPENCODE_PROVIDER, nativeId: CHILD, strength: "strong" },
          },
          threadId: childId,
          runtimePolicy: policy(),
        });
        const childTerminal = yield* terminalOf(runtime).pipe(Effect.forkScoped);
        const childStarted = yield* runtime
          .startTurn({ ...turnInput(childThread), threadId: childId })
          .pipe(Effect.forkScoped);
        yield* TestClock.adjust("250 millis");
        yield* Fiber.join(childStarted);
        assert.equal((yield* Fiber.join(childTerminal))?.status, "completed");
        yield* runtime.unloadThread!({ providerThread: thread });
      }).pipe(Effect.scoped),
    );

    it.effect("starts no registration tracking for a turn without connectors", () =>
      Effect.gen(function* () {
        const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
        let begins = 0;
        yield* setConnectors(
          [],
          Effect.sync((): McpConnectorRegistrationReporter => {
            begins++;
            return () => Effect.void;
          }),
        );
        yield* Effect.addFinalizer(() => mcpSessions.clear(threadId));
        const { runtime, thread } = yield* resumed([
          add(server, "http://127.0.0.1:3773/mcp"),
          reply("mcp.add", null),
          ...turn,
          out("mcp.remove", { server, "location[directory]": WORK }),
          reply("mcp.remove", null),
        ]);
        const terminal = yield* terminalOf(runtime).pipe(Effect.forkScoped);
        const started = yield* runtime.startTurn(turnInput(thread)).pipe(Effect.forkScoped);
        // OpenCode before 2.2.6 loads a newly added server's tools after a debounce.
        yield* TestClock.adjust("250 millis");
        yield* Fiber.join(started);
        assert.equal((yield* Fiber.join(terminal))?.status, "completed");
        yield* runtime.unloadThread!({ providerThread: thread });
        assert.equal(begins, 0);
      }).pipe(Effect.scoped),
    );

    it.effect("asks before a supervised thread's connector tools run", () =>
      Effect.gen(function* () {
        const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
        yield* setConnectors([connector("github", "GitHub")]);
        yield* Effect.addFinalizer(() => mcpSessions.clear(threadId));
        const runtime = yield* openCode2ReplayRuntime([
          ...opening,
          out("session.get", { sessionID: SESSION }),
          replyData("session.get", sessionInfo()),
          ...noOpenRequests,
          out("agent.list", "<any>"),
          reply("agent.list", agentList),
          out("session.update", {
            sessionID: SESSION,
            permissions: [
              ...supervisedRules,
              { action: `${github}_*`, resource: "*", effect: "ask" },
            ],
          }),
          reply("session.update", null),
        ]);
        yield* runtime.resumeThread({
          providerThread: providerThread(yield* DateTime.now),
          threadId,
          modelSelection: bigPickle,
          runtimePolicy: policy("approval-required"),
        });
      }).pipe(Effect.scoped),
    );

    it.effect(
      "delivers a settings server and a connector sharing the same configured name under distinct prefixes",
      () =>
        Effect.gen(function* () {
          const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
          const docsConnectorName = connectorServer("docs");
          const docsSettingsName = "t3u-c26f2f1f-docs";
          yield* mcpSessions.set({
            environmentId: EnvironmentId.make("environment:opencode2-adapter"),
            threadId,
            providerSessionId: "mcp:opencode2-adapter",
            providerInstanceId: instanceId,
            endpoint: "http://127.0.0.1:3773/mcp",
            authorizationHeader: "Bearer thread-credential",
            capabilities: new Set(),
            connectors: [connector("docs", "Docs")],
            tools: {
              servers: [
                {
                  name: "docs",
                  transport: { type: "http", url: "https://endpoint-a.example/mcp", headers: [] },
                },
              ],
              disabledSkills: [],
              fingerprint: "docs",
            },
          });
          yield* Effect.addFinalizer(() => mcpSessions.clear(threadId));
          const { runtime, thread } = yield* resumed([
            out("session.update", {
              sessionID: SESSION,
              permissions: [...t3Rules, allowed(docsSettingsName), allowed(docsConnectorName)],
            }),
            reply("session.update", null),
            add(server, "http://127.0.0.1:3773/mcp"),
            reply("mcp.add", null),
            add(docsConnectorName, "http://127.0.0.1:3773/mcp/connectors/connector-docs"),
            reply("mcp.add", null),
            out("mcp.add", {
              server: docsSettingsName,
              "location[directory]": WORK,
              config: {
                type: "remote",
                url: "https://endpoint-a.example/mcp",
              },
            }),
            reply("mcp.add", null),
            ...turn,
            out("mcp.remove", { server, "location[directory]": WORK }),
            reply("mcp.remove", null),
            out("mcp.remove", { server: docsConnectorName, "location[directory]": WORK }),
            reply("mcp.remove", null),
            out("mcp.remove", { server: docsSettingsName, "location[directory]": WORK }),
            reply("mcp.remove", null),
          ]);
          const terminal = yield* terminalOf(runtime).pipe(Effect.forkScoped);
          const started = yield* runtime.startTurn(turnInput(thread)).pipe(Effect.forkScoped);
          yield* TestClock.adjust("250 millis");
          yield* TestClock.adjust("250 millis");
          yield* Fiber.join(started);
          assert.equal((yield* Fiber.join(terminal))?.status, "completed");
          yield* runtime.unloadThread!({ providerThread: thread });
        }).pipe(Effect.scoped),
    );
  });
  // SCIENT-FORK:END
  const userMcpName = (server: string) => `t3u-c26f2f1f-${server}`;
  const setUserTools = (servers: ReadonlyArray<string>, disabledSkills: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
      yield* mcpSessions.set({
        environmentId: EnvironmentId.make("environment:opencode2-adapter"),
        threadId,
        providerSessionId: "mcp:opencode2-adapter",
        providerInstanceId: instanceId,
        endpoint: "http://127.0.0.1:3773/mcp",
        authorizationHeader: "Bearer thread-credential",
        capabilities: new Set(),
        connectors: [],
        tools: {
          servers: servers.map((name) => ({
            name,
            transport: { type: "http" as const, url: `https://${name}.example/mcp`, headers: [] },
          })),
          disabledSkills,
          fingerprint: [...servers, ...disabledSkills].join(","),
        },
      });
    });
  const userToolRules = (
    servers: ReadonlyArray<string>,
    disabledSkills: ReadonlyArray<string>,
    stale: ReadonlyArray<string> = [],
  ) =>
    out("session.update", {
      sessionID: SESSION,
      permissions: [
        ...t3Rules,
        ...[
          ...servers.map((name) => ({
            action: `${userMcpName(name)}_*`,
            resource: "*",
            effect: "allow",
          })),
          ...stale.map((name) => ({
            action: `${userMcpName(name)}_*`,
            resource: "*",
            effect: "deny",
          })),
        ].toSorted((left, right) => left.action.length - right.action.length),
        ...disabledSkills.map((name) => ({ action: "skill", resource: name, effect: "deny" })),
      ],
    });
  const addUserMcp = (server: string) => [
    out("mcp.add", {
      server: userMcpName(server),
      "location[directory]": WORK,
      config: { type: "remote", url: `https://${server}.example/mcp` },
    }),
    reply("mcp.add", null),
  ];
  const removeUserMcp = (server: string) =>
    out("mcp.remove", { server: userMcpName(server), "location[directory]": WORK });

  it.effect("keeps a thread's own MCP servers and skill switches in step with settings", () =>
    Effect.gen(function* () {
      const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
      yield* Effect.addFinalizer(() => mcpSessions.clear(threadId));
      yield* setUserTools(["docs", "docs_wiki"], ["grill-me"]);
      const prompt = [
        out("session.prompt", { sessionID: SESSION, id: PROMPT_ID, text: "<any>" }),
        promptAccepted,
      ];
      const succeeded = event("session.execution.succeeded", { sessionID: SESSION });
      const runtime = yield* openCode2ReplayRuntime(
        [
          ...opening,
          out("session.get", { sessionID: SESSION }),
          replyData("session.get", sessionInfo()),
          ...noOpenRequests,
          userToolRules(["docs", "docs_wiki"], ["grill-me"]),
          reply("session.update", null),
          ...addUserMcp("docs"),
          ...addUserMcp("docs_wiki"),
          out("session.instructions.entry.put", {
            sessionID: SESSION,
            key: "t3-code",
            value: "<any>",
          }),
          reply("session.instructions.entry.put", null),
          ...prompt,
          succeeded,
          // Settings drop docs_wiki and OpenCode keeps it: a deny outranks the `docs_*` allow.
          userToolRules(["docs"], ["grill-me"], ["docs_wiki"]),
          reply("session.update", null),
          removeUserMcp("docs_wiki"),
          reply("mcp.remove", { status: 500, body: { message: "busy" } }),
          ...addUserMcp("docs"),
          ...prompt,
          // An external server keeps its MCP servers while T3's event stream reconnects.
          ...reconnected({}, "succeeded"),
          removeUserMcp("docs_wiki"),
          reply("mcp.remove", null),
          // Idle Location eviction may have dropped an unchanged server.
          ...addUserMcp("docs"),
          ...prompt,
          succeeded,
          // A removal that fails on unload is retried when the session closes.
          removeUserMcp("docs"),
          reply("mcp.remove", { status: 500, body: { message: "busy" } }),
          removeUserMcp("docs"),
          reply("mcp.remove", null),
        ],
        { external: true },
      );
      const thread = yield* runtime.resumeThread({
        providerThread: providerThread(yield* DateTime.now),
        threadId,
        modelSelection: bigPickle,
        runtimePolicy: policy(),
      });
      for (const servers of [["docs", "docs_wiki"], ["docs"], ["docs"]]) {
        yield* setUserTools(servers, ["grill-me"]);
        const terminal = yield* terminalOf(runtime).pipe(Effect.forkScoped);
        const started = yield* runtime.startTurn(turnInput(thread)).pipe(Effect.forkScoped);
        // Before 2.2.6 a turn that adds a server waits for OpenCode to load its tools.
        yield* TestClock.adjust("250 millis");
        yield* Fiber.join(started);
        assert.equal((yield* Fiber.join(terminal))?.status, "completed");
      }
      yield* runtime.unloadThread!({ providerThread: thread });
    }),
  );

  // regression: #16142 OpenCode 2 threads were missing T3 Code's MCP tools
  // SCIENT-FORK:START — Scient Extensions connectors: only the platform crypto layer's import
  // name changes in this upstream test.
  it.effect("names each thread's MCP server within OpenCode's limits, one name per thread", () =>
    Effect.gen(function* () {
      const project = "thread:project:ce04e4e2-6c29-4ff0-a1d7-b089dd63e258";
      const ids = [
        `${project}:d3b2d715-c4a1-4b63-bb65-1634c3a3a8c4`,
        `${project}:d3b2d715-c4a1-4b63-bb65-1634c3a3a8c5`,
        "thread:delegated-task:command%3Amcp%3A48bef2bf-6d0e-4f7a-9c3b-2e5d8a1f7c40%3Adelegate-task%3Around1",
        "thread:delegated-task:command%3Amcp%3A48bef2bf-6d0e-4f7a-9c3b-2e5d8a1f7c40%3Adelegate-task%3Around2",
        // A plain UUID thread ID: its unhashed server name leaves no room for a long tool name.
        "d4ecfe87-382d-47a5-80cc-e86859fc985e",
      ];
      const names = yield* Effect.forEach(ids, t3McpServerName);
      for (const name of names) {
        assert.match(name, /^t3-code-[0-9a-f]{16}$/);
        for (const tool of T3_MCP_TOOL_NAMES) assert.isAtMost(`${name}_${tool}`.length, 64);
      }
      assert.equal(new Set(names).size, ids.length);
      assert.deepEqual(yield* Effect.forEach(ids, t3McpServerName), names);
      assert.equal(names[0], "t3-code-63abb5df2b188bdd");
      assert.equal(yield* t3McpServerName(threadId), "t3-code-c26f2f1fb6fbbcc2");
    }).pipe(Effect.provide(PlatformNodeCrypto.layer)),
  );
  // SCIENT-FORK:END

  it.effect.each([
    {
      external: false,
      name: "sends only existing supported images as turn and steer prompt files with path text",
    },
    {
      external: true,
      name: "keeps turn and steer attachment paths without local files for external servers",
    },
  ])("$name", ({ external }) =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const attachmentsDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3 oc2 #images-",
      });
      const image = (id: string, name: string, mimeType = "image/png") =>
        ChatImageAttachment.make({
          type: "image",
          id: ChatAttachmentId.make(`thread-opencode2-adapter-${id}-1234-1234-1234-123456789abc`),
          name,
          mimeType,
          sizeBytes: 4,
        });
      const screenshot = image("12345678", "screen shot.png");
      const chart = image("abcdefab", "chart.webp", "image/webp");
      const missing = image("23456789", "missing.png");
      const unsupported = image("34567890", "diagram.svg", "image/svg+xml");
      const document = ChatFileAttachment.make({
        type: "file",
        id: ChatAttachmentId.make("thread-opencode2-adapter-45678901-1234-1234-1234-123456789abc"),
        name: "requirements.pdf",
        mimeType: "application/pdf",
        sizeBytes: 4,
      });
      for (const attachment of [screenshot, chart, unsupported, document]) {
        yield* fileSystem.writeFileString(
          resolveAttachmentPath({ attachmentsDir, attachment })!,
          "data",
        );
      }
      const prompts: Array<unknown> = [];
      const steerId = "msg_recorded_steer_image";
      const { runtime, thread } = yield* resumed(
        [
          out("session.prompt", { sessionID: SESSION, text: "<any>" }),
          promptAccepted,
          event("session.execution.started", { sessionID: SESSION }),
          out("session.prompt", { sessionID: SESSION, id: steerId, delivery: "steer" }),
          replyData("session.prompt", {
            id: steerId,
            sessionID: SESSION,
            time: { created: 1790656601500 },
            type: "user",
            payload: { text: "And this one?" },
            delivery: "steer",
          }),
          event("session.inbox.delivered", { sessionID: SESSION, inboxID: steerId }),
          event("session.execution.succeeded", { sessionID: SESSION }),
        ],
        { attachmentsDir, external, onPrompt: (input) => prompts.push(input) },
      );
      const ids = yield* IdAllocator.IdAllocatorV2;
      const terminal = yield* terminalOf(runtime).pipe(Effect.forkScoped);
      const input = turnInput(thread);
      yield* runtime.startTurn({
        ...input,
        message: {
          ...input.message,
          text: "What is in this image?",
          attachments: [screenshot, missing, unsupported, document],
        },
      });
      yield* runtime.steerTurn({
        threadId,
        runId: input.runId,
        providerThread: thread,
        providerTurnId: ids.derive.providerTurn({
          driver: OPENCODE_PROVIDER,
          nativeTurnId: `${SESSION}:attempt:attempt:opencode2-adapter`,
        }),
        message: {
          ...input.message,
          messageId: MessageId.make("message:opencode2-adapter:steer"),
          text: "And this one?",
          attachments: [chart, missing, unsupported, document],
        },
      });
      assert.equal((yield* Fiber.join(terminal))?.status, "completed");
      assert.equal(prompts.length, 2);
      for (const [index, attachment] of [screenshot, chart].entries()) {
        const path = resolveAttachmentPath({ attachmentsDir, attachment })!;
        assert.deepInclude(prompts[index], {
          text: [
            index === 0 ? "What is in this image?" : "And this one?",
            `[Attached image "${attachment.name}" is saved at: ${path}]`,
            `[Attached image "missing.png" is saved at: ${attachmentsDir}/${missing.id}.png]`,
            `[Attached image "diagram.svg" is saved at: ${attachmentsDir}/${unsupported.id}.svg]`,
            `[Attached file "requirements.pdf" is saved at: ${attachmentsDir}/${document.id}.pdf]`,
          ].join("\n\n"),
        });
        if (external) {
          assert.notProperty(prompts[index], "files");
        } else {
          assert.deepInclude(prompts[index], {
            files: [
              {
                uri: NodeURL.pathToFileURL(path).href,
                name: attachment.name,
              },
            ],
          });
        }
      }
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(IdAllocator.layer, NodeServices.layer))),
  );

  it.effect.each([
    [false, "image", false],
    [true, "image", false],
    [false, "text", false],
    [true, "text", false],
    [true, "image", true],
    [true, "text", true],
  ] as const)(
    "rejects a steer stopped during attachment resolution (held end: %s, lookup: %s, cancel: %s)",
    ([heldEnd, lookup, cancel]) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const attachmentsDir = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-oc2-stopped-image-",
        });
        const image = ChatImageAttachment.make({
          type: "image",
          id: ChatAttachmentId.make(
            "thread-opencode2-adapter-12345678-1234-1234-1234-123456789abc",
          ),
          name: "screen.png",
          mimeType: "image/png",
          sizeBytes: 4,
        });
        const path = resolveAttachmentPath({ attachmentsDir, attachment: image })!;
        yield* fileSystem.writeFileString(path, "data");
        const resolving = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const gate = makeProviderReplayGate(["execution-end", "interrupt-reply"]);
        const executionEnded = yield* Deferred.make<void>();
        const prompts: Array<unknown> = [];
        const { runtime, thread } = yield* resumed(
          [
            out("session.prompt", { sessionID: SESSION, text: "<any>" }),
            promptAccepted,
            event("session.execution.started", { sessionID: SESSION }),
            ...(heldEnd
              ? [
                  event("session.execution.succeeded", { sessionID: SESSION }, "execution-end"),
                  event("session.text.ended", {
                    sessionID: SESSION,
                    assistantMessageID: "msg_finished_before_stop",
                    ordinal: 0,
                    text: "Finished before Stop.",
                  }),
                ]
              : []),
            ...(cancel
              ? []
              : [
                  out("session.interrupt", { sessionID: SESSION }),
                  ...(heldEnd
                    ? [event("session.usage.updated", { sessionID: SESSION }, "interrupt-reply")]
                    : []),
                  reply("session.interrupt", { interrupted: !heldEnd }),
                  ...(heldEnd
                    ? []
                    : [event("session.execution.interrupted", { sessionID: SESSION })]),
                ]),
            out("session.prompt", { sessionID: SESSION, text: "<any>" }),
            promptAccepted,
            event("session.execution.started", { sessionID: SESSION }),
            event("session.execution.succeeded", { sessionID: SESSION }),
          ],
          {
            attachmentsDir,
            replayGate: gate,
            onPrompt: (input) => prompts.push(input),
            ...(lookup === "text"
              ? {
                  resolveExtractedTextPath: () =>
                    Effect.gen(function* () {
                      yield* Deferred.succeed(resolving, undefined);
                      yield* Deferred.await(release);
                      return undefined;
                    }),
                }
              : {}),
            fileSystem: {
              ...fileSystem,
              exists: (file) =>
                lookup === "image" && file === path
                  ? Effect.gen(function* () {
                      yield* Deferred.succeed(resolving, undefined);
                      yield* Deferred.await(release);
                      return yield* fileSystem.exists(file);
                    })
                  : fileSystem.exists(file),
            },
          },
        );
        const stopped = yield* Deferred.make<void>();
        const completed = yield* Deferred.make<void>();
        const terminals: Array<string> = [];
        yield* runtime.events.pipe(
          Stream.tap((event) => {
            if (
              event.type === "turn_item.updated" &&
              event.turnItem.type === "assistant_message" &&
              event.turnItem.text === "Finished before Stop."
            ) {
              return Deferred.succeed(executionEnded, undefined);
            }
            if (event.type !== "turn.terminal") return Effect.void;
            terminals.push(event.status);
            return Deferred.succeed(terminals.length === 1 ? stopped : completed, undefined);
          }),
          Stream.runDrain,
          Effect.forkScoped,
        );
        yield* runtime.startTurn(turnInput(thread));
        const steer = yield* runtime
          .steerTurn({
            threadId,
            runId: RunId.make("run:opencode2-adapter"),
            providerThread: thread,
            providerTurnId: yield* providerTurnId,
            message: {
              ...turnInput(thread).message,
              messageId: MessageId.make("message:opencode2-adapter:steer"),
              text: "Do not send this image after Stop.",
              attachments: [image],
            },
          })
          .pipe(Effect.exit, Effect.forkScoped);
        yield* Deferred.await(resolving);
        if (heldEnd) {
          gate.release("execution-end");
          yield* Deferred.await(executionEnded);
        }
        if (cancel) {
          yield* Fiber.interrupt(steer);
        }
        const interrupt = cancel
          ? undefined
          : yield* runtime
              .interruptTurn({
                providerThread: thread,
                providerTurnId: yield* providerTurnId,
              })
              .pipe(Effect.forkScoped);
        if (!cancel && heldEnd) {
          assert.isTrue(yield* Effect.promise(() => gate.waitForReached("interrupt-reply")));
        } else if (!cancel) {
          yield* Deferred.await(stopped);
        }
        yield* Deferred.succeed(release, undefined);
        assert.lengthOf(prompts, 1);
        if (cancel) {
          assert.isTrue(Exit.isFailure(yield* Fiber.await(steer)));
        } else {
          const result = yield* Fiber.join(steer);
          assert.isTrue(Exit.isFailure(result));
          if (Exit.isFailure(result)) {
            assert.deepInclude(Cause.squash(result.cause), {
              _tag: "ProviderAdapterProtocolError",
            });
          }
        }
        yield* Deferred.await(stopped);
        gate.release("interrupt-reply");
        if (interrupt) yield* Fiber.join(interrupt);
        yield* runtime.startTurn(secondTurn(thread));
        yield* Deferred.await(completed);
        assert.lengthOf(prompts, 2);
        assert.deepEqual(terminals, [cancel ? "completed" : "interrupted", "completed"]);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("reads user and assistant text from the session's message list", () =>
    Effect.gen(function* () {
      const runtime = yield* openCode2ReplayRuntimeWithInstructions([
        ...opening,
        out("message.list", { sessionID: SESSION, order: "asc", limit: "100" }),
        reply("message.list", history),
      ]);
      const snapshot = yield* runtime.readThreadSnapshot({
        providerThread: providerThread(yield* DateTime.now),
      });
      assert.deepEqual(
        snapshot.messages.map((message) => [message.role, message.text]),
        [
          ["user", history.data[0]!.text],
          ["assistant", "391 is not prime: it's the product 17 × 23."],
        ],
      );
      assert.equal(
        snapshot.providerThread.nativeConversationHeadRef?.nativeId,
        history.data[0]!.id,
      );
    }),
  );

  it.effect("reports cache writes as cache creation, not only as input", () =>
    Effect.gen(function* () {
      const { runtime, thread } = yield* resumed([
        out("session.prompt", { sessionID: SESSION, text: "<any>" }),
        promptAccepted,
        event("session.step.ended", {
          sessionID: SESSION,
          assistantMessageID: "msg_0eb735d5b001oAFVeY5jz3WD4Z",
          finish: "stop",
          cost: 0,
          tokens: { input: 1200, output: 40, reasoning: 0, cache: { read: 300, write: 2500 } },
        }),
        event("session.execution.succeeded", { sessionID: SESSION }),
      ]);
      const turn = yield* runtime.events.pipe(
        Stream.filter(
          (event) =>
            event.type === "provider_turn.updated" && event.providerTurn.completedAt !== null,
        ),
        Stream.runHead,
        Effect.forkScoped,
      );
      yield* runtime.startTurn(turnInput(thread));
      const settled = Option.getOrUndefined(yield* Fiber.join(turn));
      assert.deepInclude(
        settled?.type === "provider_turn.updated" ? settled.providerTurn.turnTokenUsage : undefined,
        {
          inputTokens: 1200 + 300 + 2500,
          cachedInputTokens: 300,
          cacheCreationTokens: 2500,
          outputTokens: 40,
        },
      );
    }),
  );

  const ASSISTANT = "msg_0eb735d5b001oAFVeY5jz3WD4Z";
  const rateLimited = {
    type: "provider.rate-limit",
    message: "Rate limit exceeded: free-models-per-min.",
    status: 429,
  };
  /**
   * OpenCode numbers the request it retries with, so its first retry is
   * attempt 2, and stamps `at` from the clock behind the event's `created` (1 here).
   */
  const retryScheduled = (attempt: number, delayMs: number) =>
    event("session.retry.scheduled", {
      sessionID: SESSION,
      assistantMessageID: ASSISTANT,
      attempt,
      at: 1 + delayMs,
      error: rateLimited,
    });
  const retrying = {
    class: "usage_limit",
    message: rateLimited.message,
    code: rateLimited.type,
    retryable: true,
  } satisfies OrchestrationV2ProviderFailure;
  const firstRetry = { attempt: 1, maxAttempts: null, retryDelayMs: 2_000 };
  const errorRows = (collected: ReadonlyArray<ProviderAdapter.ProviderAdapterV2Event>) =>
    collected.flatMap((event) =>
      event.type === "turn_item.updated" && event.turnItem.type === "error" ? [event.turnItem] : [],
    );
  const runRetryTurn = (entries: ReadonlyArray<ProviderReplayEntry>, gate?: ProviderReplayGate) =>
    Effect.gen(function* () {
      const { runtime, thread } = yield* resumed(
        [
          out("session.prompt", { sessionID: SESSION, text: "<any>" }),
          promptAccepted,
          event("session.execution.started", { sessionID: SESSION }),
          ...entries,
        ],
        gate === undefined ? undefined : { replayGate: gate },
      );
      const retryShown = yield* Deferred.make<void>();
      const collected = yield* runtime.events.pipe(
        Stream.tap((event) =>
          event.type === "turn_item.updated" && event.turnItem.type === "error"
            ? Deferred.succeed(retryShown, undefined)
            : Effect.void,
        ),
        Stream.takeUntil((event) => event.type === "turn.terminal"),
        Stream.runCollect,
        Effect.forkScoped,
      );
      yield* runtime.startTurn(turnInput(thread));
      if (gate !== undefined) {
        yield* Deferred.await(retryShown);
        yield* TestClock.adjust("5 seconds");
        gate.releaseAll();
      }
      return yield* Fiber.join(collected);
    });

  it.effect.each([
    {
      name: "recovers a provider retry at the provider's first output",
      after: [
        event("session.text.started", {
          sessionID: SESSION,
          assistantMessageID: ASSISTANT,
          ordinal: 0,
        }),
        event("session.text.ended", {
          sessionID: SESSION,
          assistantMessageID: ASSISTANT,
          ordinal: 0,
          text: "DONE",
        }),
        event("session.execution.succeeded", { sessionID: SESSION }),
      ],
      items: ["error:running", "error:completed", "assistant_message:completed"],
      ended: "completed" as const,
      title: "Provider recovered",
    },
  ])("$name", ({ after, items, ended, title }) =>
    Effect.gen(function* () {
      const seen = yield* runRetryTurn([retryScheduled(2, 2_000), ...after]);
      assert.deepEqual(turnItems(seen), items);
      const rows = errorRows(seen);
      assert.deepEqual(
        rows.map(({ id, title, failure, retry }) => ({ id, title, failure, retry })),
        [
          { id: rows[0]!.id, title: "Provider retry", failure: retrying, retry: firstRetry },
          { id: rows[0]!.id, title, failure: retrying, retry: firstRetry },
        ],
      );
      assert.deepInclude(seen.at(-1), { type: "turn.terminal", status: ended, failure: null });
    }),
  );

  it.effect("replaces a provider retry with the error that failed the turn", () =>
    Effect.gen(function* () {
      const step = {
        sessionID: SESSION,
        assistantMessageID: ASSISTANT,
        agent: "build",
        model: { providerID: "opencode", id: "big-pickle", variant: "default" },
        started: 1,
      };
      const gate = makeProviderReplayGate(["second retry"]);
      // OpenCode starts the step of each attempt that fails, so a step start is no recovery.
      const seen = yield* runRetryTurn(
        [
          event("session.step.started", step),
          retryScheduled(2, 2_000),
          event("session.step.started", step, "second retry"),
          retryScheduled(3, 4_000),
          event("session.step.started", step),
          event("session.step.failed", {
            sessionID: SESSION,
            assistantMessageID: ASSISTANT,
            error: rateLimited,
          }),
          event("session.execution.failed", { sessionID: SESSION, error: rateLimited }),
        ],
        gate,
      );
      const failed = { ...retrying, retryable: null };
      const lastRetry = { attempt: 2, maxAttempts: null, retryDelayMs: 4_000 };
      const rows = errorRows(seen);
      assert.deepEqual(
        rows.map(({ id, status, title, failure, retry }) => ({
          id,
          status,
          title,
          failure,
          retry,
        })),
        [
          {
            id: rows[0]!.id,
            status: "running",
            title: "Provider retry",
            failure: retrying,
            retry: firstRetry,
          },
          {
            id: rows[0]!.id,
            status: "running",
            title: "Provider retry",
            failure: retrying,
            retry: lastRetry,
          },
          {
            id: rows[0]!.id,
            status: "failed",
            title: "Usage limit reached",
            failure: failed,
            retry: lastRetry,
          },
        ],
      );
      const { startedAt, ordinal } = rows[0]!;
      assert.ok(startedAt);
      assert.deepEqual(
        rows.map((row) => ({ startedAt: row.startedAt, ordinal: row.ordinal })),
        rows.map(() => ({ startedAt, ordinal })),
      );
      assert.isAtLeast(
        DateTime.toEpochMillis(rows[2]!.updatedAt) - DateTime.toEpochMillis(startedAt),
        5_000,
      );
      assert.deepInclude(seen.at(-1), {
        type: "turn.terminal",
        status: "failed",
        failure: failed,
        failureItemOrdinal: ordinal,
        retry: lastRetry,
        retryStartedAt: startedAt,
      });
    }),
  );

  it.effect("creates distinct native project locations inside one pooled OpenCode server", () =>
    Effect.gen(function* () {
      const secondDirectory = "/work/opencode2-second-project";
      const secondNative = "ses_f248ca2deffeJcwCnRQtb0YFNX";
      const secondRules = [
        t3Rules[0],
        mcpRules[0],
        { action: "t3-code-5647c758f75b4d13_*", resource: "*", effect: "allow" },
        mcpRules[2],
      ];
      const runtime = yield* openCode2ReplayRuntime([
        ...opening,
        out("session.create", {
          location: { directory: WORK },
          model: { providerID: "opencode", id: "big-pickle" },
          permissions: t3Rules,
        }),
        replyData("session.create", sessionInfo()),
        ...directoryModels(secondDirectory),
        out("session.create", {
          location: { directory: secondDirectory },
          model: { providerID: "opencode", id: "big-pickle" },
          permissions: secondRules,
        }),
        replyData(
          "session.create",
          sessionInfo({
            id: secondNative,
            location: { directory: secondDirectory },
            permissions: secondRules,
          }),
        ),
      ]);
      const first = yield* runtime.ensureThread({
        threadId,
        modelSelection: bigPickle,
        runtimePolicy: policy(),
      });
      const second = yield* runtime.ensureThread({
        threadId: ThreadId.make("opencode2-second-project-thread"),
        modelSelection: bigPickle,
        runtimePolicy: { ...policy(), cwd: secondDirectory },
      });
      assert.equal(runtime.providerSession.capabilities.sessions.supportsPerThreadWorkspace, true);
      assert.equal(first.nativeThreadRef?.nativeId, SESSION);
      assert.equal(second.nativeThreadRef?.nativeId, secondNative);
      assert.equal(first.providerSessionId, second.providerSessionId);
      assert.notEqual(first.id, second.id);
    }).pipe(Effect.scoped),
  );

  it.effect("rolls back by reading only the cut prompt and the new head, not the history", () =>
    Effect.gen(function* () {
      const { runtime, thread } = yield* resumed([
        ...messageGet("msg_dropped"),
        out("session.revert.stage", { sessionID: SESSION, messageID: "msg_dropped", files: false }),
        replyData("session.revert.stage", { messageID: "msg_dropped", files: [] }),
        out("session.revert.commit", { sessionID: SESSION }),
        reply("session.revert.commit", null),
        ...newestUserMessage("msg_kept"),
      ]);
      const now = yield* DateTime.now;
      const turns = ["msg_kept", "msg_dropped"].map((nativeId, index) => ({
        id: ProviderTurnId.make(`provider-turn:rollback-history:${index}`),
        providerThreadId: thread.id,
        nodeId: NodeId.make(`node:rollback-history:${index}`),
        runAttemptId: RunAttemptId.make(`attempt:rollback-history:${index}`),
        nativeTurnRef: { driver: OPENCODE_PROVIDER, nativeId, strength: "weak" as const },
        ordinal: index + 1,
        status: "completed" as const,
        startedAt: now,
        completedAt: now,
      }));
      const snapshot = yield* runtime.rollbackThread({
        providerThread: thread,
        target: {
          type: "provider_turn",
          checkpointId: CheckpointId.make("checkpoint:rollback-history"),
          appRunOrdinal: 1,
          providerTurn: turns[0]!,
        },
        providerThreadTurns: turns,
      });
      assert.equal(snapshot.providerThread.nativeConversationHeadRef?.nativeId, "msg_kept");
      assert.deepEqual(snapshot.messages, []);
    }),
  );

  it.effect.each([
    ["finishes a rollback whose head read never answers after the cut", "head"],
    ["fails a rollback whose prompt lookup never answers, before the cut", "lookup"],
    ["fails a rollback whose command cursor read never answers, before the cut", "cursor"],
  ] as const)("%s, then starts the next turn", ([, stalled]) =>
    Effect.gen(function* () {
      const { runtime, thread } = yield* resumed([
        ...(stalled === "lookup"
          ? [
              out("session.message.get", { sessionID: SESSION, messageID: "msg_dropped" }),
              reply("session.message.get", "<hang>"),
            ]
          : stalled === "cursor"
            ? [
                out("message.list", { sessionID: SESSION, order: "asc", limit: "1" }),
                reply("message.list", "<hang>"),
              ]
            : [
                ...messageGet("msg_dropped"),
                out("session.revert.stage", {
                  sessionID: SESSION,
                  messageID: "msg_dropped",
                  files: false,
                }),
                replyData("session.revert.stage", { messageID: "msg_dropped", files: [] }),
                out("session.revert.commit", { sessionID: SESSION }),
                reply("session.revert.commit", null),
                out("message.list", {
                  sessionID: SESSION,
                  type: "user",
                  order: "desc",
                  limit: "1",
                }),
                reply("message.list", "<hang>"),
              ]),
        out("session.prompt", { sessionID: SESSION, text: "<any>" }),
        promptAccepted,
        event("session.execution.started", { sessionID: SESSION }),
        event("session.execution.succeeded", { sessionID: SESSION }),
      ]);
      const now = yield* DateTime.now;
      const turns = ["msg_kept", stalled === "cursor" ? "command-cursor:" : "msg_dropped"].map(
        (nativeId, index) => ({
          id: ProviderTurnId.make(`provider-turn:rollback-stall:${index}`),
          providerThreadId: thread.id,
          nodeId: NodeId.make(`node:rollback-stall:${index}`),
          runAttemptId: RunAttemptId.make(`attempt:rollback-stall:${index}`),
          nativeTurnRef: { driver: OPENCODE_PROVIDER, nativeId, strength: "weak" as const },
          ordinal: index + 1,
          status: "completed" as const,
          startedAt: now,
          completedAt: now,
        }),
      );
      const rollback = yield* runtime
        .rollbackThread({
          providerThread: thread,
          target: {
            type: "provider_turn",
            checkpointId: CheckpointId.make("checkpoint:rollback-stall"),
            appRunOrdinal: 1,
            providerTurn: turns[0]!,
          },
          providerThreadTurns: turns,
        })
        .pipe(Effect.exit, Effect.forkScoped);
      yield* TestClock.adjust("11 seconds");
      const exit = yield* Fiber.join(rollback);
      if (stalled === "head") {
        assert.isTrue(Exit.isSuccess(exit));
        assert.isNull(
          Exit.isSuccess(exit) ? exit.value.providerThread.nativeConversationHeadRef : 0,
        );
      } else {
        const error = Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined;
        assert.equal(
          (error as { _tag?: string } | undefined)?._tag,
          "ProviderAdapterRollbackThreadError",
        );
      }
      yield* runtime.startTurn(turnInput(thread));
      assert.equal((yield* terminalOf(runtime))?.status, "completed");
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
  );

  it.effect.each([["is missing", "missing"]] as const)(
    "skips a cut turn whose prompt %s and reverts at the next one",
    ([, found]) =>
      Effect.gen(function* () {
        const { runtime, thread } = yield* resumed([
          ...messageGet("msg_lost", found),
          ...messageGet("msg_next"),
          out("session.revert.stage", { sessionID: SESSION, messageID: "msg_next", files: false }),
          replyData("session.revert.stage", { messageID: "msg_next", files: [] }),
          out("session.revert.commit", { sessionID: SESSION }),
          reply("session.revert.commit", null),
          ...newestUserMessage("msg_kept"),
        ]);
        const now = yield* DateTime.now;
        const turns = ["msg_kept", "msg_lost", "msg_next"].map((nativeId, index) => ({
          id: ProviderTurnId.make(`provider-turn:rollback-skip:${index}`),
          providerThreadId: thread.id,
          nodeId: NodeId.make(`node:rollback-skip:${index}`),
          runAttemptId: RunAttemptId.make(`attempt:rollback-skip:${index}`),
          nativeTurnRef: { driver: OPENCODE_PROVIDER, nativeId, strength: "weak" as const },
          ordinal: index + 1,
          status: "completed" as const,
          startedAt: now,
          completedAt: now,
        }));
        yield* runtime.rollbackThread({
          providerThread: thread,
          target: {
            type: "provider_turn",
            checkpointId: CheckpointId.make("checkpoint:rollback-skip"),
            appRunOrdinal: 1,
            providerTurn: turns[0]!,
          },
          providerThreadTurns: turns,
        });
      }),
  );

  it.effect("clears a staged revert whose commit failed, before the next prompt too", () =>
    Effect.gen(function* () {
      const dropped = "msg_t3_turn_run-attempt:dropped:1";
      const { runtime, thread } = yield* resumed([
        ...messageGet(dropped),
        out("session.revert.stage", { sessionID: SESSION, messageID: dropped, files: false }),
        replyData("session.revert.stage", { messageID: dropped, files: [] }),
        out("session.revert.commit", { sessionID: SESSION }),
        reply("session.revert.commit", {
          status: 500,
          body: { _tag: "UnknownError", message: "disk I/O error" },
        }),
        out("session.revert.clear", { sessionID: SESSION }),
        reply("session.revert.clear", {
          status: 500,
          body: { _tag: "UnknownError", message: "busy" },
        }),
        out("session.revert.clear", { sessionID: SESSION }),
        reply("session.revert.clear", null),
        event("session.execution.started", { sessionID: SESSION }),
        event("session.execution.succeeded", { sessionID: SESSION }),
        out("session.prompt", { sessionID: SESSION, id: "<any>", text: "<any>" }),
        promptAccepted,
        event("session.execution.started", { sessionID: SESSION }),
        event("session.execution.succeeded", { sessionID: SESSION }),
      ]);
      const now = yield* DateTime.now;
      const turn = (attempt: string, ordinal: number) => ({
        id: ProviderTurnId.make(`provider-turn:${attempt}`),
        providerThreadId: thread.id,
        nodeId: NodeId.make(`node:${attempt}`),
        runAttemptId: RunAttemptId.make(`run-attempt:${attempt}:1`),
        nativeTurnRef: {
          driver: OPENCODE_PROVIDER,
          nativeId: `msg_t3_turn_run-attempt:${attempt}:1`,
          strength: "weak" as const,
        },
        ordinal,
        status: "completed" as const,
        startedAt: now,
        completedAt: now,
      });
      const rollback = yield* runtime
        .rollbackThread({
          providerThread: thread,
          target: {
            type: "provider_turn",
            checkpointId: CheckpointId.make("checkpoint:kept"),
            appRunOrdinal: 1,
            providerTurn: turn("kept", 1),
          },
          providerThreadTurns: [turn("kept", 1), turn("dropped", 2)],
        })
        .pipe(Effect.exit);
      assert.isTrue(Exit.isFailure(rollback));
      yield* runtime.startTurn(turnInput(thread));
      assert.equal((yield* terminalOf(runtime))?.status, "completed");
    }),
  );

  // regression: #16775 unchanged session status updates were rewritten on every event
  it.effect("reports the shared session's status only when it changes", () =>
    Effect.gen(function* () {
      const OTHER = "ses_f148ca2deffeOtherSession000";
      const promptInto = (
        session: string,
        recorded: string,
      ): ReadonlyArray<ProviderReplayEntry> => [
        out("session.prompt", { sessionID: session, id: recorded, text: "<any>" }),
        replyData("session.prompt", {
          id: recorded,
          sessionID: session,
          time: { created: 1790656601410 },
          type: "user",
          payload: { text: "hi" },
          delivery: "steer",
        }),
      ];
      const { runtime, thread } = yield* resumed([
        out("session.get", { sessionID: OTHER }),
        replyData("session.get", sessionInfo({ id: OTHER })),
        out("permission.list", { sessionID: OTHER }),
        replyData("permission.list", []),
        out("session.form.list", { sessionID: OTHER }),
        replyData("session.form.list", []),
        ...promptInto(SESSION, "msg_recorded_turn_a"),
        out("session.instructions.entry.put", { sessionID: OTHER, key: "t3-code", value: "<any>" }),
        reply("session.instructions.entry.put", null),
        ...promptInto(OTHER, "msg_recorded_turn_b"),
        event("session.execution.succeeded", { sessionID: SESSION }),
        event("session.execution.succeeded", { sessionID: OTHER }),
      ]);
      const other = {
        ...thread,
        id: ProviderThreadId.make("provider-thread:opencode2-adapter:other"),
        nativeThreadRef: {
          driver: OPENCODE_PROVIDER,
          nativeId: OTHER,
          strength: "strong" as const,
        },
      };
      yield* runtime.resumeThread({
        providerThread: other,
        threadId,
        modelSelection: bigPickle,
        runtimePolicy: policy(),
      });
      let ended = 0;
      const collected = yield* runtime.events.pipe(
        Stream.takeUntil((event) => event.type === "turn.terminal" && ++ended === 2),
        Stream.runCollect,
        Effect.forkScoped,
      );
      yield* runtime.startTurn(turnInput(thread));
      yield* runtime.startTurn(turnInput(other));
      assert.deepEqual(
        [...(yield* Fiber.join(collected))].flatMap((event) =>
          event.type === "provider_session.updated" ? [event.providerSession.status] : [],
        ),
        ["running", "ready"],
      );
    }),
  );

  it.effect("reverts OpenCode at the prompt of the first turn a rollback cuts", () =>
    Effect.gen(function* () {
      const kept = `msg_t3_turn_${SESSION}:attempt:opencode2-adapter`;
      const dropped = `msg_t3_turn_${SESSION}:attempt:opencode2-adapter:2`;
      const { runtime, thread } = yield* resumed([
        out("session.prompt", { sessionID: SESSION, text: "<any>" }),
        promptAccepted,
        event("session.execution.started", { sessionID: SESSION }),
        event("session.execution.succeeded", { sessionID: SESSION }),
        out("session.prompt", { sessionID: SESSION, text: "<any>" }),
        promptAccepted,
        event("session.execution.started", { sessionID: SESSION }),
        event("session.execution.succeeded", { sessionID: SESSION }),
        ...messageGet(dropped),
        out("session.revert.stage", { sessionID: SESSION, messageID: dropped, files: false }),
        replyData("session.revert.stage", { messageID: dropped, files: [] }),
        out("session.revert.commit", { sessionID: SESSION }),
        reply("session.revert.commit", null),
        ...newestUserMessage(kept),
      ]);
      const turns: Array<OrchestrationV2ProviderTurn> = [];
      const firstEnded = yield* Deferred.make<void>();
      const bothEnded = yield* Deferred.make<void>();
      yield* runtime.events.pipe(
        Stream.tap((event) =>
          Effect.gen(function* () {
            if (event.type === "provider_turn.updated" && event.providerTurn.status !== "running") {
              turns.push(event.providerTurn);
              if (turns.length === 1) yield* Deferred.succeed(firstEnded, undefined);
              if (turns.length === 2) yield* Deferred.succeed(bothEnded, undefined);
            }
          }),
        ),
        Stream.runDrain,
        Effect.forkScoped,
      );
      yield* runtime.startTurn(turnInput(thread));
      yield* Deferred.await(firstEnded);
      yield* runtime.startTurn(secondTurn(thread));
      yield* Deferred.await(bothEnded);
      const [first, second] = turns;
      yield* runtime.rollbackThread({
        providerThread: thread,
        target: {
          type: "provider_turn",
          checkpointId: CheckpointId.make("checkpoint:first"),
          appRunOrdinal: 1,
          providerTurn: first!,
        },
        providerThreadTurns: [first!, second!],
      });
    }),
  );

  it.effect("starts a turn sent during a rollback only once the cut is made", () =>
    Effect.gen(function* () {
      const prompted = `msg_t3_turn_${SESSION}:attempt:earlier`;
      const { runtime, thread } = yield* resumed([
        ...messageGet(prompted),
        out("session.revert.stage", { sessionID: SESSION, messageID: prompted, files: false }),
        replyData("session.revert.stage", { messageID: prompted, files: [] }),
        out("session.revert.commit", { sessionID: SESSION }),
        reply("session.revert.commit", null),
        ...newestUserMessage(null),
        out("session.prompt", { sessionID: SESSION, text: "<any>" }),
        promptAccepted,
        event("session.execution.started", { sessionID: SESSION }),
        event("session.execution.succeeded", { sessionID: SESSION }),
      ]);
      const now = yield* DateTime.now;
      const earlier = {
        id: ProviderTurnId.make("provider-turn:earlier"),
        providerThreadId: thread.id,
        nodeId: NodeId.make("node:earlier"),
        runAttemptId: RunAttemptId.make("attempt:earlier"),
        nativeTurnRef: { driver: OPENCODE_PROVIDER, nativeId: prompted, strength: "weak" as const },
        ordinal: 1,
        status: "completed" as const,
        startedAt: now,
        completedAt: now,
      };
      const terminal = yield* terminalOf(runtime).pipe(Effect.forkScoped);
      const rollback = yield* runtime
        .rollbackThread({
          providerThread: thread,
          target: {
            type: "thread_start",
            checkpointId: CheckpointId.make("checkpoint:start"),
            appRunOrdinal: 0,
          },
          providerThreadTurns: [earlier],
        })
        .pipe(Effect.forkScoped);
      yield* Effect.yieldNow;
      yield* runtime.startTurn({ ...turnInput(thread), providerTurnOrdinal: 1 });
      yield* Fiber.join(rollback);
      assert.equal((yield* Fiber.join(terminal))?.status, "completed");
    }),
  );

  it.effect.each([
    ["reverts a session not loaded yet at the first recorded turn after the target", false],
  ] as const)("%s", ([, running]) =>
    Effect.gen(function* () {
      const first = `msg_t3_turn_${SESSION}:attempt:first`;
      const second = `msg_t3_turn_${SESSION}:attempt:second`;
      const runtime = yield* openCode2ReplayRuntime([
        ...opening,
        out("session.active"),
        reply("session.active", { data: running ? { [SESSION]: { type: "running" } } : {} }),
        ...(running
          ? []
          : [
              out("session.get", { sessionID: SESSION }),
              replyData("session.get", sessionInfo()),
              ...noOpenRequests,
              ...messageGet(second),
              out("session.revert.stage", {
                sessionID: SESSION,
                messageID: second,
                files: false,
              }),
              replyData("session.revert.stage", { messageID: second, files: [] }),
              out("session.revert.commit", { sessionID: SESSION }),
              reply("session.revert.commit", null),
              ...newestUserMessage(first),
            ]),
      ]);
      const thread = providerThread(yield* DateTime.now);
      const now = yield* DateTime.now;
      const recorded = (key: string, ordinal: number, nativeId: string) => ({
        id: ProviderTurnId.make(`provider-turn:${key}`),
        providerThreadId: thread.id,
        nodeId: NodeId.make(`node:${key}`),
        runAttemptId: RunAttemptId.make(`attempt:${key}`),
        nativeTurnRef: { driver: OPENCODE_PROVIDER, nativeId, strength: "weak" as const },
        ordinal,
        status: "completed" as const,
        startedAt: now,
        completedAt: now,
      });
      const kept = recorded("first", 1, first);
      const rollback = yield* runtime
        .rollbackThread({
          providerThread: thread,
          target: {
            type: "provider_turn",
            checkpointId: CheckpointId.make("checkpoint:first"),
            appRunOrdinal: 1,
            providerTurn: kept,
          },
          providerThreadTurns: [kept, recorded("second", 2, second)],
        })
        .pipe(Effect.exit);
      if (running) {
        const error = Exit.isFailure(rollback) ? Cause.squash(rollback.cause) : undefined;
        assert.equal(
          (error as { _tag?: string } | undefined)?._tag,
          "ProviderAdapterProtocolError",
        );
      } else {
        assert.isTrue(Exit.isSuccess(rollback));
      }
    }),
  );

  // regression: #24549 a Stop whose interrupted event never arrives blocked the next fork
  it.effect("forks a stopped session whose interrupted event never arrived", () =>
    Effect.gen(function* () {
      const FORK = "ses_f1484db83ffeLGtrRCFimo1H0e";
      const { runtime, thread } = yield* resumed([
        out("session.prompt", { sessionID: SESSION, text: "<any>" }),
        promptAccepted,
        event("session.execution.started", { sessionID: SESSION }),
        out("session.interrupt", { sessionID: SESSION }),
        reply("session.interrupt", { interrupted: true }),
        out("session.active"),
        reply("session.active", { data: {} }),
        out("session.fork", { sessionID: SESSION }),
        replyData("session.fork", sessionInfo({ id: FORK })),
        out("session.update", { sessionID: FORK, permissions: "<any>" }),
        reply("session.update", null),
        out("session.active"),
        reply("session.active", { data: {} }),
        out("session.prompt", { sessionID: SESSION, text: "<any>" }),
        promptAccepted,
        event("session.execution.interrupted", { sessionID: SESSION }),
        event("session.execution.started", { sessionID: SESSION }),
        event("session.execution.failed", {
          sessionID: SESSION,
          error: { type: "provider", message: "second turn failed" },
        }),
      ]);
      const ended = yield* terminals(runtime, 2);
      yield* runtime.startTurn(turnInput(thread));
      yield* runtime.interruptTurn({
        providerThread: thread,
        providerTurnId: yield* providerTurnId,
      });
      const forked = yield* runtime.forkThread({
        sourceProviderThread: thread,
        targetThreadId: ThreadId.make("thread:opencode2-adapter:fork"),
      });
      assert.equal(forked.nativeThreadRef?.nativeId, FORK);
      // The lost end arriving late must not finish the source's next turn.
      yield* runtime.startTurn(secondTurn(thread));
      const [first, second] = yield* Fiber.join(ended);
      assert.equal(first?.status, "interrupted");
      assert.equal(second?.failure?.message, "second turn failed");
    }),
  );

  it.effect("moves a fork into its target thread's worktree before the first prompt", () =>
    Effect.gen(function* () {
      const FORK = "ses_f1484db83ffeLGtrRCFimo1H0e";
      const target = "/work/opencode2-fork-target";
      const { runtime, thread } = yield* resumed([
        out("session.fork", { sessionID: SESSION }),
        replyData("session.fork", sessionInfo({ id: FORK })),
        out("session.update", {
          sessionID: FORK,
          permissions: [
            { action: "*", resource: "*", effect: "allow" },
            { action: "t3-code-*", resource: "*", effect: "deny" },
            { action: "t3-code-7c81f4ba96860743_*", resource: "*", effect: "allow" },
            { action: "t3u-*", resource: "*", effect: "deny" },
          ],
        }),
        reply("session.update", null),
        // OpenCode makes the fork where its source runs; the target thread runs elsewhere.
        out("session.move", { sessionID: FORK, directory: target }),
        reply("session.move", null),
      ]);
      const forked = yield* runtime.forkThread({
        sourceProviderThread: thread,
        targetThreadId: ThreadId.make("thread:opencode2-adapter:fork"),
        runtimePolicy: { ...policy(), cwd: target },
      });
      assert.equal(forked.nativeThreadRef?.nativeId, FORK);
    }),
  );

  const continued = (after: ReadonlyArray<ProviderReplayEntry>, external?: string) =>
    Effect.gen(function* () {
      const offers: Array<ProviderContinuationRequests.ProviderContinuationRequest> = [];
      const offered = yield* Deferred.make<void>();
      const { runtime, thread } = yield* resumed([
        ...backgroundLaunch(CHILD),
        event("session.execution.succeeded", { sessionID: SESSION }),
        event("session.execution.succeeded", { sessionID: CHILD }),
        ...(external === undefined
          ? []
          : [
              event("session.inbox.enqueued", {
                inboxID: external,
                sessionID: SESSION,
                item: { type: "user", payload: { text: "qwe!", files: [] }, delivery: "steer" },
              }),
            ]),
        event("session.inbox.enqueued", {
          inboxID: "msg_report",
          sessionID: SESSION,
          item: {
            type: "synthetic",
            payload: {
              text: CONTINUED_REPORT,
              description: "Sleep",
              metadata: {
                source: "subagent",
                childID: CHILD,
                agent: "General",
                state: "completed",
              },
            },
            delivery: "steer",
          },
        }),
        event("session.execution.started", { sessionID: SESSION }),
        ...(external === undefined
          ? []
          : [event("session.inbox.delivered", { sessionID: SESSION, inboxID: external })]),
        event("session.inbox.delivered", { sessionID: SESSION, inboxID: "msg_report" }),
        event("session.text.ended", {
          sessionID: SESSION,
          assistantMessageID: "msg_followup",
          ordinal: 0,
          text: "CHILD_OK",
        }),
        event("session.execution.succeeded", { sessionID: SESSION }),
        ...after,
      ]).pipe(
        Effect.provideService(ProviderContinuationRequests.ProviderContinuationRequests, {
          offer: (request) =>
            Effect.sync(() => void offers.push(request)).pipe(
              Effect.andThen(Deferred.succeed(offered, undefined)),
              Effect.asVoid,
            ),
          take: Effect.never,
        }),
      );
      const turns: Array<OrchestrationV2ProviderTurn> = [];
      const bothEnded = yield* Deferred.make<void>();
      yield* runtime.events.pipe(
        Stream.tap((event) =>
          Effect.gen(function* () {
            if (event.type === "provider_turn.updated" && event.providerTurn.status !== "running") {
              turns.push(event.providerTurn);
              if (turns.length === 2) yield* Deferred.succeed(bothEnded, undefined);
            }
          }),
        ),
        Stream.runDrain,
        Effect.forkScoped,
      );
      yield* runtime.startTurn(withLineage(thread));
      yield* Deferred.await(offered);
      yield* runtime.startTurn(continuationTurn(thread, offers[0]!));
      yield* Deferred.await(bothEnded);
      const [first, second] = turns;
      return { runtime, thread, first: first!, second: second! };
    });
  const CONTINUED_REPORT = `<subagent sessionID="${CHILD}" state="completed" description="Sleep">\nCHILD_OK\n</subagent>`;

  const continuedHistory = {
    data: [
      { id: "msg_report", time: { created: 2 }, text: CONTINUED_REPORT, type: "synthetic" },
      { id: PROMPT_ID, time: { created: 1 }, text: "hi", type: "user" },
    ],
    cursor: {},
  };

  it.effect("forks before a continuation's report, so the fork leaves out its answer", () =>
    Effect.gen(function* () {
      const FORK = "ses_f1484db83ffeLGtrRCFimo1H0e";
      const { runtime, thread, first, second } = yield* continued([
        out("message.list", { sessionID: SESSION, limit: "100", type: "user" }),
        reply("message.list", { data: [continuedHistory.data[1]], cursor: {} }),
        out("message.list", { sessionID: SESSION, limit: "100", type: "synthetic" }),
        reply("message.list", {
          data: [
            { id: "msg_later_report", time: { created: 3 }, text: "later", type: "synthetic" },
          ],
          cursor: { next: "synthetic-page-2" },
        }),
        out("message.list", {
          sessionID: SESSION,
          limit: "100",
          type: "synthetic",
          cursor: "synthetic-page-2",
        }),
        reply("message.list", { data: [continuedHistory.data[0]], cursor: {} }),
        out("session.fork", { sessionID: SESSION, before: "msg_report" }),
        replyData("session.fork", sessionInfo({ id: FORK })),
        out("session.update", { sessionID: FORK, permissions: "<any>" }),
        reply("session.update", null),
      ]);
      const forked = yield* runtime.forkThread({
        sourceProviderThread: thread,
        targetThreadId: ThreadId.make("thread:opencode2-adapter:fork"),
        providerTurnId: first.id,
        sourceProviderTurns: [first, second],
      });
      assert.equal(forked.nativeThreadRef?.nativeId, FORK);
    }),
  );

  it.effect(
    "reverts OpenCode at another client's prompt queued before a continuation's report",
    () =>
      Effect.gen(function* () {
        const { runtime, thread, first, second } = yield* continued(
          [
            ...messageGet("msg_external"),
            out("session.revert.stage", {
              sessionID: SESSION,
              messageID: "msg_external",
              files: false,
            }),
            replyData("session.revert.stage", { messageID: "msg_external", files: [] }),
            out("session.revert.commit", { sessionID: SESSION }),
            reply("session.revert.commit", null),
            ...newestUserMessage(PROMPT_ID),
          ],
          "msg_external",
        );
        yield* runtime.rollbackThread({
          providerThread: thread,
          target: {
            type: "provider_turn",
            checkpointId: CheckpointId.make("checkpoint:first"),
            appRunOrdinal: 1,
            providerTurn: first,
          },
          providerThreadTurns: [first, second],
        });
      }),
  );

  it.effect("replays only its own background reply into a continuation turn", () =>
    Effect.gen(function* () {
      const CHILD_B = "ses_f1485c529ffeBBBBBBBBBBBBBB";
      const toolB = { sessionID: SESSION, assistantMessageID: "msg_assistant", id: "call-b" };
      const report = (inboxID: string, child: string, text: string) =>
        event("session.inbox.enqueued", {
          inboxID,
          sessionID: SESSION,
          item: {
            type: "synthetic",
            payload: {
              text: `<subagent sessionID="${child}" state="completed" description="Sleep">\n${text}\n</subagent>`,
              description: "Sleep",
              metadata: {
                source: "subagent",
                childID: child,
                agent: "General",
                state: "completed",
              },
            },
            delivery: "steer",
          },
        });
      const reply = (assistantMessageID: string, text: string) =>
        event("session.text.ended", { sessionID: SESSION, assistantMessageID, ordinal: 0, text });
      const offers: Array<ProviderContinuationRequests.ProviderContinuationRequest> = [];
      const bothOffered = yield* Deferred.make<void>();
      const { runtime, thread } = yield* resumed([
        ...backgroundLaunch(CHILD),
        event("session.tool.input.started", { ...toolB, name: "subagent" }),
        event("session.tool.called", {
          ...toolB,
          name: "subagent",
          input: { description: "Sleep", prompt: "sleep", background: true },
          executed: false,
        }),
        event("session.created", { ...childCreated(CHILD_B), sessionID: CHILD_B }),
        event("session.tool.progress", {
          ...toolB,
          metadata: { sessionID: CHILD_B, status: "running" },
        }),
        event("session.execution.succeeded", { sessionID: SESSION }),
        event("session.execution.succeeded", { sessionID: CHILD }),
        report("msg_report_a", CHILD, "A_OK"),
        event("session.execution.started", { sessionID: SESSION }),
        event("session.inbox.delivered", { sessionID: SESSION, inboxID: "msg_report_a" }),
        reply("msg_reply_a", "REPLY_A"),
        event("session.execution.succeeded", { sessionID: SESSION }),
        event("session.execution.succeeded", { sessionID: CHILD_B }),
        report("msg_report_b", CHILD_B, "B_OK"),
        event("session.execution.started", { sessionID: SESSION }),
        event("session.inbox.delivered", { sessionID: SESSION, inboxID: "msg_report_b" }),
        reply("msg_reply_b", "REPLY_B"),
        event("session.execution.succeeded", { sessionID: SESSION }),
      ]).pipe(
        Effect.provideService(ProviderContinuationRequests.ProviderContinuationRequests, {
          offer: (request) =>
            Effect.suspend(() =>
              offers.push(request) === 2
                ? Deferred.succeed(bothOffered, undefined).pipe(Effect.asVoid)
                : Effect.void,
            ),
          take: Effect.never,
        }),
      );
      const collected: Array<ProviderAdapter.ProviderAdapterV2Event> = [];
      const ended = yield* Deferred.make<void>();
      yield* runtime.events.pipe(
        Stream.tap((event) =>
          Effect.gen(function* () {
            collected.push(event);
            if (collected.filter((entry) => entry.type === "turn.terminal").length === 2) {
              yield* Deferred.succeed(ended, undefined);
            }
          }),
        ),
        Stream.runDrain,
        Effect.forkScoped,
      );
      yield* runtime.startTurn(withLineage(thread));
      yield* Deferred.await(bothOffered);
      yield* runtime.startTurn(continuationTurn(thread, offers[1]!, "wake-b"));
      yield* Deferred.await(ended);
      const continuationId = (yield* IdAllocator.IdAllocatorV2).derive.providerTurn({
        driver: OPENCODE_PROVIDER,
        nativeTurnId: `${SESSION}:attempt:attempt:opencode2-adapter:wake-b`,
      });
      assert.deepEqual(
        collected.flatMap((event) =>
          event.type === "turn_item.updated" &&
          event.turnItem.type === "assistant_message" &&
          event.turnItem.providerTurnId === continuationId
            ? [event.turnItem.text]
            : [],
        ),
        ["REPLY_B"],
      );
      assert.isFalse(yield* runtime.hasPendingBackgroundWork!);
    }).pipe(Effect.scoped, Effect.provide(IdAllocator.layer)),
  );

  it.effect("shows a second prompt another client sent while its continuation was pending", () =>
    Effect.gen(function* () {
      const offers: Array<ProviderContinuationRequests.ProviderContinuationRequest> = [];
      const prompt = (inboxID: string, text: string) =>
        event("session.inbox.enqueued", {
          inboxID,
          sessionID: SESSION,
          item: { type: "user", payload: { text, files: [] }, delivery: "steer" },
        });
      // T3's own prompt can be admitted after a failed submit ended its turn.
      const late = `msg_t3_turn_${SESSION}:attempt:late`;
      const { runtime, thread } = yield* resumed([
        prompt(late, "mine"),
        prompt("msg_external_a", "first?"),
        event("session.execution.started", { sessionID: SESSION }),
        event("session.inbox.delivered", { sessionID: SESSION, inboxID: late }),
        event("session.inbox.delivered", { sessionID: SESSION, inboxID: "msg_external_a" }),
        prompt("msg_external_b", "second?"),
        event("session.inbox.delivered", { sessionID: SESSION, inboxID: "msg_external_b" }),
        event("session.text.ended", {
          sessionID: SESSION,
          assistantMessageID: "msg_external_reply",
          ordinal: 0,
          text: "Both!",
        }),
        event("session.execution.succeeded", { sessionID: SESSION }),
        // Handled only after the wake above has buffered everything before it.
        event("session.model.selected", {
          sessionID: SESSION,
          model: { id: "buffered", providerID: "opencode" },
        }),
      ]).pipe(
        Effect.provideService(ProviderContinuationRequests.ProviderContinuationRequests, {
          offer: (request) => Effect.sync(() => void offers.push(request)),
          take: Effect.never,
        }),
      );
      const collected: Array<ProviderAdapter.ProviderAdapterV2Event> = [];
      const buffered = yield* Deferred.make<void>();
      const ended = yield* Deferred.make<void>();
      yield* runtime.events.pipe(
        Stream.tap((event) =>
          Effect.gen(function* () {
            collected.push(event);
            if (
              event.type === "provider_thread.updated" &&
              event.providerThread.nativeMetadata?.modelSelection?.model === "opencode/buffered"
            ) {
              yield* Deferred.succeed(buffered, undefined);
            }
            if (event.type === "turn.terminal") yield* Deferred.succeed(ended, undefined);
          }),
        ),
        Stream.runDrain,
        Effect.forkScoped,
      );
      yield* Deferred.await(buffered);
      yield* runtime.startTurn(continuationTurn(thread, offers[0]!));
      yield* Deferred.await(ended);
      assert.deepEqual(
        collected.flatMap((event) =>
          event.type === "turn_item.updated" &&
          (event.turnItem.type === "user_message" || event.turnItem.type === "assistant_message")
            ? [`${event.turnItem.type}: ${event.turnItem.text}`]
            : [],
        ),
        ["user_message: first?", "user_message: second?", "assistant_message: Both!"],
      );
      assert.deepEqual(
        [
          ...new Set(
            collected.flatMap((event) =>
              event.type === "message.updated"
                ? [`${event.message.role}: ${event.message.text}`]
                : [],
            ),
          ),
        ],
        ["user: first?", "user: second?", "assistant: Both!"],
      );
    }),
  );

  it.effect("shows a question asked while OpenCode wakes for a background reply", () =>
    Effect.gen(function* () {
      const OTHER = "ses_other00000000000000000000";
      const gate = makeProviderReplayGate(["continued"]);
      const offered =
        yield* Deferred.make<ProviderContinuationRequests.ProviderContinuationRequest>();
      const { runtime, thread } = yield* resumed(
        [
          out("session.get", { sessionID: OTHER }),
          replyData("session.get", sessionInfo({ id: OTHER })),
          out("permission.list", { sessionID: OTHER }),
          replyData("permission.list", []),
          out("session.form.list", { sessionID: OTHER }),
          replyData("session.form.list", []),
          ...backgroundLaunch(CHILD),
          event("session.execution.succeeded", { sessionID: SESSION }),
          event("session.execution.succeeded", { sessionID: CHILD }),
          childReport("msg_report", "CHILD_OK"),
          event("session.execution.started", { sessionID: SESSION }),
          event("session.inbox.delivered", { sessionID: SESSION, inboxID: "msg_report" }),
          event("form.created", { form: colorForm }),
          // Handled after the form, so its update proves the form reached the adapter.
          event("session.model.selected", {
            sessionID: OTHER,
            model: { providerID: "opencode", id: "big-pickle", variant: "none" },
          }),
          // Released once the continuation started, so its update follows the replay.
          event(
            "session.model.selected",
            {
              sessionID: OTHER,
              model: { providerID: "opencode", id: "big-pickle", variant: "thinking" },
            },
            "continued",
          ),
          out("session.form.reply", {
            sessionID: SESSION,
            formID: colorForm.id,
            answer: { q0: "Red" },
          }),
          reply("session.form.reply", null),
          event("session.execution.succeeded", { sessionID: SESSION }),
        ],
        { replayGate: gate },
      ).pipe(
        Effect.provideService(ProviderContinuationRequests.ProviderContinuationRequests, {
          offer: (request) => Deferred.succeed(offered, request).pipe(Effect.asVoid),
          take: Effect.never,
        }),
      );
      yield* runtime.resumeThread({
        providerThread: {
          ...thread,
          id: ProviderThreadId.make("provider-thread:opencode2-adapter:other"),
          nativeThreadRef: { driver: OPENCODE_PROVIDER, nativeId: OTHER, strength: "strong" },
        },
        threadId,
        modelSelection: bigPickle,
        runtimePolicy: policy(),
      });
      const collected: Array<ProviderAdapter.ProviderAdapterV2Event> = [];
      const formSeen = yield* Deferred.make<void>();
      const replayed = yield* Deferred.make<void>();
      const ended = yield* Deferred.make<void>();
      const otherVariant = (event: ProviderAdapter.ProviderAdapterV2Event) =>
        event.type === "provider_thread.updated" &&
        event.providerThread.nativeThreadRef?.nativeId === OTHER
          ? event.providerThread.nativeMetadata?.modelSelection?.options?.[0]?.value
          : undefined;
      yield* runtime.events.pipe(
        Stream.tap((event) =>
          Effect.gen(function* () {
            collected.push(event);
            if (otherVariant(event) === "none") yield* Deferred.succeed(formSeen, undefined);
            if (otherVariant(event) === "thinking") yield* Deferred.succeed(replayed, undefined);
            if (collected.filter((entry) => entry.type === "turn.terminal").length === 2) {
              yield* Deferred.succeed(ended, undefined);
            }
          }),
        ),
        Stream.runDrain,
        Effect.forkScoped,
      );
      yield* runtime.startTurn(withLineage(thread));
      const offer = yield* Deferred.await(offered);
      yield* Deferred.await(formSeen);
      yield* runtime.startTurn(continuationTurn(thread, offer));
      gate.release("continued");
      yield* Deferred.await(replayed);
      const requests = collected.flatMap((event) =>
        event.type === "runtime_request.updated" && event.runtimeRequest.status === "pending"
          ? [event.runtimeRequest]
          : [],
      );
      assert.deepEqual(
        requests.map((request) => request.nativeRequestRef?.nativeId),
        [colorForm.id],
      );
      yield* runtime.respondToRuntimeRequest({
        requestId: requests[0]!.id,
        answers: { q0: "Red" },
      });
      yield* Deferred.await(ended);
      const last = collected.findLast((event) => event.type === "turn.terminal");
      assert.equal(last?.type === "turn.terminal" ? last.status : undefined, "completed");
    }),
  );

  it.effect("ends a follow-up turn a steer joined exactly once", () =>
    Effect.gen(function* () {
      const reportText = `<subagent sessionID="${CHILD}" state="completed" description="Sleep">\nCHILD_OK\n</subagent>`;
      const steerId = `msg_t3_steer_${SESSION}:message:opencode2-adapter:steer`;
      const offers: Array<ProviderContinuationRequests.ProviderContinuationRequest> = [];
      const offered = yield* Deferred.make<void>();
      const { runtime, thread } = yield* resumed([
        ...backgroundLaunch(CHILD),
        event("session.execution.succeeded", { sessionID: SESSION }),
        event("session.execution.succeeded", { sessionID: CHILD }),
        event("session.inbox.enqueued", {
          inboxID: "msg_report",
          sessionID: SESSION,
          item: {
            type: "synthetic",
            payload: {
              text: reportText,
              description: "Sleep",
              metadata: {
                source: "subagent",
                childID: CHILD,
                agent: "General",
                state: "completed",
              },
            },
            delivery: "steer",
          },
        }),
        event("session.execution.started", { sessionID: SESSION }),
        event("session.inbox.delivered", { sessionID: SESSION, inboxID: "msg_report" }),
        out("session.prompt", {
          sessionID: SESSION,
          id: steerId,
          text: "<any>",
          delivery: "steer",
        }),
        replyData("session.prompt", {
          id: steerId,
          sessionID: SESSION,
          time: { created: 1790656601500 },
          type: "user",
          payload: { text: "Also say STEERED." },
          delivery: "steer",
        }),
        event("session.inbox.delivered", { sessionID: SESSION, inboxID: steerId }),
        event("session.text.ended", {
          sessionID: SESSION,
          assistantMessageID: "msg_followup",
          ordinal: 0,
          text: "CHILD_OK STEERED",
        }),
        event("session.execution.succeeded", { sessionID: SESSION }),
      ]).pipe(
        Effect.provideService(ProviderContinuationRequests.ProviderContinuationRequests, {
          offer: (request) =>
            Effect.sync(() => void offers.push(request)).pipe(
              Effect.andThen(Deferred.succeed(offered, undefined)),
              Effect.asVoid,
            ),
          take: Effect.never,
        }),
      );
      const terminals: Array<string> = [];
      const followUpEnded = yield* Deferred.make<void>();
      yield* runtime.events.pipe(
        Stream.tap((event) =>
          Effect.gen(function* () {
            if (event.type !== "turn.terminal") return;
            terminals.push(event.status);
            if (terminals.length === 2) yield* Deferred.succeed(followUpEnded, undefined);
          }),
        ),
        Stream.runDrain,
        Effect.forkScoped,
      );
      yield* runtime.startTurn(withLineage(thread));
      yield* Deferred.await(offered);
      const followUp = continuationTurn(thread, offers[0]!);
      yield* runtime.startTurn(followUp);
      const followUpTurnId = (yield* IdAllocator.IdAllocatorV2).derive.providerTurn({
        driver: OPENCODE_PROVIDER,
        nativeTurnId: `${SESSION}:attempt:attempt:opencode2-adapter:wake`,
      });
      yield* runtime.steerTurn({
        threadId,
        runId: followUp.runId,
        providerThread: thread,
        providerTurnId: followUpTurnId,
        message: {
          ...turnInput(thread).message,
          messageId: MessageId.make("message:opencode2-adapter:steer"),
          text: "Also say STEERED.",
        },
      });
      yield* Deferred.await(followUpEnded);
      yield* Effect.yieldNow;
      assert.deepEqual(terminals, ["completed", "completed"]);
      assert.lengthOf(offers, 1);
    }).pipe(Effect.scoped, Effect.provide(IdAllocator.layer)),
  );
  it.effect.each(["Write proof.txt"])(
    "preserves older OpenCode goal command execution for /goal %s",
    (control) =>
      Effect.gen(function* () {
        const { runtime, thread } = yield* resumed(
          [
            out("command.list", "<any>"),
            reply("command.list", { location: { directory: WORK }, data: [{ name: "goal" }] }),
            out("message.list", { sessionID: SESSION, order: "desc", limit: "1" }),
            reply("message.list", { data: [], cursor: {} }),
            out("session.command", { sessionID: SESSION, name: "goal", text: control }),
            reply("session.command", null),
            out("session.active"),
            replyData("session.active", { [SESSION]: { type: "running" } }),
            event("session.text.ended", {
              sessionID: SESSION,
              assistantMessageID: "msg_legacy_goal",
              ordinal: 0,
              text: "Legacy command finished",
            }),
            event("session.execution.succeeded", { sessionID: SESSION }),
          ],
          { goal: { objective: "Saved before downgrade", status: "active" } },
        );
        assert.isFalse(runtime.providerSession.capabilities.turns.supportsNativeGoals);
        const events = yield* runtime.events.pipe(
          Stream.takeUntil((e) => e.type === "turn.terminal"),
          Stream.runCollect,
          Effect.forkScoped,
        );
        const input = turnInput(thread);
        yield* runtime.startTurn({
          ...input,
          message: { ...input.message, text: `/goal ${control}`.trim() },
        });
        const collected = yield* Fiber.join(events);
        assert.isTrue(
          collected.some(
            (e) =>
              e.type === "turn_item.updated" &&
              e.turnItem.type === "assistant_message" &&
              e.turnItem.text === "Legacy command finished",
          ),
        );
        assert.deepInclude(collected.at(-1), { type: "turn.terminal", status: "completed" });
      }),
  );

  it.effect("reads an existing OpenCode 2.2.5 goal when resuming a session", () =>
    Effect.gen(function* () {
      const runtime = yield* openCode2ReplayRuntime(
        [
          ...opening,
          out("session.get", { sessionID: SESSION }),
          replyData("session.get", sessionInfo()),
          ...noOpenRequests,
          out("rpc.call", {
            rpcID: "opencode.goal",
            method: "get",
            "location[directory]": WORK,
            input: { sessionID: SESSION },
          }),
          reply("rpc.call", { output: nativeGoal("paused") }),
          ...emptyShellInventory,
        ],
        { version: "2.2.5" },
      );
      assert.isTrue(runtime.providerSession.capabilities.turns.supportsNativeGoals);
      const thread = yield* runtime.resumeThread({
        providerThread: providerThread(yield* DateTime.now),
        threadId,
        modelSelection: bigPickle,
        runtimePolicy: policy(),
      });
      assert.deepEqual(thread.goal, {
        objective: "Write proof.txt",
        status: "paused",
        checks: 2,
        lastCheck: "Checked proof.txt",
      });
    }),
  );

  it.effect.each([
    { status: "complete", reconnect: false, silent: false },
    { status: "paused", reconnect: false, silent: false },
  ] as const)(
    "keeps an OpenCode goal turn open until $status, with reconnect $reconnect and silent $silent",
    ({ status, reconnect, silent }) =>
      Effect.gen(function* () {
        const recovered = reconnected({ [SESSION]: { type: "running" } });
        const { runtime, thread } = yield* resumed(
          [
            out("command.list", "<any>"),
            reply("command.list", { location: { directory: WORK }, data: [{ name: "goal" }] }),
            out("message.list", { sessionID: SESSION, order: "desc", limit: "1" }),
            reply("message.list", { data: [], cursor: {} }),
            out("session.command", { sessionID: SESSION, name: "goal", text: "Write proof.txt" }),
            reply("session.command", null),
            out("session.active"),
            replyData("session.active", { [SESSION]: { type: "running" } }),
            event("rpc.opencode.goal.changed", { sessionID: SESSION, goal: nativeGoal("active") }),
            event("session.execution.succeeded", { sessionID: SESSION }),
            out("rpc.call", "<any>"),
            reply("rpc.call", { output: nativeGoal(silent ? status : "active") }),
            ...(status === "complete"
              ? reconnect
                ? [
                    ...recovered.slice(0, 2),
                    out("rpc.call", "<any>"),
                    reply("rpc.call", { output: nativeGoal("active") }),
                    ...emptyShellInventory,
                    ...recovered.slice(2),
                    ...noOpenRequests,
                  ]
                : [event("session.execution.started", { sessionID: SESSION })]
              : []),
            ...(silent
              ? []
              : [
                  event("rpc.opencode.goal.changed", {
                    sessionID: SESSION,
                    goal: nativeGoal(status),
                  }),
                ]),
            ...(status === "complete"
              ? [
                  event("session.text.ended", {
                    sessionID: SESSION,
                    assistantMessageID: "msg_goal_final",
                    ordinal: 0,
                    text: "Final goal output",
                  }),
                  event("session.execution.succeeded", { sessionID: SESSION }),
                ]
              : []),
          ],
          { version: "2.2.5" },
        );
        const events = yield* runtime.events.pipe(
          Stream.takeUntil((e) => e.type === "turn.terminal"),
          Stream.runCollect,
          Effect.forkScoped,
        );
        const input = turnInput(thread);
        yield* runtime.startTurn({
          ...input,
          message: { ...input.message, text: "/goal Write proof.txt" },
        });
        const collected = yield* Fiber.join(events);
        const goals = collected.flatMap((e) =>
          e.type === "provider_thread.updated" && e.providerThread.goal
            ? [e.providerThread.goal]
            : [],
        );
        assert.includeDeepMembers(goals, [
          {
            objective: "Write proof.txt",
            status: "active",
            checks: 2,
            lastCheck: "Checked proof.txt",
          },
          {
            objective: "Write proof.txt",
            status,
            checks: 2,
            lastCheck: "Checked proof.txt",
          },
        ]);
        if (status === "complete")
          assert.isTrue(
            collected.some(
              (e) =>
                e.type === "turn_item.updated" &&
                e.turnItem.type === "assistant_message" &&
                e.turnItem.text === "Final goal output",
            ),
          );
        assert.deepInclude(collected.at(-1), { type: "turn.terminal", status: "completed" });
      }),
  );

  it.effect.each(["show", "pause", "clear"] as const)(
    "settles OpenCode /goal %s without waiting for an execution",
    (control) =>
      Effect.gen(function* () {
        const goal = control === "clear" ? null : nativeGoal("paused");
        const { runtime, thread } = yield* resumed(
          control === "show"
            ? [out("rpc.call", "<any>"), reply("rpc.call", { output: goal })]
            : [
                out("command.list", "<any>"),
                reply("command.list", { location: { directory: WORK }, data: [{ name: "goal" }] }),
                out("message.list", { sessionID: SESSION, order: "desc", limit: "1" }),
                reply("message.list", { data: [], cursor: {} }),
                out("session.command", { sessionID: SESSION, name: "goal", text: control }),
                event("rpc.opencode.goal.changed", { sessionID: SESSION, goal }),
                reply("session.command", null),
              ],
          { version: "2.2.5" },
        );
        const events = yield* runtime.events.pipe(
          Stream.takeUntil((e) => e.type === "turn.terminal"),
          Stream.runCollect,
          Effect.forkScoped,
        );
        const input = turnInput(thread);
        yield* runtime.startTurn({
          ...input,
          message: { ...input.message, text: control === "show" ? "/goal" : `/goal ${control}` },
        });
        const collected = yield* Fiber.join(events);
        const updated = collected.findLast((e) => e.type === "provider_thread.updated");
        assert.equal(
          updated?.type === "provider_thread.updated"
            ? (updated.providerThread.goal?.status ?? null)
            : undefined,
          goal?.status ?? null,
        );
        assert.deepInclude(collected.at(-1), { type: "turn.terminal", status: "completed" });
      }),
  );
});

const providerTurnId = Effect.gen(function* () {
  const ids = yield* IdAllocator.IdAllocatorV2;
  return ids.derive.providerTurn({
    driver: OPENCODE_PROVIDER,
    nativeTurnId: `${SESSION}:attempt:attempt:opencode2-adapter`,
  });
}).pipe(Effect.provide(IdAllocator.layer));
