import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  AccountId,
  BrowserProfileId,
  EnvironmentId,
  ProviderInstanceId,
  ThreadId,
  defaultAccountControls,
  defaultBrowserProfileRecord,
  DEFAULT_SERVER_SETTINGS,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../../../config.ts";
import { ProjectionStoreV2 } from "../../../orchestration-v2/ProjectionStore.ts";
import { AccountsService } from "../../../scient/accounts/AccountsService.ts";
import { fakeAccounts } from "../../../scient/accounts/Accounts.testkit.ts";
import * as Preview from "../../../preview/Manager.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";
import * as PreviewAutomationBroker from "../../PreviewAutomationBroker.ts";
import * as PreviewControlsHandlers from "./handlers.ts";
import { PreviewControlsToolkit } from "./tools.ts";

it.effect("lists no tab a user signs in on, nor a university's own sign-in page", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const threadId = ThreadId.make("preview-controls-signing");
      const profileId = BrowserProfileId.make("default");
      const manager = yield* Preview.make.pipe(
        Effect.provide(
          Layer.merge(
            ServerConfig.layerTest(process.cwd(), { prefix: "t3-preview-signing-" }).pipe(
              Layer.provide(NodeServices.layer),
            ),
            NodeCrypto.layer,
          ),
        ),
      );
      const site = yield* manager.open({ threadId, url: "https://example.com/login", profileId });
      const idp = yield* manager.open({
        threadId,
        url: "https://idp.example.edu/login?AuthState=private",
        profileId,
      });
      const fake = fakeAccounts({
        profiles: [defaultBrowserProfileRecord(profileId)],
        accounts: [
          {
            accountId: AccountId.make("acc_university_fixture"),
            name: "Example University",
            details: {
              kind: "website",
              sites: ["example.edu", "https://idp.example.edu"],
              institution: {
                name: "Example University",
                entityId: "https://idp.example.edu/entity",
                domain: "example.edu",
              },
            },
            secrets: {},
            controls: defaultAccountControls("website"),
            status: "ready",
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
          },
        ],
      });
      yield* fake.service.setAttempt({
        attemptId: "attempt-1",
        threadId,
        tabId: site.tabId,
        accountId: AccountId.make("acc_site_fixture"),
        state: "person",
      });
      const dependencies = Layer.mergeAll(
        PreviewAutomationBroker.layer.pipe(
          Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
        Layer.succeed(Preview.PreviewManager, manager),
        Layer.succeed(AccountsService, fake.service),
        Layer.succeed(McpInvocationContext.McpInvocationContext, {
          environmentId: EnvironmentId.make("preview-signing-environment"),
          requestNamespace: "preview-signing",
          thread: {
            threadId,
            providerSessionId: "preview-signing",
            providerInstanceId: ProviderInstanceId.make("codex"),
          },
          client: undefined,
          capabilities: new Set(["preview"] as const),
          issuedAt: 0,
        }),
        McpToolAccessTestkit.liveThreadsLayer,
        Layer.mock(ProjectionStoreV2)({
          getThreadRecords: () =>
            Effect.succeed(
              McpToolAccessTestkit.idleThreadProjection(
                McpToolAccessTestkit.liveThreadShell(threadId),
              ),
            ),
        }),
      );
      const toolkit = yield* PreviewControlsToolkit.pipe(
        Effect.provide(
          McpToolAccess.HandlersLayer.layer(PreviewControlsHandlers.layer).pipe(
            Layer.provide(dependencies),
          ),
        ),
      );
      const list = toolkit
        .handle("scient_preview_list", {})
        .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(dependencies));
      const listed = (yield* list).at(-1)?.result;
      expect(listed).toMatchObject({ sessions: [] });
      expect(JSON.stringify(listed)).not.toContain("AuthState");
      // Once the sign-in ends, its tab is listed again; the sign-in page never is.
      yield* fake.service.removeAttempt("attempt-1");
      expect((yield* list).at(-1)?.result).toMatchObject({
        sessions: [expect.objectContaining({ tabId: site.tabId })],
      });
      expect(JSON.stringify((yield* list).at(-1)?.result)).not.toContain(idp.tabId);
    }),
  ),
);

// regression: 0929c12e394 close four agent permission holes around browser tabs
it.effect("list hides and close refuses tabs in profiles this session may not see", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("preview-controls-thread");
    const workId = BrowserProfileId.make("work");
    const privateId = BrowserProfileId.make("private");
    const scope: McpInvocationContext.McpInvocationScope = {
      environmentId: EnvironmentId.make("preview-controls-environment"),
      requestNamespace: "preview-controls-provider-session",
      thread: {
        threadId,
        providerSessionId: "preview-controls-provider-session",
        providerInstanceId: ProviderInstanceId.make("codex"),
      },
      client: undefined,
      capabilities: new Set(["preview"]),
      issuedAt: 0,
    };
    const manager = yield* Preview.make.pipe(
      Effect.provide(
        Layer.merge(
          ServerConfig.layerTest(process.cwd(), { prefix: "t3-preview-controls-" }).pipe(
            Layer.provide(NodeServices.layer),
          ),
          NodeCrypto.layer,
        ),
      ),
    );
    const work = yield* manager.open({
      threadId,
      url: "http://localhost:3000",
      profileId: workId,
    });
    const hidden = yield* manager.open({
      threadId,
      url: "http://localhost:3001",
      profileId: privateId,
    });
    const tools = (agentAccess: boolean) => {
      const dependencies = Layer.mergeAll(
        PreviewAutomationBroker.layer.pipe(
          Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
        Layer.succeed(Preview.PreviewManager, manager),
        Layer.succeed(McpInvocationContext.McpInvocationContext, scope),
        McpToolAccessTestkit.liveThreadsLayer,
        Layer.mock(ServerSettings.ServerSettingsService)({
          getSettings: Effect.succeed({
            ...DEFAULT_SERVER_SETTINGS,
            enableAgentBrowserAccess: true,
          }),
        }),
        Layer.succeed(
          AccountsService,
          fakeAccounts({
            agentAccess,
            profiles: [
              defaultBrowserProfileRecord(workId),
              { ...defaultBrowserProfileRecord(privateId), access: "off" },
            ],
          }).service,
        ),
        Layer.mock(ProjectionStoreV2)({
          getThreadRecords: () =>
            Effect.succeed(
              McpToolAccessTestkit.idleThreadProjection(
                McpToolAccessTestkit.liveThreadShell(threadId),
              ),
            ),
        }),
      );
      return PreviewControlsToolkit.pipe(
        Effect.provide(
          McpToolAccess.HandlersLayer.layer(PreviewControlsHandlers.layer).pipe(
            Layer.provide(dependencies),
          ),
        ),
        Effect.map((toolkit) => ({
          list: toolkit
            .handle("scient_preview_list", {})
            .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(dependencies)),
          close: (tabId: string) =>
            toolkit
              .handle("scient_preview_close", { tabId })
              .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(dependencies)),
        })),
      );
    };
    const off = yield* tools(false);
    expect((yield* off.list).at(-1)?.result).toMatchObject({ sessions: [] });
    const on = yield* tools(true);
    expect((yield* on.list).at(-1)?.result).toMatchObject({ sessions: [work], nextCursor: null });
    expect((yield* on.close(hidden.tabId)).at(-1)?.result).toMatchObject({
      _tag: "AccountsError",
      reason: "denied",
    });
    expect((yield* on.close(work.tabId)).at(-1)?.result).toEqual({});
    expect((yield* manager.list({ threadId })).sessions).toEqual([hidden]);
  }),
);

it.effect(
  "lists a tab with a page a code Scient typed may show without the address or title it last had",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const threadId = ThreadId.make("preview-controls-history");
        const profileId = BrowserProfileId.make("default");
        const manager = yield* Preview.make.pipe(
          Effect.provide(
            Layer.merge(
              ServerConfig.layerTest(process.cwd(), { prefix: "t3-preview-history-" }).pipe(
                Layer.provide(NodeServices.layer),
              ),
              NodeCrypto.layer,
            ),
          ),
        );
        // What the manager last heard from the person's tab, on the page the code went in on.
        const theirs = yield* manager.open({
          threadId,
          url: "https://example.com/verify?code=482913",
          profileId,
        });
        const other = yield* manager.open({ threadId, url: "https://example.com/news", profileId });
        const fake = fakeAccounts({ profiles: [defaultBrowserProfileRecord(profileId)] });
        const invocation = {
          environmentId: EnvironmentId.make("preview-history-environment"),
          threadId,
          providerSessionId: "preview-history",
          providerInstanceId: ProviderInstanceId.make("codex"),
          capabilities: new Set(["preview"] as const),
          issuedAt: 0,
        };
        (yield* fake.service.signInAttempts).privateHistory.set(theirs.tabId, {
          invocation,
          accountId: AccountId.make("acc_site_fixture"),
          accountName: "Example",
          entries: new Set([1]),
          documents: new Set(),
          codes: [
            { origin: "https://example.com", selector: "#code", expected: "482913", absent: true },
          ],
          holding: false,
        });
        // The browser now: the tab has moved on, so nothing holds it, but the manager hasn't heard.
        const broker = PreviewAutomationBroker.PreviewAutomationBroker.of({
          connect: () => Effect.succeed(Stream.empty),
          focusHost: () => Effect.void,
          respond: () => Effect.void,
          invoke: <A>(request: { readonly operation: string }) =>
            Effect.succeed(
              (request.operation === "accountHistory"
                ? { entry: 2, entries: [1, 2], document: "doc-now", documents: [] }
                : {}) as A,
            ),
        });
        const dependencies = Layer.mergeAll(
          Layer.succeed(PreviewAutomationBroker.PreviewAutomationBroker, broker),
          Layer.succeed(Preview.PreviewManager, manager),
          Layer.succeed(AccountsService, fake.service),
          Layer.succeed(McpInvocationContext.McpInvocationContext, {
            environmentId: invocation.environmentId,
            requestNamespace: "preview-history",
            thread: {
              threadId,
              providerSessionId: invocation.providerSessionId,
              providerInstanceId: invocation.providerInstanceId,
            },
            client: undefined,
            capabilities: new Set(["preview"] as const),
            issuedAt: 0,
          }),
          McpToolAccessTestkit.liveThreadsLayer,
          Layer.mock(ProjectionStoreV2)({
            getThreadRecords: () =>
              Effect.succeed(
                McpToolAccessTestkit.idleThreadProjection(
                  McpToolAccessTestkit.liveThreadShell(threadId),
                ),
              ),
          }),
        );
        const toolkit = yield* PreviewControlsToolkit.pipe(
          Effect.provide(
            McpToolAccess.HandlersLayer.layer(PreviewControlsHandlers.layer).pipe(
              Layer.provide(dependencies),
            ),
          ),
        );
        const listed = (yield* toolkit
          .handle("scient_preview_list", {})
          .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(dependencies))).at(-1)?.result;
        // regression: the check passed on the page now, and the list gave the old page's address.
        expect(listed).toMatchObject({
          sessions: [
            { tabId: theirs.tabId, navStatus: { _tag: "Idle" } },
            { tabId: other.tabId, navStatus: { url: "https://example.com/news" } },
          ],
        });
        expect(JSON.stringify(listed)).not.toContain("482913");
      }),
    ),
);
