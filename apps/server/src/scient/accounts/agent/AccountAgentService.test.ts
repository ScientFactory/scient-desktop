// oxlint-disable effecttsgo/node-builtin-import -- Verify credential delivery against temporary real files.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { AccountId, AccountsError, type AccountSummary } from "@t3tools/contracts/scient/accounts";
import { BrowserProfileId } from "@t3tools/contracts/browserProfile";
import { EnvironmentId, EventId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { it } from "@effect/vitest";
import { expect } from "vite-plus/test";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import {
  ProjectionStoreV2,
  layer as projectionStoreLayer,
} from "../../../orchestration-v2/ProjectionStore.ts";
import { layerMemory as sqlitePersistenceMemory } from "../../../persistence/Sqlite.ts";
import * as Layer from "effect/Layer";
import { PreviewAutomationBroker } from "../../../mcp/PreviewAutomationBroker.ts";
import { AgentInvocationContext } from "../../operations/AgentInvocationContext.ts";
import { AccountsService } from "../AccountsService.ts";
import { ACCOUNTS_AWAIT_PERSON } from "../awaitPerson.ts";
import { AccountAgentService, accountAgentOperations, layer } from "./AccountAgentService.ts";
import {
  fakeAccounts,
  makeHarness,
  memoryStore,
  recordingKeychain,
  website,
  windowLeases,
} from "../Accounts.testkit.ts";
import { AccountSessionFiles, makeSessionFiles } from "./sessionFiles.ts";

const createThread = Effect.gen(function* () {
  const threadId = ThreadId.make("thread-agent-fixture");
  const providerInstanceId = ProviderInstanceId.make("codex");
  const now = DateTime.makeUnsafe(0);
  const projection = yield* ProjectionStoreV2;
  yield* projection.apply({
    id: EventId.make("event-agent-fixture"),
    type: "thread.created",
    threadId,
    occurredAt: now,
    payload: {
      id: threadId,
      projectId: ProjectId.make("project-fixture"),
      createdBy: "user",
      creationSource: "web",
      title: "Fixture",
      providerInstanceId,
      modelSelection: { instanceId: providerInstanceId, model: "fixture" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: null,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
      forkedFrom: null,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
    },
  });
  return threadId;
});

it.effect(
  "authorizes before secret resolution, refuses hidden credentials, and returns only paths after a recorded private delivery",
  () =>
    Effect.gen(function* () {
      const threadId = yield* createThread;
      const providerInstanceId = ProviderInstanceId.make("codex");
      const account: AccountSummary = {
        accountId: AccountId.make("acc_fixture1"),
        name: "Fixture",
        details: {
          kind: "api-key",
          sites: ["example.com"],
          auth: { type: "bearer" },
          envName: "FIXTURE_TOKEN",
        },
        secrets: { token: { source: { type: "scient" } } },
        controls: {
          access: "allowed",
          permission: "full",
          visibility: "readable",
          scope: { type: "all-projects" },
        },
        status: "ready",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      };
      const root = yield* Effect.promise(() =>
        NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "account-delivery-")),
      );
      try {
        let current = fakeAccounts({ accounts: [account] }).service.snapshot;
        const files = yield* makeSessionFiles(
          root,
          Effect.suspend(() => current),
        );
        const invocation = {
          environmentId: EnvironmentId.make("env-fixture"),
          threadId,
          providerSessionId: "session-fixture",
          providerInstanceId,
          capabilities: new Set(["accounts" as const]),
          issuedAt: 0,
        };
        const run = (fake: ReturnType<typeof fakeAccounts>) =>
          accountAgentOperations
            .scient_account_credentials({ accountId: account.accountId })
            .pipe(
              Effect.provideService(AccountsService, fake.service),
              Effect.provideService(AccountSessionFiles, files),
              Effect.provideService(AgentInvocationContext, invocation),
            );
        const denied = fakeAccounts({
          accounts: [account],
          denied: true,
          values: { token: "synthetic-token" },
        });
        expect((yield* Effect.flip(run(denied))).reason).toBe("denied");
        expect(denied.calls).not.toContain("resolve");
        const hidden = fakeAccounts({
          accounts: [{ ...account, controls: { ...account.controls, visibility: "hidden" } }],
          values: { token: "synthetic-token" },
        });
        expect((yield* Effect.flip(run(hidden))).message).toContain("make it readable");
        expect(hidden.calls).not.toContain("resolve");
        expect(hidden.uses[0]?.outcome).toBe("error");
        const allowed = fakeAccounts({ accounts: [account], values: { token: "synthetic-token" } });
        current = allowed.service.snapshot;
        const result = yield* run(allowed);
        expect(allowed.calls).toEqual(["authorize:account:credentials", "resolve"]);
        expect(allowed.uses[0]).toMatchObject({ action: "credentials", outcome: "ok", threadId });
        expect(result.usage).not.toContain("synthetic-token");
        expect(yield* Effect.promise(() => NodeFSP.readFile(result.paths[0]!, "utf8"))).toContain(
          "synthetic-token",
        );
        // These private fields must never even be requested for an agent credential file.
        const privateFields = { source: { type: "scient" as const } };
        const university = fakeAccounts({
          accounts: [
            {
              ...account,
              details: {
                kind: "website",
                username: "123456789",
                sites: ["huji.ac.il"],
                hujiOtp: 60,
                institution: {
                  domain: "huji.ac.il",
                  entityId: "https://idp.cc.huji.ac.il/entity",
                  name: "Example",
                },
              },
              secrets: {
                password: privateFields,
                hujiId: privateFields,
                hujiPin: privateFields,
                hujiKey: privateFields,
              },
            },
          ],
          values: { password: "synthetic-password" },
        });
        current = university.service.snapshot;
        const resolved: string[] = [];
        const delivered = yield* run({
          ...university,
          service: {
            ...university.service,
            resolveSecrets: (id, fields, ...rest) => {
              resolved.push(...fields);
              return university.service.resolveSecrets(id, fields, ...rest);
            },
          },
        });
        expect(resolved).toEqual(["password"]);
        expect(delivered.paths.length).toBeGreaterThan(0);
        yield* Effect.promise(() =>
          NodeFSP.rm(NodePath.dirname(delivered.paths[0]!), { recursive: true }),
        );
        // Turned Off while its store was read: nothing is written out.
        // Each export is its own folder in the conversation's.
        const folder = NodePath.dirname(NodePath.dirname(result.paths[0]!));
        yield* Effect.promise(() =>
          NodeFSP.rm(NodePath.dirname(result.paths[0]!), { recursive: true }),
        );
        const revoked = fakeAccounts({ accounts: [account], values: { token: "synthetic-token" } });
        current = revoked.service.snapshot;
        const late = yield* Effect.flip(
          run({
            ...revoked,
            service: {
              ...revoked.service,
              authorizeUse: () =>
                Effect.fail(new AccountsError({ reason: "denied", message: "Turned Off." })),
            },
          }),
        );
        expect(late.reason).toBe("denied");
        expect(yield* Effect.promise(() => NodeFSP.readdir(folder))).toEqual([]);

        const script = fakeAccounts({
          accounts: [
            {
              ...account,
              details: {
                kind: "cli-login",
                tool: "other",
                simpleSecret: { note: "internal note" },
                variables: [{ name: "SCIENT_SECRET", secret: true }],
              },
              secrets: { SCIENT_SECRET: { source: { type: "scient" } } },
            },
          ],
          values: { SCIENT_SECRET: "synthetic-token" },
        });
        current = script.service.snapshot;
        const delivery = yield* run(script);
        expect(delivery.usage).toContain("SCIENT_SECRET");
        expect(JSON.stringify(delivery)).not.toMatch(/internal note|synthetic-token/);
        expect(yield* Effect.promise(() => NodeFSP.readFile(delivery.paths[0]!, "utf8"))).toBe(
          "export SCIENT_SECRET='synthetic-token'\n",
        );
      } finally {
        yield* Effect.promise(() => NodeFSP.rm(root, { recursive: true, force: true }));
      }
    }).pipe(Effect.provide(projectionStoreLayer.pipe(Layer.provide(sqlitePersistenceMemory)))),
);

it.effect("exports no session for a site the user is signing in to", () =>
  Effect.gen(function* () {
    const threadId = yield* createThread;
    const account: AccountSummary = {
      accountId: AccountId.make("acc_signing_fixture"),
      name: "Fixture",
      details: { kind: "website", sites: ["example.com"] },
      secrets: {},
      controls: {
        access: "allowed",
        permission: "full",
        visibility: "readable",
        scope: { type: "all-projects" },
      },
      status: "ready",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    const fake = fakeAccounts({ accounts: [account] });
    yield* fake.service.setAttempt({
      attemptId: "attempt-1",
      threadId,
      tabId: "tab-1",
      accountId: account.accountId,
      state: "person",
    });
    const refused = yield* accountAgentOperations
      .scient_account_browser_session({ url: "https://www.example.com/settings" })
      .pipe(
        Effect.flip,
        Effect.provideService(AccountsService, fake.service),
        // Refused before the browser or any file is touched.
        Effect.provideService(PreviewAutomationBroker, {} as PreviewAutomationBroker["Service"]),
        Effect.provideService(AccountSessionFiles, {} as AccountSessionFiles["Service"]),
        Effect.provideService(AgentInvocationContext, {
          environmentId: EnvironmentId.make("env-fixture"),
          threadId,
          providerSessionId: "session-fixture",
          providerInstanceId: ProviderInstanceId.make("codex"),
          capabilities: new Set(["accounts", "preview"] as const),
          issuedAt: 0,
        }),
      );
    expect(refused).toMatchObject({ reason: "denied" });
    expect(refused.message).toContain("signing in to this site");
    // Its tab has gone on to a single sign-on service no row names and no look has seen: no
    // session leaves the profile, through a fresh tab either.
    yield* fake.service.setAttempt({
      attemptId: "attempt-1",
      threadId,
      tabId: "tab-1",
      accountId: account.accountId,
      state: "person",
      profileId: BrowserProfileId.make("default"),
    });
    const reached: string[] = [];
    const broker = {
      invoke: (request: { readonly operation: string }) =>
        Effect.sync(() => {
          reached.push(request.operation);
          return request.operation === "status"
            ? {
                available: true,
                visible: true,
                tabId: null,
                url: null,
                title: null,
                loading: false,
                profiles: [{ id: "default", name: "Main" }],
                tabs: [
                  { tabId: "tab-1", url: "https://login.federation.test/", profileId: "default" },
                ],
              }
            : { tabId: "tab-2" };
        }),
    } as unknown as PreviewAutomationBroker["Service"];
    const redirected = yield* accountAgentOperations
      .scient_account_browser_session({ url: "https://federation.test/", profileId: "default" })
      .pipe(
        Effect.flip,
        Effect.provideService(AccountsService, fake.service),
        Effect.provideService(PreviewAutomationBroker, broker),
        Effect.provideService(AccountSessionFiles, {} as AccountSessionFiles["Service"]),
        Effect.provideService(AgentInvocationContext, {
          environmentId: EnvironmentId.make("env-fixture"),
          threadId,
          providerSessionId: "session-fixture",
          providerInstanceId: ProviderInstanceId.make("codex"),
          capabilities: new Set(["accounts", "preview"] as const),
          issuedAt: 0,
        }),
      );
    expect(redirected.message).toBe(
      "The user is signing in on this tab. Wait for scient_account_sign_in.",
    );
    expect(reached).not.toContain("accountCookies");
  }).pipe(Effect.provide(projectionStoreLayer.pipe(Layer.provide(sqlitePersistenceMemory)))),
);

it.effect("an agent's fill types nothing with Renew sign-ins automatically off", () =>
  Effect.gen(function* () {
    const threadId = yield* createThread;
    const account: AccountSummary = {
      accountId: AccountId.make("acc_fill_fixture"),
      name: "Fixture",
      details: { kind: "website", sites: ["example.com"], username: "fixture" },
      secrets: { password: { source: { type: "scient" } } },
      controls: {
        access: "allowed",
        permission: "full",
        visibility: "hidden",
        scope: { type: "all-projects" },
      },
      status: "ready",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    const fake = fakeAccounts({ accounts: [account], values: { password: "synthetic-password" } });
    const reached: string[] = [];
    const refused = yield* accountAgentOperations
      .scient_account_fill({ accountId: account.accountId, field: "password" })
      .pipe(
        Effect.flip,
        Effect.provideService(
          AccountsService,
          AccountsService.of({ ...fake.service, renewAutomatically: Effect.succeed(false) }),
        ),
        Effect.provideService(PreviewAutomationBroker, {
          invoke: (request: { readonly operation: string }) =>
            Effect.sync(() => void reached.push(request.operation)),
        } as unknown as PreviewAutomationBroker["Service"]),
        Effect.provideService(AccountSessionFiles, {} as AccountSessionFiles["Service"]),
        Effect.provideService(AgentInvocationContext, {
          environmentId: EnvironmentId.make("env-fixture"),
          threadId,
          providerSessionId: "session-fixture",
          providerInstanceId: ProviderInstanceId.make("codex"),
          capabilities: new Set(["accounts", "preview"] as const),
          issuedAt: 0,
        }),
      );
    // regression: fill typed outside the sign-in path, whatever the switch said.
    expect(refused.message).toBe(
      "Renew sign-ins automatically is off, so Scient didn't sign in to Fixture.",
    );
    expect(reached).not.toContain("accountType");
  }).pipe(Effect.provide(projectionStoreLayer.pipe(Layer.provide(sqlitePersistenceMemory)))),
);

it.effect("an agent with nobody at a window never opens Accounts; it's told to try again", () =>
  Effect.gen(function* () {
    const threadId = yield* createThread;
    const storage = memoryStore();
    const { keychain, reads } = yield* recordingKeychain({ desktopBackgroundRunning: true });
    yield* Effect.scoped(
      Effect.flatMap(
        makeHarness({ storage, keychain, leases: (yield* windowLeases(true)).leases }),
        ({ service }) => service.save(website()),
      ),
    );
    reads.length = 0;
    // A cold start whose keychain would ask, and nobody at any window.
    const { service } = yield* makeHarness({ storage, keychain });
    const refused = yield* accountAgentOperations.scient_accounts_list().pipe(
      Effect.flip,
      Effect.provideService(AccountsService, service),
      Effect.provideService(PreviewAutomationBroker, {} as PreviewAutomationBroker["Service"]),
      Effect.provideService(AccountSessionFiles, {} as AccountSessionFiles["Service"]),
      Effect.provideService(AgentInvocationContext, {
        environmentId: EnvironmentId.make("env-fixture"),
        threadId,
        providerSessionId: "session-fixture",
        providerInstanceId: ProviderInstanceId.make("codex"),
        capabilities: new Set(["accounts"] as const),
        issuedAt: 0,
      }),
    );
    // regression: the list opened the store by the ordinary keychain read.
    expect(refused.message).toBe(ACCOUNTS_AWAIT_PERSON);
    expect(reads).toEqual([]);
  }).pipe(Effect.provide(projectionStoreLayer.pipe(Layer.provide(sqlitePersistenceMemory)))),
);

it.effect(
  "a tab code request given up while the tab is looked at leaves the tab free to watch",
  () =>
    Effect.gen(function* () {
      const firstLook = yield* Deferred.make<void>();
      let looks = 0;
      const broker = PreviewAutomationBroker.of({
        connect: () => Effect.succeed(Stream.empty),
        focusHost: () => Effect.void,
        respond: () => Effect.void,
        // The first look at the tab never comes back; later ones find no tab to answer in.
        invoke: <A>() =>
          ++looks === 1
            ? Deferred.succeed(firstLook, undefined).pipe(Effect.andThen(Effect.never))
            : Effect.succeed({ available: true, tabs: [] } as unknown as A),
      });
      const agent = Context.get(
        yield* Layer.build(
          layer.pipe(Layer.provide(Layer.succeed(AccountsService, fakeAccounts().service))),
        ),
        AccountAgentService,
      );
      const watch = agent
        .watchTabCode(
          {
            threadId: ThreadId.make("thread-fixture"),
            tabId: "tab-person",
            origin: "https://example.com",
            evidence: "sign-in",
          },
          EnvironmentId.make("env-fixture"),
        )
        .pipe(Effect.provideService(PreviewAutomationBroker, broker));
      // A renderer reload drops the request while the tab is still being looked at.
      const request = yield* Effect.forkChild(watch);
      yield* Deferred.await(firstLook);
      yield* Fiber.interrupt(request);
      // regression: the tab stayed "watching" with nothing answering it, until a restart.
      expect(yield* watch).toEqual({ watching: false });
      expect(looks).toBe(2);
    }),
);
