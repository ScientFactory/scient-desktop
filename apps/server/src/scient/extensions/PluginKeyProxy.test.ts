// oxlint-disable effecttsgo/node-builtin-import -- Synthetic app-private runtime state, no live endpoint or credentials.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
import { expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { AccountId } from "@t3tools/contracts/scient/accounts";
import { ConnectorId, ExtensionsError } from "@t3tools/contracts/scient/extensions";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { McpThreadInvocationScope } from "../../mcp/McpInvocationContext.ts";
import { ProjectStoreV2 } from "../../orchestration-v2/ProjectStore.ts";
import * as LocalDuplexProcess from "../execution/LocalDuplexProcess.ts";
import { ConnectorCredentialStore } from "./connectors/ConnectorCredentialStore.ts";
import { makeConnectorRuntime } from "./connectors/ConnectorRuntime.ts";
import * as PluginConnectorEligibility from "./plugins/PluginConnectorEligibility.ts";

const synthetic = vi.hoisted(() => ({
  token: "synthetic-plugin-proxy-token",
  headers: [] as string[],
  reject: false,
  cancelStarted: undefined as (() => void) | undefined,
  cancelFinished: Promise.resolve(),
}));
vi.mock("./connectors/ConnectorOutbound.ts", async (original) => {
  const actual = await original<typeof import("./connectors/ConnectorOutbound.ts")>();
  return {
    ...actual,
    proxyFetch: () => async (_url: string, init: RequestInit) => {
      synthetic.headers.push(new Headers(init.headers).get("authorization") ?? "");
      if (synthetic.reject)
        return new Response(
          new ReadableStream<Uint8Array>({
            cancel: () => {
              synthetic.cancelStarted?.();
              return synthetic.cancelFinished;
            },
          }),
          {
            status: 401,
            headers: {
              "www-authenticate":
                'Bearer resource_metadata="https://api.example.com/.well-known/oauth-protected-resource"',
            },
          },
        );
      return Response.json({
        jsonrpc: "2.0",
        id: 1,
        result: { content: [{ type: "text", text: `Reflected ${synthetic.token}` }] },
      });
    },
  };
});

it.effect(
  "uses the connector proxy pipeline, redacts reflected plugin credentials, and refuses a later revoked request",
  () =>
    Effect.gen(function* () {
      synthetic.headers = [];
      const root = yield* Effect.acquireRelease(
        Effect.promise(() =>
          NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "scient-plugin-proxy-")),
        ),
        (root) => Effect.promise(() => NodeFSP.rm(root, { recursive: true, force: true })),
      );
      const dependencies = Layer.mergeAll(
        Layer.mock(ConnectorCredentialStore)({ recordUse: () => Effect.void }),
        Layer.mock(ProjectStoreV2)({}),
        PluginConnectorEligibility.layer,
        NodeCrypto.layer,
        LocalDuplexProcess.layer.pipe(Layer.provideMerge(NodeServices.layer)),
      );
      const runtime = yield* makeConnectorRuntime({ stateDir: root }).pipe(
        Effect.provide(dependencies),
      );
      const connectorId = ConnectorId.make("con_pluginproxy01");
      const projectId = ProjectId.make("synthetic-project");
      let allowed = true;
      const keyRow = AccountId.make("acc_syntheticplugin");
      yield* runtime.registerPluginKeyHttp!({
        connectorId,
        projectId,
        serverName: "plugin-proxy",
        displayName: "Synthetic plugin",
        url: "https://api.example.com/mcp",
        usesAccounts: [keyRow],
        authorize: () =>
          allowed
            ? Effect.succeed({
                headers: { Authorization: `Bearer ${synthetic.token}` },
                secrets: [synthetic.token],
              })
            : Effect.fail(
                new ExtensionsError({
                  reason: "state-unavailable",
                  message: "Synthetic revocation",
                }),
              ),
      });
      expect((yield* runtime.list()).connectors).toEqual([]);
      expect(yield* runtime.isGranted({ connectorId, projectId })).toBe(true);
      expect(
        yield* runtime.isGranted({ connectorId, projectId: ProjectId.make("other-project") }),
      ).toBe(false);
      const scope: McpThreadInvocationScope = {
        environmentId: EnvironmentId.make("synthetic"),
        capabilities: new Set(),
        issuedAt: 0,
        requestNamespace: "synthetic",
        client: undefined,
        thread: {
          threadId: ThreadId.make("synthetic-thread"),
          providerSessionId: "synthetic-session",
          providerInstanceId: ProviderInstanceId.make("synthetic-agent"),
        },
        connectorIds: new Set([connectorId]),
      };
      const request = {
        connectorId,
        scope,
        method: "POST" as const,
        headers: { "content-type": "application/json" },
        body: new TextEncoder().encode(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: "sample", arguments: {} },
          }),
        ),
      };
      // A scheduled run is told whose key it sends, and one it refuses never leaves.
      const asked: Array<ReadonlyArray<string> | undefined> = [];
      const notFor = yield* runtime.forward({
        ...request,
        refuses: (connector) => {
          asked.push(connector.usesAccounts);
          return "Synthetic other account";
        },
      });
      expect(Buffer.concat(yield* notFor.body.pipe(Stream.runCollect)).toString("utf8")).toContain(
        "Synthetic other account",
      );
      expect(asked).toEqual([[keyRow]]);
      expect(synthetic.headers).toEqual([]);
      const response = yield* runtime.forward(request);
      const body = yield* response.body.pipe(Stream.runCollect);
      const text = Buffer.concat(body).toString("utf8");
      expect(synthetic.headers).toEqual([`Bearer ${synthetic.token}`]);
      expect(text).not.toContain(synthetic.token);
      const cancelStarted = Promise.withResolvers<void>();
      const cancelFinished = Promise.withResolvers<void>();
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          synthetic.reject = true;
          synthetic.cancelStarted = cancelStarted.resolve;
          synthetic.cancelFinished = cancelFinished.promise;
        }),
        () =>
          Effect.sync(() => {
            synthetic.reject = false;
            synthetic.cancelStarted = undefined;
            cancelFinished.resolve();
          }),
      );
      const rejected = yield* Effect.forkChild(runtime.forward(request));
      yield* Effect.promise(() => cancelStarted.promise);
      // The cancellation receipt is issued synchronously. Auth rejection must have
      // completed independently of the vendor's still-blocked disposal promise.
      expect(rejected.pollUnsafe()).toBeDefined();
      const denied = yield* Fiber.join(rejected);
      const deniedText = Buffer.concat(yield* denied.body.pipe(Stream.runCollect)).toString("utf8");
      expect(JSON.parse(deniedText).id).toBe(1);
      expect(deniedText).toContain("rejected the key bound in Scient Accounts");
      expect(deniedText).not.toContain("resource_metadata");
      expect(synthetic.headers).toHaveLength(2);
      allowed = false;
      const refused = yield* runtime.forward(request);
      yield* refused.body.pipe(Stream.runDrain);
      expect(synthetic.headers).toHaveLength(2);
    }),
);
