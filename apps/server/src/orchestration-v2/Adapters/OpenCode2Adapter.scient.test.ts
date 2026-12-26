/**
 * Scient-only OpenCode 2 adapter behaviour: native prompt boundaries Scient owns, forks cut at a
 * confirmed boundary, Extensions connectors beside the thread's own MCP server, and pooled
 * native projects.
 */
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Expected connector names are computed synchronously, independent of the adapter's own hashing.
import * as NodeCrypto from "node:crypto";
import { assert, describe, it } from "@effect/vitest";
import { ConnectorId } from "@t3tools/contracts/scient/extensions";
import {
  ContextHandoffId,
  NodeId,
  RunAttemptId,
  RunId,
  EnvironmentId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type {
  OrchestrationV2ProviderThread,
  OrchestrationV2ProviderTurn,
  ProviderReplayEntry,
} from "@t3tools/contracts/orchestrationV2";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import type {
  McpConnectorRegistrationReporter,
  McpProviderSessionConnector,
} from "@t3tools/provider-core/server/mcpSession";
import { OPENCODE_PROVIDER } from "@t3tools/provider-opencode/testing";
import * as AdapterHarness from "@t3tools/provider-testing/adapterHarness";
import { makeProviderReplayGate } from "@t3tools/provider-testing/replayGate";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as TestClock from "effect/testing/TestClock";

import * as ConnectorSessionDelivery from "../../scient/extensions/ConnectorSessionDelivery.ts";
import * as ExtensionDeliveryReceipts from "../../scient/extensions/ExtensionDeliveryReceipts.ts";
import { ExtensionDeliveryReceipts as ExtensionDeliveryReceiptsTag } from "../../scient/extensions/ExtensionsServices.ts";
import { openCode2ReplayAdapter } from "./OpenCode2Adapter.testkit.ts";

const SESSION = "ses_f148ca2deffeJcwCnRQtb0YFNX";
const WORK = "/work/opencode2";
const TITLE = "Prime check";
const PROMPT_ID = "msg_0eb735d41001NJee1EvVePJAK5";
const instanceId = ProviderInstanceId.make("opencode");
const threadId = ThreadId.make("thread:opencode2-adapter");
const providerSessionId = ProviderSessionId.make("provider-session:opencode2-adapter");
const turnNativeId = (n: number, sentAt: DateTime.Utc) =>
  `msg_t3_turn_${SESSION}:attempt:${threadId}:${n}:${DateTime.toEpochMillis(sentAt)}`;
const bigPickle: ModelSelection = { instanceId, model: "opencode/big-pickle" };
const defaultModel = { id: "big-pickle", providerID: "opencode", variant: "default" };
const testLayer = AdapterHarness.testLayer();

const policy = (runtimeMode: "full-access" | "approval-required" = "full-access", cwd = WORK) => ({
  runtimeMode,
  interactionMode: "default" as const,
  cwd,
});
const rule = (action: string, resource: string, effect: "allow" | "ask" | "deny") => ({
  action,
  resource,
  effect,
});
const out = (type: string, input?: unknown): ProviderReplayEntry => ({
  type: "expect_outbound",
  frame: input === undefined ? { type } : { type, input },
});
const reply = (operation: string, data: unknown): ProviderReplayEntry => ({
  type: "emit_inbound",
  frame: { type: "sdk.response", operation, data },
});
const req = (op: string, input?: unknown, res: unknown = null) => [out(op, input), reply(op, res)];
const reqData = (op: string, input: unknown, data: unknown) => req(op, input, { data });
const ev = (
  type: string,
  data: Record<string, unknown>,
): Extract<ProviderReplayEntry, { type: "emit_inbound" }> => ({
  type: "emit_inbound",
  frame: {
    type: "sdk.event",
    event: {
      id: `evt_${type.replaceAll(".", "")}0000`,
      created: 1,
      type,
      data,
      durable: { aggregateID: SESSION, seq: 1, version: 1 },
    },
  },
});

const mcpRules = [
  rule("t3-code-*", "*", "deny"),
  rule("t3-code-c26f2f1fb6fbbcc2_*", "*", "allow"),
  rule("t3u-*", "*", "deny"),
  rule("browser", "*", "deny"),
  // OpenCode's own scheduler stays out of every session.
  rule("automation_create", "*", "deny"),
  rule("automation_update", "*", "deny"),
  rule("automation_pause", "*", "deny"),
  rule("automation_resume", "*", "deny"),
  rule("automation_delete", "*", "deny"),
];
const t3Rules = [rule("*", "*", "allow"), ...mcpRules];
const buildPaths = [
  rule("external_directory", "/home/.local/share/opencode/tool-output/*", "allow"),
];
const supervisedRules = [
  rule("shell", "*", "ask"),
  rule("edit", "*", "ask"),
  rule("external_directory", "*", "ask"),
  ...buildPaths,
  ...mcpRules,
];
const sessionInfo = (ov: Record<string, unknown> = {}) => ({
  id: SESSION,
  title: TITLE,
  permissions: t3Rules,
  projectID: "global",
  model: defaultModel,
  cost: 0,
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  time: { created: 1790656601394, updated: 1790656601394 },
  location: { directory: WORK },
  ...ov,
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
const agentList = {
  location: { directory: WORK },
  data: [
    {
      id: "build",
      name: "Build",
      request: { settings: {}, headers: {}, body: {} },
      description: "Default.",
      mode: "primary",
      hidden: false,
      permissions: [rule("*", "*", "allow"), ...buildPaths],
    },
  ],
};
const promptBody = (ov: Record<string, unknown> = {}) => ({
  id: PROMPT_ID,
  sessionID: SESSION,
  time: { created: 1790656601410 },
  type: "user",
  payload: { text: "hi" },
  delivery: "steer",
  ...ov,
});
/** Naming the prompt id lets the replay confirm the turn's exact native boundary. */
const promptSeq = (withId = true) => [
  out("session.prompt", {
    sessionID: SESSION,
    ...(withId ? { id: PROMPT_ID } : {}),
    text: "<any>",
  }),
  reply("session.prompt", { data: promptBody() }),
];
const execOk = () => ev("session.execution.succeeded", { sessionID: SESSION });
const opening = [out("event.subscribe"), ...req("model.list", "<any>", modelCatalog)];
const openRequests = [
  ...reqData("permission.list", { sessionID: SESSION }, []),
  ...reqData("session.form.list", { sessionID: SESSION }, []),
  ...reqData("session.active", undefined, {}),
];
const dirModels = (dir: string) =>
  req(
    "model.list",
    { "location[directory]": dir },
    { ...modelCatalog, location: { directory: dir } },
  );
/** T3's instructions follow every MCP server the turn adds: its own, then its connectors. */
const withInstructions = (
  entries: ReadonlyArray<ProviderReplayEntry>,
): ReadonlyArray<ProviderReplayEntry> => {
  const first = entries.findIndex(
    (e) =>
      e.type === "expect_outbound" &&
      typeof e.frame === "object" &&
      e.frame !== null &&
      "type" in e.frame &&
      [
        "session.prompt",
        "session.command",
        "session.compact",
        "command.list",
        "skill.list",
        "rpc.call",
      ].includes(String(e.frame.type)),
  );
  const after = entries.findLastIndex(
    (e, i) =>
      i < first &&
      e.type === "emit_inbound" &&
      typeof e.frame === "object" &&
      e.frame !== null &&
      "operation" in e.frame &&
      e.frame.operation === "mcp.add",
  );
  const at = after < 0 ? first : after + 1;
  return first < 0
    ? entries
    : [
        ...entries.slice(0, at),
        ...req("session.instructions.entry.put", {
          sessionID: SESSION,
          key: "t3-code",
          value: "<any>",
        }),
        ...entries.slice(at),
      ];
};
const baseProviderThread = (now: DateTime.Utc): OrchestrationV2ProviderThread => ({
  id: ProviderThreadId.make("provider-thread:opencode2-adapter"),
  driver: OPENCODE_PROVIDER,
  providerInstanceId: instanceId,
  providerSessionId,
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

type ReplayOpts = Parameters<typeof openCode2ReplayAdapter>[1];

const openHarness = Effect.fn("openHarness")(function* (
  entries: ReadonlyArray<ProviderReplayEntry>,
  opts?: ReplayOpts,
) {
  const adapter = yield* openCode2ReplayAdapter(entries, opts);
  return yield* AdapterHarness.open(adapter, {
    threadId,
    providerSessionId,
    modelSelection: bigPickle,
    runtimePolicy: policy(),
  });
});

/** Resumes the recorded native session and expects `entries` after its opening reads. */
const openResumed = Effect.fn("openResumed")(function* (
  entries: ReadonlyArray<ProviderReplayEntry>,
  opts?: ReplayOpts & { readonly supervised?: boolean },
) {
  const harness = yield* openHarness(
    [
      ...opening,
      ...reqData("session.get", { sessionID: SESSION }, sessionInfo()),
      ...openRequests,
      ...withInstructions([
        ...(opts?.supervised
          ? [
              ...req("agent.list", "<any>", agentList),
              ...req("session.update", { sessionID: SESSION, permissions: supervisedRules }),
            ]
          : []),
        ...entries,
      ]),
    ],
    opts,
  );
  const thread = yield* harness.ensureThread({
    threadId,
    title: TITLE,
    modelSelection: bigPickle,
    runtimePolicy: policy(opts?.supervised ? "approval-required" : "full-access"),
    existingProviderThread: baseProviderThread(yield* DateTime.now),
  });
  return { harness, thread };
});

it.layer(testLayer)("OpenCode2 adapter (Scient)", (it) => {
  // Scient forks cut native history only at a prompt boundary it owns.
  it.effect.each([
    "confirmed",
    "foreign-id",
    "foreign-session",
    "missing-id",
    "terminal-first",
    "native-start-foreign-id",
  ] as const)("confirms only native-owned prompt boundaries: %s", (proof) =>
    Effect.gen(function* () {
      let releaseTerminal: (() => void) | undefined;
      const nativeTerminalObserved = new Promise<void>((resolve) => {
        releaseTerminal = resolve;
      });
      const body: Record<string, unknown> = promptBody({
        id:
          proof === "foreign-id" || proof === "native-start-foreign-id"
            ? "msg_foreign_boundary"
            : PROMPT_ID,
        sessionID: proof === "foreign-session" ? "ses_foreign_boundary" : SESSION,
      });
      if (proof === "missing-id") delete body.id;
      const terminalFrame = execOk();
      const holdsResponse = proof === "terminal-first" || proof === "native-start-foreign-id";
      const { harness, thread } = yield* openResumed(
        [
          out("session.prompt", { sessionID: SESSION, id: PROMPT_ID, text: "<any>" }),
          ...(proof === "terminal-first"
            ? [terminalFrame]
            : proof === "native-start-foreign-id"
              ? [ev("session.execution.started", { sessionID: SESSION })]
              : []),
          reply("session.prompt", { data: body }),
          ...(proof === "terminal-first" || proof === "missing-id" ? [] : [terminalFrame]),
        ],
        holdsResponse
          ? {
              beforeResponse: (path) =>
                path.endsWith("/prompt")
                  ? Effect.promise(() => nativeTerminalObserved)
                  : Effect.void,
            }
          : undefined,
      );
      // The held prompt response is released once the native terminal (or acceptance) lands.
      const release = yield* harness
        .awaitMatchingEvent(
          (e) =>
            e.type === "turn.terminal" ||
            (proof === "native-start-foreign-id" &&
              e.type === "provider_turn.updated" &&
              e.providerTurn.nativeAcceptance === "accepted"),
        )
        .pipe(
          Effect.tap(() => Effect.sync(() => releaseTerminal?.())),
          Effect.forkScoped,
        );
      const sentAt = yield* DateTime.now;
      const started = yield* thread.startTurn("hi").pipe(Effect.exit);
      assert.equal(Exit.isSuccess(started), proof !== "missing-id");
      yield* Fiber.join(release);
      yield* harness.awaitEventOf("turn.terminal");
      const expectedStrong = proof === "confirmed" || proof === "terminal-first";
      if (expectedStrong)
        yield* harness.awaitEventOf(
          "provider_turn.updated",
          (e) => e.providerTurn.nativeTurnRef?.strength === "strong",
        );
      const seen = harness.events();
      const receipts = harness.eventsOf("provider_turn.updated").map((e) => e.providerTurn);
      const latest = receipts.at(-1);
      assert.ok(latest);
      assert.equal(latest.nativeTurnRef?.strength, expectedStrong ? "strong" : "weak");
      assert.equal(latest.status, proof === "missing-id" ? "failed" : "completed");
      assert.equal(latest.providerThreadId, thread.currentProviderThread().id);
      if (expectedStrong) assert.equal(latest.nativeTurnRef?.nativeId, turnNativeId(1, sentAt));
      if (expectedStrong || proof === "native-start-foreign-id") {
        assert.equal(latest.nativeAcceptance, "accepted");
        assert.ok(latest.acceptedAt);
      }
      if (proof === "native-start-foreign-id") {
        assert.isTrue(
          receipts.some(
            (turn) =>
              turn.status === "running" &&
              turn.nativeAcceptance === "accepted" &&
              turn.nativeTurnRef?.strength === "weak",
          ),
        );
      }
      if (proof === "terminal-first") {
        const terminalIndex = seen.findIndex((e) => e.type === "turn.terminal");
        const confirmedIndex = seen.findIndex(
          (e) =>
            e.type === "provider_turn.updated" &&
            e.providerTurn.nativeTurnRef?.strength === "strong",
        );
        assert.isAbove(confirmedIndex, terminalIndex);
        assert.ok(latest.completedAt);
      }
    }),
  );

  it.effect.each(["report first", "response first"] as const)(
    "keeps the first delivered report as the rollback boundary of a joined prompt (%s)",
    (order) =>
      Effect.gen(function* () {
        const reportId = "msg_script_report";
        const gate = makeProviderReplayGate(["report", "finish"]);
        const delivered = yield* Deferred.make<void>();
        const { harness, thread } = yield* openResumed(
          [
            ...promptSeq(),
            {
              ...ev("session.inbox.enqueued", {
                sessionID: SESSION,
                inboxID: reportId,
                item: {
                  type: "synthetic",
                  delivery: "steer",
                  payload: {
                    text: "Script done",
                    metadata: { source: "codemode", jobID: "job_script", state: "completed" },
                  },
                },
              }),
              label: "report",
            },
            ev("session.inbox.delivered", { sessionID: SESSION, inboxID: reportId }),
            ev("session.inbox.delivered", { sessionID: SESSION, inboxID: PROMPT_ID }),
            { ...execOk(), label: "finish" },
            ...reqData(
              "session.message.get",
              { sessionID: SESSION, messageID: reportId },
              {
                id: reportId,
                time: { created: 1 },
                type: "synthetic",
                text: "Script done",
              },
            ),
            ...reqData(
              "session.revert.stage",
              { sessionID: SESSION, messageID: reportId, files: false },
              { messageID: reportId, files: [] },
            ),
            ...req("session.revert.commit", { sessionID: SESSION }),
            ...req(
              "message.list",
              { sessionID: SESSION, order: "desc", limit: "1", type: "user" },
              { data: [], cursor: {} },
            ),
          ],
          {
            replayGate: gate,
            beforeResponse: (path) =>
              order === "report first" && path.endsWith("/prompt")
                ? Deferred.await(delivered)
                : Effect.void,
          },
        );
        const started = yield* thread.startTurn("hi").pipe(Effect.forkScoped);
        if (order === "response first")
          yield* harness.awaitEventOf(
            "provider_turn.updated",
            (event) => event.providerTurn.nativeTurnRef?.strength === "strong",
          );
        gate.release("report");
        yield* harness.awaitEventOf(
          "turn_item.updated",
          (event) => event.turnItem.type === "notification",
        );
        yield* Deferred.succeed(delivered, undefined);
        const turn = yield* Fiber.join(started);
        gate.release("finish");
        yield* turn.awaitTerminal();
        const [joined] = harness.providerTurns();
        assert.ok(joined);
        assert.equal(joined.nativeAcceptance, "accepted");
        assert.deepEqual(joined.nativeTurnRef, {
          driver: OPENCODE_PROVIDER,
          nativeId: reportId,
          strength: "weak",
        });
        // A confirmed prompt inside the turn cannot establish a native fork cut for the whole turn.
        const failure = yield* thread.fork({ providerTurnId: joined.id }).pipe(Effect.flip);
        assert.equal(failure._tag, "ProviderAdapterProtocolError");
        const snapshot = yield* thread.rollback();
        assert.isNull(snapshot.providerThread.nativeConversationHeadRef);
      }),
  );

  it.effect.each([
    "appended",
    "last",
    "absent",
    "duplicate",
    "weak",
    "foreign-thread",
    "command-cut",
  ] as const)("cuts frozen native forks at an inclusive confirmed boundary: %s", (boundary) =>
    Effect.gen(function* () {
      const FORK = "ses_f1484db83ffeLGtrRCFimo1H0e";
      const selectedMessage = { id: PROMPT_ID, time: { created: 1 }, text: "hi", type: "user" };
      const appended = { ...selectedMessage, id: "msg_appended", time: { created: 2 } };
      const commandPath = boundary === "command-cut";
      const command = { ...appended, id: "msg_command", time: { created: 3 } };
      const shouldFork =
        boundary === "appended" || boundary === "last" || boundary === "command-cut";
      const shouldRead = boundary !== "weak" && boundary !== "foreign-thread";
      const { harness, thread } = yield* openResumed([
        ...promptSeq(),
        execOk(),
        ...(shouldRead && !commandPath
          ? [
              ...req(
                "message.list",
                { sessionID: SESSION, limit: "100", type: "user" },
                {
                  data:
                    boundary === "absent"
                      ? [appended]
                      : boundary === "duplicate"
                        ? [selectedMessage, selectedMessage]
                        : boundary === "appended"
                          ? [appended, selectedMessage]
                          : [selectedMessage],
                  cursor: {},
                },
              ),
              ...req(
                "message.list",
                { sessionID: SESSION, limit: "100", type: "synthetic" },
                { data: [], cursor: {} },
              ),
            ]
          : []),
        ...(commandPath
          ? [
              ...req(
                "message.list",
                { sessionID: SESSION, order: "asc", limit: "100" },
                { data: [selectedMessage, appended, command], cursor: {} },
              ),
              ...req(
                "message.list",
                { sessionID: SESSION, cursor: "cursor_next", limit: "1" },
                { data: [command], cursor: {} },
              ),
            ]
          : []),
        ...(shouldFork
          ? [
              ...reqData(
                "session.fork",
                { sessionID: SESSION, ...(boundary === "last" ? {} : { before: "msg_appended" }) },
                sessionInfo({ id: FORK }),
              ),
              ...req("session.update", { sessionID: FORK, permissions: "<any>" }),
            ]
          : []),
      ]);
      const turn = yield* thread.startTurn("hi");
      yield* turn.awaitTerminal();
      // The native execution can finish before the session.prompt response confirms the
      // exact message id; fork only after that receipt arrives.
      const confirmed = (yield* harness.awaitEventOf(
        "provider_turn.updated",
        (e) => e.providerTurn.nativeTurnRef?.strength === "strong",
      )).providerTurn;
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
      const forked = yield* thread
        .fork({
          targetThreadId: ThreadId.make("thread:opencode2-adapter:fork"),
          providerTurnId: selected.id,
          sourceProviderTurns: [selected, ...(commandPath ? [commandTurn] : [])],
        })
        .pipe(Effect.result);
      assert.equal(forked._tag, shouldFork ? "Success" : "Failure");
      if (forked._tag === "Success") assert.equal(forked.success.nativeThreadRef?.nativeId, FORK);
      else assert.equal(forked.failure._tag, "ProviderAdapterProtocolError");
    }),
  );

  it.effect.each([false, true])(
    "publishes only the accepted fork row (portable fallback: %s)",
    (fallback) =>
      Effect.gen(function* () {
        const clone = "ses_f1484db83ffeLGtrRCFimo1H0e";
        const accepted = fallback ? "ses_f248ca2deffeJcwCnRQtb0YFNX" : clone;
        const targetThreadId = ThreadId.make("thread:opencode2-adapter:fork");
        const id = ProviderThreadId.make("destination-row");
        const harness = yield* openHarness([
          ...opening,
          ...reqData("session.get", { sessionID: SESSION }, sessionInfo()),
          ...openRequests,
          ...reqData("session.fork", { sessionID: SESSION }, sessionInfo({ id: clone })),
          ...req("session.update", { sessionID: clone, permissions: "<any>" }),
          ...(fallback
            ? reqData(
                "session.create",
                {
                  location: { directory: WORK },
                  model: { providerID: "opencode", id: "big-pickle" },
                  permissions: "<any>",
                },
                sessionInfo({ id: accepted }),
              )
            : []),
          ...req("session.instructions.entry.put", {
            sessionID: accepted,
            key: "t3-code",
            value: "<any>",
          }),
          out("session.prompt", { sessionID: accepted, id: PROMPT_ID, text: "<any>" }),
          reply("session.prompt", { data: promptBody({ sessionID: accepted }) }),
          ev("session.model.selected", {
            sessionID: clone,
            model: { ...defaultModel, id: "changed" },
          }),
          ev("session.execution.succeeded", { sessionID: accepted }),
        ]);
        const thread = yield* harness.ensureThread({
          threadId,
          existingProviderThread: baseProviderThread(yield* DateTime.now),
        });
        const sourceProviderThread = thread.currentProviderThread();
        const forked = yield* harness.session.forkThread({
          sourceProviderThread,
          targetThreadId,
          targetProviderThreadId: id,
          runtimePolicy: policy(),
        });
        assert.equal(forked.id, id);
        assert.equal(forked.nativeThreadRef?.nativeId, clone);
        const loaded = fallback
          ? yield* harness.session.ensureThread({
              threadId: targetThreadId,
              existingProviderThread: { ...forked, nativeThreadRef: null, forkedFrom: null },
              forceNewNativeThread: true,
              modelSelection: bigPickle,
              runtimePolicy: policy(),
            })
          : forked;
        const row = {
          ...loaded,
          handoffIds: [ContextHandoffId.make("accepted-handoff")],
          forkedFrom: fallback
            ? null
            : {
                providerThreadId: sourceProviderThread.id,
                providerTurnId: ProviderTurnId.make("cut"),
              },
        };
        yield* harness.session.startTurn({
          appThread: { ...thread.appThread, id: targetThreadId, activeProviderThreadId: id },
          threadId: targetThreadId,
          modelSelection: bigPickle,
          runtimePolicy: policy(),
          runId: RunId.make("fork-run"),
          runOrdinal: 1,
          providerTurnOrdinal: 1,
          attemptId: RunAttemptId.make("fork-attempt"),
          rootNodeId: NodeId.make("fork-node"),
          providerThread: row,
          message: AdapterHarness.turnMessage("hi"),
        });
        const terminal = yield* harness.awaitEventOf("turn.terminal");
        assert.equal(terminal.providerThreadId, id);
        assert.equal(terminal.status, "completed");
        const updates = harness.eventsOf("provider_thread.updated").map((e) => e.providerThread);
        assert.isTrue(updates.some((update) => update.id === id && update.status === "active"));
        assert.equal(
          updates.some(
            (update) => update.nativeMetadata?.modelSelection?.model === "opencode/changed",
          ),
          !fallback,
        );
        for (const update of updates) {
          if (update.nativeThreadRef?.nativeId === SESSION) {
            assert.equal(update.id, sourceProviderThread.id);
            continue;
          }
          assert.equal(update.id, id);
          assert.equal(update.nativeThreadRef?.nativeId, accepted);
          assert.deepEqual(update.handoffIds, row.handoffIds);
          assert.deepEqual(update.forkedFrom, row.forkedFrom);
        }
      }),
  );

  // Native projects stay apart inside one pooled server.
  it.effect("creates distinct native project locations inside one pooled OpenCode server", () =>
    Effect.gen(function* () {
      const secondDirectory = "/work/opencode2-second-project";
      const secondNative = "ses_f248ca2deffeJcwCnRQtb0YFNX";
      const secondRules = [
        t3Rules[0],
        mcpRules[0],
        rule("t3-code-5647c758f75b4d13_*", "*", "allow"),
        ...mcpRules.slice(2),
      ];
      const harness = yield* openHarness([
        ...opening,
        ...reqData(
          "session.create",
          {
            location: { directory: WORK },
            model: { providerID: "opencode", id: "big-pickle" },
            permissions: t3Rules,
          },
          sessionInfo(),
        ),
        ...dirModels(secondDirectory),
        ...reqData(
          "session.create",
          {
            location: { directory: secondDirectory },
            model: { providerID: "opencode", id: "big-pickle" },
            permissions: secondRules,
          },
          sessionInfo({
            id: secondNative,
            location: { directory: secondDirectory },
            permissions: secondRules,
          }),
        ),
      ]);
      const first = yield* harness.ensureThread({
        threadId,
        modelSelection: bigPickle,
        runtimePolicy: policy(),
      });
      const second = yield* harness.ensureThread({
        threadId: ThreadId.make("opencode2-second-project-thread"),
        modelSelection: bigPickle,
        runtimePolicy: policy("full-access", secondDirectory),
      });
      const [a, b] = [first.currentProviderThread(), second.currentProviderThread()];
      assert.equal(harness.capabilities.sessions.supportsPerThreadWorkspace, true);
      assert.equal(a.nativeThreadRef?.nativeId, SESSION);
      assert.equal(b.nativeThreadRef?.nativeId, secondNative);
      assert.equal(a.providerSessionId, b.providerSessionId);
      assert.notEqual(a.id, b.id);
    }),
  );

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
    const setConnectors = Effect.fn("setConnectors")(function* (
      connectors: ReadonlyArray<McpProviderSessionConnector>,
      beginConnectorRegistration?: Effect.Effect<McpConnectorRegistrationReporter>,
    ) {
      const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
      yield* mcpSessions.set({
        environmentId: EnvironmentId.make("environment:opencode2-adapter"),
        threadId,
        providerSessionId: "mcp:opencode2-adapter",
        providerInstanceId: instanceId,
        endpoint: "http://127.0.0.1:3773/mcp",
        authorizationHeader: "Bearer thread-credential",
        capabilities: new Set(),
        connectors,
        ...(beginConnectorRegistration === undefined ? {} : { beginConnectorRegistration }),
      });
      yield* Effect.addFinalizer(() => mcpSessions.clear(threadId));
    });
    /**
     * The production receipt store and the per-credential tracker the session manager puts on
     * the MCP config, for a credential that delivered both connectors.
     */
    const makeReceipt = Effect.gen(function* () {
      const receipts = yield* ExtensionDeliveryReceipts.make;
      const delivery = yield* ConnectorSessionDelivery.make.pipe(
        Effect.provideService(ExtensionDeliveryReceiptsTag, receipts),
      );
      const entry = (serverName: string) => ({
        kind: "connector" as const,
        connectorId: ConnectorId.make(`con_${serverName}0001`),
        serverName,
        displayName: serverName,
      });
      yield* receipts.record({
        threadId,
        providerInstanceId: instanceId,
        providerSessionId: "mcp:opencode2-adapter",
        issuedAt: "2026-10-21T00:00:00.000Z",
        delivered: [entry("github"), entry("linear")],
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
    const allowed = (name: string) => rule(`${name}_*`, "*", "allow");
    const add = (name: string, url: string) =>
      out("mcp.add", {
        server: name,
        "location[directory]": WORK,
        config: {
          type: "remote",
          url,
          headers: { Authorization: "Bearer thread-credential" },
          oauth: false,
        },
      });
    const turnEntries = [...promptSeq(false), execOk()];

    it.effect(
      "withholds a connector OpenCode rejected from the receipt until a later turn adds it",
      () =>
        Effect.gen(function* () {
          const receipt = yield* makeReceipt;
          yield* setConnectors(
            [connector("github", "GitHub"), connector("linear", "Linear")],
            receipt.begin,
          );
          const addHost = [add(server, "http://127.0.0.1:3773/mcp"), reply("mcp.add", null)];
          const addGithub = add(github, "http://127.0.0.1:3773/mcp/connectors/connector-github");
          const addLinear = req(
            "mcp.add",
            {
              server: linear,
              "location[directory]": WORK,
              config: {
                type: "remote",
                url: "http://127.0.0.1:3773/mcp/connectors/connector-linear",
                headers: { Authorization: "Bearer thread-credential" },
                oauth: false,
              },
            },
            null,
          );
          const { thread, harness } = yield* openResumed([
            ...req("session.update", {
              sessionID: SESSION,
              permissions: [...t3Rules, allowed(github), allowed(linear)],
            }),
            ...addHost,
            ...req(
              "mcp.list",
              { "location[directory]": WORK },
              {
                location: { directory: WORK },
                data: [{ name: server, status: { status: "connected" } }],
              },
            ),
            addGithub,
            reply("mcp.add", { status: 500, body: { message: "connector unreachable" } }),
            ...addLinear,
            ...turnEntries,
            // Every turn adds each connector again, so the rejected one gets another try.
            ...addHost,
            addGithub,
            reply("mcp.add", null),
            ...addLinear,
            ...turnEntries,
            ...req("mcp.remove", { server, "location[directory]": WORK }),
            ...req("mcp.remove", { server: linear, "location[directory]": WORK }),
            ...req("mcp.remove", { server: github, "location[directory]": WORK }),
          ]);
          const started = yield* thread.startTurn("hi").pipe(Effect.forkScoped);
          // OpenCode before 2.2.6 settles the host and then the new connectors.
          yield* TestClock.adjust("500 millis");
          const first = yield* Fiber.join(started);
          // The turn goes on without the connector OpenCode would not take.
          assert.equal((yield* first.awaitTerminal()).status, "completed");
          assert.deepEqual(yield* receipt.current, {
            delivered: ["linear"],
            skipped: [["github", "registration-failed"]],
          });

          const retry = yield* thread.turn("hi").pipe(Effect.forkScoped);
          // Only the newly accepted connector needs to settle this time.
          yield* TestClock.adjust("250 millis");
          assert.equal((yield* Fiber.join(retry)).terminal.status, "completed");
          assert.deepEqual(yield* receipt.current, {
            delivered: ["github", "linear"],
            skipped: [],
          });
          yield* harness.session.unloadThread!({ providerThread: thread.currentProviderThread() });
        }),
    );

    it.effect("asks before a supervised thread's connector tools run", () =>
      Effect.gen(function* () {
        yield* setConnectors([connector("github", "GitHub")]);
        const harness = yield* openHarness([
          ...opening,
          ...reqData("session.get", { sessionID: SESSION }, sessionInfo()),
          ...openRequests,
          ...req("agent.list", "<any>", agentList),
          ...req("session.update", {
            sessionID: SESSION,
            permissions: [...supervisedRules, rule(`${github}_*`, "*", "ask")],
          }),
        ]);
        yield* harness.ensureThread({
          threadId,
          title: TITLE,
          modelSelection: bigPickle,
          runtimePolicy: policy("approval-required"),
          existingProviderThread: baseProviderThread(yield* DateTime.now),
        });
      }),
    );
  });
});
