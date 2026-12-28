// oxlint-disable effecttsgo/node-builtin-import -- synthetic plugin folders only.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import type * as CodexClient from "effect-codex-app-server/client";
import type * as CodexSchema from "effect-codex-app-server/schema";

import {
  CodexInventoryIncomplete,
  codexInstalledPluginRoots,
  makeCodexNativeInventory,
  parseCodexInstalledPlugins,
  parseCodexMcpServers,
  requestCodexMcpServers,
} from "./CodexPluginInventory.ts";
import type { ProviderNativeInventory } from "./ScientProviderInstanceSeams.ts";

type PluginSummary = CodexSchema.V2PluginSummary;
type McpServerStatus = CodexSchema.V2McpServerStatus;

const summary = (overrides: Partial<PluginSummary> & Pick<PluginSummary, "id" | "name">) =>
  ({
    authPolicy: "ON_USE",
    enabled: true,
    installPolicy: "AVAILABLE",
    installed: true,
    source: { type: "local", path: "/plugins/x" },
    ...overrides,
  }) satisfies PluginSummary;

const mcpStatus = (overrides: Partial<McpServerStatus> & Pick<McpServerStatus, "name">) =>
  ({
    authStatus: "unsupported",
    resourceTemplates: [],
    resources: [],
    tools: {},
    ...overrides,
  }) satisfies McpServerStatus;

const tool = {
  name: "t",
  inputSchema: {},
} as unknown as CodexSchema.V2Tool;

/**
 * A client that answers each method from a script and records every request.
 * A handler may return an Effect to answer late, or never.
 */
function scriptedClient(handlers: Record<string, (params: unknown) => unknown>) {
  const requests: Array<{ readonly method: string; readonly params: unknown }> = [];
  const notificationHandlers = new Map<string, (payload: unknown) => Effect.Effect<void>>();
  const client = {
    request: (method: string, params: unknown) =>
      Effect.suspend(() => {
        requests.push({ method, params });
        const handler = handlers[method];
        if (!handler) return Effect.fail({ _tag: "UnexpectedRequest" as const, method });
        const answer = handler(params);
        // Scripted answers run without services and fail only with tagged test errors.
        const lateAnswer = answer as Effect.Effect<unknown, { readonly _tag: string }>;
        return Effect.isEffect(answer) ? lateAnswer : Effect.succeed(answer);
      }),
    handleServerNotification: (
      method: string,
      handler: (payload: unknown) => Effect.Effect<void>,
    ) => Effect.sync(() => void notificationHandlers.set(method, handler)),
  } as unknown as CodexClient.CodexAppServerClient["Service"];
  const notify = (method: string, payload: unknown) =>
    Effect.suspend(() => notificationHandlers.get(method)?.(payload) ?? Effect.void);
  return { client, requests, notify };
}

describe("parseCodexInstalledPlugins", () => {
  it("maps installed plugins and allows uninstall only for local and remote sources", () => {
    const plugins = parseCodexInstalledPlugins({
      marketplaceLoadErrors: [{ marketplacePath: "/broken", message: "bad manifest" }],
      marketplaces: [
        {
          name: "openai-curated",
          interface: { displayName: "OpenAI Curated" },
          plugins: [
            summary({
              id: "linear@openai-curated",
              name: "linear",
              interface: {
                capabilities: [],
                screenshotUrls: [],
                screenshots: [],
                displayName: " Linear ",
                shortDescription: "Issues",
              },
              localVersion: "1.2.0",
              source: { type: "remote" },
            }),
            summary({
              id: "gitplug@openai-curated",
              name: "gitplug",
              enabled: false,
              source: { type: "git", url: "https://example.com/p.git" },
            }),
            summary({ id: "absent@openai-curated", name: "absent", installed: false }),
          ],
        },
        {
          name: "local",
          plugins: [
            summary({ id: "mine@local", name: "mine", version: "  " }),
            // The same plugin reported by a second marketplace entry is listed once.
            summary({ id: "linear@openai-curated", name: "linear" }),
            summary({ id: "  ", name: "blank-id" }),
          ],
        },
      ],
    });

    assert.deepStrictEqual(plugins, [
      {
        id: "linear@openai-curated",
        name: "linear",
        displayName: "Linear",
        description: "Issues",
        version: "1.2.0",
        marketplace: "OpenAI Curated",
        source: "remote",
        enabled: true,
        canUninstall: true,
      },
      {
        id: "gitplug@openai-curated",
        name: "gitplug",
        displayName: "Gitplug",
        marketplace: "OpenAI Curated",
        source: "remote",
        enabled: false,
        canUninstall: false,
      },
      {
        id: "mine@local",
        name: "mine",
        displayName: "Mine",
        marketplace: "local",
        source: "local",
        enabled: true,
        canUninstall: true,
      },
    ]);
  });

  it("keeps default-installed and admin-disabled plugins read-only", () => {
    const plugins = parseCodexInstalledPlugins({
      marketplaces: [
        {
          name: "openai-bundled",
          plugins: [
            summary({
              id: "browser@bundled",
              name: "browser",
              installPolicy: "INSTALLED_BY_DEFAULT",
            }),
            summary({ id: "locked@bundled", name: "locked", availability: "DISABLED_BY_ADMIN" }),
            summary({ id: "chosen@bundled", name: "chosen" }),
          ],
        },
      ],
    });

    assert.deepStrictEqual(
      plugins.map((plugin) => [plugin.id, plugin.canUninstall]),
      [
        ["browser@bundled", false],
        ["locked@bundled", false],
        ["chosen@bundled", true],
      ],
    );
  });
});

describe("parseCodexMcpServers", () => {
  it("maps auth and runtime state onto provider MCP server status", () => {
    const servers = parseCodexMcpServers([
      mcpStatus({ name: "notion", authStatus: "notLoggedIn", pluginId: "notion@curated" }),
      mcpStatus({ name: "expired", authStatus: "oAuth", runtimeStatus: "authenticationRequired" }),
      mcpStatus({
        name: "token",
        authStatus: "bearerToken",
        runtimeStatus: "authenticationRequired",
      }),
      mcpStatus({ name: "live", tools: { a: tool, b: tool } }),
      mcpStatus({ name: "broken", toolsError: "spawn ENOENT" }),
      mcpStatus({ name: "off", runtimeStatus: "disabled" }),
      mcpStatus({ name: "idle" }),
      mcpStatus({ name: "live" }),
    ]);

    assert.deepStrictEqual(servers, [
      { name: "notion", status: "needs-auth", pluginId: "notion@curated", canStartSignIn: true },
      { name: "expired", status: "needs-auth", canStartSignIn: true },
      { name: "token", status: "needs-auth" },
      { name: "live", status: "connected", toolCount: 2 },
      { name: "broken", status: "failed", error: "spawn ENOENT" },
      { name: "off", status: "disabled" },
      { name: "idle", status: "unknown" },
    ]);
  });

  it.effect("follows the cursor and treats a walk cut at the page bound as incomplete", () =>
    Effect.gen(function* () {
      let page = 0;
      const { client, requests } = scriptedClient({
        "mcpServerStatus/list": () => {
          page += 1;
          return { data: [mcpStatus({ name: `s${page}` })], nextCursor: `c${page}` };
        },
      });
      const error = yield* requestCodexMcpServers(client).pipe(Effect.flip);
      assert.instanceOf(error, CodexInventoryIncomplete);
      assert.strictEqual(requests.length, 10);
      assert.deepStrictEqual(requests[0], {
        method: "mcpServerStatus/list",
        params: { detail: "toolsAndAuthOnly", limit: 100 },
      });
      assert.deepStrictEqual(requests[1]?.params, {
        detail: "toolsAndAuthOnly",
        limit: 100,
        cursor: "c1",
      });
    }),
  );
});

describe("makeCodexNativeInventory workspace listing", () => {
  it.effect("publishes nothing for an incomplete or failed workspace listing", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { client } = scriptedClient({
          "plugin/installed": () => ({
            marketplaceLoadErrors: [{ marketplacePath: "/m", message: "offline" }],
            marketplaces: [],
          }),
        });
        const inventory = yield* makeCodexNativeInventory(() => Effect.succeed(client));
        const reports: ProviderNativeInventory[] = [];
        yield* inventory.workspace.refresh("/repo", (report) =>
          Effect.sync(() => {
            reports.push(report);
          }),
        );
        yield* inventory.workspace.awaitCurrent("/repo");
        assert.deepStrictEqual(reports, []);
      }),
    ),
  );
});

describe("makeCodexNativeInventory listing bounds and order", () => {
  it.effect("stops only the listings of workspaces that are no longer published", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const interrupted: Array<string> = [];
        const inventory = yield* makeCodexNativeInventory((cwd) =>
          Effect.succeed(
            scriptedClient({
              "plugin/installed": () =>
                Effect.never.pipe(
                  Effect.onInterrupt(() => Effect.sync(() => void interrupted.push(cwd ?? ""))),
                ),
            }).client,
          ),
        );
        yield* inventory.workspace.refresh("/a", () => Effect.void);
        yield* inventory.workspace.refresh("/b", () => Effect.void);
        yield* inventory.workspace.refresh("/c", () => Effect.void);
        for (let attempt = 0; attempt < 50; attempt++) yield* Effect.yieldNow;
        // "/c" is still waiting for a permit; it stops without ever asking Codex.
        yield* inventory.workspace.retain(Effect.succeed(new Set(["/a", "/b"])));
        assert.deepStrictEqual(interrupted, []);
        yield* inventory.workspace.retain(Effect.succeed(new Set(["/b"])));
        assert.deepStrictEqual(interrupted, ["/a"]);
        yield* inventory.workspace.retain(Effect.succeed(new Set()));
        assert.deepStrictEqual(interrupted, ["/a", "/b"]);
      }),
    ),
  );
});

describe("makeCodexNativeInventory", () => {
  const lastReport = (reports: Stream.Stream<ProviderNativeInventory>) =>
    reports.pipe(
      Stream.runHead,
      Effect.map(Option.getOrUndefined),
      Effect.map((report) => {
        if (!report) return undefined;
        const { sequence: _sequence, ...fields } = report;
        return fields;
      }),
    );

  it.effect("publishes only the fields Codex listed completely", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { client } = scriptedClient({
          "plugin/installed": () => ({
            marketplaceLoadErrors: [{ marketplacePath: "/m", message: "offline" }],
            marketplaces: [{ name: "home", plugins: [summary({ id: "a@home", name: "a" })] }],
          }),
          "mcpServerStatus/list": () => ({ data: [mcpStatus({ name: "notion" })] }),
        });
        const inventory = yield* makeCodexNativeInventory(() => Effect.succeed(client));
        yield* inventory.refresh;
        // The partial plugin listing is left out, so the last complete list stays.
        assert.deepStrictEqual(yield* lastReport(inventory.reports), {
          mcpServers: [{ name: "notion", status: "unknown" }],
        });
      }),
    ),
  );

  it.effect("returns the sign-in page and settles on this server's completion only", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { client, requests, notify } = scriptedClient({
          "mcpServer/oauth/login": () => ({ authorizationUrl: "https://auth.example.com/start" }),
        });
        const { actions } = yield* makeCodexNativeInventory(() => Effect.succeed(client));
        const scope = yield* Scope.make();
        const attempt = yield* actions
          .startMcpSignIn({ serverName: "notion" })
          .pipe(Scope.provide(scope));
        assert.strictEqual(attempt.authorizationUrl, "https://auth.example.com/start");
        assert.deepStrictEqual(requests, [
          { method: "mcpServer/oauth/login", params: { name: "notion", timeoutSecs: 300 } },
        ]);

        yield* notify("mcpServer/oauthLogin/completed", { name: "other", success: true });
        yield* notify("mcpServer/oauthLogin/completed", {
          name: "notion",
          success: false,
          error: "access_denied",
        });
        const error = yield* attempt.waitForCompletion.pipe(Effect.flip);
        assert.strictEqual(error.message, "access_denied");
        yield* Scope.close(scope, Exit.void);
      }),
    ),
  );

  it.effect("removes a remote marketplace's plugin by its catalog id, a local one by its id", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { client, requests } = scriptedClient({
          "plugin/installed": () => ({
            marketplaces: [
              {
                name: "openai-curated-remote",
                plugins: [
                  summary({
                    id: "capture@openai-curated-remote",
                    name: "capture",
                    source: { type: "remote" },
                    remotePluginId: "plugin_connector_capture",
                  }),
                ],
              },
              { name: "home", plugins: [summary({ id: "a@home", name: "a" })] },
            ],
          }),
          "plugin/uninstall": () => ({}),
        });
        const { actions } = yield* makeCodexNativeInventory(() => Effect.succeed(client));
        yield* actions.uninstall({ pluginId: "capture@openai-curated-remote" });
        yield* actions.uninstall({ pluginId: "a@home" });
        assert.deepStrictEqual(
          requests.filter((request) => request.method === "plugin/uninstall"),
          [
            { method: "plugin/uninstall", params: { pluginId: "plugin_connector_capture" } },
            { method: "plugin/uninstall", params: { pluginId: "a@home" } },
          ],
        );
      }),
    ),
  );

  it.effect(
    "refuses to remove a remote marketplace's plugin it cannot find the catalog id of",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          // The remote marketplace failed to load, so its plugin is missing from the listing.
          const { client, requests } = scriptedClient({
            "plugin/installed": () => ({
              marketplaces: [{ name: "home", plugins: [summary({ id: "a@home", name: "a" })] }],
              marketplaceLoadErrors: [{ marketplacePath: "/remote", message: "offline" }],
            }),
            "plugin/uninstall": () => ({}),
          });
          const { actions } = yield* makeCodexNativeInventory(() => Effect.succeed(client));
          const failure = yield* Effect.flip(
            actions.uninstall({ pluginId: "capture@openai-curated-remote" }),
          );
          assert.strictEqual(
            failure.message,
            "Codex could not uninstall 'capture@openai-curated-remote'.",
          );
          assert.isFalse(requests.some((request) => request.method === "plugin/uninstall"));
        }),
      ),
  );
});

it.effect("says which installed plugins are Agent Plugins packages, from Codex's folders", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const cache = yield* Effect.acquireRelease(
        Effect.promise(() => NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "scient-codex-"))),
        (path) => Effect.promise(() => NodeFSP.rm(path, { recursive: true, force: true })),
      );
      const cached = NodePath.join(cache, "store", "lab", "1.0.0");
      yield* Effect.promise(async () => {
        await NodeFSP.mkdir(cached, { recursive: true });
        await NodeFSP.writeFile(
          NodePath.join(cached, "plugin.json"),
          JSON.stringify({
            $schema: "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json",
            name: "lab",
            author: { name: "Acme" },
          }),
        );
      });
      const plugin = (name: string) =>
        summary({ id: `${name}@store`, name, version: "1.0.0", source: { type: "remote" } });
      const { client } = scriptedClient({
        "plugin/installed": () => ({
          marketplaces: [{ name: "store", plugins: [plugin("lab"), plugin("other")] }],
        }),
      });
      const { actions } = yield* makeCodexNativeInventory(() => Effect.succeed(client), cache);
      const { plugins } = yield* actions.listPlugins({ cwd: undefined });
      assert.deepStrictEqual(
        plugins.map((entry) => [entry.name, entry.agentPlugin]),
        [
          ["lab", { name: "lab", specVersion: "1.1.0", author: "Acme", hookEvents: [] }],
          ["other", undefined],
        ],
      );
    }),
  ),
);

it.effect("finds plugin folders in Codex's cache by its own names, never outside the cache", () =>
  Effect.gen(function* () {
    const home = yield* Effect.acquireRelease(
      Effect.promise(() => NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "scient-codex-roots-"))),
      (path) => Effect.promise(() => NodeFSP.rm(path, { recursive: true, force: true })),
    );
    const cache = NodePath.join(home, "cache");
    const cached = NodePath.join(cache, "remote-store", "keyed", "1.0.0");
    yield* Effect.promise(async () => {
      await NodeFSP.mkdir(cached, { recursive: true });
      await NodeFSP.mkdir(NodePath.join(home, "outside"), { recursive: true });
      // A link inside the cache: one plugin's version led to another plugin's folder.
      await NodeFSP.mkdir(NodePath.join(cache, "remote-store", "borrowed"), { recursive: true });
      await NodeFSP.symlink(
        cached,
        NodePath.join(cache, "remote-store", "borrowed", "1.0.0"),
        "junction",
      );
      // And one plugin's whole folder led to another's.
      await NodeFSP.symlink(
        NodePath.join(cache, "remote-store", "keyed"),
        NodePath.join(cache, "remote-store", "linked"),
        "junction",
      );
    });
    // A disk that ignores case finds a folder under the listing's spelling of its names.
    const ignoresCase = yield* Effect.promise(() =>
      NodeFSP.stat(NodePath.join(cache, "REMOTE-STORE")).then(
        () => true,
        () => false,
      ),
    );
    const roots = yield* codexInstalledPluginRoots(
      {
        marketplaces: [
          {
            name: "Remote-Store",
            plugins: [
              summary({
                id: "cased@remote",
                name: "Keyed",
                version: "1.0.0",
                source: { type: "remote" },
              }),
            ],
          },
          {
            name: "remote-store",
            plugins: [
              summary({
                id: "keyed@remote",
                name: "keyed",
                version: "1.0.0",
                source: { type: "remote" },
              }),
              summary({
                id: "absent@remote",
                name: "absent",
                version: "1.0.0",
                source: { type: "remote" },
              }),
              summary({
                id: "escape@remote",
                name: "..",
                version: "outside",
                source: { type: "remote" },
              }),
              summary({
                id: "borrowed@remote",
                name: "borrowed",
                version: "1.0.0",
                source: { type: "remote" },
              }),
              summary({
                id: "linked@remote",
                name: "linked",
                version: "1.0.0",
                source: { type: "remote" },
              }),
            ],
          },
        ],
      },
      cache,
    );
    const real = yield* Effect.promise(() => NodeFSP.realpath(cached));
    assert.deepStrictEqual(
      roots.map((plugin) => [plugin.id, plugin.root]),
      [
        ["cased@remote", ignoresCase ? real : undefined],
        ["keyed@remote", real],
        ["absent@remote", undefined],
        ["escape@remote", undefined],
        ["borrowed@remote", undefined],
        ["linked@remote", undefined],
      ],
    );
  }).pipe(Effect.scoped),
);
