import { assert, describe, it } from "@effect/vitest";
import { ConnectorId } from "@t3tools/contracts/scient/extensions";
import { McpServerName, type ResolvedMcpServer } from "@t3tools/contracts/agentTools";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";

import { settingsServerIdentity } from "./ConnectorIdentity.ts";
import { connectorProxyUrl } from "../../mcp/McpSessionRegistry.ts";
import * as ConnectorSessionDelivery from "./ConnectorSessionDelivery.ts";
import * as ExtensionDeliveryReceipts from "./ExtensionDeliveryReceipts.ts";
import {
  ConnectorRuntime,
  type EligibleConnector,
  ExtensionDeliveryReceipts as ExtensionDeliveryReceiptsTag,
} from "./ExtensionsServices.ts";

const connector = (name: string): EligibleConnector => ({
  connectorId: ConnectorId.make(`con_${name}00000000`),
  serverName: name,
  displayName: name.toUpperCase(),
});
const linear = connector("linear");
const notion = connector("notion");
const github = connector("github");

describe("planConnectorDelivery", () => {
  it("delivers eligible connectors except native name collisions, keeping runtime skips", () => {
    const plan = ConnectorSessionDelivery.planConnectorDelivery({
      resolution: {
        eligible: [linear, github, notion],
        skipped: [{ ...connector("hf"), reason: "disabled" }],
      },
      support: { status: "supported" },
      nativeServerNames: new Set(["github"]),
    });
    assert.deepEqual(plan.delivered, [linear, notion]);
    assert.deepEqual(plan.skipped, [
      { ...connector("hf"), reason: "disabled" },
      { ...github, reason: "name-collision" },
    ]);
  });

  it("skips a connector whose service an earlier server or connector already provides", () => {
    const service = { ...linear, serviceIdentity: "same" };
    const copy = { ...notion, serviceIdentity: "same" };
    const settingsCopy = { ...github, serviceIdentity: "settings" };
    const plan = ConnectorSessionDelivery.planConnectorDelivery({
      resolution: { eligible: [service, copy, settingsCopy], skipped: [] },
      support: { status: "supported" },
      nativeServerNames: undefined,
      occupiedIdentities: new Set(["settings"]),
    });
    assert.deepEqual(plan.delivered, [service]);
    assert.deepEqual(plan.skipped, [
      { ...copy, reason: "same-service" },
      { ...settingsCopy, reason: "same-service" },
    ]);
  });

  it("treats an unreported native inventory as no collision", () => {
    const plan = ConnectorSessionDelivery.planConnectorDelivery({
      resolution: { eligible: [github], skipped: [] },
      support: { status: "conditional", reason: "Depends on the agent." },
      nativeServerNames: undefined,
    });
    assert.deepEqual(plan, { delivered: [github], skipped: [] });
  });

  it("skips every eligible connector for a driver without connector transport", () => {
    const plan = ConnectorSessionDelivery.planConnectorDelivery({
      resolution: { eligible: [linear, notion], skipped: [{ ...github, reason: "needs-auth" }] },
      support: { status: "unsupported", reason: "No transport." },
      nativeServerNames: new Set(["linear"]),
    });
    assert.deepEqual(plan.delivered, []);
    assert.deepEqual(plan.skipped, [
      { ...github, reason: "needs-auth" },
      { ...linear, reason: "transport-unsupported" },
      { ...notion, reason: "transport-unsupported" },
    ]);
  });
});

describe("sameDeliveredConnectors", () => {
  const issued = [linear, notion].map((entry) => ({
    ...entry,
    url: `http://x/${entry.connectorId}`,
  }));
  const scope = new Set([linear.connectorId, notion.connectorId]);

  it("accepts only the identical ordered set bound into the credential", () => {
    assert.isTrue(
      ConnectorSessionDelivery.sameDeliveredConnectors(issued, scope, [linear, notion]),
    );
    assert.isTrue(ConnectorSessionDelivery.sameDeliveredConnectors([], undefined, []));
    assert.isFalse(
      ConnectorSessionDelivery.sameDeliveredConnectors(issued, scope, [notion, linear]),
    );
    assert.isFalse(ConnectorSessionDelivery.sameDeliveredConnectors(issued, scope, [linear]));
    assert.isFalse(
      ConnectorSessionDelivery.sameDeliveredConnectors(issued, scope, [
        linear,
        { ...notion, serverName: "notion_2" },
      ]),
    );
    // A service that went back to an older MCP version gets its other address; one that newly
    // speaks the new version keeps the running session.
    const [first, second] = issued;
    const modern = [first!, { ...second!, url: connectorProxyUrl("http://x", "con_n", true) }];
    const plan = [linear, { ...notion, modern: true }];
    assert.isTrue(ConnectorSessionDelivery.sameDeliveredConnectors(modern, scope, plan));
    assert.isTrue(ConnectorSessionDelivery.sameDeliveredConnectors(issued, scope, plan));
    assert.isFalse(
      ConnectorSessionDelivery.sameDeliveredConnectors(modern, scope, [linear, notion]),
    );
    // The provider-facing copy and the authorization scope must agree.
    assert.isFalse(
      ConnectorSessionDelivery.sameDeliveredConnectors(issued, new Set([linear.connectorId]), [
        linear,
        notion,
      ]),
    );
    assert.isFalse(
      ConnectorSessionDelivery.sameDeliveredConnectors(issued, undefined, [linear, notion]),
    );
  });
});

describe("ConnectorSessionDelivery.make", () => {
  it.effect("skips delivery when the project lookup failed", () =>
    Effect.gen(function* () {
      const delivery = yield* ConnectorSessionDelivery.make;
      const result = yield* delivery.plan({
        driver: ProviderDriverKind.make("codex"),
        mcpInjection: true,
        projectId: Effect.succeed(null),
        provider: Effect.undefined,
      });
      assert.deepEqual(result.delivered, []);
    }).pipe(
      Effect.provide(
        Layer.mock(ConnectorRuntime)({
          resolveDelivery: () => Effect.succeed({ eligible: [github], skipped: [] }),
        }),
      ),
    ),
  );

  it.effect("reserves configured names only on adapters that use them directly", () =>
    Effect.gen(function* () {
      const settingsServer: ResolvedMcpServer = {
        name: McpServerName.make("github"),
        transport: { type: "stdio", command: "fixture", args: [], env: [] },
      };
      const delivery = yield* ConnectorSessionDelivery.make;
      for (const [driver, reserves] of [
        ["codex", true],
        // A same-name settings server wins on Scient Agent and Pi too, which now receive it.
        ["scient", true],
        ["pi", true],
        ["muse", false],
      ] as const) {
        const result = yield* delivery.plan({
          driver: ProviderDriverKind.make(driver),
          mcpInjection: true,
          projectId: Effect.undefined,
          provider: Effect.undefined,
          settingsServers: [settingsServer],
        });
        assert.deepEqual(
          result,
          reserves
            ? { delivered: [], skipped: [{ ...github, reason: "name-collision" }] }
            : { delivered: [github], skipped: [] },
        );
      }
    }).pipe(
      Effect.provide(
        Layer.mock(ConnectorRuntime)({
          resolveDelivery: () => Effect.succeed({ eligible: [github], skipped: [] }),
        }),
      ),
    ),
  );

  const plan = (driver: string, mcpInjection = true) =>
    Effect.gen(function* () {
      const delivery = yield* ConnectorSessionDelivery.make;
      return yield* delivery.plan({
        driver: ProviderDriverKind.make(driver),
        mcpInjection,
        providerInstanceId: ProviderInstanceId.make("chosen-agent"),
        projectId: Effect.undefined,
        provider: Effect.die("provider snapshot must not be read"),
      });
    });

  it.effect("skips every connector for a session without an MCP channel, even on Codex", () =>
    plan("codex", false).pipe(
      Effect.map((result) =>
        assert.deepEqual(result, {
          delivered: [],
          skipped: [{ ...linear, reason: "transport-unsupported" }],
        }),
      ),
      Effect.provide(
        Layer.mock(ConnectorRuntime)({
          resolveDelivery: (input) => {
            assert.equal(input.providerInstanceId, ProviderInstanceId.make("chosen-agent"));
            return Effect.succeed({ eligible: [linear], skipped: [] });
          },
        }),
      ),
    ),
  );

  it.effect(
    "delivers Scient connectors beside unknown native names, but respects connected names and other drivers",
    () =>
      Effect.gen(function* () {
        const agent = ProviderInstanceId.make("scient-work");
        const projectId = ProjectId.make("collision-project");
        const playwright = connector("playwright");
        for (const [driver, status, delivered] of [
          ["scient", "unknown", true],
          ["scient", "connected", false],
          ["codex", "unknown", false],
          ["codex", "disabled", true],
          ["codex", "failed", true],
        ] as const) {
          const provider: ServerProvider = {
            instanceId: agent,
            driver: ProviderDriverKind.make(driver),
            status: "ready",
            enabled: true,
            installed: true,
            auth: { status: "authenticated" },
            checkedAt: "2026-11-14T00:00:00.000Z",
            version: null,
            models: [],
            slashCommands: [],
            skills: [],
            mcpServers: [{ name: "playwright", status }],
          };
          const delivery = yield* ConnectorSessionDelivery.make.pipe(
            Effect.provide(
              Layer.mock(ConnectorRuntime)({
                resolveDelivery: (input) => {
                  assert.deepEqual(input, { projectId, providerInstanceId: agent });
                  return Effect.succeed({ eligible: [playwright], skipped: [] });
                },
              }),
            ),
          );
          const result = yield* delivery.plan({
            driver: provider.driver,
            mcpInjection: true,
            projectId: Effect.succeed(projectId),
            provider: Effect.succeed(provider),
            providerInstanceId: agent,
          });
          assert.deepEqual(
            result,
            delivered
              ? { delivered: [playwright], skipped: [] }
              : { delivered: [], skipped: [{ ...playwright, reason: "name-collision" }] },
          );
        }
      }),
  );

  it.effect("skips a connector equivalent to a settings server the agent receives", () =>
    Effect.gen(function* () {
      const settingsServers: ReadonlyArray<ResolvedMcpServer> = [
        {
          name: McpServerName.make("deepwiki-same"),
          transport: { type: "http", url: "https://mcp.deepwiki.com/mcp", headers: [] },
        },
      ];
      const deepwiki = {
        ...connector("deepwiki"),
        serviceIdentity: settingsServerIdentity(settingsServers[0]!)!,
      };
      const delivery = yield* ConnectorSessionDelivery.make.pipe(
        Effect.provide(
          Layer.mock(ConnectorRuntime)({
            resolveDelivery: () => Effect.succeed({ eligible: [deepwiki], skipped: [] }),
          }),
        ),
      );
      for (const [driver, expected] of [
        ["claudeAgent", "skipped"],
        ["codex", "skipped"],
        ["opencode", "skipped"],
        // HTTP settings servers reach an ACP agent only once it accepts HTTP MCP.
        ["kiro", "negotiated"],
        // Scient Agent receives them through its extension.
        ["scient", "skipped"],
        ["pi", "skipped"],
        // Muse takes an HTTP server natively.
        ["muse", "skipped"],
      ] as const) {
        const result = yield* delivery.plan({
          driver: ProviderDriverKind.make(driver),
          mcpInjection: true,
          projectId: Effect.undefined,
          provider: Effect.undefined,
          settingsServers,
        });
        assert.deepEqual(
          result,
          expected === "skipped"
            ? { delivered: [], skipped: [{ ...deepwiki, reason: "same-service" }] }
            : expected === "negotiated"
              ? {
                  delivered: [deepwiki],
                  skipped: [],
                  httpSettingsSameServiceConnectors: ["deepwiki"],
                }
              : { delivered: [deepwiki], skipped: [] },
          driver,
        );
      }
    }),
  );

  it.effect("plans plugin-key servers in place of the native servers they replace", () =>
    Effect.gen(function* () {
      const keyed = connector("keyed");
      const taken = { ...connector("linear"), displayName: "Plugin: linear" };
      const delivery = yield* ConnectorSessionDelivery.make.pipe(
        Effect.provide(
          Layer.mock(ConnectorRuntime)({
            resolveDelivery: () => Effect.succeed({ eligible: [linear], skipped: [] }),
          }),
        ),
      );
      const result = yield* delivery.plan({
        driver: ProviderDriverKind.make("codex"),
        mcpInjection: true,
        projectId: Effect.undefined,
        provider: Effect.succeed({
          instanceId: ProviderInstanceId.make("codex"),
          driver: ProviderDriverKind.make("codex"),
          status: "ready",
          enabled: true,
          installed: true,
          auth: { status: "authenticated" },
          checkedAt: "2026-11-14T00:00:00.000Z",
          version: null,
          models: [],
          slashCommands: [],
          skills: [],
          mcpServers: [{ name: "keyed", status: "connected" }],
        }),
        pluginKeyHttp: { connectors: [keyed, taken], serverNames: { keyed: "keyed" } },
      });
      assert.deepEqual(result, {
        delivered: [linear, keyed],
        skipped: [{ ...taken, reason: "name-collision" }],
      });
    }),
  );

  it.effect("records a receipt in the contract shape", () =>
    Effect.gen(function* () {
      const delivery = yield* ConnectorSessionDelivery.make;
      const threadId = ThreadId.make("thread-receipt");
      yield* delivery.record({
        threadId,
        providerInstanceId: ProviderInstanceId.make("codex"),
        providerSessionId: "credential-1",
        issuedAtMillis: Date.UTC(2026, 9, 21),
        plan: { delivered: [linear], skipped: [{ ...github, reason: "name-collision" }] },
      });
      const receipts = yield* ExtensionDeliveryReceiptsTag;
      assert.deepEqual(Option.getOrUndefined(yield* receipts.get(threadId)), {
        threadId,
        providerInstanceId: ProviderInstanceId.make("codex"),
        providerSessionId: "credential-1",
        issuedAt: "2026-10-21T00:00:00.000Z",
        delivered: [{ kind: "connector", ...linear }],
        skipped: [{ entry: { kind: "connector", ...github }, reason: "name-collision" }],
      });
    }).pipe(Effect.provide(ExtensionDeliveryReceipts.layer)),
  );

  it.effect(
    "amends only the issuing runtime's receipts while two runtimes overlap (A closes first)",
    () =>
      Effect.gen(function* () {
        const threadId = ThreadId.make("thread-two-runtimes");
        const runtime = Effect.fnUntraced(function* (credential: string) {
          const scope = yield* Scope.make();
          const context = yield* Layer.buildWithScope(ExtensionDeliveryReceipts.layer, scope);
          const receipts = yield* ExtensionDeliveryReceiptsTag.pipe(Effect.provideContext(context));
          const delivery = yield* ConnectorSessionDelivery.make.pipe(
            Effect.provideContext(context),
          );
          yield* delivery.record({
            threadId,
            providerInstanceId: ProviderInstanceId.make("claudeAgent"),
            providerSessionId: credential,
            issuedAtMillis: 0,
            plan: { delivered: [linear], skipped: [] },
          });
          const delivered = Effect.map(receipts.get(threadId), (receipt) =>
            Option.getOrUndefined(receipt)?.delivered.map((entry) => entry.serverName),
          );
          const begin = delivery.registrationTrackerFor({
            threadId,
            providerSessionId: credential,
          });
          return {
            scope,
            delivered,
            report: (outcome: Parameters<Effect.Success<typeof begin>>[0]) =>
              Effect.flatMap(begin, (reporter) => reporter(outcome)),
          };
        });
        const closed = yield* runtime("credential-A");
        const live = yield* runtime("credential-B");

        // Both alive: each credential's callback reaches only its own store.
        yield* closed.report({ withheld: [{ serverName: "linear", reason: "name-collision" }] });
        assert.deepEqual(yield* closed.delivered, []);
        assert.deepEqual(yield* live.delivered, ["linear"]);

        // The other runtime is gone; this one still amends its own store.
        yield* Scope.close(closed.scope, Exit.void);
        yield* live.report({
          withheld: [{ serverName: "linear", reason: "native-servers-unknown" }],
        });
        assert.deepEqual(yield* live.delivered, []);
        yield* Scope.close(live.scope, Exit.void);
      }),
  );
});

describe("ConnectorSessionDelivery credential tracker", () => {
  const threadId = ThreadId.make("thread-tracker");
  const collision = { withheld: [{ serverName: "linear", reason: "name-collision" as const }] };
  const allRegistered = { withheld: [] };

  const setup = Effect.gen(function* () {
    const receipts = yield* ExtensionDeliveryReceipts.make;
    const delivery = yield* ConnectorSessionDelivery.make.pipe(
      Effect.provideService(ExtensionDeliveryReceiptsTag, receipts),
    );
    // Created once, as the manager does when it issues the credential.
    const begin = delivery.registrationTrackerFor({ threadId, providerSessionId: "credential-C" });
    const record = (registration?: typeof begin) =>
      delivery.record({
        threadId,
        providerInstanceId: ProviderInstanceId.make("claudeAgent"),
        providerSessionId: "credential-C",
        issuedAtMillis: 0,
        plan: { delivered: [linear], skipped: [] },
        registration,
      });
    yield* record();
    return {
      receipts,
      // What the manager does when it reuses the live credential.
      recordCredential: record(begin),
      begin,
      delivered: Effect.map(receipts.get(threadId), (receipt) =>
        Option.getOrUndefined(receipt)?.delivered.map((entry) => entry.serverName),
      ),
    };
  });

  it.effect("keeps the registration that started last, whichever reports last", () =>
    Effect.gen(function* () {
      const { begin, delivered } = yield* setup;
      const older = yield* begin;
      const newer = yield* begin;
      yield* newer(collision);
      yield* older(allRegistered);
      assert.deepEqual(yield* delivered, []);
    }),
  );

  it.effect(
    "orders late reports after the receipt was evicted and re-recorded (newer reports first)",
    () =>
      Effect.gen(function* () {
        const { receipts, recordCredential, begin, delivered } = yield* setup;
        // The older query starts before the thread's receipt is evicted.
        const older = yield* begin;
        for (let index = 0; index < ExtensionDeliveryReceipts.MAX_RETAINED_RECEIPTS; index += 1) {
          yield* receipts.record({
            threadId: ThreadId.make(`thread-filler-${index}`),
            providerInstanceId: ProviderInstanceId.make("claudeAgent"),
            providerSessionId: `filler-${index}`,
            issuedAt: "2026-10-21T00:00:00.000Z",
            delivered: [],
            skipped: [],
          });
        }
        assert.isUndefined(yield* delivered);
        // The same live credential is prepared again and a newer query starts.
        yield* recordCredential;
        const newer = yield* begin;

        yield* newer(allRegistered);
        yield* older(collision);
        assert.deepEqual(yield* delivered, ["linear"]);
      }),
  );

  it.effect("re-applies the latest outcome when the evicted receipt is recorded again", () =>
    Effect.gen(function* () {
      const { receipts, recordCredential, begin, delivered } = yield* setup;
      yield* (yield* begin)(collision);
      for (let index = 0; index < ExtensionDeliveryReceipts.MAX_RETAINED_RECEIPTS; index += 1) {
        yield* receipts.record({
          threadId: ThreadId.make(`thread-filler-${index}`),
          providerInstanceId: ProviderInstanceId.make("claudeAgent"),
          providerSessionId: `filler-${index}`,
          issuedAt: "2026-10-21T00:00:00.000Z",
          delivered: [],
          skipped: [],
        });
      }
      assert.isUndefined(yield* delivered);

      yield* recordCredential;
      assert.deepEqual(yield* delivered, []);
      yield* (yield* begin)(allRegistered);
      assert.deepEqual(yield* delivered, ["linear"]);
    }),
  );
});
