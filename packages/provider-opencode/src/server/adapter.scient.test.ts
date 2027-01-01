/**
 * Scient-only OpenCode adapter behaviour: permission rules count only once OpenCode reads them
 * back, prompts carry Scient guidance and native acceptance, and Extensions connectors stay
 * distinct from settings servers.
 */
import { assert, it } from "@effect/vitest";
import type { OpencodeClient } from "@opencode-ai/sdk/v2";
import { EnvironmentId, ProviderSessionId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { OrchestrationV2ProviderThread } from "@t3tools/contracts/orchestrationV2";
import type { ProviderOptionSelection } from "@t3tools/contracts/model";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import {
  EMPTY_MCP_PROVIDER_SESSION_TOOLS,
  type McpConnectorRegistrationReporter,
  type McpProviderSessionTools,
} from "@t3tools/provider-core/server/mcpSession";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import { buildRuntimeInstructions } from "@t3tools/provider-core/server/runtimeInstructions";
import * as AdapterHarness from "@t3tools/provider-testing/adapterHarness";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";

import { OpenCodeSettings } from "../settings.ts";
import {
  makeOpenCodeAdapter,
  openCodeChildPermissionRules,
  openCodePermissionRules,
  type OpenCodeAdapterOptions,
} from "./adapter.ts";
import * as OpenCodeRuntime from "./OpenCodeRuntime.ts";

const TEST_SETTINGS = Schema.decodeSync(OpenCodeSettings)({ serverUrl: "http://test.invalid" });
const MODEL = { providerID: "anthropic", modelID: "claude-sonnet" };
const testLayer = AdapterHarness.testLayer();

type Policy = ProviderAdapter.ProviderAdapterRuntimePolicy;
type Rules = ReturnType<typeof openCodePermissionRules>;

const ok = <A>(data: A) => ({ data });
const sess = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  time: { created: 1, updated: 1 },
  ...extra,
});
const gate = <A>() => {
  let resolve!: (v: A) => void;
  const promise = new Promise<A>((r) => (resolve = r));
  return { promise, resolve };
};
const policyOf = (runtimeMode: Policy["runtimeMode"], ov: Partial<Policy> = {}) =>
  ProviderAdapter.ProviderAdapterRuntimePolicy.make({
    runtimeMode,
    interactionMode: "default",
    cwd: "/workspace",
    ...ov,
  });
const permAction = (rules: Rules, p: string) =>
  rules.findLast((r) => r.permission === "*" || r.permission === p)?.action;
const skillAction = (rules: Rules, s: string) =>
  rules.findLast(
    (r) =>
      (r.permission === "*" || r.permission === "skill") && (r.pattern === "*" || r.pattern === s),
  )?.action;

function asyncEventStream() {
  const q: Array<{ value: unknown; h: ReturnType<typeof gate<void>> }> = [];
  const w: Array<(v: IteratorResult<unknown>) => void> = [];
  let prev: ReturnType<typeof gate<void>> | undefined;
  let closed = false;
  return {
    close() {
      closed = true;
      for (const fn of w.splice(0)) fn({ done: true, value: undefined });
    },
    push(value: unknown) {
      const h = gate<void>();
      const fn = w.shift();
      if (fn) {
        prev = h;
        fn({ done: false, value });
      } else q.push({ value, h });
      return h.promise;
    },
    stream: {
      [Symbol.asyncIterator]: () => ({
        next: () => {
          prev?.resolve();
          if (closed) return Promise.resolve({ done: true as const, value: undefined });
          const e = q.shift();
          if (e !== undefined) {
            prev = e.h;
            return Promise.resolve({ done: false as const, value: e.value });
          }
          return new Promise<IteratorResult<unknown>>((r) => w.push(r));
        },
      }),
    },
  };
}
const subscribeTo = (events: ReturnType<typeof asyncEventStream>) => ({
  subscribe: async (_i?: unknown, o?: { signal?: AbortSignal }) => (
    o?.signal?.addEventListener("abort", () => events.close(), { once: true }),
    { stream: events.stream }
  ),
});

/** A native peer that stores each session's rules and reports them back, as OpenCode does. */
function nativePermissionPeer(initial: Rules = openCodePermissionRules(policyOf("full-access"))) {
  const permissions = new Map<string, Rules>();
  return {
    get: async ({ sessionID }: { readonly sessionID: string }) =>
      ok({
        ...sess(sessionID, { directory: "/workspace" }),
        permission: permissions.get(sessionID) ?? initial,
      }),
    update: async (input: { readonly sessionID: string; readonly permission: Rules }) => {
      permissions.set(input.sessionID, input.permission);
      return ok(sess(input.sessionID, { permission: input.permission }));
    },
  };
}

const setMcpSession = Effect.fn("setMcpSession")(function* (
  threadId: ThreadId,
  ov: {
    readonly capabilities?: ReadonlySet<string>;
    readonly connectors?: Parameters<
      McpProviderSessions.McpProviderSessions["Service"]["set"]
    >[0]["connectors"];
    readonly tools?: Partial<McpProviderSessionTools>;
    readonly beginConnectorRegistration?: Effect.Effect<McpConnectorRegistrationReporter>;
  } = {},
) {
  const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
  yield* mcpSessions.set({
    environmentId: EnvironmentId.make(`environment-${threadId}`),
    threadId,
    providerSessionId: `mcp-${threadId}`,
    providerInstanceId: ProviderInstanceId.make("opencode-test"),
    endpoint: "http://127.0.0.1:43123/mcp",
    authorizationHeader: "Bearer synthetic-opencode",
    capabilities: ov.capabilities ?? new Set(),
    connectors: ov.connectors ?? [],
    tools: { ...EMPTY_MCP_PROVIDER_SESSION_TOOLS, ...ov.tools },
    ...(ov.beginConnectorRegistration === undefined
      ? {}
      : { beginConnectorRegistration: ov.beginConnectorRegistration }),
  });
  yield* Effect.addFinalizer(() => mcpSessions.clear(threadId));
});

const threadIdOf = (suffix: string) => ThreadId.make(`thread-opencode-${suffix}`);

/** Opens the adapter on a raw native client: no fake reads rules back unless the test says so. */
const openScientHarness = Effect.fn("openScientHarness")(function* (
  suffix: string,
  client: object,
  opts: {
    readonly external?: boolean;
    readonly exitCode?: Effect.Effect<number>;
    readonly model?: string;
    readonly options?: ReadonlyArray<ProviderOptionSelection>;
    readonly policy?: Policy;
    readonly existingProviderThread?: OrchestrationV2ProviderThread;
    readonly runtimeGuidance?: OpenCodeAdapterOptions["runtimeGuidance"];
    readonly orchestrationSystemPrompt?: OpenCodeAdapterOptions["orchestrationSystemPrompt"];
    readonly runtimeInstructions?: OpenCodeAdapterOptions["runtimeInstructions"];
  } = {},
) {
  const instanceId = ProviderInstanceId.make(`opencode-${suffix}`);
  const threadId = threadIdOf(suffix);
  const modelSelection = {
    instanceId,
    model: opts.model ?? "anthropic/claude-sonnet",
    options: opts.options ?? [],
  };
  const policy = opts.policy ?? policyOf("full-access");
  const offers: Array<ProviderContinuationRequests.ProviderContinuationRequest> = [];
  const baseHost = yield* ProviderHost.ProviderHost;
  const adapter = yield* makeOpenCodeAdapter({
    instanceId,
    settings: TEST_SETTINGS,
    environment: {},
    runtimeGuidance: opts.runtimeGuidance ?? (() => "host-supplied test guidance"),
    ...(opts.orchestrationSystemPrompt === undefined
      ? {}
      : { orchestrationSystemPrompt: opts.orchestrationSystemPrompt }),
    ...(opts.runtimeInstructions === undefined
      ? {}
      : { runtimeInstructions: opts.runtimeInstructions }),
  }).pipe(
    Effect.provideService(OpenCodeRuntime.OpenCodeRuntime, {
      connectToOpenCodeServer: () =>
        Effect.succeed({
          url: "http://test.invalid",
          version: "1.14.19",
          external: (opts.external ?? true) && opts.exitCode === undefined,
          exitCode: opts.exitCode ?? null,
        }),
      createOpenCodeSdkClient: () => Effect.succeed(client),
    } as unknown as OpenCodeRuntime.OpenCodeRuntime["Service"]),
    Effect.provideService(ProviderHost.ProviderHost, {
      ...baseHost,
      paths: { ...baseHost.paths, cwd: "/workspace" },
    }),
    Effect.provideService(ProviderContinuationRequests.ProviderContinuationRequests, {
      offer: (o) => Effect.sync(() => void offers.push(o)),
      take: Effect.never,
    }),
  );
  const harness = yield* AdapterHarness.open(adapter, {
    threadId,
    providerSessionId: ProviderSessionId.make(`session-opencode-${suffix}`),
    modelSelection,
    runtimePolicy: policy,
  });
  const thread = yield* harness.ensureThread({
    threadId,
    title: suffix,
    modelSelection,
    runtimePolicy: policy,
    ...(opts.existingProviderThread === undefined
      ? {}
      : { existingProviderThread: opts.existingProviderThread }),
  });
  return { harness, thread, session: harness.session, threadId, offers };
});

const taskPart = (root: string, child: string) => ({
  type: "message.part.updated",
  properties: {
    sessionID: root,
    part: {
      id: "prt_task",
      sessionID: root,
      messageID: "msg_root_assistant",
      type: "tool",
      tool: "task",
      callID: "call_task",
      state: {
        status: "running",
        input: { description: "Explore", prompt: "look around", subagent_type: "general" },
        title: "Explore",
        metadata: { parentSessionId: root, sessionId: child },
        time: { start: 3 },
      },
    },
  },
});
const status = (type: "busy" | "idle", sessionID = "root") => ({
  type: "session.status",
  properties: { sessionID, status: { type } },
});
const userMessage = (id: string, sessionID = "root") => ({
  type: "message.updated",
  properties: { sessionID, info: { id, sessionID, role: "user", time: { created: 1 } } },
});

it.layer(testLayer)("OpenCodeAdapter (Scient)", (it) => {
  it.effect("writes a changed policy to subagents only until OpenCode confirms it", () =>
    Effect.gen(function* () {
      const nativeEvents = asyncEventStream();
      const updates: Array<{ sessionID: string; permission: Rules }> = [];
      const fullAccess = policyOf("full-access");
      const supervised = policyOf("approval-required");
      const [root, child] = ["ses_root", "ses_child"];
      const taskDeny = { permission: "task", pattern: "*", action: "deny" as const };
      // OpenCode copies the parent's denies, the skill switch among them, into a new child.
      const skillDeny = { permission: "skill", pattern: "grill-me", action: "deny" as const };
      const nativePermissions = new Map<string, Rules>([
        [root, openCodePermissionRules(fullAccess)],
        [child, [skillDeny, taskDeny]],
      ]);
      let failNextChildUpdate = false;
      let ignoreChildUpdates = false;
      let ignoreRootUpdates = false;
      let stallRootAbort = false;
      const rootAbortStalled = gate<void>();
      let childAborted = gate<void>();
      const aborted: Array<string> = [];
      const suffix = "child-policy-change";
      yield* setMcpSession(threadIdOf(suffix), { tools: { disabledSkills: ["grill-me"] } });
      const { thread, session } = yield* openScientHarness(suffix, {
        event: subscribeTo(nativeEvents),
        session: {
          create: async () => ok(sess(root)),
          get: async ({ sessionID }: { sessionID: string }) =>
            ok(
              sess(sessionID, {
                directory: "/workspace",
                ...(sessionID === child ? { parentID: root } : {}),
                permission: nativePermissions.get(sessionID),
              }),
            ),
          update: async (input: { sessionID: string; permission: Rules }) => {
            if (input.sessionID === child && failNextChildUpdate) {
              failNextChildUpdate = false;
              throw new Error("child update failed");
            }
            updates.push(input);
            if (
              !(input.sessionID === child && ignoreChildUpdates) &&
              !(input.sessionID === root && ignoreRootUpdates)
            )
              nativePermissions.set(input.sessionID, input.permission);
            return ok(sess(input.sessionID));
          },
          promptAsync: async () => ok(true),
          abort: async ({ sessionID }: { sessionID: string }) => {
            aborted.push(sessionID);
            if (sessionID === child) childAborted.resolve();
            if (sessionID === root && stallRootAbort) {
              rootAbortStalled.resolve();
              await new Promise<never>(() => {});
            }
            return ok(true);
          },
          children: async ({ sessionID }: { sessionID: string }) =>
            ok(sessionID === root ? [{ id: child }] : []),
        },
      });
      const resume = (runtimePolicy: Policy) =>
        session.resumeThread({ providerThread: thread.currentProviderThread(), runtimePolicy });

      yield* thread.startTurn("hello");
      yield* Effect.promise(() => nativeEvents.push(taskPart(root, child)));
      const childUpdates = () => updates.filter((update) => update.sessionID === child);
      assert.equal(permAction(childUpdates().at(-1)!.permission, "bash"), "allow");

      yield* resume(supervised);
      assert.equal(childUpdates().length, 2);
      assert.deepStrictEqual(
        childUpdates().at(-1)!.permission,
        openCodeChildPermissionRules(openCodePermissionRules(supervised, ["grill-me"]), [taskDeny]),
      );
      // Rules OpenCode read back are not written again.
      yield* resume(supervised);
      assert.equal(childUpdates().length, 2);

      yield* resume(fullAccess);
      failNextChildUpdate = true;
      assert.isTrue(Exit.isFailure(yield* Effect.exit(resume(supervised))));
      yield* resume(supervised);
      assert.equal(permAction(nativePermissions.get(child)!, "bash"), "ask");

      // A child that ignores its rules fails the resume and is stopped.
      ignoreChildUpdates = true;
      assert.isTrue(Exit.isFailure(yield* Effect.exit(resume(fullAccess))));
      // The whole session tree stops, so no sibling keeps the broader rules.
      assert.includeMembers(aborted, [root, child]);
      assert.equal(permAction(nativePermissions.get(child)!, "bash"), "ask");
      ignoreChildUpdates = false;
      // Unconfirmed rules are written again even though they match the last write.
      yield* resume(fullAccess);
      assert.equal(permAction(nativePermissions.get(child)!, "bash"), "allow");

      // Root rules OpenCode does not confirm stop the running child too; a turn start writes
      // its root rules through the same guard. A root abort that never returns does not hold
      // back the child's.
      ignoreRootUpdates = true;
      stallRootAbort = true;
      aborted.length = 0;
      childAborted = gate<void>();
      const narrowing = yield* resume(supervised).pipe(Effect.exit, Effect.forkChild);
      yield* Effect.promise(() => rootAbortStalled.promise);
      // The child is stopped while the root abort still hangs, before any deadline passes.
      yield* Effect.promise(() => childAborted.promise);
      stallRootAbort = false;
      yield* TestClock.adjust("11 seconds");
      assert.isTrue(Exit.isFailure(yield* Fiber.join(narrowing)));
      assert.includeMembers(aborted, [root, child]);
      assert.equal(skillAction(nativePermissions.get(child)!, "grill-me"), "deny");
    }),
  );

  it.effect.each(["ignored", "unreadable"] as const)(
    "stops a new subagent whose rules OpenCode reports %s",
    (report) =>
      Effect.gen(function* () {
        const nativeEvents = asyncEventStream();
        const fullAccess = policyOf("full-access");
        const [root, child] = ["ses_root", "ses_child"];
        const nativePermissions = new Map<string, unknown>([
          [root, openCodePermissionRules(fullAccess)],
          [child, [{ permission: "*", pattern: "*", action: "allow" }]],
        ]);
        const aborted: Array<string> = [];
        let childReads = 0;
        const { harness, thread } = yield* openScientHarness(`child-policy-${report}`, {
          event: subscribeTo(nativeEvents),
          session: {
            create: async () => ok(sess(root)),
            get: async ({ sessionID }: { sessionID: string }) =>
              sessionID === child && report === "unreadable" && childReads++ > 0
                ? {}
                : ok(
                    sess(sessionID, {
                      ...(sessionID === child ? { parentID: root } : {}),
                      permission: nativePermissions.get(sessionID),
                    }),
                  ),
            update: async (input: { sessionID: string; permission: unknown }) => {
              // The child acknowledges its rules but keeps allowing everything.
              if (input.sessionID !== child)
                nativePermissions.set(input.sessionID, input.permission);
              return ok(sess(input.sessionID));
            },
            promptAsync: async () => ok(true),
            abort: async ({ sessionID }: { sessionID: string }) => (
              aborted.push(sessionID),
              ok(true)
            ),
            children: async () => ok([]),
          },
        });
        yield* thread.startTurn("hello");
        // The failed turn ends the stream, so this push is never acknowledged.
        yield* Effect.promise(() => nativeEvents.push(taskPart(root, child))).pipe(
          Effect.forkScoped,
        );
        yield* TestClock.adjust("10 seconds");
        assert.equal((yield* harness.awaitEventOf("turn.terminal")).status, "failed");
        assert.include(aborted, child);
      }),
  );

  it.effect.each([true, false])(
    "includes Scient guidance with a bound custom instance's options (explicit=%s)",
    (explicitOptions) =>
      Effect.gen(function* () {
        const prompts: Array<Parameters<OpencodeClient["session"]["promptAsync"]>[0]> = [];
        const suffix = `bound-options-${explicitOptions}`;
        const { thread } = yield* openScientHarness(
          suffix,
          {
            event: subscribeTo(asyncEventStream()),
            session: {
              ...nativePermissionPeer(),
              create: async () => ok(sess("bound-native")),
              promptAsync: async (
                input: Parameters<OpencodeClient["session"]["promptAsync"]>[0],
              ) => (prompts.push(input), ok(true)),
              abort: async () => ok(true),
              children: async () => ok([]),
            },
          },
          {
            model: "anthropic/claude-sonnet-4-5",
            options: explicitOptions
              ? [
                  { id: "agent", value: "github-copilot" },
                  { id: "variant", value: "high" },
                ]
              : [],
          },
        );
        yield* thread.startTurn("Fix it");
        assert.lengthOf(prompts, 1);
        const prompt = prompts[0]!;
        assert.equal(
          thread.currentProviderThread().providerInstanceId,
          ProviderInstanceId.make(`opencode-${suffix}`),
        );
        assert.equal(prompt.sessionID, "bound-native");
        assert.match(prompt.messageID ?? "", /^msg_/);
        assert.deepEqual(prompt.model, { providerID: "anthropic", modelID: "claude-sonnet-4-5" });
        assert.equal(prompt.agent, explicitOptions ? "github-copilot" : undefined);
        assert.equal(prompt.variant, explicitOptions ? "high" : undefined);
        assert.include(prompt.system ?? "", "host-supplied test guidance");
        assert.include(
          prompt.system ?? "",
          buildRuntimeInstructions({
            harness: "OpenCode",
            model: "anthropic/claude-sonnet-4-5",
            reasoningEffort: explicitOptions ? "high" : undefined,
          }),
        );
        assert.deepEqual(prompt.parts, [{ type: "text", text: "Fix it" }]);
      }),
  );

  it.effect.each([true, false])("records native prompt acceptance (accepted=%s)", (accepted) =>
    Effect.gen(function* () {
      const { harness, thread } = yield* openScientHarness(`native-receipt-${accepted}`, {
        event: subscribeTo(asyncEventStream()),
        session: {
          ...nativePermissionPeer(),
          create: async () => ok(sess("receipt-session")),
          promptAsync: async () => {
            if (!accepted) throw new Error("native response lost");
            return ok(true);
          },
        },
      });
      const result = yield* Effect.result(thread.startTurn("hello"));
      assert.equal(result._tag, accepted ? "Success" : "Failure");
      if (accepted)
        yield* harness.awaitEventOf(
          "provider_turn.updated",
          (e) => e.providerTurn.nativeAcceptance === "accepted",
        );
      else yield* harness.awaitEventOf("turn.terminal");
      const turns = harness.eventsOf("provider_turn.updated").map((e) => e.providerTurn);
      assert.equal(turns[0]?.nativeAcceptance, "pending");
      assert.isUndefined(turns[0]?.acceptedAt);
      assert.isTrue(turns.some((turn) => turn.nativeAcceptance === "unknown"));
      if (accepted) {
        assert.equal(turns.at(-1)?.nativeAcceptance, "accepted");
        assert.isDefined(turns.at(-1)?.acceptedAt);
      } else {
        assert.isTrue(turns.every((turn) => turn.acceptedAt === undefined));
        assert.equal(turns.at(-1)?.nativeAcceptance, "unknown");
      }
    }),
  );

  it.effect.each(
    (["full-access", "approval-required"] as const).flatMap((previousMode) =>
      [false, true].map((reopen) => ({ previousMode, reopen })),
    ),
  )(
    "replaces saved $previousMode permissions before a resumed prompt (reopen=$reopen)",
    ({ previousMode, reopen }) =>
      Effect.gen(function* () {
        const targetMode = previousMode === "full-access" ? "approval-required" : "full-access";
        const previousPolicy = policyOf(previousMode);
        const capturedPolicy = policyOf(targetMode);
        const nativePermissions = nativePermissionPeer(openCodePermissionRules(previousPolicy));
        const nativeSessionId = `permission-resume-${previousMode}-${reopen}`;
        const calls: Array<string> = [];
        let [creates, prompts] = [0, 0];
        const client = {
          event: subscribeTo(asyncEventStream()),
          session: {
            create: async (input: { permission: Rules }) => {
              creates++;
              assert.deepEqual(input.permission, openCodePermissionRules(previousPolicy));
              return ok(sess(nativeSessionId));
            },
            get: async (input: { sessionID: string }) => (
              calls.push("get"),
              nativePermissions.get(input)
            ),
            update: async (input: { sessionID: string; permission: Rules }) => {
              calls.push("update");
              assert.equal(input.sessionID, nativeSessionId);
              assert.deepEqual(input.permission, openCodePermissionRules(capturedPolicy));
              return nativePermissions.update(input);
            },
            promptAsync: async () => {
              calls.push("prompt");
              prompts++;
              const effective = await nativePermissions.get({ sessionID: nativeSessionId });
              assert.equal(
                permAction(effective.data.permission, "bash"),
                targetMode === "full-access" ? "allow" : "ask",
              );
              return ok(true);
            },
            abort: async () => ok(true),
            children: async () => ok([]),
          },
        };
        const initialScope = yield* Scope.fork(yield* Scope.Scope);
        let opened = yield* openScientHarness(nativeSessionId, client, {
          policy: previousPolicy,
        }).pipe(Effect.provideService(Scope.Scope, initialScope));
        const original = opened.thread.currentProviderThread();
        if (reopen) {
          yield* Scope.close(initialScope, Exit.void);
          opened = yield* openScientHarness(nativeSessionId, client, {
            policy: capturedPolicy,
            existingProviderThread: original,
          });
        } else {
          yield* opened.session.resumeThread({ providerThread: original });
        }
        calls.length = 0;
        // The app thread keeps its old default; only the captured turn policy controls the
        // resumed native conversation's permissions.
        yield* opened.thread.startTurn("captured follow-up", { runtimePolicy: capturedPolicy });
        assert.deepEqual(calls, ["update", "get", "prompt"]);
        assert.equal(creates, 1);
        assert.equal(prompts, 1);
        assert.equal(
          opened.thread.currentProviderThread().nativeThreadRef?.nativeId,
          original.nativeThreadRef?.nativeId,
        );
      }),
  );

  it.effect.each(["update", "confirmation", "missing-permissions"] as const)(
    "does not prompt a resumed conversation after %s permission failure",
    (failure) =>
      Effect.gen(function* () {
        const nativeSessionId = `permission-rejected-${failure}`;
        const nativePermissions = nativePermissionPeer();
        let updated = false;
        let prompts = 0;
        const { thread, session } = yield* openScientHarness(nativeSessionId, {
          event: subscribeTo(asyncEventStream()),
          session: {
            create: async () => ok(sess(nativeSessionId)),
            get: async (input: { sessionID: string }) =>
              updated && failure === "missing-permissions"
                ? ok(sess(nativeSessionId))
                : nativePermissions.get(input),
            update: async () => {
              if (failure === "update")
                throw new Error("Controlled native permission write failed.");
              updated = true;
              // A native server that acknowledges but keeps Full.
              return nativePermissions.get({ sessionID: nativeSessionId });
            },
            promptAsync: async () => (prompts++, ok(true)),
            abort: async () => ok(true),
            children: async () => ok([]),
          },
        });
        yield* session.resumeThread({ providerThread: thread.currentProviderThread() });
        const error = yield* thread
          .startTurn("must not run", { runtimePolicy: { runtimeMode: "approval-required" } })
          .pipe(Effect.flip);
        assert.equal(error._tag, "ProviderAdapterTurnStartError");
        assert.equal(prompts, 0);
        const effective = yield* Effect.promise(() =>
          nativePermissions.get({ sessionID: nativeSessionId }),
        );
        assert.equal(permAction(effective.data.permission, "bash"), "allow");
      }),
  );

  it.effect.each([false, true])(
    "delivers Scient system guidance through the native prompt (external=%s)",
    (external) =>
      Effect.gen(function* () {
        const suffix = `awareness-${external}`;
        const capabilities = new Set(["documents:build", "skills:read", "compute"]);
        const expectedGuidance = external
          ? "host-guidance-without-capabilities"
          : `host-guidance-with-capabilities:${[...capabilities].sort().join(",")}`;
        yield* setMcpSession(threadIdOf(suffix), { capabilities });
        let guidanceCapabilities: ReadonlySet<string> | undefined;
        let orchestrationHasMcp: boolean | undefined;
        let installed = false;
        const { thread } = yield* openScientHarness(
          suffix,
          {
            event: subscribeTo(asyncEventStream()),
            mcp: { add: async () => ((installed = true), ok(true)) },
            session: {
              ...nativePermissionPeer(),
              create: async () => ok(sess("awareness-native")),
              promptAsync: async (input: { system?: string }) => {
                assert.include(input.system ?? "", expectedGuidance);
                assert.include(input.system ?? "", `host-orchestration:${!external}`);
                assert.include(input.system ?? "", "host-runtime:OpenCode");
                assert.notInclude(input.system ?? "", "preview_status");
                assert.notInclude(input.system ?? "", "device_list");
                return ok(true);
              },
              abort: async () => ok(true),
              children: async () => ok([]),
            },
          },
          {
            external,
            runtimeGuidance: (received) => {
              guidanceCapabilities = received;
              return received === undefined
                ? "host-guidance-without-capabilities"
                : `host-guidance-with-capabilities:${[...received].sort().join(",")}`;
            },
            orchestrationSystemPrompt: (hasMcp) => {
              orchestrationHasMcp = hasMcp;
              return `host-orchestration:${hasMcp}`;
            },
            runtimeInstructions: ({ harness }) => `host-runtime:${harness}`,
          },
        );
        yield* thread.startTurn("hello");
        assert.equal(installed, !external);
        assert.equal(orchestrationHasMcp, !external);
        if (external) assert.isUndefined(guidanceCapabilities);
        else assert.deepEqual([...(guidanceCapabilities ?? [])].sort(), [...capabilities].sort());
      }),
  );

  it.effect(
    "keeps settings servers and connectors distinct and reports undelivered connectors",
    () =>
      Effect.gen(function* () {
        const suffix = "connectors";
        const reports: Array<unknown> = [];
        let begins = 0;
        const connector = (serverName: string, displayName: string) => ({
          connectorId: `connector-${serverName}`,
          serverName,
          displayName,
          url: `http://127.0.0.1:43123/mcp/connectors/connector-${serverName}`,
        });
        yield* setMcpSession(threadIdOf(suffix), {
          connectors: [
            connector("github", "GitHub"),
            connector("linear", "Linear"),
            connector("notion", "Notion"),
            connector("overlap", "Overlap"),
            connector("sentry", "Sentry"),
          ],
          tools: {
            servers: [
              {
                name: "overlap",
                transport: { type: "stdio", command: "settings-mcp", args: [], env: [] },
              },
            ],
          },
          beginConnectorRegistration: Effect.sync((): McpConnectorRegistrationReporter => {
            begins++;
            return (outcome) => Effect.sync(() => void reports.push(outcome));
          }),
        });
        const added: Array<unknown> = [];
        let prompted = false;
        const { thread } = yield* openScientHarness(
          suffix,
          {
            event: subscribeTo(asyncEventStream()),
            mcp: {
              add: async (input: { readonly name: string }) => {
                added.push(input);
                // An unreachable connector must not stop the session.
                if (input.name === "github") throw new Error("connector unreachable");
                // A 200 answer still names failed or unusable servers.
                if (input.name === "notion")
                  return ok({ notion: { status: "failed", error: "connection refused" } });
                if (input.name === "sentry") return ok({ sentry: { status: "needs_auth" } });
                return ok({ [input.name]: { status: "connected" } });
              },
            },
            session: {
              ...nativePermissionPeer(),
              create: async () => ok(sess("connectors-native")),
              promptAsync: async () => ((prompted = true), ok(true)),
              abort: async () => ok(true),
              children: async () => ok([]),
            },
          },
          { external: false },
        );
        yield* thread.startTurn("hello");
        const remote = (url: string) => ({
          type: "remote",
          url,
          headers: { Authorization: "Bearer synthetic-opencode" },
          oauth: false,
        });
        const connectorUrl = (name: string) =>
          `http://127.0.0.1:43123/mcp/connectors/connector-${name}`;
        assert.deepEqual(added, [
          { name: "t3-code", config: remote("http://127.0.0.1:43123/mcp") },
          { name: "github", config: remote(connectorUrl("github")) },
          { name: "linear", config: remote(connectorUrl("linear")) },
          { name: "notion", config: remote(connectorUrl("notion")) },
          { name: "sentry", config: remote(connectorUrl("sentry")) },
          {
            name: "overlap",
            config: { type: "local", command: ["settings-mcp"], environment: {} },
          },
        ]);
        assert.isTrue(prompted);
        assert.equal(begins, 1);
        assert.deepEqual(reports, [
          {
            withheld: [
              { serverName: "github", reason: "registration-failed" },
              { serverName: "notion", reason: "registration-failed" },
              { serverName: "overlap", reason: "name-collision" },
              { serverName: "sentry", reason: "registration-failed" },
            ],
          },
        ]);
      }),
  );

  it.effect.each(["unresolved", "reconnect"] as const)(
    "reports partial OpenCode step usage for %s turns",
    (ending) =>
      Effect.gen(function* () {
        const nativeEvents = asyncEventStream();
        const push = (...events: ReadonlyArray<unknown>) =>
          Effect.forEach(events, (e) => Effect.promise(() => nativeEvents.push(e)), {
            discard: true,
          });
        let promptId = "";
        const { harness, thread } = yield* openScientHarness(`usage-${ending}`, {
          event: subscribeTo(nativeEvents),
          provider: {
            list: async () =>
              ok({
                all: [
                  {
                    id: MODEL.providerID,
                    models: { [MODEL.modelID]: { limit: { context: 200_000, output: 8_000 } } },
                  },
                ],
              }),
          },
          session: {
            ...nativePermissionPeer(),
            create: async () => ok(sess("root")),
            promptAsync: async (input: { messageID: string }) => (
              (promptId = input.messageID),
              ok(true)
            ),
            abort: async () => ok(true),
            children: async () => ok([]),
          },
        });
        // The first connection event is the stream handshake, not a reconnect.
        yield* push({ type: "server.connected", properties: {} });
        const turn = yield* thread.startTurn("hello");
        const step = (id: string, messageID = "assistant") => ({
          type: "message.part.updated",
          properties: {
            part: {
              type: "step-finish",
              id,
              sessionID: "root",
              messageID,
              reason: "stop",
              cost: 0.01,
              tokens: { input: 10, output: 5, reasoning: 2, cache: { read: 3, write: 4 } },
            },
          },
        });
        const assistant = (id: string, parentID: string) => ({
          type: "message.updated",
          properties: {
            sessionID: "root",
            info: { id, role: "assistant", time: { created: 1 }, parentID },
          },
        });
        yield* push(
          userMessage(promptId),
          step("one"),
          assistant("assistant", promptId),
          step("one"),
          step("two"),
          {
            type: "message.part.removed",
            properties: { sessionID: "root", messageID: "assistant", partID: "one" },
          },
          assistant("old-assistant", "old-prompt"),
          step("old", "old-assistant"),
          ...(ending === "unresolved"
            ? [step("unknown", "unknown-assistant")]
            : [{ type: "server.connected", properties: {} }]),
          status("busy"),
          status("idle"),
        );
        yield* turn.awaitTerminal();
        assert.deepEqual(
          harness.eventsOf("provider_turn.updated").at(-1)?.providerTurn.turnTokenUsage,
          {
            usageStatus: "partial",
            usageScope: "main_agent",
            inputTokens: 34,
            cachedInputTokens: 6,
            cacheCreationTokens: 8,
            outputTokens: 14,
            reasoningTokens: 4,
            hasSubagents: false,
          },
        );
      }),
  );

  it.effect.each(["policy-unconfirmed", "resume-unconfirmed"] as const)(
    "stops the session tree when a background wake continuation's narrowed policy is %s",
    (end) =>
      Effect.gen(function* () {
        const nativeEvents = asyncEventStream();
        const push = (...events: ReadonlyArray<unknown>) =>
          Effect.forEach(events, (e) => Effect.promise(() => nativeEvents.push(e)), {
            discard: true,
          });
        const root = "root";
        const permissions = new Map<string, unknown>();
        const promptIds: Array<string> = [];
        const aborted: Array<string> = [];
        const { thread, session, offers } = yield* openScientHarness("root-background-wake", {
          event: subscribeTo(nativeEvents),
          session: {
            create: async () => ok(sess(root)),
            get: async ({ sessionID }: { sessionID: string }) =>
              ok(
                sess(
                  sessionID,
                  permissions.has(sessionID) ? { permission: permissions.get(sessionID) } : {},
                ),
              ),
            update: async (input: {
              readonly sessionID: string;
              readonly permission?: unknown;
            }) => {
              // OpenCode acknowledges the changed root policy but does not apply it.
              if (input.sessionID === root && permissions.has(root)) return ok({ id: root });
              permissions.set(input.sessionID, input.permission);
              return ok({ id: input.sessionID });
            },
            messages: async () => ok([]),
            promptAsync: async ({ messageID }: { messageID: string }) => (
              promptIds.push(messageID),
              ok(true)
            ),
            children: async ({ sessionID }: { sessionID: string }) =>
              ok(sessionID === root ? [{ id: "ses_descendant" }] : []),
            abort: async ({ sessionID }: { sessionID: string }) => (
              aborted.push(sessionID),
              ok(true)
            ),
          },
        });
        const initial = yield* thread.startTurn("hello");
        yield* push(userMessage(promptIds[0]!), status("busy"), status("idle"));
        yield* initial.awaitTerminal();
        // OpenCode 1.19.5 saves a synthetic root prompt for the finished background task.
        yield* push(
          userMessage("msg_background_result"),
          {
            type: "message.part.updated",
            properties: {
              sessionID: root,
              part: {
                id: "prt_result",
                sessionID: root,
                messageID: "msg_background_result",
                type: "text",
                synthetic: true,
                text: '<task id="ses_child" state="completed">\n<summary>Done</summary>\n<task_result>\nCHILD_OK\n</task_result>\n</task>',
              },
            },
          },
          status("busy"),
        );
        assert.equal(offers.length, 1);
        const supervised = { runtimeMode: "approval-required" as const };
        if (end === "resume-unconfirmed") {
          // The resume reads its write back, so it already fails.
          const resumed = yield* session
            .resumeThread({
              providerThread: thread.currentProviderThread(),
              runtimePolicy: policyOf("approval-required"),
            })
            .pipe(Effect.exit);
          assert.isTrue(Exit.isFailure(resumed));
        }
        const failed = yield* thread
          .startTurn("", {
            createdBy: "agent",
            creationSource: "provider",
            runtimePolicy: supervised,
          })
          .pipe(Effect.exit);
        assert.isTrue(Exit.isFailure(failed));
        assert.isFalse(yield* session.hasPendingBackgroundWork!);
        // The unconfirmed resume or start already stopped the session tree.
        assert.sameMembers([...new Set(aborted)], [root, "ses_descendant"]);
        assert.deepEqual(aborted.slice(0, 2), [root, "ses_descendant"]);
        assert.isTrue(Option.isNone(yield* offers[0]!.dispatchIfCurrent!(Effect.succeed("stale"))));
      }),
  );
});
