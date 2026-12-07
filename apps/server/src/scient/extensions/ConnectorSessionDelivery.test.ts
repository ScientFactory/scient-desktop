import { assert, describe, it } from "@effect/vitest";
import {
  ConnectorId,
  ConnectorServerName,
  McpServerName,
  ProviderDriverKind,
  ProviderInstanceId,
  ProjectId,
  type ResolvedMcpServer,
  type ServerProvider,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";

import { expandEnvironmentReferences } from "../../mcp/mcpEnvironmentReferences.ts";
import {
  connectionIdentityForPluginKeyHttp,
  connectionIdentityForSettingsServer,
} from "./ConnectorIdentity.ts";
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
  it.effect("reserves configured names only on adapters that use them directly", () =>
    Effect.gen(function* () {
      const settingsServer: ResolvedMcpServer = {
        name: McpServerName.make("github"),
        transport: { type: "stdio", command: "fixture", args: [], env: [] },
      };
      const delivery = yield* ConnectorSessionDelivery.make;
      for (const [driver, reserves] of [
        ["codex", true],
        ["scient", false],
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

  it.effect("delivers nothing and reads nothing without a connector runtime", () =>
    Effect.gen(function* () {
      const result = yield* ConnectorSessionDelivery.make.pipe(
        Effect.flatMap((delivery) =>
          delivery.plan({
            driver: ProviderDriverKind.make("codex"),
            mcpInjection: true,
            projectId: Effect.die("project must not be read"),
            provider: Effect.die("provider snapshot must not be read"),
          }),
        ),
      );
      assert.deepEqual(result, { delivered: [], skipped: [] });
    }),
  );

  it.effect("does not read the provider snapshot for an unsupported driver", () =>
    plan("unreviewed-driver").pipe(
      Effect.map((result) =>
        assert.deepEqual(result.skipped, [{ ...linear, reason: "transport-unsupported" }]),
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

  it.effect.each(["A", "B"] as const)(
    "amends only the issuing runtime's receipts while two runtimes overlap (%s closes first)",
    (closedFirst) =>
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
        const a = yield* runtime("credential-A");
        const b = yield* runtime("credential-B");

        const [closed, live] = closedFirst === "A" ? [a, b] : [b, a];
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

  it.effect.each(["newer reports first", "older reports first"] as const)(
    "orders late reports after the receipt was evicted and re-recorded (%s)",
    (order) =>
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

        if (order === "newer reports first") {
          yield* newer(allRegistered);
          yield* older(collision);
          assert.deepEqual(yield* delivered, ["linear"]);
        } else {
          yield* older(allRegistered);
          yield* newer(collision);
          assert.deepEqual(yield* delivered, []);
        }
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

describe("ConnectorSessionDelivery equivalent-connection dedupe", () => {
  it.effect(
    "skips a connector matching a supported settings server with same-service and keeps secrets out of receipts",
    () =>
      Effect.gen(function* () {
        const secretValue = "tok-super-secret-do-not-leak";
        const docsSettings: ResolvedMcpServer = {
          name: McpServerName.make("my-docs"),
          transport: {
            type: "http",
            url: "HTTPS://docs.example.com:443/mcp/",
            headers: [],
          },
        };
        const docsConnector: EligibleConnector = {
          connectorId: ConnectorId.make("con_docs000001"),
          serverName: ConnectorServerName.make("scient_docs"),
          displayName: "Docs",
          serviceIdentity: "http:dummy",
        };
        const matchingIdentity = connectionIdentityForSettingsServer(docsSettings)!;
        const matchedConnector: EligibleConnector = {
          ...docsConnector,
          serviceIdentity: matchingIdentity,
        };
        const distinctTenantConnector: EligibleConnector = {
          connectorId: ConnectorId.make("con_docs000002"),
          serverName: ConnectorServerName.make("scient_docs_b"),
          displayName: "Docs B",
          serviceIdentity: connectionIdentityForSettingsServer({
            name: McpServerName.make("my-docs-b"),
            transport: {
              type: "http",
              url: "https://docs.example.com/mcp?tenant=b",
              headers: [{ name: "Authorization", value: `Bearer ${secretValue}`, sensitive: true }],
            },
          })!,
        };

        const delivery = yield* ConnectorSessionDelivery.make;
        // OpenCode and Codex consume HTTP settings servers -> matched connector skipped as same-service;
        // distinct tenant stays delivered.
        for (const driver of ["codex", "opencode"] as const) {
          const plan = yield* delivery.plan({
            driver: ProviderDriverKind.make(driver),
            mcpInjection: true,
            projectId: Effect.undefined,
            provider: Effect.undefined,
            settingsServers: [docsSettings],
          });
          assert.deepEqual(plan.delivered, [distinctTenantConnector]);
          assert.deepEqual(plan.skipped, [{ ...matchedConnector, reason: "same-service" }]);

          const threadId = ThreadId.make(`thread-same-service-${driver}`);
          yield* delivery.record({
            threadId,
            providerInstanceId: ProviderInstanceId.make(driver),
            providerSessionId: `cred-${driver}`,
            issuedAtMillis: Date.UTC(2026, 11, 6),
            plan,
          });
          const receipt = Option.getOrUndefined(
            yield* (yield* ExtensionDeliveryReceiptsTag).get(threadId),
          )!;
          assert.equal(receipt.skipped[0]?.reason, "same-service");
          assert.notInclude(JSON.stringify(receipt), secretValue);
          assert.notInclude(JSON.stringify(receipt), matchingIdentity);
        }

        // Stdio-only ACP agent cannot consume HTTP settings server -> must NOT suppress connector,
        // but marks httpSettingsSameServiceConnectors so ACP runtime can withhold if HTTP is negotiated.
        const acpPlan = yield* delivery.plan({
          driver: ProviderDriverKind.make("grok"),
          mcpInjection: true,
          projectId: Effect.undefined,
          provider: Effect.undefined,
          settingsServers: [docsSettings],
        });
        assert.deepEqual(acpPlan.delivered, [matchedConnector, distinctTenantConnector]);
        assert.deepEqual(acpPlan.skipped, []);
        assert.deepEqual(acpPlan.httpSettingsSameServiceConnectors, [matchedConnector.serverName]);
      }).pipe(
        Effect.provide(
          Layer.merge(
            ExtensionDeliveryReceipts.layer,
            Layer.mock(ConnectorRuntime)({
              resolveDelivery: () =>
                Effect.succeed({
                  eligible: [
                    {
                      connectorId: ConnectorId.make("con_docs000001"),
                      serverName: ConnectorServerName.make("scient_docs"),
                      displayName: "Docs",
                      serviceIdentity: connectionIdentityForSettingsServer({
                        name: McpServerName.make("my-docs"),
                        transport: {
                          type: "http",
                          url: "HTTPS://docs.example.com:443/mcp/",
                          headers: [],
                        },
                      })!,
                    },
                    {
                      connectorId: ConnectorId.make("con_docs000002"),
                      serverName: ConnectorServerName.make("scient_docs_b"),
                      displayName: "Docs B",
                      serviceIdentity: connectionIdentityForSettingsServer({
                        name: McpServerName.make("my-docs-b"),
                        transport: {
                          type: "http",
                          url: "https://docs.example.com/mcp?tenant=b",
                          headers: [
                            {
                              name: "Authorization",
                              value: "Bearer tok-super-secret-do-not-leak",
                              sensitive: true,
                            },
                          ],
                        },
                      })!,
                    },
                  ],
                  skipped: [],
                }),
            }),
          ),
        ),
      ),
  );

  it.effect(
    "ignores disabled/failed native entries, honors plugin-key replacement, and skips unexpanded ${ENV} settings",
    () =>
      Effect.gen(function* () {
        const expanded = expandEnvironmentReferences(
          [
            {
              name: McpServerName.make("linear"),
              transport: {
                type: "http",
                url: "https://mcp.linear.app/sse",
                headers: [
                  {
                    name: "Authorization",
                    value: "Bearer ${MISSING_LINEAR_TOKEN}",
                    sensitive: true,
                  },
                ],
              },
            },
          ],
          () => undefined,
        );
        assert.deepEqual(expanded.servers, []);
        assert.equal(expanded.missing.length, 1);

        const pluginReplacement: EligibleConnector = {
          connectorId: ConnectorId.make("con_pk00000001"),
          serverName: ConnectorServerName.make("pkey-acme"),
          displayName: "Acme: api",
          serviceIdentity: "http:plugin-acme",
        };
        const provider: ServerProvider = {
          instanceId: ProviderInstanceId.make("claudeAgent"),
          driver: ProviderDriverKind.make("claudeAgent"),
          status: "ready",
          enabled: true,
          installed: true,
          auth: { status: "authenticated" },
          checkedAt: "2026-12-06T00:00:00.000Z",
          version: null,
          models: [],
          slashCommands: [],
          skills: [],
          mcpServers: [
            { name: "github", status: "disabled" },
            { name: "notion", status: "failed" },
            { name: "pkey-acme", status: "connected" },
          ],
        };
        const delivery = yield* ConnectorSessionDelivery.make;
        const plan = yield* delivery.plan({
          driver: provider.driver,
          mcpInjection: true,
          projectId: Effect.undefined,
          provider: Effect.succeed(provider),
          settingsServers: expanded.servers,
          extraConnectors: [pluginReplacement],
          suppressedNativeNames: new Set(["pkey-acme"]),
        });
        assert.deepEqual(
          plan.delivered.map((entry) => entry.serverName),
          ["github", "notion", "linear", "pkey-acme"],
        );
        assert.deepEqual(plan.skipped, []);
      }).pipe(
        Effect.provide(
          Layer.mock(ConnectorRuntime)({
            resolveDelivery: () =>
              Effect.succeed({ eligible: [github, notion, linear], skipped: [] }),
          }),
        ),
      ),
  );

  it.effect(
    "delivers distinct trailing-slash pathnames, plugin-key tenant headers, and key templates while deduping identical configs",
    () =>
      Effect.gen(function* () {
        const settingsNoSlash: ResolvedMcpServer = {
          name: McpServerName.make("settings-docs"),
          transport: { type: "http", url: "https://docs.example.com/mcp", headers: [] },
        };
        const pkTenantA: EligibleConnector = {
          connectorId: ConnectorId.make("con_pk00000010"),
          serverName: ConnectorServerName.make("pkey-tenant-a"),
          displayName: "Plugin: tenant-a",
          serviceIdentity: connectionIdentityForPluginKeyHttp({
            url: "https://api.example.com/mcp",
            bindingIdentity: "shared-plugin-binding",
            headers: { Authorization: "Bearer ${KEY_A}", "X-Tenant": "a" },
            referencedBindings: [["KEY_A", "account:a"]],
          })!,
        };
        const pkTenantB: EligibleConnector = {
          connectorId: ConnectorId.make("con_pk00000011"),
          serverName: ConnectorServerName.make("pkey-tenant-b"),
          displayName: "Plugin: tenant-b",
          serviceIdentity: connectionIdentityForPluginKeyHttp({
            url: "https://api.example.com/mcp",
            bindingIdentity: "shared-plugin-binding",
            headers: { Authorization: "Bearer ${KEY_A}", "X-Tenant": "b" },
            referencedBindings: [["KEY_A", "account:a"]],
          })!,
        };
        const pkKeyB: EligibleConnector = {
          connectorId: ConnectorId.make("con_pk00000012"),
          serverName: ConnectorServerName.make("pkey-key-b"),
          displayName: "Plugin: key-b",
          serviceIdentity: connectionIdentityForPluginKeyHttp({
            url: "https://api.example.com/mcp",
            bindingIdentity: "shared-plugin-binding",
            headers: { Authorization: "Bearer ${KEY_B}", "X-Tenant": "a" },
            referencedBindings: [["KEY_B", "account:b"]],
          })!,
        };
        const pkIdenticalControl: EligibleConnector = {
          connectorId: ConnectorId.make("con_pk00000013"),
          serverName: ConnectorServerName.make("pkey-tenant-a-dup"),
          displayName: "Plugin: tenant-a-dup",
          serviceIdentity: connectionIdentityForPluginKeyHttp({
            url: "HTTPS://API.EXAMPLE.COM:443/mcp",
            bindingIdentity: "shared-plugin-binding",
            headers: { "x-tenant": "a", authorization: "Bearer ${KEY_A}" },
            referencedBindings: [["KEY_A", "account:a"]],
          })!,
        };

        const delivery = yield* ConnectorSessionDelivery.make;
        const plan = yield* delivery.plan({
          driver: ProviderDriverKind.make("claudeAgent"),
          mcpInjection: true,
          projectId: Effect.undefined,
          provider: Effect.undefined,
          settingsServers: [settingsNoSlash],
          extraConnectors: [pkTenantA, pkTenantB, pkKeyB, pkIdenticalControl],
        });
        assert.deepEqual(
          plan.delivered.map((entry) => entry.serverName),
          ["docs_slash", "pkey-tenant-a", "pkey-tenant-b", "pkey-key-b"],
        );
        assert.deepEqual(plan.skipped, [{ ...pkIdenticalControl, reason: "same-service" }]);
      }).pipe(
        Effect.provide(
          Layer.mock(ConnectorRuntime)({
            resolveDelivery: () =>
              Effect.succeed({
                eligible: [
                  {
                    connectorId: ConnectorId.make("con_slash00001"),
                    serverName: ConnectorServerName.make("docs_slash"),
                    displayName: "Docs Slash",
                    serviceIdentity: connectionIdentityForSettingsServer({
                      name: McpServerName.make("tmp"),
                      transport: {
                        type: "http",
                        url: "https://docs.example.com/mcp/",
                        headers: [],
                      },
                    })!,
                  },
                ],
                skipped: [],
              }),
          }),
        ),
      ),
  );

  it.effect(
    "does not suppress an OpenCode connector merely because a settings server shares its literal name, while still deduping identical endpoints",
    () =>
      Effect.gen(function* () {
        const settingsDocs: ResolvedMcpServer = {
          name: McpServerName.make("docs"),
          transport: { type: "http", url: "https://endpoint-a.example.com/mcp", headers: [] },
        };
        const connectorDifferentEndpoint: EligibleConnector = {
          connectorId: ConnectorId.make("con_docs_b001"),
          serverName: ConnectorServerName.make("docs"),
          displayName: "Docs B",
          serviceIdentity: connectionIdentityForSettingsServer({
            name: McpServerName.make("tmp"),
            transport: { type: "http", url: "https://endpoint-b.example.com/mcp", headers: [] },
          })!,
        };
        const connectorSameEndpoint: EligibleConnector = {
          connectorId: ConnectorId.make("con_docs_a001"),
          serverName: ConnectorServerName.make("docs_mirror"),
          displayName: "Docs Mirror",
          serviceIdentity: connectionIdentityForSettingsServer(settingsDocs)!,
        };

        const delivery = yield* ConnectorSessionDelivery.make;
        const plan = yield* delivery.plan({
          driver: ProviderDriverKind.make("opencode"),
          mcpInjection: true,
          projectId: Effect.undefined,
          provider: Effect.undefined,
          settingsServers: [settingsDocs],
        });
        assert.deepEqual(plan.delivered, [connectorDifferentEndpoint]);
        assert.deepEqual(plan.skipped, [{ ...connectorSameEndpoint, reason: "same-service" }]);
      }).pipe(
        Effect.provide(
          Layer.mock(ConnectorRuntime)({
            resolveDelivery: () =>
              Effect.succeed({
                eligible: [
                  {
                    connectorId: ConnectorId.make("con_docs_b001"),
                    serverName: ConnectorServerName.make("docs"),
                    displayName: "Docs B",
                    serviceIdentity: connectionIdentityForSettingsServer({
                      name: McpServerName.make("tmp"),
                      transport: {
                        type: "http",
                        url: "https://endpoint-b.example.com/mcp",
                        headers: [],
                      },
                    })!,
                  },
                  {
                    connectorId: ConnectorId.make("con_docs_a001"),
                    serverName: ConnectorServerName.make("docs_mirror"),
                    displayName: "Docs Mirror",
                    serviceIdentity: connectionIdentityForSettingsServer({
                      name: McpServerName.make("docs"),
                      transport: {
                        type: "http",
                        url: "https://endpoint-a.example.com/mcp",
                        headers: [],
                      },
                    })!,
                  },
                ],
                skipped: [],
              }),
          }),
        ),
      ),
  );
});

describe("ConnectorSessionDelivery broker readers", () => {
  it.effect("reads readiness for where the thread's next request runs, at each check", () => {
    const asked: Array<unknown> = [];
    let place: { readonly projectId: ProjectId; readonly worktreePath: null } & {
      readonly scheduledTaskId?: string;
    } = { projectId: ProjectId.make("project-a"), worktreePath: null };
    return Effect.gen(function* () {
      const delivery = yield* ConnectorSessionDelivery.make;
      const read = delivery.discoveryStateFor({
        providerSessionId: "credential",
        providerInstanceId: "codex",
        location: Effect.sync(() => place),
      });
      assert.equal(yield* read("con_a"), "warm");
      // The same credential's next check comes from a scheduled run of the thread.
      place = { ...place, scheduledTaskId: "task-1" };
      assert.equal(yield* read("con_a"), "ok");
      assert.deepEqual(asked, [
        { location: { projectId: "project-a", worktreePath: null }, providerInstanceId: "codex" },
        {
          location: { projectId: "project-a", worktreePath: null, scheduledTaskId: "task-1" },
          providerInstanceId: "codex",
        },
      ]);
      const outcome = delivery.registrationOutcomeFor({ providerSessionId: "credential" });
      assert.equal(yield* outcome("con_a"), "fallback");
    }).pipe(
      Effect.provide(
        Layer.mock(ConnectorRuntime)({
          sessionDiscoveryState: (_session, _connector, hint) =>
            Effect.sync(() => {
              asked.push(hint);
              return hint?.location?.scheduledTaskId === undefined ? "warm" : "ok";
            }),
          sessionRegistrationOutcome: (session, connector) =>
            Effect.succeed(session === "credential" && connector === "con_a" ? "fallback" : "none"),
        }),
      ),
    );
  });
});
