import { expect, it } from "@effect/vitest";
import { AccountId } from "@t3tools/contracts/scient/accounts";
import {
  EnvironmentId,
  ProjectId,
  MessageId,
  RunId,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { PreviewTabId } from "@t3tools/contracts/preview";
import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import {
  type PreviewAutomationError,
  PreviewAutomationExecutionError,
  PreviewAutomationTimeoutError,
  PreviewAutomationControlInterruptedError,
  type PreviewAutomationOperation,
  type PreviewAutomationStatus,
} from "@t3tools/contracts/previewAutomation";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as ServerConfig from "../../../config.ts";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as FileSystem from "effect/FileSystem";
import * as TestClock from "effect/testing/TestClock";
import { ProjectionStoreV2 } from "../../../orchestration-v2/ProjectionStore.ts";
import { AccountsService } from "../../../scient/accounts/AccountsService.ts";
import { makeHarness, snapshotWhen, website } from "../../../scient/accounts/Accounts.testkit.ts";
import { McpInvocationContext } from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import {
  idleThreadProjection,
  liveThreadShell,
  liveThreadsLayer,
} from "../../McpToolAccess.testkit.ts";
import {
  PREVIEW_AUTOMATION_DEFAULT_TIMEOUT_MS,
  PreviewAutomationBroker,
  type PreviewAutomationInvokeInput,
} from "../../PreviewAutomationBroker.ts";
import {
  PERSON_SIGN_IN_PENDING,
  personSignInKey,
} from "../../../scient/accounts/agent/personSignIn.ts";
import { layerStandard, layerSnapshot } from "./handlers.ts";
import { PreviewStandardToolkit, PreviewSnapshotToolkit } from "./tools.ts";

// Reuse the scoped server directory across calls in one test, including its denied actions.
const previewServer = (prefix: string) =>
  ServerConfig.layerTest(process.cwd(), { prefix }).pipe(
    Layer.provideMerge(NodeServices.layer),
    Layer.build,
    Effect.map(Layer.succeedContext),
  );

it.effect(
  "an interrupted action returns a fresh page without replay, except on takeover, Stop or revocation",
  () =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("intervention");
      const environmentId = EnvironmentId.make("intervention");
      const tabId = "work-tab";
      const url = "https://example.test/";
      const { service } = yield* makeHarness();
      const requestLog: PreviewAutomationInvokeInput[] = [];
      const checking = Deferred.makeUnsafe<void>();
      const proceed = Deferred.makeUnsafe<void>();
      let scenario: "resume" | "takeover" | "stop" | "revoke" = "resume";
      const dependencies = Layer.mergeAll(
        liveThreadsLayer,
        yield* previewServer("intervention-"),
        Layer.succeed(McpInvocationContext, {
          environmentId,
          requestNamespace: "intervention",
          issuedAt: 0,
          client: undefined,
          capabilities: new Set(["preview"] as const),
          thread: {
            threadId,
            providerSessionId: "intervention",
            providerInstanceId: ProviderInstanceId.make("codex"),
          },
        }),
        Layer.succeed(AccountsService, service),
        Layer.mock(ProjectionStoreV2)({
          getThreadRecords: () => Effect.succeed(idleThreadProjection(liveThreadShell(threadId))),
        }),
        Layer.mock(PreviewAutomationBroker)({
          invoke: <A>(request: PreviewAutomationInvokeInput) =>
            Effect.gen(function* () {
              requestLog.push(request);
              if (request.operation === "type")
                return yield* new PreviewAutomationControlInterruptedError({
                  environmentId,
                  threadId,
                  clientId: "server-browser",
                  connectionId: "browser",
                  requestId: "request",
                  operation: request.operation,
                  tabId,
                  timeoutMs: 15000,
                  reason: "humanControl",
                  remoteTag: "BrowserControlInterrupted",
                  remoteMessageLength: 0,
                  cause: undefined,
                });
              if (request.operation === "snapshot")
                return { url, title: "Draft", accessibilityTree: "textbox: human draft" } as A;
              const waiting = (request.input as { waitForQuiet?: boolean }).waitForQuiet;
              if (waiting && scenario === "stop") {
                yield* Deferred.succeed(checking, undefined);
                yield* Deferred.await(proceed);
              }
              if (waiting && scenario === "revoke")
                yield* service.setAgentAccess(false).pipe(Effect.orDie);
              return {
                tabId,
                available: true,
                visible: true,
                url,
                title: "Draft",
                loading: false,
                profiles: [{ id: "default", name: "Main" }],
                tabs: [{ tabId, profileId: "default", url }],
                control: {
                  owner: "human",
                  ownedByCaller: true,
                  generation: 1,
                  ...(scenario === "takeover"
                    ? {}
                    : { intervention: waiting ? "ready" : "waiting" }),
                },
              } as A;
            }),
        }),
      );
      const toolkit = yield* PreviewStandardToolkit.pipe(
        Effect.provide(
          McpToolAccess.HandlersLayer.layer(layerStandard).pipe(Layer.provide(dependencies)),
        ),
      );
      const act = toolkit
        .handle("preview_act", { action: "type", text: "stale", clear: true, tabId })
        .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(dependencies));
      const result = (yield* act).at(-1)?.encodedResult;
      expect(result).toMatchObject({
        interrupted: true,
        tabId,
        snapshot: { accessibilityTree: "textbox: human draft" },
        guidance: expect.stringContaining("Preserve"),
      });
      expect(requestLog.map((r) => r.operation)).toEqual(["status", "type", "status", "snapshot"]);
      expect(requestLog.at(-1)).toMatchObject({
        tabId,
        input: { pixelsRequired: false, resumeAfterGesture: true },
      });
      scenario = "takeover";
      expect(yield* act.pipe(Effect.flip)).toMatchObject({ reason: "humanControl" });
      scenario = "stop";
      const running = yield* act.pipe(Effect.forkChild);
      yield* Deferred.await(checking);
      yield* Fiber.interrupt(running);
      yield* Deferred.succeed(proceed, undefined);
      scenario = "revoke";
      expect(yield* act.pipe(Effect.flip)).toMatchObject({ _tag: "AccountsError" });
      expect(requestLog.filter((r) => r.operation === "snapshot")).toHaveLength(1);
    }).pipe(Effect.scoped),
);

it.effect(
  "revoking an open tab blocks every preview action and hides its current-page metadata without prompting",
  () =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("accounts-preview-thread");
      const shell = liveThreadShell(threadId);
      const status: PreviewAutomationStatus = {
        available: true,
        visible: true,
        tabId: "work-tab",
        url: "https://example.com",
        title: "Private page",
        loading: true,
        dialog: { type: "alert", message: "Private dialog", defaultValue: "" },
        downloads: [
          {
            fileName: "private.txt",
            path: "/synthetic/private.txt",
            sizeBytes: 1,
            url: "https://example.com",
            completedAt: "2026-10-26T00:00:00.000Z",
          },
        ],
        profiles: [
          { id: "work", name: "Work" },
          { id: "default", name: "Default" },
        ],
        defaultProfileId: "work",
        tabs: [
          { tabId: "work-tab", url: "https://example.com", profileId: "work" },
          { tabId: "default-tab", url: null, profileId: "default" },
        ],
      };
      const { service } = yield* makeHarness();
      let actions = 0;
      const targets: Array<string | undefined> = [];
      const base = Layer.mergeAll(
        liveThreadsLayer,
        yield* previewServer("accounts-preview-test-"),
        Layer.succeed(McpInvocationContext, {
          environmentId: EnvironmentId.make("accounts-preview-environment"),
          requestNamespace: "accounts-preview",
          issuedAt: 0,
          client: undefined,
          capabilities: new Set(["preview"] as const),
          thread: {
            threadId,
            providerSessionId: "accounts-preview",
            providerInstanceId: ProviderInstanceId.make("codex"),
          },
        }),
        Layer.mock(PreviewAutomationBroker)({
          invoke: <A>(request: { operation: string; tabId?: string }) =>
            Effect.sync(() => {
              if (request.operation !== "status") {
                actions++;
                targets.push(request.tabId);
              }
              return (request.operation === "click" ? {} : status) as A;
            }),
        }),
      );
      const dependencies = Layer.mergeAll(
        base,
        Layer.succeed(AccountsService, service),
        Layer.mock(ProjectionStoreV2)({
          getThreadRecords: () => Effect.succeed(idleThreadProjection(shell)),
        }),
      );
      const toolkit = yield* PreviewStandardToolkit.pipe(
        Effect.provide(
          McpToolAccess.HandlersLayer.layer(layerStandard).pipe(Layer.provide(dependencies)),
        ),
      );
      const snapshot = yield* PreviewSnapshotToolkit.pipe(
        Effect.provide(
          McpToolAccess.HandlersLayer.layer(layerSnapshot).pipe(Layer.provide(dependencies)),
        ),
      );
      const run = <A, E, R>(effect: Effect.Effect<Stream.Stream<A, E, R>, E, R>) =>
        effect.pipe(Stream.unwrap, Stream.runCollect);
      const calls = [
        () =>
          toolkit
            .handle("preview_navigate", { url: "https://example.com" })
            .pipe(Stream.unwrap, Stream.runDrain),
        () =>
          toolkit
            .handle("preview_act", { action: "click", selector: "button" })
            .pipe(Stream.unwrap, Stream.runDrain),
        () =>
          toolkit
            .handle("preview_act", { action: "type", text: "query" })
            .pipe(Stream.unwrap, Stream.runDrain),
        () =>
          toolkit
            .handle("preview_act", { action: "press", key: "Enter" })
            .pipe(Stream.unwrap, Stream.runDrain),
        () =>
          toolkit
            .handle("preview_act", { action: "scroll", deltaY: 1 })
            .pipe(Stream.unwrap, Stream.runDrain),
        () =>
          toolkit
            .handle("preview_evaluate", { tabId: "work-tab", expression: "document.title" })
            .pipe(Stream.unwrap, Stream.runDrain),
        () =>
          toolkit
            .handle("preview_act", { action: "hover", selector: "button" })
            .pipe(Stream.unwrap, Stream.runDrain),
        () =>
          toolkit
            .handle("preview_act", { action: "select", selector: "select", values: [] })
            .pipe(Stream.unwrap, Stream.runDrain),
        () =>
          toolkit
            .handle("preview_act", { action: "drag", source: "#source", target: "#target" })
            .pipe(Stream.unwrap, Stream.runDrain),
        () =>
          toolkit
            .handle("preview_act", { action: "upload", paths: [] })
            .pipe(Stream.unwrap, Stream.runDrain),
        () =>
          toolkit.handle("preview_dialog", { accept: true }).pipe(Stream.unwrap, Stream.runDrain),
        () =>
          toolkit.handle("preview_resize", { mode: "fill" }).pipe(Stream.unwrap, Stream.runDrain),
        () =>
          toolkit
            .handle("preview_set_appearance", { colorScheme: "dark" })
            .pipe(Stream.unwrap, Stream.runDrain),
        () =>
          toolkit
            .handle("preview_wait_for", { selector: "button" })
            .pipe(Stream.unwrap, Stream.runDrain),
        () => toolkit.handle("preview_recording_start", {}).pipe(Stream.unwrap, Stream.runDrain),
        () => toolkit.handle("preview_recording_stop", {}).pipe(Stream.unwrap, Stream.runDrain),
        () => snapshot.handle("preview_snapshot", {}).pipe(Stream.unwrap, Stream.runDrain),
      ];
      yield* service.setControls({ target: { type: "profile", profileId: "work" }, access: "ask" });
      yield* run(toolkit.handle("preview_act", { action: "click", selector: "button" })).pipe(
        Effect.provide(dependencies),
      );
      expect(actions).toBe(1);
      // The check reads the current tab, but an unnamed tab stays unnamed for the browser.
      expect(targets).toEqual([undefined]);
      // Answering a dialog returns a status, which lists no other profile the agent may not use.
      yield* service.setControls({
        target: { type: "profile", profileId: "default" },
        access: "off",
      });
      const answered = yield* run(toolkit.handle("preview_dialog", { accept: true })).pipe(
        Effect.provide(dependencies),
      );
      expect(answered.at(-1)?.result).toMatchObject({
        tabId: "work-tab",
        profiles: [{ id: "work" }],
        tabs: [{ tabId: "work-tab" }],
      });
      yield* service.setControls({
        target: { type: "profile", profileId: "default" },
        access: "allowed",
      });
      for (const revoke of [
        service.setAgentAccess(false),
        service.setAgentAccess(true).pipe(
          Effect.andThen(
            service.setControls({
              target: { type: "profile", profileId: "work" },
              access: "off",
            }),
          ),
        ),
        service.setControls({
          target: { type: "profile", profileId: "work" },
          access: "allowed",
          scope: { type: "projects", projectIds: [ProjectId.make("excluded-project")] },
        }),
      ]) {
        yield* revoke;
        for (const call of calls) {
          const error = yield* call().pipe(Effect.flip, Effect.provide(dependencies));
          expect(error).toMatchObject({ _tag: "AccountsError", reason: "denied" });
        }
        const response = yield* run(toolkit.handle("preview_status", {})).pipe(
          Effect.provide(dependencies),
        );
        const filtered = response.at(-1)?.result;
        expect(filtered).toMatchObject({ tabId: null, url: null, title: null, loading: false });
        expect(filtered).not.toHaveProperty("dialog");
        expect(filtered).not.toHaveProperty("downloads");
        expect(filtered).not.toHaveProperty("defaultProfileId");
        expect(filtered).not.toMatchObject({
          tabs: expect.arrayContaining([expect.objectContaining({ profileId: "work" })]),
        });
      }
      expect(actions).toBe(2);
      expect((yield* service.snapshot).approvals).toEqual([]);
      const legacy = yield* PreviewStandardToolkit.pipe(
        Effect.provide(McpToolAccess.HandlersLayer.layer(layerStandard).pipe(Layer.provide(base))),
      );
      yield* run(legacy.handle("preview_act", { action: "click", selector: "button" })).pipe(
        Effect.provide(base),
      );
      expect(actions).toBe(3);
    }).pipe(Effect.scoped),
);

it.effect(
  "no agent reads or drives a tab while the user signs in there, nor a university's sign-in after",
  () =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("accounts-signing-thread");
      const shell = liveThreadShell(threadId);
      let url = "https://example.com/login";
      const status = (): PreviewAutomationStatus => ({
        available: true,
        visible: true,
        tabId: "sign-in-tab",
        url,
        title: "Sign in",
        loading: false,
        profiles: [{ id: "default", name: "Main" }],
        tabs: [{ tabId: "sign-in-tab", url, profileId: "default" }],
      });
      const { service } = yield* makeHarness();
      const reached: string[] = [];
      const dependencies = Layer.mergeAll(
        liveThreadsLayer,
        yield* previewServer("accounts-signing-test-"),
        Layer.succeed(McpInvocationContext, {
          environmentId: EnvironmentId.make("accounts-signing-environment"),
          requestNamespace: "accounts-signing",
          issuedAt: 0,
          client: undefined,
          capabilities: new Set(["preview"] as const),
          thread: {
            threadId,
            providerSessionId: "accounts-signing",
            providerInstanceId: ProviderInstanceId.make("codex"),
          },
        }),
        Layer.mock(PreviewAutomationBroker)({
          invoke: <A>(request: { operation: string }) =>
            Effect.sync(() => {
              if (request.operation !== "status") reached.push(request.operation);
              return (request.operation === "status" ? status() : {}) as A;
            }),
        }),
        Layer.succeed(AccountsService, service),
        Layer.mock(ProjectionStoreV2)({
          getThreadRecords: () => Effect.succeed(idleThreadProjection(shell)),
        }),
      );
      const toolkit = yield* PreviewStandardToolkit.pipe(
        Effect.provide(
          McpToolAccess.HandlersLayer.layer(layerStandard).pipe(Layer.provide(dependencies)),
        ),
      );
      const snapshot = yield* PreviewSnapshotToolkit.pipe(
        Effect.provide(
          McpToolAccess.HandlersLayer.layer(layerSnapshot).pipe(Layer.provide(dependencies)),
        ),
      );
      const reads = [
        () =>
          snapshot
            .handle("preview_snapshot", { tabId: "sign-in-tab" })
            .pipe(Stream.unwrap, Stream.runDrain),
        () =>
          toolkit
            .handle("preview_evaluate", { tabId: "sign-in-tab", expression: "document.body" })
            .pipe(Stream.unwrap, Stream.runDrain),
        () =>
          toolkit
            .handle("preview_wait_for", { tabId: "sign-in-tab", selector: "input" })
            .pipe(Stream.unwrap, Stream.runDrain),
        () =>
          toolkit
            .handle("preview_act", { tabId: "sign-in-tab", action: "click", selector: "a" })
            .pipe(Stream.unwrap, Stream.runDrain),
        // Opening would reuse the tab, named or current.
        () =>
          toolkit
            .handle("preview_open", { tabId: "sign-in-tab", url: "https://example.org/" })
            .pipe(Stream.unwrap, Stream.runDrain),
        () =>
          toolkit
            .handle("preview_open", { url: "https://example.org/" })
            .pipe(Stream.unwrap, Stream.runDrain),
      ];
      const refused = Effect.forEach(reads, (read) =>
        read().pipe(
          Effect.flip,
          Effect.provide(dependencies),
          Effect.map((error) => (error as { message?: string }).message),
        ),
      );
      const attempt = {
        attemptId: "attempt-1",
        threadId: ThreadId.make("user-thread"),
        tabId: "sign-in-tab",
        accountId: AccountId.make("acc_signing_fixture"),
      };
      // Typing, a person finishing, a code waiting: every state of an attempt is closed.
      for (const state of ["typing", "person", "pending"] as const) {
        yield* service.setAttempt({ ...attempt, state });
        expect(yield* refused).toEqual(
          reads.map(() => "The user is signing in on this tab. Wait for scient_account_sign_in."),
        );
      }
      expect(reached).toEqual([]);
      // Listing shows neither the tab nor its address, to the agent that started it or another.
      for (const thread of [attempt.threadId, ThreadId.make("another-thread")]) {
        const listed = yield* toolkit.handle("preview_status", {}).pipe(
          Stream.unwrap,
          Stream.runCollect,
          Effect.provideService(McpInvocationContext, {
            environmentId: EnvironmentId.make("accounts-signing-environment"),
            requestNamespace: "accounts-signing",
            issuedAt: 0,
            client: undefined,
            capabilities: new Set(["preview"] as const),
            thread: {
              threadId: thread,
              providerSessionId: "accounts-signing",
              providerInstanceId: ProviderInstanceId.make("codex"),
            },
          }),
          Effect.provide(dependencies),
        );
        const status = listed.at(-1)?.result;
        expect(status).toMatchObject({ tabId: null, url: null, title: null, tabs: [] });
        expect(JSON.stringify(status)).not.toContain("example.com/login");
      }
      yield* service.removeAttempt(attempt.attemptId);
      // Once it ends, the agent's read reaches the browser again.
      yield* snapshot
        .handle("preview_snapshot", { tabId: "sign-in-tab" })
        .pipe(Stream.unwrap, Stream.runDrain, Effect.exit, Effect.provide(dependencies));
      expect(reached).toEqual(["snapshot"]);
      // Afterwards, the tab on a university's learned sign-in page stays closed.
      yield* service.save({
        name: "Example University",
        details: {
          kind: "website",
          sites: ["example.edu", "https://idp.example.edu"],
          institution: {
            name: "Example University",
            entityId: "https://idp.example.edu/shibboleth",
            domain: "example.edu",
          },
        },
        secrets: {},
      });
      url = "https://idp.example.edu/simplesaml/login";
      expect(yield* refused).toHaveLength(reads.length);
      expect(reached).toEqual(["snapshot"]);
    }).pipe(Effect.scoped),
);

it.effect("the account check before an action spends the action's budget, not its own", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("accounts-budget-thread");
    const shell = liveThreadShell(threadId);
    const environmentId = EnvironmentId.make("accounts-budget-environment");
    const status: PreviewAutomationStatus = {
      available: true,
      visible: true,
      tabId: "work-tab",
      url: "https://example.com",
      title: "Page",
      loading: false,
      profiles: [{ id: "work", name: "Work" }],
      tabs: [{ tabId: "work-tab", url: "https://example.com", profileId: "work" }],
    };
    const { service } = yield* makeHarness();
    // How long each operation takes in the browser; one that runs past its budget times out then.
    const takes: Partial<Record<PreviewAutomationOperation, number>> = {};
    // The budgets each action reached the browser with: the broker's and the one its host reads.
    const dispatched: Array<{ envelope: number | undefined; input: number | undefined }> = [];
    let reached = Deferred.makeUnsafe<void>();
    // How long finding the thread's Accounts session takes, and the status checks sent after it.
    let lookupMs = 0;
    let statusChecks = 0;
    const dependencies = Layer.mergeAll(
      liveThreadsLayer,
      yield* previewServer("accounts-budget-test-"),
      Layer.succeed(McpInvocationContext, {
        environmentId,
        requestNamespace: "accounts-budget",
        issuedAt: 0,
        client: undefined,
        capabilities: new Set(["preview"] as const),
        thread: {
          threadId,
          providerSessionId: "accounts-budget",
          providerInstanceId: ProviderInstanceId.make("codex"),
        },
      }),
      Layer.mock(PreviewAutomationBroker)({
        invoke: <A>(request: PreviewAutomationInvokeInput) => {
          const dispatch = Effect.sync(() => {
            if (request.operation === "status") statusChecks += 1;
            else
              dispatched.push({
                envelope: request.timeoutMs,
                input: (request.input as { timeoutMs?: number }).timeoutMs,
              });
          });
          const budgetMs = request.timeoutMs ?? PREVIEW_AUTOMATION_DEFAULT_TIMEOUT_MS;
          const spentMs = takes[request.operation] ?? 0;
          // Signalled just before the browser's timer starts, so the clock moves past it.
          const sleep = (ms: number) =>
            Deferred.succeed(reached, undefined).pipe(Effect.andThen(Effect.sleep(ms)));
          return spentMs <= budgetMs
            ? dispatch.pipe(Effect.andThen(sleep(spentMs)), Effect.as(status as A))
            : dispatch.pipe(
                Effect.andThen(sleep(budgetMs)),
                Effect.andThen(
                  new PreviewAutomationTimeoutError({
                    operation: request.operation,
                    environmentId,
                    threadId,
                    clientId: "server-browser",
                    connectionId: "accounts-budget-connection",
                    requestId: "preview-1",
                    timeoutMs: budgetMs,
                  }),
                ),
              );
        },
      }),
      Layer.succeed(AccountsService, service),
      Layer.mock(ProjectionStoreV2)({
        getThreadRecords: () =>
          lookupMs === 0
            ? Effect.succeed(idleThreadProjection(shell))
            : Deferred.succeed(reached, undefined).pipe(
                Effect.andThen(Effect.sleep(lookupMs)),
                Effect.as(idleThreadProjection(shell)),
              ),
      }),
    );
    const toolkit = yield* PreviewStandardToolkit.pipe(
      Effect.provide(
        McpToolAccess.HandlersLayer.layer(layerStandard).pipe(Layer.provide(dependencies)),
      ),
    );
    yield* service.setControls({ target: { type: "profile", profileId: "work" }, access: "ask" });
    const waitFor = Effect.fn(function* (
      ms: Partial<Record<PreviewAutomationOperation, number>>,
      timeoutMs?: number,
    ) {
      Object.assign(takes, ms);
      dispatched.length = 0;
      reached = Deferred.makeUnsafe<void>();
      const call = yield* Effect.timed(
        toolkit
          .handle("preview_wait_for", {
            selector: "#done",
            ...(timeoutMs === undefined ? {} : { timeoutMs }),
          })
          .pipe(Stream.unwrap, Stream.runDrain, Effect.flip),
      ).pipe(Effect.provide(dependencies), Effect.forkChild);
      // The handler reads real files before it reaches the browser; move the clock once it has.
      yield* Deferred.await(reached);
      yield* TestClock.adjust("20 minutes");
      const [took, error] = yield* Fiber.join(call);
      return { tookMs: Duration.toMillis(took), error: error._tag, dispatched: [...dispatched] };
    });
    // A slow check leaves the wait what remains, in the browser's own timer too.
    expect(yield* waitFor({ status: 2_000, waitFor: Number.POSITIVE_INFINITY }, 5_000)).toEqual({
      tookMs: 5_000,
      error: "PreviewAutomationTimeoutError",
      dispatched: [{ envelope: 3_000, input: 3_000 }],
    });
    // The agent left the budget to the default, which the browser then reads as given.
    expect(yield* waitFor({ status: 2_000 })).toEqual({
      tookMs: PREVIEW_AUTOMATION_DEFAULT_TIMEOUT_MS,
      error: "PreviewAutomationTimeoutError",
      dispatched: [
        {
          envelope: PREVIEW_AUTOMATION_DEFAULT_TIMEOUT_MS - 2_000,
          input: PREVIEW_AUTOMATION_DEFAULT_TIMEOUT_MS - 2_000,
        },
      ],
    });
    // A check that used the whole budget sends nothing; a stuck one ends with the agent's budget.
    expect(yield* waitFor({ status: 5_000 }, 5_000)).toEqual({
      tookMs: 5_000,
      error: "PreviewAccountCheckTimeoutError",
      dispatched: [],
    });
    expect(yield* waitFor({ status: Number.POSITIVE_INFINITY }, 5_000)).toEqual({
      tookMs: 5_000,
      error: "PreviewAutomationTimeoutError",
      dispatched: [],
    });
    // regression: a session lookup that used the whole budget still sent the status check.
    lookupMs = 5_000;
    statusChecks = 0;
    expect(yield* waitFor({}, 5_000)).toEqual({
      tookMs: 5_000,
      error: "PreviewAccountCheckTimeoutError",
      dispatched: [],
    });
    expect(statusChecks).toBe(0);
  }).pipe(Effect.scoped),
);

it.effect(
  "Chrome needs explicit selection and a current account grant for every preview action",
  () =>
    Effect.gen(function* () {
      const { service } = yield* makeHarness();
      const threadId = ThreadId.make("chrome-thread");
      const shell = liveThreadShell(threadId);
      const operations: PreviewAutomationInvokeInput[] = [];
      const profileId = "chrome-0123456789abcdef0123456789abcdef";
      let scheduledTaskId: ScheduledTaskId | undefined;
      const messageId = MessageId.make("message");
      const tabId = "chrome:tab:one";
      const base = Layer.mergeAll(
        liveThreadsLayer,
        yield* previewServer("accounts-preview-test-"),
        Layer.succeed(McpInvocationContext, {
          environmentId: EnvironmentId.make("accounts-preview-environment"),
          requestNamespace: "accounts-preview",
          issuedAt: 0,
          client: undefined,
          capabilities: new Set(["preview"] as const),
          thread: {
            threadId,
            providerSessionId: "accounts-preview",
            providerInstanceId: ProviderInstanceId.make("codex"),
          },
        }),

        Layer.mock(PreviewAutomationBroker)({
          invoke: <A>(request: PreviewAutomationInvokeInput) =>
            Effect.sync(() => {
              operations.push(request);
              const lookup =
                request.operation === "status" &&
                (request.input as { profileId?: string }).profileId === profileId;
              const current = request.operation === "open" ? tabId : (request.tabId ?? null);
              return {
                available: true,
                visible: false,
                tabId: current,
                url: current ? "https://example.test/" : null,
                title: null,
                loading: false,
                ...(lookup ? { chromeListing: "original" } : {}),
                tabs: lookup
                  ? []
                  : [
                      {
                        tabId: current ?? "chrome:pick:one",
                        url: "https://example.test/",
                        profileId,
                      },
                    ],
                profiles: [{ id: profileId, name: "University" }],
              } as A;
            }),
        }),
      );
      const dependencies = Layer.mergeAll(
        base,
        Layer.succeed(AccountsService, service),
        Layer.mock(ProjectionStoreV2)({
          getThreadRecords: () =>
            Effect.succeed({
              ...idleThreadProjection(shell),
              runs: [
                {
                  id: RunId.make("run"),
                  ordinal: 1,
                  status: "running",
                  userMessageId: messageId,
                } as OrchestrationV2Run,
              ],
              messages: [{ id: messageId, scheduledTaskId } as OrchestrationV2ConversationMessage],
            }),
        }),
      );
      const toolkit = yield* PreviewStandardToolkit.pipe(
        Effect.provide(
          McpToolAccess.HandlersLayer.layer(layerStandard).pipe(Layer.provide(dependencies)),
        ),
      );

      const list = () =>
        toolkit
          .handle("preview_status", { browser: "chrome" })
          .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(dependencies));
      const pick = "chrome:pick:one";
      expect((yield* list()).at(-1)?.result).toMatchObject({ tabs: [{ tabId: pick, profileId }] });
      expect(operations[0]?.input).toEqual({ browser: "chrome" });
      yield* toolkit
        .handle("preview_open", { tabId: pick, url: "https://other.test/" })
        .pipe(Stream.unwrap, Stream.runDrain, Effect.flip, Effect.provide(dependencies));
      expect(operations).toHaveLength(1);
      const opened = yield* toolkit
        .handle("preview_open", { tabId: pick })
        .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(dependencies));
      expect(opened.at(-1)?.result).toMatchObject({ tabId });
      expect(operations.at(-1)).toMatchObject({
        operation: "open",
        tabId: pick,
        input: { profileId },
      });
      const borrowed = operations.at(-1)?.chromeLifetime;
      expect(borrowed?.signal.aborted).toBe(false);
      yield* service.setControls({ target: { type: "profile", profileId }, access: "ask" });
      expect(borrowed?.signal.aborted).toBe(true);
      yield* service.setControls({ target: { type: "profile", profileId }, access: "allowed" });
      const create = { profileId, url: "https://example.test/", open: false };
      for (const bad of [
        { profileId },
        { ...create, tabId: "default-tab" },
        { ...create, target: { kind: "environment-port", port: 3000 } },
      ]) {
        yield* toolkit
          .handle("preview_open", bad)
          .pipe(Stream.unwrap, Stream.runDrain, Effect.flip, Effect.provide(dependencies));
      }
      const legacy = yield* PreviewStandardToolkit.pipe(
        Effect.provide(McpToolAccess.HandlersLayer.layer(layerStandard).pipe(Layer.provide(base))),
      );
      expect(
        yield* legacy
          .handle("preview_open", create)
          .pipe(Stream.unwrap, Stream.runDrain, Effect.flip, Effect.provide(base)),
      ).toMatchObject({ _tag: "AccountsError", reason: "denied" });
      expect(operations).toHaveLength(3);
      operations.length = 0;

      const target = { type: "profile" as const, profileId };
      yield* service.setControls({ target, access: "ask" });
      const open = toolkit
        .handle("preview_open", create)
        .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(dependencies));
      for (const decision of ["deny", "once"] as const) {
        const waiting = yield* open.pipe(Effect.forkChild);
        const approval = (yield* snapshotWhen(service, (snapshot) => snapshot.approvals.length > 0))
          .approvals[0]!;
        expect(approval).toMatchObject({ target, action: "open-profile" });
        expect(operations.at(-1)).toMatchObject({
          operation: "status",
          input: { browser: "chrome", profileId },
        });
        expect(operations.some((op) => op.operation === "open")).toBe(false);
        yield* service.respondApproval(approval.approvalId, decision);
        if (decision === "deny") {
          expect(yield* Fiber.join(waiting).pipe(Effect.flip)).toMatchObject({ reason: "denied" });
        } else {
          expect((yield* Fiber.join(waiting)).at(-1)?.result).toMatchObject({ tabId });
          // Nothing looks at a Chrome page for a saved sign-in after the open.
          expect(operations.at(-1)).toMatchObject({
            operation: "open",
            input: {
              ...create,
              chromeListing: "original",
              reuseExistingTab: false,
            },
          });
        }
      }
      const created = operations.at(-1)?.chromeLifetime;
      expect(created?.signal.aborted).toBe(false);
      yield* service.setControls({
        target,
        scope: { type: "projects", projectIds: [ProjectId.make("another-project")] },
      });
      expect(created?.signal.aborted).toBe(true);
      yield* service.setControls({ target, scope: { type: "all-projects" } });
      yield* service.setControls({ target, access: "allowed" });
      yield* open;
      const approved = operations.at(-1)?.chromeLifetime;
      yield* service.setControls({ target, access: "ask" });
      // The previous Once approval still covers this conversation.
      expect(approved?.signal.aborted).toBe(false);
      yield* service.setControls({ target, access: "off" });
      expect(approved?.signal.aborted).toBe(true);
      yield* service.setControls({ target, access: "allowed" });
      yield* open;
      const remaining = operations.at(-1)?.chromeLifetime;
      expect(remaining?.signal.aborted).toBe(false);
      operations.length = 0;
      const account = yield* service.save(website());
      scheduledTaskId = ScheduledTaskId.make("task:hours");
      yield* service.updateTaskPin(scheduledTaskId, () => ({
        scheduledTaskId: "task:hours",
        accountId: account.accountId,
        profileId: "default",
        environmentId: "accounts-preview-environment",
        username: "synthetic-user",
        projectId: shell.projectId,
      }));
      expect(yield* open.pipe(Effect.flip)).toMatchObject({ reason: "denied" });
      expect((yield* list()).at(-1)?.result).toMatchObject({ profiles: [], tabs: [] });
      scheduledTaskId = undefined;
      yield* service.setAgentAccess(false);
      expect(remaining?.signal.aborted).toBe(true);
      expect(yield* open.pipe(Effect.flip)).toMatchObject({ reason: "denied" });
      const denied = yield* toolkit
        .handle("preview_act", { tabId, action: "click", locator: "button" })
        .pipe(Stream.unwrap, Stream.runDrain, Effect.flip, Effect.provide(dependencies));
      expect(denied).toMatchObject({ _tag: "AccountsError", reason: "denied" });
      expect((yield* list()).at(-1)?.result).toMatchObject({ tabs: [] });
      expect(operations.map((op) => op.operation)).toEqual([
        "status",
        "status",
        "status",
        "status",
        "status",
      ]);
    }),
);

it.effect("preview_evaluate waits as long as asked and writes a large result to a file", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("evaluate");
    const requests: PreviewAutomationInvokeInput[] = [];
    const rows = "row\n".repeat(30_000);
    let value: unknown = rows;
    const dependencies = Layer.mergeAll(
      liveThreadsLayer,
      yield* previewServer("evaluate-"),
      Layer.succeed(McpInvocationContext, {
        environmentId: EnvironmentId.make("evaluate"),
        requestNamespace: "evaluate",
        issuedAt: 0,
        client: undefined,
        capabilities: new Set(["preview"] as const),
        thread: {
          threadId,
          providerSessionId: "evaluate",
          providerInstanceId: ProviderInstanceId.make("codex"),
        },
      }),
      Layer.mock(PreviewAutomationBroker)({
        invoke: <A>(request: PreviewAutomationInvokeInput) =>
          Effect.sync(() => {
            requests.push(request);
            return (request.operation === "evaluate" ? value : { tabId: "work-tab" }) as A;
          }),
      }),
    );
    const toolkit = yield* PreviewStandardToolkit.pipe(
      Effect.provide(
        McpToolAccess.HandlersLayer.layer(layerStandard).pipe(Layer.provide(dependencies)),
      ),
    );
    const evaluate = (params: Parameters<typeof toolkit.handle<"preview_evaluate">>[1]) =>
      toolkit.handle("preview_evaluate", params).pipe(
        Stream.unwrap,
        Stream.runCollect,
        Effect.map((results) => results.at(-1)?.encodedResult),
        Effect.provide(dependencies),
      );

    const saved = (yield* evaluate({
      tabId: "work-tab",
      expression: "rows()",
      timeoutMs: 300_000,
    })) as { readonly valuePath: string; readonly valueBytes: number };
    expect(saved.valuePath).toMatch(/browser-evaluate-[^/\\]+\.txt$/);
    const written = yield* FileSystem.FileSystem.pipe(
      Effect.flatMap((fileSystem) => fileSystem.readFileString(saved.valuePath)),
      Effect.provide(dependencies),
    );
    expect(written).toBe(rows);
    // The size given is the file's, the text as written rather than its JSON.
    expect(saved.valueBytes).toBe(Buffer.byteLength(rows, "utf8"));
    // The agent's limit is the browser's own deadline, not an input the page script sees.
    const sent = requests.find((request) => request.operation === "evaluate");
    expect(sent).toMatchObject({ timeoutMs: 300_000, input: { expression: "rows()" } });
    expect(sent?.input).not.toHaveProperty("timeoutMs");
    // Only the agent's own script can claim a download as the agent's; the page cannot set it.
    expect(sent?.agentScript).toBe(true);
    expect(requests.filter((request) => request.operation !== "evaluate")).not.toContainEqual(
      expect.objectContaining({ agentScript: true }),
    );

    value = { rows: 3 };
    expect(yield* evaluate({ tabId: "work-tab", expression: "count()" })).toEqual({
      value: { rows: 3 },
    });
  }).pipe(Effect.scoped),
);

it.effect("a look at a tab left on the person's sign-in waits for them, then reads the page", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("person-sign-in-thread");
    const shell = liveThreadShell(threadId);
    const requestedUrl = "https://docs.google.com/document/d/synthetic/edit";
    let url = "https://accounts.google.com/v3/signin/challenge/pwd";
    const status = (): PreviewAutomationStatus => ({
      available: true,
      visible: true,
      tabId: "agent-tab",
      url,
      title: "Sign in",
      loading: false,
      profiles: [{ id: "default", name: "Main" }],
      tabs: [{ tabId: "agent-tab", url, profileId: "default" }],
    });
    const { service } = yield* makeHarness();
    const reached: string[] = [];
    const looked = Deferred.makeUnsafe<void>();
    const dependencies = Layer.mergeAll(
      liveThreadsLayer,
      yield* previewServer("person-sign-in-test-"),
      Layer.succeed(McpInvocationContext, {
        environmentId: EnvironmentId.make("person-sign-in-environment"),
        requestNamespace: "person-sign-in",
        issuedAt: 0,
        client: undefined,
        capabilities: new Set(["preview"] as const),
        thread: {
          threadId,
          providerSessionId: "person-sign-in",
          providerInstanceId: ProviderInstanceId.make("codex"),
        },
      }),
      Layer.mock(PreviewAutomationBroker)({
        invoke: <A>(request: { operation: string }) =>
          Effect.sync(() => {
            if (request.operation !== "status") reached.push(request.operation);
            else Deferred.doneUnsafe(looked, Effect.void);
            return (request.operation === "status" ? status() : {}) as A;
          }),
      }),
      Layer.succeed(AccountsService, service),
      Layer.mock(ProjectionStoreV2)({
        getThreadRecords: () => Effect.succeed(idleThreadProjection(shell)),
      }),
    );
    const snapshot = yield* PreviewSnapshotToolkit.pipe(
      Effect.provide(
        McpToolAccess.HandlersLayer.layer(layerSnapshot).pipe(Layer.provide(dependencies)),
      ),
    );
    const { personSignIns } = yield* service.signInAttempts;
    personSignIns.set(personSignInKey(threadId, "agent-tab"), { requestedUrl });
    const look = snapshot
      .handle("preview_snapshot", { tabId: "agent-tab" })
      .pipe(Stream.unwrap, Stream.runDrain, Effect.provide(dependencies));

    // The person hasn't signed in when the wait ends: the agent is told to look again, and nothing ran.
    const waiting = yield* Effect.forkChild(Effect.flip(look));
    yield* Deferred.await(looked);
    yield* TestClock.adjust("1 minute");
    expect((yield* Fiber.join(waiting)).message).toBe(PERSON_SIGN_IN_PENDING);
    expect(reached).toEqual([]);

    // They finish: the next look reaches the browser for the page they reached (the fake's
    // empty snapshot is no page to encode).
    url = requestedUrl;
    yield* Effect.exit(look);
    expect(reached).toEqual(["snapshot"]);
    expect(personSignIns.size).toBe(0);
  }).pipe(Effect.scoped),
);

it.effect(
  "an action's result survives a failed read, and a download or a long one needs none",
  () =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("observe-thread");
      const { service } = yield* makeHarness();
      const sent: string[] = [];
      let clicked: object = {};
      let changed: PreviewAutomationExecutionError | undefined;
      const dependencies = Layer.mergeAll(
        liveThreadsLayer,
        yield* previewServer("observe-test-"),
        Layer.succeed(McpInvocationContext, {
          environmentId: EnvironmentId.make("observe-environment"),
          requestNamespace: "observe",
          issuedAt: 0,
          client: undefined,
          capabilities: new Set(["preview"] as const),
          thread: {
            threadId,
            providerSessionId: "observe",
            providerInstanceId: ProviderInstanceId.make("codex"),
          },
        }),
        Layer.mock(PreviewAutomationBroker)({
          invoke: <A>(request: PreviewAutomationInvokeInput) =>
            Effect.suspend((): Effect.Effect<A, PreviewAutomationError> => {
              if (request.operation !== "status") sent.push(request.operation);
              if (request.operation === "click" && changed) return Effect.fail(changed);
              if (request.operation === "snapshot" && changed)
                return Effect.succeed({
                  url: "https://example.test/",
                  title: "Form",
                  accessibilityTree: '- button "Save item B" [ref=fresh]',
                } as A);
              if (request.operation === "snapshot") {
                // The page is read to fit beside the action's own result.
                expect(request.input).toMatchObject({ otherBytes: expect.any(Number) });
                return Effect.fail(
                  new PreviewAutomationTimeoutError({
                    environmentId: EnvironmentId.make("observe-environment"),
                    threadId,
                    clientId: "server-browser",
                    connectionId: "browser",
                    requestId: "request",
                    operation: "snapshot",
                    timeoutMs: 10_000,
                  }),
                );
              }
              return Effect.succeed(
                (request.operation === "click"
                  ? clicked
                  : {
                      available: true,
                      visible: true,
                      tabId: "tab",
                      url: "https://example.test/",
                      title: "Form",
                      loading: false,
                      profiles: [{ id: "default", name: "Main" }],
                      tabs: [{ tabId: "tab", url: "https://example.test/", profileId: "default" }],
                    }) as A,
              );
            }),
        }),
        Layer.succeed(AccountsService, service),
        Layer.mock(ProjectionStoreV2)({
          getThreadRecords: () => Effect.succeed(idleThreadProjection(liveThreadShell(threadId))),
        }),
      );
      const toolkit = yield* PreviewStandardToolkit.pipe(
        Effect.provide(
          McpToolAccess.HandlersLayer.layer(layerStandard).pipe(Layer.provide(dependencies)),
        ),
      );
      const click = toolkit
        .handle("preview_act", {
          action: "click",
          selector: "#save",
          tabId: "tab",
          observe: "page",
        })
        .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(dependencies));

      expect((yield* click).at(-1)?.result).toMatchObject({
        observationWarning: expect.stringContaining("The input was sent"),
      });
      expect(sent).toEqual(["click", "snapshot"]);

      clicked = { download: { state: "failed", fileName: "a.csv", url: "https://example.test/a" } };
      expect((yield* click).at(-1)?.result).toMatchObject(clicked);
      // A long result, as of a copy, leaves no room for the page.
      clicked = { text: "copied ".repeat(2_000) };
      yield* click;
      expect(sent).toEqual(["click", "snapshot", "click", "click"]);

      // A failed optional read must not erase a slow click's warning against a second submit.
      clicked = { observationWarning: "Do not click again." };
      expect((yield* click).at(-1)?.result).toMatchObject(clicked);

      // An action kept from a target that changed comes back with the reason and the page now.
      const reason = 'The target changed from "Save item A" to "Save item B", so it was not sent.';
      changed = new PreviewAutomationExecutionError({
        environmentId: EnvironmentId.make("observe-environment"),
        threadId,
        clientId: "server-browser",
        connectionId: "browser",
        requestId: "request",
        tabId: PreviewTabId.make("tab"),
        operation: "click",
        timeoutMs: 10_000,
        remoteTag: "PreviewAutomationExecutionError",
        remoteMessageLength: reason.length,
        reason,
        cause: { detail: { targetChanged: true } },
      });
      expect((yield* click).at(-1)?.result).toMatchObject({
        interrupted: true,
        guidance: reason,
        snapshot: { accessibilityTree: expect.stringContaining("Save item B") },
      });
    }).pipe(Effect.scoped),
);

it.effect(
  "a pinned task can resolve a pending dialog, then rechecks the account before acting",
  () =>
    Effect.gen(function* () {
      const { service } = yield* makeHarness();
      const threadId = ThreadId.make("pinned-dialog");
      const shell = liveThreadShell(threadId);
      const environmentId = EnvironmentId.make("dialog-environment");
      const scheduledTaskId = ScheduledTaskId.make("task:dialog");
      const messageId = MessageId.make("dialog-message");
      const account = yield* service.save(website());
      yield* service.updateTaskPin(scheduledTaskId, () => ({
        scheduledTaskId,
        accountId: account.accountId,
        profileId: "default",
        environmentId,
        username: "synthetic-user",
        projectId: shell.projectId,
      }));
      const operations: string[] = [];
      let pending = true;
      const dependencies = Layer.mergeAll(
        liveThreadsLayer,
        yield* previewServer("accounts-dialog-test-"),
        Layer.succeed(McpInvocationContext, {
          environmentId,
          requestNamespace: "dialog",
          issuedAt: 0,
          client: undefined,
          capabilities: new Set(["preview"] as const),
          thread: {
            threadId,
            providerSessionId: "dialog",
            providerInstanceId: ProviderInstanceId.make("codex"),
          },
        }),
        Layer.succeed(AccountsService, service),
        Layer.mock(ProjectionStoreV2)({
          getThreadRecords: () =>
            Effect.succeed({
              ...idleThreadProjection(shell),
              runs: [
                {
                  id: RunId.make("dialog-run"),
                  ordinal: 1,
                  status: "running",
                  userMessageId: messageId,
                } as OrchestrationV2Run,
              ],
              messages: [{ id: messageId, scheduledTaskId } as OrchestrationV2ConversationMessage],
            }),
        }),
        Layer.mock(PreviewAutomationBroker)({
          invoke: <A>(request: PreviewAutomationInvokeInput) =>
            Effect.sync(() => {
              operations.push(request.operation);
              const url = "https://example.com/";
              if (request.operation === "evaluate")
                return {
                  finalUrl: url,
                  title: "Page",
                  passwordField: false,
                  deniedText: false,
                  identity: "other-user",
                } as A;
              if (request.operation === "dialog") pending = false;
              return {
                available: true,
                visible: true,
                loading: false,
                tabId: "dialog-tab",
                url,
                title: "Page",
                dialog: pending
                  ? { type: "confirm", message: "Continue?", defaultValue: "" }
                  : null,
                tabs: [{ tabId: "dialog-tab", profileId: "default", url }],
              } as A;
            }),
        }),
      );
      const toolkit = yield* PreviewStandardToolkit.pipe(
        Effect.provide(
          McpToolAccess.HandlersLayer.layer(layerStandard).pipe(Layer.provide(dependencies)),
        ),
      );
      yield* toolkit
        .handle("preview_dialog", { accept: false })
        .pipe(Stream.unwrap, Stream.runDrain, Effect.provide(dependencies));
      expect(operations.filter((op) => op !== "status")).toEqual(["dialog"]);
      const refused = yield* toolkit
        .handle("preview_act", { action: "click", selector: "button" })
        .pipe(Stream.unwrap, Stream.runDrain, Effect.flip, Effect.provide(dependencies));
      expect(refused).toMatchObject({ reason: "denied" });
      expect(operations.filter((op) => op !== "status")).toEqual(["dialog", "evaluate"]);
    }).pipe(Effect.scoped),
);

/** The standard tools of a session on a browser with one open tab, `invoke` answering the rest. */
const toolsOn = Effect.fn(function* (
  name: string,
  tabId: string,
  invoke: (
    request: PreviewAutomationInvokeInput,
  ) => Effect.Effect<unknown, PreviewAutomationControlInterruptedError>,
) {
  const threadId = ThreadId.make(name);
  const { service } = yield* makeHarness();
  const requests: PreviewAutomationInvokeInput[] = [];
  const url = "https://example.test/";
  const dependencies = Layer.mergeAll(
    liveThreadsLayer,
    yield* previewServer(`${name}-`),
    Layer.succeed(McpInvocationContext, {
      environmentId: EnvironmentId.make(name),
      requestNamespace: name,
      issuedAt: 0,
      client: undefined,
      capabilities: new Set(["preview"] as const),
      thread: {
        threadId,
        providerSessionId: name,
        providerInstanceId: ProviderInstanceId.make("codex"),
      },
    }),
    Layer.succeed(AccountsService, service),
    Layer.mock(ProjectionStoreV2)({
      getThreadRecords: () => Effect.succeed(idleThreadProjection(liveThreadShell(threadId))),
    }),
    Layer.mock(PreviewAutomationBroker)({
      invoke: <A>(request: PreviewAutomationInvokeInput) =>
        Effect.suspend(() => {
          requests.push(request);
          return request.operation === "status"
            ? Effect.succeed({
                tabId,
                available: true,
                visible: true,
                url,
                title: "Draft",
                loading: false,
                profiles: [{ id: "default", name: "Main" }],
                tabs: [{ tabId, profileId: "default", url }],
                control: {
                  owner: "human",
                  ownedByCaller: true,
                  generation: 1,
                  intervention: "ready",
                },
              })
            : invoke(request);
        }) as Effect.Effect<A, PreviewAutomationControlInterruptedError>,
    }),
  );
  const toolkit = yield* PreviewStandardToolkit.pipe(
    Effect.provide(
      McpToolAccess.HandlersLayer.layer(layerStandard).pipe(Layer.provide(dependencies)),
    ),
  );
  return { toolkit, dependencies, requests };
});

// regression: an open the person interrupted failed, and the agent's turn ended there.
it.effect(
  "preview_open hands back a fresh look at the tab it reuses, never at an earlier one",
  () =>
    Effect.gen(function* () {
      const tabId = "work-tab";
      const { toolkit, dependencies, requests } = yield* toolsOn(
        "open-interrupted",
        tabId,
        (request) =>
          request.operation === "snapshot"
            ? Effect.succeed({
                url: "https://example.test/",
                title: "Draft",
                accessibilityTree: "textbox: human draft",
              })
            : Effect.fail(
                new PreviewAutomationControlInterruptedError({
                  environmentId: EnvironmentId.make("open-interrupted"),
                  threadId: ThreadId.make("open-interrupted"),
                  clientId: "server-browser",
                  connectionId: "browser",
                  requestId: "request",
                  operation: request.operation,
                  // The browser names the session's last tab, even for a new one.
                  tabId,
                  timeoutMs: 15_000,
                  reason: "humanControl",
                  remoteTag: "BrowserControlInterrupted",
                  remoteMessageLength: 0,
                  cause: undefined,
                }),
              ),
      );
      const open = (input: object) =>
        toolkit
          .handle("preview_open", { url: "https://example.test/next", ...input })
          .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(dependencies));
      const asked = (operation: PreviewAutomationOperation) =>
        requests.filter((request) => request.operation === operation).length;
      expect((yield* open({})).at(-1)?.encodedResult).toMatchObject({
        interrupted: true,
        tabId,
        snapshot: { accessibilityTree: "textbox: human draft" },
      });
      // Looked at once, and opened once: the agent decides whether to go on.
      expect([asked("open"), asked("snapshot")]).toEqual([1, 1]);
      expect(yield* open({ reuseExistingTab: false }).pipe(Effect.flip)).toMatchObject({
        reason: "humanControl",
      });
      expect([asked("open"), asked("snapshot")]).toEqual([2, 1]);
    }).pipe(Effect.scoped),
);

// regression: a press or paste aimed at a field went to whatever had the focus instead.
it.effect("an action without a target refuses one before anything reaches the page", () =>
  Effect.gen(function* () {
    const { toolkit, dependencies, requests } = yield* toolsOn("act-targets", "work-tab", () =>
      Effect.succeed({}),
    );
    const act = (input: object) =>
      toolkit
        .handle("preview_act", input as never)
        .pipe(Stream.unwrap, Stream.runDrain, Effect.flip, Effect.provide(dependencies));
    for (const input of [
      { action: "press", key: "Enter", locator: "#search" },
      { action: "paste", selector: "#note" },
      { action: "cut", x: 10, y: 10 },
      { action: "scroll", x: 10, y: 10, coordinateSpace: "screenshot", deltaY: 20 },
      { action: "type", text: "Ada", x: 10, y: 10 },
      { action: "click", locator: "#save", target: "#bin" },
    ])
      expect(yield* act(input)).toMatchObject({
        code: "invalid_request",
        message: expect.stringMatching(/does not take .*nothing was sent/),
      });
    expect(requests).toEqual([]);
    yield* toolkit
      .handle("preview_act", { action: "press", key: "Enter" })
      .pipe(Stream.unwrap, Stream.runDrain, Effect.provide(dependencies));
    expect(requests.filter((request) => request.operation === "press")).toHaveLength(1);
  }).pipe(Effect.scoped),
);
