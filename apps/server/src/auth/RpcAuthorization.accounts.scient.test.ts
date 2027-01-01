import { expect, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { AccountId } from "@t3tools/contracts/scient/accounts";
import { PreviewTabId } from "@t3tools/contracts/preview";
import { ThreadId, ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
} from "@t3tools/contracts/auth";
import { WS_METHODS, WsAccountsRpcGroup, RpcScopeAuthorization } from "@t3tools/contracts/rpc";
import { normalizeInheritedEvent } from "@scientfactory/analytics";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as RpcTest from "effect/rpc/RpcTest";
import { makeAccountsRpcHandlers, type TabShows } from "../scient/accounts/AccountsRpcHandlers.ts";
import { makeHarness, syntheticValue, website } from "../scient/accounts/Accounts.testkit.ts";
import * as RpcAuthorization from "./RpcAuthorization.ts";
import { makeTestAnalytics } from "../../testkit/AnalyticsFixtures.ts";

it.effect(
  "permits account observation but blocks every account change and autofill before execution",
  () =>
    Effect.gen(function* () {
      const { service, blobs } = yield* makeHarness();
      const accountId = AccountId.make("acc_synthetic123");
      const speechConsumers = [{ accountId, label: "gpt-transcribe", engineId: "fixture-engine" }];
      const handlers = makeAccountsRpcHandlers({
        speechConsumers: Effect.succeed(speechConsumers),
        accounts: service,
        observeRpcEffect: (_method, effect) => effect,
        observeRpcStream: (_method, stream) => stream,
        check: () => Effect.succeed({ checked: 0 }),
        linkKey: () => Effect.void,
        paperForSource: () => Effect.die("not reached"),
        papers: {
          request: () => Effect.die("not reached"),
          continue: () => Effect.die("not reached"),
          list: () => Effect.die("not reached"),
          signInAsPerson: () => Effect.die("not reached"),
          tabCode: () => Effect.die("not reached"),
          universityBrowse: () => Effect.die("not reached"),
          universitySignOut: () => Effect.die("not reached"),
          universities: () => Effect.die("not reached"),
        },
        plainKeys: { find: () => Effect.succeed([]), keep: () => Effect.void },
        pinTask: () => Effect.succeed({}),
        saveTask: () => Effect.die("not reached"),
        restoreKeptKeys: () => Effect.void,
      });
      const group = WsAccountsRpcGroup.middleware(RpcScopeAuthorization);
      const layer = group.toLayer(handlers);
      const reader = yield* RpcTest.makeClient(group).pipe(
        Effect.provide(Layer.merge(layer, RpcAuthorization.layer([AuthOrchestrationReadScope]))),
      );
      expect((yield* reader[WS_METHODS.accountsSnapshot]({})).speechConsumers).toEqual(
        speechConsumers,
      );
      expect(yield* reader[WS_METHODS.accountsActivity]({})).toEqual([]);
      expect(
        (yield* Stream.runCollect(
          reader[WS_METHODS.accountsSubscribeChanges]({}).pipe(Stream.take(1)),
        )).length,
      ).toBe(1);
      const before = blobs.size;
      const writes = [
        reader[WS_METHODS.accountsMoveVaultToKeychain]({}),
        reader[WS_METHODS.accountsKeychainCandidates]({}),
        reader[WS_METHODS.accountsDetails]({ action: "list" }),
        reader[WS_METHODS.accountsSave](website()),
        reader[WS_METHODS.accountsRemove]({ accountId }),
        reader[WS_METHODS.accountsRestore]({ accountId, removalId: "synthetic-removal" }),
        reader[WS_METHODS.accountsTest]({ accountId }),
        reader[WS_METHODS.accountsSetControls]({
          target: { type: "account", accountId },
          access: "off",
        }),
        reader[WS_METHODS.accountsSetAgentAccess]({ enabled: false }),
        reader[WS_METHODS.accountsSetRenewAutomatically]({ enabled: false }),
        reader[WS_METHODS.accountsProfileUpdate]({ profileId: "synthetic", color: "#aabbcc" }),
        reader[WS_METHODS.accountsProfileRemove]({ profileId: "synthetic" }),
        reader[WS_METHODS.accountsHandoffCancel]({ handoffId: "synthetic-wait" }),
        reader[WS_METHODS.accountsHandoffShow]({ handoffId: "synthetic-wait" }),
        reader[WS_METHODS.accountsApprovalRespond]({
          approvalId: "apr_synthetic123",
          decision: "once",
        }),
        reader[WS_METHODS.accountsOnePasswordConnect]({
          mode: "service-account",
          token: syntheticValue(),
        }),
        reader[WS_METHODS.accountsOnePasswordDisconnect]({}),
        reader[WS_METHODS.accountsPasswordStore]({
          store: "bitwarden",
          action: "connect",
          password: "synthetic",
        }),
        reader[WS_METHODS.accountsImportPasswords]({
          format: "auto",
          content: "name,url,username,password",
        }),
        reader[WS_METHODS.accountsFillValues]({ accountId, origin: "https://example.com" }),
        reader[WS_METHODS.accountsMatchSignIn]({
          origin: "https://example.com",
          username: "synthetic",
          password: syntheticValue(),
        }),
      ];
      for (const write of writes)
        expect(yield* write.pipe(Effect.flip)).toMatchObject({
          _tag: "EnvironmentAuthorizationError",
          requiredPermission: AuthSettingsWriteScope,
        });
      expect(blobs.size).toBe(before);
      const writer = yield* RpcTest.makeClient(group).pipe(
        Effect.provide(Layer.merge(layer, RpcAuthorization.layer([AuthSettingsWriteScope]))),
      );
      expect(
        yield* writer[WS_METHODS.accountsMoveVaultToKeychain]({}).pipe(Effect.flip),
      ).toMatchObject({ reason: "denied" });
      expect(
        yield* writer[WS_METHODS.accountsDetails]({ action: "list" }).pipe(Effect.flip),
      ).toMatchObject({ reason: "denied" });
      const saved = yield* writer[WS_METHODS.accountsSave](website());
      expect((yield* service.snapshot).accounts[0]?.accountId).toBe(saved.accountId);
      expect(yield* writer[WS_METHODS.accountsSnapshot]({}).pipe(Effect.flip)).toMatchObject({
        _tag: "EnvironmentAuthorizationError",
        requiredPermission: AuthOrchestrationReadScope,
      });
      // Saving a task with its account is saving a task, so it takes what that takes too.
      const task = {
        title: "Hours",
        prompt: "Read the hours",
        enabled: true,
        schedule: { type: "interval" as const, everyMs: 3_600_000 },
        projectId: ProjectId.make("project"),
        threadId: null,
        workspaceStrategy: { type: "root" as const },
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "synthetic" },
        runtimeMode: "full-access" as const,
        interactionMode: "default" as const,
        creationSource: "web" as const,
      };
      const saveTask = writer[WS_METHODS.accountsSaveTask]({ task, accountId, was: null });
      expect(yield* saveTask.pipe(Effect.flip)).toMatchObject({
        _tag: "EnvironmentAuthorizationError",
        requiredPermission: AuthOrchestrationOperateScope,
      });
    }).pipe(Effect.scoped),
);

const paperClient = (scopes: Parameters<typeof RpcAuthorization.layer>[0]) =>
  Effect.gen(function* () {
    const { service } = yield* makeHarness();
    const reached: Array<string> = [];
    const handlers = makeAccountsRpcHandlers({
      accounts: service,
      observeRpcEffect: (_method, effect) => effect,
      observeRpcStream: (_method, stream) => stream,
      check: () => Effect.succeed({ checked: 0 }),
      linkKey: () => Effect.void,
      paperForSource: () =>
        Effect.sync(() => {
          reached.push("paperForSource");
          return { status: "waiting", message: "synthetic" } as const;
        }),
      papers: {
        request: (input) =>
          Effect.as(
            Effect.sync(() => reached.push(`request:${input.papers.length}`)),
            {},
          ),
        continue: () => Effect.die("not reached"),
        list: () => Effect.die("not reached"),
        signInAsPerson: () => Effect.die("not reached"),
        tabCode: () => Effect.die("not reached"),
        universityBrowse: () => Effect.die("not reached"),
        universitySignOut: () => Effect.die("not reached"),
        universities: () => Effect.die("not reached"),
      },
      plainKeys: { find: () => Effect.succeed([]), keep: () => Effect.void },
      pinTask: () => Effect.succeed({}),
      saveTask: () => Effect.die("not reached"),
      restoreKeptKeys: () => Effect.void,
    });
    const group = WsAccountsRpcGroup.middleware(RpcScopeAuthorization);
    const client = yield* RpcTest.makeClient(group).pipe(
      Effect.provide(Layer.merge(group.toLayer(handlers), RpcAuthorization.layer(scopes))),
    );
    return { client, reached };
  });

const source = { sourceId: "src_synthetic", expectedRevision: 1 };
const attachingRequests = [
  { root: "/synthetic", papers: [{ doi: "10.1000/plain" }, { doi: "10.1000/x", source }] },
  { root: "/synthetic", papers: [{ doi: "10.1000/y", library: true }] },
];

it.effect("refuses a settings-only connection that would file papers into the Library", () =>
  Effect.gen(function* () {
    const { client, reached } = yield* paperClient([AuthSettingsWriteScope]);
    const refused = [
      client[WS_METHODS.accountsPaperForSource]({
        root: "/synthetic",
        ...source,
        doi: "10.1000/x",
      }),
      ...attachingRequests.map((input) => client[WS_METHODS.accountsPapersRequest](input)),
    ];
    for (const call of refused)
      expect(yield* call.pipe(Effect.flip)).toMatchObject({
        _tag: "EnvironmentAuthorizationError",
        requiredPermission: AuthOrchestrationOperateScope,
      });
    yield* client[WS_METHODS.accountsPapersRequest]({
      root: "/synthetic",
      papers: [{ doi: "10.1000/plain" }],
    });
    expect(reached).toEqual(["request:1"]);
  }).pipe(Effect.scoped),
);

it.effect("lets a connection with the Library grant file papers into the Library", () =>
  Effect.gen(function* () {
    const { client, reached } = yield* paperClient([
      AuthSettingsWriteScope,
      AuthOrchestrationOperateScope,
    ]);
    yield* client[WS_METHODS.accountsPaperForSource]({ root: "/synthetic", ...source });
    for (const input of attachingRequests) yield* client[WS_METHODS.accountsPapersRequest](input);
    expect(reached).toEqual(["paperForSource", "request:2", "request:1"]);
  }).pipe(Effect.scoped),
);

it.effect("fills as before, recording each fill for a client other than this desktop", () =>
  Effect.gen(function* () {
    const { service } = yield* makeHarness();
    const value = syntheticValue();
    const { accountId } = yield* service.save(website(value));
    const tab = {
      threadId: ThreadId.make("thread-fill"),
      tabId: PreviewTabId.make("tab-fill"),
      url: "https://example.com",
    };
    const fill = (subject: string, shows: TabShows, request: { readonly tab?: typeof tab }) =>
      Effect.gen(function* () {
        const handlers = makeAccountsRpcHandlers({
          accounts: service,
          caller: { sessionId: `session-${subject}`, subject, client: "web · macOS" },
          tabShows: () => Effect.succeed(shows),
          observeRpcEffect: (_method, effect) => effect,
          observeRpcStream: (_method, stream) => stream,
          check: () => Effect.succeed({ checked: 0 }),
          linkKey: () => Effect.void,
          paperForSource: () => Effect.die("not reached"),
          papers: {
            request: () => Effect.die("not reached"),
            continue: () => Effect.die("not reached"),
            list: () => Effect.die("not reached"),
            signInAsPerson: () => Effect.die("not reached"),
            tabCode: () => Effect.die("not reached"),
            universityBrowse: () => Effect.die("not reached"),
            universities: () => Effect.die("not reached"),
            universitySignOut: () => Effect.die("not reached"),
          },
          plainKeys: { find: () => Effect.succeed([]), keep: () => Effect.void },
          pinTask: () => Effect.succeed({}),
          saveTask: () => Effect.die("not reached"),
          restoreKeptKeys: () => Effect.void,
        });
        const group = WsAccountsRpcGroup.middleware(RpcScopeAuthorization);
        const client = yield* RpcTest.makeClient(group).pipe(
          Effect.provide(
            Layer.merge(group.toLayer(handlers), RpcAuthorization.layer([AuthSettingsWriteScope])),
          ),
        );
        return yield* client[WS_METHODS.accountsFillValues]({
          accountId,
          origin: "https://example.com",
          ...request,
        }).pipe(
          Effect.map((values) => values.password),
          Effect.orElseSucceed(() => "refused"),
        );
      });
    const details = () =>
      Effect.map(service.activity({ target: { type: "account", accountId } }), (rows) =>
        rows.map(({ detail }) => detail),
      );
    // This computer's desktop fills as it always has, unrecorded.
    expect(yield* fill("desktop-bootstrap", "origin", { tab })).toBe(value);
    expect(yield* details()).toEqual([]);
    // Any other paired client fills too, recorded with the client and the page.
    expect(yield* fill("one-time-token", "unknown", {})).toBe(value);
    expect(yield* details()).toEqual(["Filled on web · macOS: https://example.com"]);
    // A tab now on another page gets nothing.
    expect(yield* fill("desktop-bootstrap", "elsewhere", { tab })).toBe("refused");
  }).pipe(Effect.scoped),
);

it.effect(
  "reports a fill's row kind and sign-in health without waiting on an Accounts snapshot",
  () =>
    Effect.gen(function* () {
      const { service } = yield* makeHarness();
      const value = syntheticValue();
      const { accountId } = yield* service.save(website(value));
      const sent: Array<Readonly<Record<string, unknown>> | undefined> = [];
      const handlers = makeAccountsRpcHandlers({
        // A snapshot waits on Accounts' lock and checks; a fill's analytics must never ask for one.
        accounts: { ...service, snapshot: Effect.die("a fill read a snapshot") },
        analytics: {
          ...makeTestAnalytics(),
          record: (event, properties) =>
            Effect.sync(() => {
              sent.push(
                normalizeInheritedEvent(event, properties ?? {}, {
                  appVersion: "1.0.0",
                  buildChannel: "stable",
                })?.properties,
              );
              return true;
            }),
          flush: Effect.void,
        },
        caller: { sessionId: "session-desktop", subject: "desktop-bootstrap", client: "desktop" },
        observeRpcEffect: (_method, effect) => effect,
        observeRpcStream: (_method, stream) => stream,
        check: () => Effect.succeed({ checked: 0 }),
        linkKey: () => Effect.void,
        paperForSource: () => Effect.die("not reached"),
        papers: {
          request: () => Effect.die("not reached"),
          continue: () => Effect.die("not reached"),
          list: () => Effect.die("not reached"),
          signInAsPerson: () => Effect.die("not reached"),
          tabCode: () => Effect.die("not reached"),
          universityBrowse: () => Effect.die("not reached"),
          universities: () => Effect.die("not reached"),
          universitySignOut: () => Effect.die("not reached"),
        },
        plainKeys: { find: () => Effect.succeed([]), keep: () => Effect.void },
        pinTask: () => Effect.succeed({}),
        saveTask: () => Effect.die("not reached"),
        restoreKeptKeys: () => Effect.void,
      });
      const group = WsAccountsRpcGroup.middleware(RpcScopeAuthorization);
      const client = yield* RpcTest.makeClient(group).pipe(
        Effect.provide(
          Layer.merge(group.toLayer(handlers), RpcAuthorization.layer([AuthSettingsWriteScope])),
        ),
      );
      const filled = yield* client[WS_METHODS.accountsFillValues]({
        accountId,
        origin: "https://example.com",
      });
      expect(filled.password).toBe(value);
      expect(sent).toEqual([
        expect.objectContaining({
          feature: "accounts.fill",
          accountKind: "website",
          signInState: "unknown",
          outcome: "ok",
        }),
      ]);
    }).pipe(Effect.scoped),
);
