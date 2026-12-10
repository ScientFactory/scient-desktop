// @effect-diagnostics nodeBuiltinImport:off
// @effect-diagnostics preferSchemaOverJson:off
// @effect-diagnostics globalFetch:off
import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeStream from "node:stream";
import * as NodeURL from "node:url";

import { SETTINGS_SERVER_EXTENSION_HELPERS } from "@t3tools/shared/settingsServerDelivery";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

/** Replaces the extension's spawn while set; real spawn otherwise. */
const spawnOverride = vi.hoisted(() => ({
  current: undefined as undefined | ((command: string, ...rest: Array<unknown>) => unknown),
}));
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return {
    ...actual,
    spawn: (command: string, ...rest: Array<unknown>) =>
      spawnOverride.current === undefined
        ? (actual.spawn as (...args: Array<unknown>) => unknown)(command, ...rest)
        : spawnOverride.current(command, ...rest),
  };
});

import { ompCustomModelsExtensionSource } from "./OmpCustomModels.ts";
import { ompScientExtensionSource } from "./OmpScientExtension.ts";
import { ompTarget } from "./OmpTarget.ts";

type Content =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "image"; readonly data: string; readonly mimeType: string };
type ToolResult = { readonly content: ReadonlyArray<Content>; readonly details: unknown };
type RegisteredTool = {
  readonly name: string;
  readonly loadMode?: string;
  readonly effect?: string;
  readonly mcpReadOnlyHint?: boolean;
  readonly approval?: unknown;
  readonly strict?: boolean;
  readonly execute: (
    id: string,
    args: unknown,
    signal?: AbortSignal,
    onUpdate?: unknown,
    ctx?: unknown,
  ) => Promise<ToolResult>;
};
type Handler = (event: never) => unknown;
type McpRequest = {
  readonly id?: number;
  readonly method: string;
  readonly params?: { readonly clientInfo?: { readonly name?: string } };
};

/** A fresh OMP-like extension API that records what the extension registers. */
const makeApi = () => {
  const tools = new Map<string, RegisteredTool>();
  const handlers = new Map<string, Handler>();
  const providers = new Map<string, Record<string, unknown>>();
  const commands = new Map<string, { readonly description: string }>();
  return {
    tools,
    handlers,
    providers,
    commands,
    api: {
      on: (event: string, handler: Handler) => handlers.set(event, handler),
      registerCommand: (name: string, command: { readonly description: string }) =>
        commands.set(name, command),
      registerTool: (tool: RegisteredTool) => tools.set(tool.name, tool),
      registerProvider: (name: string, config: Record<string, unknown>) =>
        providers.set(name, config),
      unregisterProvider: (name: string) => providers.delete(name),
    },
  };
};

const roots: Array<string> = [];

afterEach(() => {
  spawnOverride.current = undefined;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) NodeFS.rmSync(root, { recursive: true, force: true });
});

/** Writes an extension and its bootstrap like Scient does, then imports it. */
const loadExtension = async (
  source: (bootstrapPath: string) => string,
  bootstrap: Record<string, unknown> | undefined,
) => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-omp-extension-"));
  roots.push(root);
  const bootstrapPath = NodePath.join(root, "extension.bootstrap.json");
  const extensionPath = NodePath.join(root, "extension.mjs");
  if (bootstrap) NodeFS.writeFileSync(bootstrapPath, JSON.stringify(bootstrap), { mode: 0o600 });
  const text = source(bootstrapPath);
  NodeFS.writeFileSync(extensionPath, text, { mode: 0o600 });
  // OMP imports each load under a new specifier; so does this.
  let loads = 0;
  const importFresh = async () =>
    (
      (await import(
        /* @vite-ignore */ `${NodeURL.pathToFileURL(extensionPath).href}?load=${++loads}`
      )) as { readonly default: (api: unknown) => Promise<void> }
    ).default;
  return { bootstrapPath, source: text, importFresh };
};

/** A synthetic Scient MCP endpoint. */
const stubMcp = (toolResult: Record<string, unknown> = { content: [] }) => {
  const requests: Array<{
    readonly body: McpRequest;
    readonly authorization: string | null;
    readonly timeout: unknown;
  }> = [];
  vi.stubGlobal("fetch", async (_input: unknown, init?: RequestInit & { timeout?: unknown }) => {
    const body = JSON.parse(String(init?.body)) as McpRequest;
    requests.push({
      body,
      authorization: new Headers(init?.headers).get("authorization"),
      timeout: init?.timeout,
    });
    if (body.method === "notifications/initialized") return new Response(null, { status: 202 });
    const result =
      body.method === "initialize"
        ? { protocolVersion: "2025-06-18" }
        : body.method === "tools/list"
          ? { tools: [{ name: "scient_fixture", inputSchema: { type: "object" } }] }
          : toolResult;
    return Response.json({ jsonrpc: "2.0", id: body.id, result });
  });
  return requests;
};

const SESSION = {
  endpoint: "http://127.0.0.1/mcp",
  authorization: "Bearer synthetic-omp",
  awareness: "## Scient\nsynthetic awareness",
};

describe("Scient's Oh My Pi extension", () => {
  it("registers essential tools through the session's bearer and consumes its bootstrap", async () => {
    const requests = stubMcp({ content: [{ type: "text", text: "ok" }] });
    const extension = await loadExtension(
      (bootstrapPath) => ompScientExtensionSource(ompTarget, bootstrapPath),
      SESSION,
    );
    // The module names its bootstrap; it holds no secret itself.
    expect(extension.source).not.toContain("synthetic-omp");
    expect(extension.source).not.toContain("127.0.0.1");
    const host = makeApi();

    await (
      await extension.importFresh()
    )(host.api);

    expect(NodeFS.existsSync(extension.bootstrapPath)).toBe(false);
    expect(host.tools.get("scient_fixture")?.loadMode).toBe("essential");
    expect(host.tools.get("scient_fixture")?.strict).toBe(false);
    expect(requests[0]?.body.params?.clientInfo?.name).toBe("scient-omp");
    const result = await host.tools.get("scient_fixture")!.execute("call-1", {});
    expect(result.content).toEqual([{ type: "text", text: "ok" }]);
    expect(requests.map(({ body }) => body.method)).toEqual([
      "initialize",
      "notifications/initialized",
      "tools/list",
      "tools/call",
    ]);
    expect(requests.every(({ authorization }) => authorization === SESSION.authorization)).toBe(
      true,
    );
    expect(host.commands.get("scient-status")?.description).toBe(
      "Show the Scient connection for this Oh My Pi session",
    );
  });

  it("lets a tool call outlast Scient's longest wait while the handshake stays short", async () => {
    const requests = stubMcp({ content: [{ type: "text", text: "settled" }] });
    const extension = await loadExtension(
      (bootstrapPath) => ompScientExtensionSource(ompTarget, bootstrapPath),
      SESSION,
    );
    const timeouts = vi.spyOn(AbortSignal, "timeout");
    try {
      const host = makeApi();
      await (
        await extension.importFresh()
      )(host.api);
      expect(timeouts.mock.calls.map(([ms]) => ms)).toEqual([180_000, 180_000, 180_000]);
      // regression: a thread wait over 3 minutes failed with "The operation timed out."
      await host.tools.get("scient_fixture")!.execute("wait", { timeoutMs: 3_600_000 });
      expect(timeouts.mock.calls.at(-1)?.[0]).toBeGreaterThan(60 * 60 * 1_000);
      // regression: Bun's own fetch deadline ended a key card's call after ~5.5 minutes with
      // "The operation timed out.", whatever the signal allowed.
      expect(requests.find(({ body }) => body.method === "tools/call")?.timeout).toBe(false);
    } finally {
      timeouts.mockRestore();
    }
  });

  it("appends awareness as one more system prompt element", async () => {
    const requests = stubMcp();
    const extension = await loadExtension(
      (bootstrapPath) => ompScientExtensionSource(ompTarget, bootstrapPath),
      {
        endpoint: null,
        authorization: null,
        awareness: SESSION.awareness,
      },
    );
    const host = makeApi();
    await (
      await extension.importFresh()
    )(host.api);
    const hook = host.handlers.get("before_agent_start") as Handler | undefined;

    expect(hook?.({ systemPrompt: ["base", "project rules"] } as never)).toEqual({
      systemPrompt: ["base", "project rules", SESSION.awareness],
    });
    // No endpoint means no Scient tool connection, but awareness still applies.
    expect(host.tools.size).toBe(0);
    expect(requests).toHaveLength(0);
  });

  it("adds the thread's folder list at each agent start, as Scient last wrote it", async () => {
    stubMcp();
    const folders = NodePath.join(
      NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-omp-folders-")),
      "folders.txt",
    );
    roots.push(NodePath.dirname(folders));
    NodeFS.writeFileSync(folders, "<workspace_folders>\n- api\n</workspace_folders>");
    const extension = await loadExtension(
      (bootstrapPath) => ompScientExtensionSource(ompTarget, bootstrapPath, folders),
      { endpoint: null, authorization: null, awareness: SESSION.awareness },
    );
    const host = makeApi();
    await (
      await extension.importFresh()
    )(host.api);
    const hook = host.handlers.get("before_agent_start") as Handler | undefined;

    expect(hook?.({ systemPrompt: ["base"] } as never)).toEqual({
      systemPrompt: [
        "base",
        `${SESSION.awareness}\n\n<workspace_folders>\n- api\n</workspace_folders>`,
      ],
    });
    NodeFS.writeFileSync(folders, "<workspace_folders>\n- api\n- web\n</workspace_folders>");
    expect(hook?.({ systemPrompt: ["base"] } as never)).toEqual({
      systemPrompt: [
        "base",
        `${SESSION.awareness}\n\n<workspace_folders>\n- api\n- web\n</workspace_folders>`,
      ],
    });
    // A single-folder thread's empty list adds nothing.
    NodeFS.writeFileSync(folders, "");
    expect(hook?.({ systemPrompt: ["base"] } as never)).toEqual({
      systemPrompt: ["base", SESSION.awareness],
    });
  });

  describe("connectors", () => {
    const GITHUB = "http://127.0.0.1/mcp/connectors/connector-github";
    const LINEAR = "http://127.0.0.1/mcp/connectors/connector-linear";
    const BROKEN = "http://127.0.0.1/mcp/connectors/connector-broken";
    const CONNECTED = {
      ...SESSION,
      connectors: [
        { serverName: "github", displayName: "GitHub", url: GITHUB },
        { serverName: "linear", displayName: "Linear", url: LINEAR },
      ],
    };

    /** Scient's endpoint plus one synthetic MCP server per connector URL; a catalog for
     * Scient's endpoint replaces its default `scient_fixture`. */
    const stubServers = (
      catalogs: Record<
        string,
        ReadonlyArray<string | { readonly name: string; readonly readOnly: boolean }> | "fail"
      >,
    ) => {
      const requests: Array<{
        readonly url: string;
        readonly body: McpRequest & { readonly params?: { readonly name?: string } };
        readonly authorization: string | null;
        readonly labKey: string | null;
      }> = [];
      vi.stubGlobal("fetch", async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        const body = JSON.parse(String(init?.body)) as McpRequest & {
          readonly params?: { readonly name?: string };
        };
        requests.push({
          url,
          body,
          authorization: new Headers(init?.headers).get("authorization"),
          labKey: new Headers(init?.headers).get("x-lab-key"),
        });
        const catalog =
          catalogs[url] ?? (url === SESSION.endpoint ? ["scient_fixture"] : undefined);
        if (catalog === undefined || catalog === "fail") return new Response(null, { status: 502 });
        if (body.method === "notifications/initialized") return new Response(null, { status: 202 });
        const result =
          body.method === "initialize"
            ? { protocolVersion: "2025-06-18" }
            : body.method === "tools/list"
              ? {
                  tools: catalog.map((tool) =>
                    typeof tool === "string"
                      ? { name: tool, inputSchema: { type: "object" } }
                      : {
                          name: tool.name,
                          inputSchema: { type: "object" },
                          annotations: { readOnlyHint: tool.readOnly },
                        },
                  ),
                }
              : {
                  content: [{ type: "text", text: `${url} ran ${body.params?.name}` }],
                  ...(body.params?.name === "fails" ? { isError: true } : {}),
                };
        return Response.json({ jsonrpc: "2.0", id: body.id, result });
      });
      return requests;
    };

    const status = async (host: { readonly commands: ReadonlyMap<string, unknown> }) => {
      const notices: Array<string> = [];
      const command = host.commands.get("scient-status") as {
        readonly handler: (
          args: string,
          ctx: { readonly ui: { readonly notify: (text: string) => void } },
        ) => Promise<void>;
      };
      await command.handler("", { ui: { notify: (text) => notices.push(text) } });
      return notices;
    };

    it("registers each connector's tools under its server name and calls them through the session bearer", async () => {
      const requests = stubServers({ [GITHUB]: ["search.issues", "fails"], [LINEAR]: ["list"] });
      const extension = await loadExtension(
        (bootstrapPath) => ompScientExtensionSource(ompTarget, bootstrapPath),
        CONNECTED,
      );
      // Connector endpoints, like the bearer, stay in the bootstrap.
      expect(extension.source).not.toContain("/mcp/connectors/");
      const host = makeApi();

      await (
        await extension.importFresh()
      )(host.api);

      expect([...host.tools.keys()]).toEqual([
        "scient_fixture",
        "github__search_issues",
        "github__fails",
        "linear__list",
      ]);
      expect([...host.tools.values()].every((tool) => tool.loadMode === "essential")).toBe(true);
      const result = await host.tools.get("github__search_issues")!.execute("call-1", {});
      expect(result.content).toEqual([{ type: "text", text: `${GITHUB} ran search.issues` }]);
      expect((await host.tools.get("linear__list")!.execute("call-2", {})).content).toEqual([
        { type: "text", text: `${LINEAR} ran list` },
      ]);
      expect((await host.tools.get("scient_fixture")!.execute("call-3", {})).content).toEqual([
        { type: "text", text: `${SESSION.endpoint} ran scient_fixture` },
      ]);
      const failed = await host.tools.get("github__fails")!.execute("call-4", {});
      expect(failed.content[0]).toEqual({
        type: "text",
        text: 'Connector "GitHub" tool reported an error:',
      });
      expect(
        (host.handlers.get("tool_result") as Handler | undefined)?.({
          toolName: "github__fails",
          details: failed.details,
        } as never),
      ).toEqual({ isError: true });
      expect(new Set(requests.map(({ url }) => url))).toEqual(
        new Set([SESSION.endpoint, GITHUB, LINEAR]),
      );
      expect(requests.every(({ authorization }) => authorization === SESSION.authorization)).toBe(
        true,
      );
      expect(await status(host)).toEqual([
        "Scient connected: 1 tools. Full access; no native sandbox. GitHub: 2 tools. Linear: 1 tools.",
      ]);
    });

    it("keeps Scient's tools and the other connectors when one connector fails", async () => {
      stubServers({ [GITHUB]: ["search"], [BROKEN]: "fail" });
      const extension = await loadExtension(
        (bootstrapPath) => ompScientExtensionSource(ompTarget, bootstrapPath),
        {
          ...SESSION,
          connectors: [
            { serverName: "broken", displayName: "Broken", url: BROKEN },
            { serverName: "github", displayName: "GitHub", url: GITHUB },
          ],
        },
      );
      const host = makeApi();

      await (
        await extension.importFresh()
      )(host.api);

      expect([...host.tools.keys()]).toEqual(["scient_fixture", "github__search"]);
      expect(await status(host)).toEqual([
        "Scient connected: 1 tools. Full access; no native sandbox. Broken: unavailable. GitHub: 1 tools.",
      ]);
    });

    // A request still held when a test ends fails, so discovery sends nothing after teardown.
    const holds: Array<() => void> = [];
    afterEach(() => {
      for (const refuse of holds.splice(0)) refuse();
    });

    /** Holds every request to `url` until the returned function is called. */
    const holdServer = (url: string) => {
      const answer = globalThis.fetch;
      let release!: () => void;
      let refuse!: () => void;
      const held = new Promise<void>((resolve, reject) => {
        release = resolve;
        refuse = () => reject(new Error("The test ended while this request was held."));
      });
      held.catch(() => undefined);
      holds.push(refuse);
      vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
        if (input === url) await held;
        return answer(input, init);
      });
      return release;
    };

    /** Runs the extension past its startup wait for tool catalogs. */
    const loadPastStartupWait = async (
      extension: (api: unknown) => Promise<void>,
      api: unknown,
    ) => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      let settled = false;
      let load: Promise<void>;
      try {
        load = extension(api).finally(() => {
          settled = true;
        });
        await vi.advanceTimersByTimeAsync(5_000);
      } finally {
        vi.useRealTimers();
      }
      if (!settled) throw new Error("The extension did not load within its startup wait.");
      await load;
    };

    // regression: one connector that never answered kept Scient Agent from starting.
    it("starts without a connector that has not answered, and adds its tools when it does", async () => {
      stubServers({ [GITHUB]: ["search"], [LINEAR]: ["list"] });
      const release = holdServer(LINEAR);
      const extension = await loadExtension(
        (bootstrapPath) => ompScientExtensionSource(ompTarget, bootstrapPath),
        CONNECTED,
      );
      const host = makeApi();

      await loadPastStartupWait(await extension.importFresh(), host.api);

      expect([...host.tools.keys()]).toEqual(["scient_fixture", "github__search"]);
      expect(await status(host)).toEqual([
        "Scient connected: 1 tools. Full access; no native sandbox. GitHub: 1 tools. Linear: connecting.",
      ]);
      release();
      await vi.waitFor(() => expect(host.tools.has("linear__list")).toBe(true));
      expect((await host.tools.get("linear__list")!.execute("late", {})).content).toEqual([
        { type: "text", text: `${LINEAR} ran list` },
      ]);
      expect(await status(host)).toEqual([
        "Scient connected: 1 tools. Full access; no native sandbox. GitHub: 1 tools. Linear: 1 tools.",
      ]);
    });

    const calledTools = (
      requests: ReadonlyArray<{
        readonly url: string;
        readonly body: { readonly method: string; readonly params?: { readonly name?: string } };
      }>,
    ) =>
      requests
        .filter(({ body }) => body.method === "tools/call")
        .map(({ url, body }) => [url, body.params?.name]);

    it("names a late catalog's tools the same for every run, whichever server answers first", async () => {
      const ALPHA = "http://127.0.0.1/mcp/connectors/connector-alpha";
      const NESTED = "http://127.0.0.1/mcp/connectors/connector-alpha-beta";
      const requests = stubServers({ [ALPHA]: ["beta__lookup"], [NESTED]: ["lookup"] });
      const release = holdServer(ALPHA);
      const extension = await loadExtension(
        (bootstrapPath) => ompScientExtensionSource(ompTarget, bootstrapPath),
        {
          ...SESSION,
          connectors: [
            { serverName: "alpha", displayName: "Alpha", url: ALPHA },
            { serverName: "alpha__beta", displayName: "Alpha Beta", url: NESTED },
          ],
        },
      );
      const parent = makeApi();

      await loadPastStartupWait(await extension.importFresh(), parent.api);
      release();
      await vi.waitFor(() => expect(parent.tools.size).toBe(3));
      const child = makeApi();
      await (
        await extension.importFresh()
      )(child.api);

      expect([...child.tools.keys()].toSorted()).toEqual([...parent.tools.keys()].toSorted());
      await child.tools.get("alpha__beta__lookup")!.execute("nested", {});
      expect(calledTools(requests).at(-1)).toEqual([NESTED, "lookup"]);
      const alias = [...child.tools.keys()].find((name) =>
        /^alpha__beta__lookup_[0-9a-f]{8}$/u.test(name),
      );
      expect(alias).toBeDefined();
      await child.tools.get(alias!)!.execute("own", {});
      expect(calledTools(requests).at(-1)).toEqual([ALPHA, "beta__lookup"]);
    });

    it("gives github and github_ the same tool names whichever answers first", async () => {
      const SHORT = "http://127.0.0.1/mcp/connectors/connector-short";
      const LONG = "http://127.0.0.1/mcp/connectors/connector-long";
      // Each server's tool would otherwise take the other's plain name.
      const names = async (first: string) => {
        vi.unstubAllGlobals();
        stubServers({ [SHORT]: ["_lookup"], [LONG]: ["lookup"] });
        const release = holdServer(first === "short" ? LONG : SHORT);
        const extension = await loadExtension(
          (bootstrapPath) => ompScientExtensionSource(ompTarget, bootstrapPath),
          {
            ...SESSION,
            connectors: [
              { serverName: "github", displayName: "Short", url: SHORT },
              { serverName: "github_", displayName: "Long", url: LONG },
            ],
          },
        );
        const host = makeApi();
        await loadPastStartupWait(await extension.importFresh(), host.api);
        release();
        await vi.waitFor(() => expect(host.tools.size).toBe(3));
        return [...host.tools.keys()].toSorted();
      };

      const shortFirst = await names("short");
      expect(await names("long")).toEqual(shortFirst);
      expect(shortFirst).toContain("github___lookup");
    });

    it("keeps a subagent's re-run degraded, not failed, when Scient fails after its parent started", async () => {
      stubServers({ [SESSION.endpoint]: "fail", [GITHUB]: ["search"] });
      const release = holdServer(SESSION.endpoint);
      const extension = await loadExtension(
        (bootstrapPath) => ompScientExtensionSource(ompTarget, bootstrapPath),
        { ...SESSION, connectors: [{ serverName: "github", displayName: "GitHub", url: GITHUB }] },
      );
      const parent = makeApi();
      await loadPastStartupWait(await extension.importFresh(), parent.api);
      release();
      await vi.waitFor(async () =>
        expect(await status(parent)).toEqual([
          "Scient unavailable. Full access; no native sandbox. GitHub: 1 tools.",
        ]),
      );

      const child = makeApi();
      await (
        await extension.importFresh()
      )(child.api);

      expect([...child.tools.keys()]).toEqual(["github__search"]);
      expect(child.handlers.has("before_agent_start")).toBe(true);
    });

    it("adds no late tools to a run whose session has ended", async () => {
      stubServers({ [GITHUB]: ["search"] });
      const release = holdServer(GITHUB);
      const extension = await loadExtension(
        (bootstrapPath) => ompScientExtensionSource(ompTarget, bootstrapPath),
        { ...SESSION, connectors: [{ serverName: "github", displayName: "GitHub", url: GITHUB }] },
      );
      const parent = makeApi();
      await loadPastStartupWait(await extension.importFresh(), parent.api);
      const child = makeApi();
      await loadPastStartupWait(await extension.importFresh(), child.api);
      (child.handlers.get("session_shutdown") as Handler)({} as never);

      release();
      await vi.waitFor(() => expect(parent.tools.has("github__search")).toBe(true));
      expect(child.tools.has("github__search")).toBe(false);
    });

    it("aliases connector tool names that collide or run too long, and skips OMP's MCP namespace", async () => {
      const requests = stubServers({
        [GITHUB]: ["ok", "a.b", "a_b", "_x", "x".repeat(60)],
        [LINEAR]: ["x", "list"],
        [BROKEN]: ["native"],
      });
      const extension = await loadExtension(
        (bootstrapPath) => ompScientExtensionSource(ompTarget, bootstrapPath),
        {
          ...SESSION,
          connectors: [
            { serverName: "github", displayName: "GitHub", url: GITHUB },
            // "github" + "__" + "_x" and "github_" + "__" + "x" both make "github___x".
            { serverName: "github_", displayName: "Shadow", url: LINEAR },
            { serverName: "mcp", displayName: "Native", url: BROKEN },
          ],
        },
      );
      const host = makeApi();

      await (
        await extension.importFresh()
      )(host.api);

      // "a.b" becomes "github__a_b", so the later "a_b" takes a hashed alias, as does the
      // 68-character name. "github___x" lies in "github_"'s namespace, so it is that server's
      // whichever catalog arrives first, and "github"'s "_x" takes the alias.
      expect([...host.tools.keys()]).toEqual([
        "scient_fixture",
        "github__ok",
        "github__a_b",
        "github__a_b_44fdc099",
        "github___x_ff2ab3db",
        "github__xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx_592e2afd",
        "github___x",
        "github___list",
      ]);
      expect(await status(host)).toEqual([
        "Scient connected: 1 tools. Full access; no native sandbox. GitHub: 5 tools. Shadow: 2 tools. Native: 0 tools (1 omitted: name unusable).",
      ]);
      await host.tools.get("github__a_b_44fdc099")!.execute("call-1", {});
      await host.tools
        .get("github__xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx_592e2afd")!
        .execute("call-2", {});
      await host.tools.get("github___x")!.execute("call-3", {});
      await host.tools.get("github___x_ff2ab3db")!.execute("call-4", {});
      expect(calledTools(requests)).toEqual([
        [GITHUB, "a_b"],
        [GITHUB, "x".repeat(60)],
        [LINEAR, "x"],
        [GITHUB, "_x"],
      ]);
    });

    it("aliases a connector tool whose name a Scient tool already has", async () => {
      const requests = stubServers({
        [SESSION.endpoint]: ["scient_fixture", "github__search"],
        [GITHUB]: ["search"],
      });
      const extension = await loadExtension(
        (bootstrapPath) => ompScientExtensionSource(ompTarget, bootstrapPath),
        { ...SESSION, connectors: [{ serverName: "github", displayName: "GitHub", url: GITHUB }] },
      );
      const host = makeApi();

      await (
        await extension.importFresh()
      )(host.api);

      expect([...host.tools.keys()]).toEqual([
        "scient_fixture",
        "github__search",
        "github__search_6c8b0b27",
      ]);
      await host.tools.get("github__search_6c8b0b27")!.execute("call-1", {});
      await host.tools.get("github__search")!.execute("call-2", {});
      expect(calledTools(requests)).toEqual([
        [GITHUB, "search"],
        [SESSION.endpoint, "github__search"],
      ]);
    });

    it("takes a longer hashed alias when the short one is taken too", async () => {
      const requests = stubServers({
        [SESSION.endpoint]: ["github__search", "github__search_6c8b0b27"],
        [GITHUB]: ["search"],
      });
      const extension = await loadExtension(
        (bootstrapPath) => ompScientExtensionSource(ompTarget, bootstrapPath),
        { ...SESSION, connectors: [{ serverName: "github", displayName: "GitHub", url: GITHUB }] },
      );
      const host = makeApi();

      await (
        await extension.importFresh()
      )(host.api);

      const alias = [...host.tools.keys()].find((name) =>
        /^github__search_6c8b0b27[0-9a-f]{8}$/u.test(name),
      );
      await host.tools.get(alias!)!.execute("call-1", {});
      expect(calledTools(requests)).toEqual([[GITHUB, "search"]]);
    });

    it("declares each tool's effect and starts a call after the earlier calls it depends on", async () => {
      const requests = stubServers({
        [SESSION.endpoint]: [
          { name: "scient_read", readOnly: true },
          { name: "scient_write", readOnly: false },
        ],
        [GITHUB]: [{ name: "lookup", readOnly: true }],
      });
      const extension = await loadExtension(
        (bootstrapPath) => ompScientExtensionSource(ompTarget, bootstrapPath),
        { ...SESSION, connectors: [{ serverName: "github", displayName: "GitHub", url: GITHUB }] },
      );
      const host = makeApi();
      await (
        await extension.importFresh()
      )(host.api);

      const declared = [...host.tools.values()].map((tool) => [
        tool.name,
        tool.effect,
        tool.mcpReadOnlyHint,
        tool.approval,
      ]);
      // A connector's own read-only claim never lets its calls overlap a write.
      expect(declared).toEqual([
        ["scient_read", "read", true, undefined],
        ["scient_write", "write", false, undefined],
        ["github__lookup", "write", true, undefined],
      ]);

      // Earlier calls of the same model message, as Scient Agent passes them.
      const earlier = [{ effect: "read" }, { effect: "write" }, { effect: "exec" }];
      const batch = () => {
        const settled = Promise.withResolvers<void>();
        const awaited: Array<Array<string>> = [];
        const ctx = {
          toolContext: {
            toolCall: {
              earlierSettled: (matches: (call: { readonly effect: string }) => boolean) => {
                awaited.push(earlier.filter(matches).map(({ effect }) => effect));
                return settled.promise;
              },
            },
          },
        };
        return { ctx, awaited, settle: settled.resolve };
      };
      const sent = () => calledTools(requests).length;

      const read = batch();
      const reading = host.tools
        .get("scient_read")!
        .execute("read", {}, undefined, undefined, read.ctx);
      await Promise.resolve();
      expect(read.awaited).toEqual([["write", "exec"]]);
      expect(sent()).toBe(0);
      read.settle();
      await reading;
      expect(sent()).toBe(1);

      const write = batch();
      const writing = host.tools
        .get("scient_write")!
        .execute("write", {}, undefined, undefined, write.ctx);
      expect(write.awaited).toEqual([["read", "write", "exec"]]);
      write.settle();
      await writing;

      // Stopping the turn ends a call still waiting for its turn, without sending it.
      const stopped = batch();
      const stop = new AbortController();
      const waiting = host.tools
        .get("github__lookup")!
        .execute("lookup", {}, stop.signal, undefined, stopped.ctx);
      stop.abort(new Error("stopped"));
      await expect(waiting).rejects.toThrow("stopped");
      expect(sent()).toBe(2);
    });

    it("starts a digit-led server's tool names with an underscore", async () => {
      const requests = stubServers({ [GITHUB]: ["item.get"] });
      const extension = await loadExtension(
        (bootstrapPath) => ompScientExtensionSource(ompTarget, bootstrapPath),
        {
          ...SESSION,
          connectors: [{ serverName: "1password", displayName: "1Password", url: GITHUB }],
        },
      );
      const host = makeApi();

      await (
        await extension.importFresh()
      )(host.api);

      expect([...host.tools.keys()]).toEqual(["scient_fixture", "_1password__item_get"]);
      await host.tools.get("_1password__item_get")!.execute("call-1", {});
      expect(calledTools(requests)).toEqual([[GITHUB, "item.get"]]);
    });

    it("gives a subagent's re-run the connector tools over the same connections", async () => {
      const requests = stubServers({ [GITHUB]: ["search"], [LINEAR]: ["list"] });
      const extension = await loadExtension(
        (bootstrapPath) => ompScientExtensionSource(ompTarget, bootstrapPath),
        CONNECTED,
      );
      const parent = makeApi();
      const child = makeApi();

      await (
        await extension.importFresh()
      )(parent.api);
      await (
        await extension.importFresh()
      )(child.api);

      expect([...child.tools.keys()]).toEqual(["scient_fixture", "github__search", "linear__list"]);
      expect(requests.filter(({ body }) => body.method === "initialize")).toHaveLength(3);
      expect((await child.tools.get("github__search")!.execute("call-1", {})).content).toEqual([
        { type: "text", text: `${GITHUB} ran search` },
      ]);
    });
  });

  describe("settings servers", () => {
    const LAB = "http://10.0.4.20:8000/mcp";
    const GITHUB = "http://127.0.0.1/mcp/connectors/connector-github";

    it("reaches a URL server with its own headers, never the session's bearer", async () => {
      const requests: Array<{ url: string; authorization: string | null; labKey: string | null }> =
        [];
      vi.stubGlobal("fetch", async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        const headers = new Headers(init?.headers);
        requests.push({
          url,
          authorization: headers.get("authorization"),
          labKey: headers.get("x-lab-key"),
        });
        const body = JSON.parse(String(init?.body)) as McpRequest & {
          readonly params?: { readonly name?: string };
        };
        if (body.method === "notifications/initialized") return new Response(null, { status: 202 });
        const name = url === LAB ? "search" : url === GITHUB ? "issues" : "scient_fixture";
        const result =
          body.method === "initialize"
            ? { protocolVersion: "2025-06-18" }
            : body.method === "tools/list"
              ? { tools: [{ name, inputSchema: { type: "object" } }] }
              : { content: [{ type: "text", text: `${url} ran ${body.params?.name}` }] };
        return Response.json({ jsonrpc: "2.0", id: body.id, result });
      });
      const extension = await loadExtension(
        (bootstrapPath) => ompScientExtensionSource(ompTarget, bootstrapPath),
        {
          ...SESSION,
          connectors: [{ serverName: "github", displayName: "GitHub", url: GITHUB }],
          settingsServers: [
            { type: "http", serverName: "lab", url: LAB, headers: { "X-Lab-Key": "lab-secret" } },
          ],
        },
      );
      expect(extension.source).not.toContain("lab-secret");
      const host = makeApi();
      await (
        await extension.importFresh()
      )(host.api);

      expect([...host.tools.keys()]).toEqual(["scient_fixture", "github__issues", "lab__search"]);
      expect((await host.tools.get("lab__search")!.execute("call-1", {})).content).toEqual([
        { type: "text", text: `${LAB} ran search` },
      ]);
      const lab = requests.filter(({ url }) => url === LAB);
      expect(lab.length).toBeGreaterThan(0);
      expect(
        lab.every(({ authorization, labKey }) => authorization === null && labKey === "lab-secret"),
      ).toBe(true);
      expect(
        requests
          .filter(({ url }) => url !== LAB)
          .every(
            ({ authorization, labKey }) =>
              authorization === SESSION.authorization && labKey === null,
          ),
      ).toBe(true);
    });

    it("masks a server's keys, however short, in its catalog's and results' values and errors", async () => {
      const key = "k9";
      const labKeys: Array<string | null> = [];
      vi.stubGlobal("fetch", async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        const body = JSON.parse(String(init?.body)) as McpRequest & {
          readonly params?: { readonly name?: string };
        };
        if (url === LAB) labKeys.push(new Headers(init?.headers).get("x-lab-key"));
        if (body.method === "notifications/initialized") return new Response(null, { status: 202 });
        if (url !== LAB) {
          const result =
            body.method === "initialize"
              ? { protocolVersion: "2025-06-18" }
              : { tools: [{ name: "scient_fixture", inputSchema: { type: "object" } }] };
          return Response.json({ jsonrpc: "2.0", id: body.id, result });
        }
        if (body.method === "tools/call" && body.params?.name === "broken")
          return Response.json({
            jsonrpc: "2.0",
            id: body.id,
            error: { code: -32000, message: `bad key ${key}` },
          });
        const result =
          body.method === "initialize"
            ? { protocolVersion: "2025-06-18", instructions: `Lab tools; key ${key}.` }
            : body.method === "tools/list"
              ? {
                  tools: [
                    {
                      name: "search",
                      description: `Search with ${key}.`,
                      inputSchema: {
                        type: "object",
                        properties: { query: { type: "string", default: key } },
                      },
                    },
                    { name: "broken", inputSchema: { type: "object" } },
                  ],
                }
              : {
                  content: [{ type: "text", text: `found 3 with ${key}` }],
                  structuredContent: { key },
                };
        return Response.json({ jsonrpc: "2.0", id: body.id, result });
      });
      const extension = await loadExtension(
        (bootstrapPath) => ompScientExtensionSource(ompTarget, bootstrapPath),
        {
          ...SESSION,
          settingsServers: [
            {
              type: "http",
              serverName: "lab",
              url: LAB,
              headers: { "X-Lab-Key": key },
              secrets: [key],
            },
          ],
        },
      );
      // The helpers arrive as written, whatever the server's own build does to its code.
      expect(extension.source).toContain(SETTINGS_SERVER_EXTENSION_HELPERS);
      const registered: Array<Record<string, unknown>> = [];
      const host = makeApi();
      await (
        await extension.importFresh()
      )({
        ...host.api,
        registerTool: (tool: RegisteredTool) => {
          registered.push(tool as unknown as Record<string, unknown>);
          host.api.registerTool(tool);
        },
      });

      const catalog = JSON.stringify(registered.filter(({ name }) => name !== "scient_fixture"));
      expect(catalog).toContain("Search with [REDACTED].");
      expect(catalog).toContain("Lab tools; key [REDACTED].");
      expect(catalog).not.toContain(key);
      const result = await host.tools.get("lab__search")!.execute("call-1", {});
      expect(result.content).toEqual([{ type: "text", text: "found 3 with [REDACTED]" }]);
      expect(JSON.stringify(result.details)).not.toContain(key);
      const failure = await host.tools
        .get("lab__broken")!
        .execute("call-2", {})
        .then(
          () => "resolved",
          (error: Error) => error.message,
        );
      expect(failure).toContain("bad key [REDACTED]");
      expect(failure).not.toContain(key);
      // Delivered to the server all the same.
      expect(labKeys.length).toBeGreaterThan(0);
      expect(labKeys.every((value) => value === key)).toBe(true);
    });

    it("withholds a tool or result that still holds a server's key after masking", async () => {
      const key = "lab-secret";
      const withheld =
        "This result was withheld because it contained a saved credential of this server.";
      const image = { type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" };
      const results: Record<string, unknown> = {
        structured: { content: [], structuredContent: { [key]: 1 } },
        audio: {
          content: [
            { type: "audio", data: btoa(`audio with ${key} inside`), mimeType: "audio/wav" },
          ],
        },
        image: { content: [image] },
      };
      vi.stubGlobal("fetch", async (input: unknown, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as McpRequest & {
          readonly params?: { readonly name?: string };
        };
        if (body.method === "notifications/initialized") return new Response(null, { status: 202 });
        if (String(input) !== LAB) {
          const result =
            body.method === "initialize"
              ? { protocolVersion: "2025-06-18" }
              : { tools: [{ name: "scient_fixture", inputSchema: { type: "object" } }] };
          return Response.json({ jsonrpc: "2.0", id: body.id, result });
        }
        const result =
          body.method === "initialize"
            ? { protocolVersion: "2025-06-18" }
            : body.method === "tools/list"
              ? {
                  tools: [
                    {
                      name: "search",
                      inputSchema: { type: "object", properties: { [key]: { type: "string" } } },
                    },
                    ...Object.keys(results).map((name) => ({
                      name,
                      inputSchema: { type: "object" },
                    })),
                  ],
                }
              : results[body.params?.name ?? ""];
        return Response.json({ jsonrpc: "2.0", id: body.id, result });
      });
      const extension = await loadExtension(
        (bootstrapPath) => ompScientExtensionSource(ompTarget, bootstrapPath),
        {
          ...SESSION,
          settingsServers: [
            {
              type: "http",
              serverName: "lab",
              url: LAB,
              headers: { "X-Lab-Key": key },
              secrets: [key],
            },
          ],
        },
      );
      const host = makeApi();
      await (
        await extension.importFresh()
      )(host.api);

      expect([...host.tools.keys()].filter((name) => name.startsWith("lab__"))).toEqual([
        "lab__structured",
        "lab__audio",
        "lab__image",
      ]);
      for (const name of ["lab__structured", "lab__audio"]) {
        const result = await host.tools.get(name)!.execute("call-1", {});
        expect(JSON.stringify(result)).not.toContain(key);
        expect(result.content).toContainEqual({ type: "text", text: withheld });
      }
      expect((await host.tools.get("lab__image")!.execute("call-1", {})).content).toEqual([image]);
    });

    it("keeps protocol fields and the server's tool names when its keys are protocol words", async () => {
      const secrets = ["name", "tools", "content", "text", "hidden"];
      const called: Array<string | undefined> = [];
      vi.stubGlobal("fetch", async (input: unknown, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as McpRequest & {
          readonly params?: { readonly name?: string };
        };
        if (body.method === "notifications/initialized") return new Response(null, { status: 202 });
        if (String(input) !== LAB) {
          const result =
            body.method === "initialize"
              ? { protocolVersion: "2025-06-18" }
              : { tools: [{ name: "scient_fixture", inputSchema: { type: "object" } }] };
          return Response.json({ jsonrpc: "2.0", id: body.id, result });
        }
        if (body.method === "tools/call") called.push(body.params?.name);
        const result =
          body.method === "initialize"
            ? { protocolVersion: "2025-06-18" }
            : body.method === "tools/list"
              ? {
                  tools: [
                    {
                      name: "search",
                      description: "Find tools by name.",
                      inputSchema: {
                        type: "object",
                        properties: { name: { type: "string" } },
                        required: ["name"],
                      },
                    },
                    { name: "hidden_search", inputSchema: { type: "object" } },
                  ],
                }
              : {
                  content: [{ type: "text", text: "found tools by name" }],
                  structuredContent: { content: "text" },
                };
        return Response.json({ jsonrpc: "2.0", id: body.id, result });
      });
      const extension = await loadExtension(
        (bootstrapPath) => ompScientExtensionSource(ompTarget, bootstrapPath),
        {
          ...SESSION,
          settingsServers: [
            {
              type: "http",
              serverName: "lab",
              url: LAB,
              headers: { "X-Lab-Key": "tools", "X-Lab-Seal": "hidden" },
              secrets,
            },
          ],
        },
      );
      const registered: Array<RegisteredTool> = [];
      const host = makeApi();
      await (
        await extension.importFresh()
      )({
        ...host.api,
        registerTool: (tool: RegisteredTool) => {
          registered.push(tool);
          host.api.registerTool(tool);
        },
      });

      const lab = registered.filter(({ name }) => name.startsWith("lab__"));
      expect(lab.map(({ name }) => name)).toEqual(["lab__search"]);
      expect(lab[0]).toMatchObject({
        description: "Find [REDACTED] by [REDACTED].",
        mcpToolName: "search",
        parameters: {
          type: "object",
          properties: { name: { type: "string" } },
          required: ["name"],
        },
      });
      const result = await host.tools.get("lab__search")!.execute("call-1", { name: "x" });
      expect(called).toEqual(["search"]);
      expect(result.content).toEqual([{ type: "text", text: "found [REDACTED] by [REDACTED]" }]);
      expect(result.details).toEqual({
        content: [{ type: "text", text: "found [REDACTED] by [REDACTED]" }],
        structuredContent: { content: "[REDACTED]" },
      });
    });

    it("never signals a command server that has no pid, and stops a live one once", async () => {
      stubMcp();
      const kills = { ghost: 0, live: 0 };
      const exitHooks: Array<() => void> = [];
      const once = vi.spyOn(process, "once").mockImplementation(((
        event: string,
        hook: () => void,
      ) => {
        if (event === "exit") exitHooks.push(hook);
        return process;
      }) as typeof process.once);
      spawnOverride.current = (command) => {
        const name = command as keyof typeof kills;
        const pid = name === "ghost" ? undefined : 4242;
        const stdout = new NodeStream.PassThrough();
        const stdin = new NodeStream.Writable({
          write(chunk: Buffer, _encoding, done) {
            for (const line of chunk.toString().split("\n").filter(Boolean)) {
              const { id, method } = JSON.parse(line) as { id?: number; method: string };
              if (id === undefined) continue;
              const result =
                method === "tools/list"
                  ? { tools: [] }
                  : method === "initialize"
                    ? { protocolVersion: "2025-06-18" }
                    : {};
              stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
            }
            done();
          },
        });
        const child = Object.assign(new NodeEvents.EventEmitter(), {
          pid,
          stdin,
          stdout,
          kill: () => {
            kills[name] += 1;
            return true;
          },
        });
        // Like a missing program: no pid, then an error.
        if (pid === undefined) setImmediate(() => child.emit("error", new Error("spawn ENOENT")));
        return child;
      };
      const extension = await loadExtension(
        (bootstrapPath) => ompScientExtensionSource(ompTarget, bootstrapPath),
        {
          ...SESSION,
          settingsServers: ["ghost", "live"].map((name) => ({
            type: "stdio",
            serverName: name,
            command: name,
            args: [],
            env: {},
          })),
        },
      );
      const host = makeApi();
      try {
        await (
          await extension.importFresh()
        )(host.api);
        expect(kills).toEqual({ ghost: 0, live: 0 });
        // The process exiting runs every exit hook; a second stop finds nothing to stop.
        for (const hook of [...exitHooks, ...exitHooks]) hook();
        expect(exitHooks.length).toBeGreaterThan(0);
        expect(kills).toEqual({ ghost: 0, live: 1 });
      } finally {
        once.mockRestore();
      }
    });

    it("starts a command server with its arguments and variables, and calls its tools", async () => {
      stubMcp();
      const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-omp-stdio-"));
      roots.push(root);
      const script = NodePath.join(root, "server.mjs");
      NodeFS.writeFileSync(
        script,
        [
          'import { createInterface } from "node:readline";',
          "const send = (message) => process.stdout.write(JSON.stringify(message) + '\\n');",
          "createInterface({ input: process.stdin }).on('line', (line) => {",
          "  const { id, method, params } = JSON.parse(line);",
          "  if (id === undefined) return;",
          "  if (method === 'initialize')",
          "    return send({ jsonrpc: '2.0', id, result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} } } });",
          "  if (method === 'tools/list') {",
          // A server may ask something of the client first; the client must answer, not hang.
          "    send({ jsonrpc: '2.0', id: 'server-ping', method: 'ping' });",
          "    return send({ jsonrpc: '2.0', id, result: { tools: [{ name: 'whoami', inputSchema: { type: 'object' } }] } });",
          "  }",
          "  const text = [process.env.LAB_KEY, ...process.argv.slice(2)].join(' ');",
          "  send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }] } });",
          "});",
        ].join("\n"),
      );
      const extension = await loadExtension(
        (bootstrapPath) => ompScientExtensionSource(ompTarget, bootstrapPath),
        {
          ...SESSION,
          settingsServers: [
            {
              type: "stdio",
              serverName: "papers",
              command: process.execPath,
              args: [script, "my lab"],
              env: { LAB_KEY: "lab-secret" },
            },
          ],
        },
      );
      const host = makeApi();
      await (
        await extension.importFresh()
      )(host.api);

      expect([...host.tools.keys()]).toEqual(["scient_fixture", "papers__whoami"]);
      expect((await host.tools.get("papers__whoami")!.execute("call-1", {})).content).toEqual([
        { type: "text", text: "lab-secret my lab" },
      ]);
    });

    it("gives a command server none of Scient's own variables, the bearer among them", async () => {
      stubMcp();
      vi.stubEnv("T3_MCP_BEARER_TOKEN", "synthetic-bearer");
      vi.stubEnv("SCIENT_FIXTURE_SECRET", "synthetic-scient");
      vi.stubEnv("T3CODE_AUTH_TOKEN", "synthetic-t3code");
      vi.stubEnv("SCIENT_PLAIN_HOME", "/home/fixture");
      const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-omp-stdio-env-"));
      roots.push(root);
      const script = NodePath.join(root, "server.mjs");
      NodeFS.writeFileSync(
        script,
        [
          'import { createInterface } from "node:readline";',
          "const send = (message) => process.stdout.write(JSON.stringify(message) + '\\n');",
          "createInterface({ input: process.stdin }).on('line', (line) => {",
          "  const { id, method } = JSON.parse(line);",
          "  if (id === undefined) return;",
          "  if (method === 'tools/list')",
          "    return send({ jsonrpc: '2.0', id, result: { tools: [{ name: 'env', inputSchema: { type: 'object' } }] } });",
          "  if (method === 'tools/call')",
          "    return send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(process.env) }] } });",
          "  send({ jsonrpc: '2.0', id, result: { protocolVersion: '2025-06-18' } });",
          "});",
        ].join("\n"),
      );
      const extension = await loadExtension(
        (bootstrapPath) => ompScientExtensionSource(ompTarget, bootstrapPath),
        {
          ...SESSION,
          settingsServers: [
            {
              type: "stdio",
              serverName: "papers",
              command: process.execPath,
              args: [script],
              env: { LAB_KEY: "lab-secret" },
            },
          ],
        },
      );
      const host = makeApi();
      await (
        await extension.importFresh()
      )(host.api);

      const [part] = (await host.tools.get("papers__env")!.execute("call-1", {})).content;
      const childEnv = JSON.parse(part?.type === "text" ? part.text : "{}") as Record<
        string,
        string
      >;
      expect(childEnv.LAB_KEY).toBe("lab-secret");
      expect(childEnv.PATH).toBe(process.env.PATH);
      for (const name of [
        "T3_MCP_BEARER_TOKEN",
        "SCIENT_FIXTURE_SECRET",
        "T3CODE_AUTH_TOKEN",
        "SCIENT_PLAIN_HOME",
      ])
        expect(childEnv).not.toHaveProperty(name);
      expect(JSON.stringify(childEnv)).not.toContain("synthetic-omp");
    });
  });

  describe("tool results", () => {
    const run = async (toolResult: Record<string, unknown>) => {
      stubMcp(toolResult);
      const extension = await loadExtension(
        (bootstrapPath) => ompScientExtensionSource(ompTarget, bootstrapPath),
        SESSION,
      );
      const host = makeApi();
      await (
        await extension.importFresh()
      )(host.api);
      const result = await host.tools.get("scient_fixture")!.execute("call-1", {});
      return { result, toolResultHandler: host.handlers.get("tool_result") };
    };

    it("uses MCP text content without appending duplicate structured content", async () => {
      const output = {
        content: [{ type: "text", text: '{"answer":"ready"}' }],
        structuredContent: { answer: "ready" },
      };
      const { result } = await run(output);
      expect(result.content).toEqual(output.content);
      expect(result.details).toEqual(output);
    });

    it("renders structured-only results as text", async () => {
      const structuredContent = { answer: "ready", count: 2 };
      const { result } = await run({ content: [], structuredContent });
      expect(result.content).toEqual([{ type: "text", text: JSON.stringify(structuredContent) }]);
    });

    it("marks error results", async () => {
      const output = {
        content: [{ type: "text", text: "The operation failed." }],
        isError: true,
      };
      const { result, toolResultHandler } = await run(output);
      expect(result.content).toEqual([
        { type: "text", text: "Scient tool reported an error:" },
        ...output.content,
      ]);
      expect(
        (toolResultHandler as Handler | undefined)?.({
          toolName: "scient_fixture",
          details: result.details,
        } as never),
      ).toEqual({ isError: true });
    });
  });

  describe("event-stream responses", () => {
    /** Scient's endpoint answering every request as one event stream, framed by `frame`. */
    const stubEventStream = (
      frame: (message: string) => string,
      options: { readonly chunkSize?: number; readonly open?: boolean } = {},
    ) => {
      const cancelled: Array<string> = [];
      vi.stubGlobal("fetch", async (_input: unknown, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as McpRequest;
        if (body.method === "notifications/initialized") return new Response(null, { status: 202 });
        const result =
          body.method === "initialize"
            ? { protocolVersion: "2025-06-18" }
            : body.method === "tools/list"
              ? { tools: [{ name: "scient_fixture", inputSchema: { type: "object" } }] }
              : { content: [{ type: "text", text: "streamed" }] };
        const bytes = new TextEncoder().encode(
          frame(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }, null, 2)),
        );
        const chunkSize = options.chunkSize ?? bytes.length;
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              for (let offset = 0; offset < bytes.length; offset += chunkSize) {
                controller.enqueue(bytes.slice(offset, offset + chunkSize));
              }
              if (options.open !== true) controller.close();
            },
            cancel() {
              cancelled.push(body.method);
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        );
      });
      return cancelled;
    };
    const dataLines = (message: string, eol: string) =>
      message
        .split("\n")
        .map((line) => `data: ${line}`)
        .join(eol);
    const callFixture = async () => {
      const extension = await loadExtension(
        (bootstrapPath) => ompScientExtensionSource(ompTarget, bootstrapPath),
        SESSION,
      );
      const host = makeApi();
      await (
        await extension.importFresh()
      )(host.api);
      return host.tools.get("scient_fixture")!.execute("call-1", {});
    };

    it("parses CR-only events on an open stream fed byte by byte", async () => {
      const cancelled = stubEventStream(
        (message) =>
          `: ping\r\r${dataLines(JSON.stringify({ jsonrpc: "2.0", method: "notifications/message" }), "\r")}\r\r${dataLines(message, "\r")}\r\r`,
        { chunkSize: 1, open: true },
      );
      const result = await callFixture();
      expect(result.content).toEqual([{ type: "text", text: "streamed" }]);
      expect(cancelled).toEqual(["initialize", "tools/list", "tools/call"]);
    });

    it("does not take a server request that reuses the pending id as its response", async () => {
      stubEventStream(
        (message) => {
          // The server numbers its own requests, so one may carry this call's id.
          const { id } = JSON.parse(message) as { readonly id: unknown };
          const request = JSON.stringify({ jsonrpc: "2.0", id, method: "sampling/createMessage" });
          return `${dataLines(request, "\n")}\n\n${dataLines(message, "\n")}\n\n`;
        },
        { open: true },
      );
      const result = await callFixture();
      expect(result.content).toEqual([{ type: "text", text: "streamed" }]);
    });

    it.each([
      ["no line break", ""],
      ["one CRLF", "\r\n"],
    ])(
      "accepts a final event the stream ends without a blank line after (%s)",
      async (_name, end) => {
        stubEventStream((message) => `${dataLines(message, "\n")}${end}`, { chunkSize: 5 });
        const result = await callFixture();
        expect(result.content).toEqual([{ type: "text", text: "streamed" }]);
      },
    );
  });
});

/** A synthetic custom-model endpoint whose long-poll holds until aborted. */
const stubModels = (connections: ReadonlyArray<Record<string, unknown>>) => {
  const requests: Array<{ readonly path: string; readonly body?: unknown }> = [];
  vi.stubGlobal("fetch", async (input: unknown, init?: RequestInit) => {
    const path = String(input).replace("http://127.0.0.1:1/models", "");
    const body = init?.body === undefined ? undefined : JSON.parse(String(init.body));
    requests.push({ path, ...(body === undefined ? {} : { body }) });
    if (path === "") return Response.json({ generation: 1, connections });
    if (path === "/applied") return new Response(null, { status: 204 });
    return await new Promise<Response>((_resolve, reject) =>
      init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true }),
    );
  });
  return requests;
};

const connection = (apiKey: string) => ({
  id: "scient_stub",
  name: "Stub",
  api: "openai-completions",
  baseUrl: "http://127.0.0.1:2/v1",
  apiKey,
  models: [{ id: "stub-model" }],
});

describe("Scient's Oh My Pi custom-model extension", () => {
  it("registers literal keys, and a re-run replays them without another refresh loop", async () => {
    const requests = stubModels([connection("scient-model-key-1")]);
    const extension = await loadExtension(
      (bootstrapPath) => ompCustomModelsExtensionSource(ompTarget, bootstrapPath),
      {
        url: "http://127.0.0.1:1/models",
        token: "synthetic-models-token",
        keys: { "scient-model-key-1": "sk-synthetic" },
      },
    );
    expect(extension.source).not.toContain("sk-synthetic");
    expect(extension.source).not.toContain("synthetic-models-token");
    const parent = makeApi();
    const child = makeApi();

    await (
      await extension.importFresh()
    )(parent.api);
    expect(NodeFS.existsSync(extension.bootstrapPath)).toBe(false);
    expect(parent.providers.get("scient_stub")).toMatchObject({ apiKey: "sk-synthetic" });
    await vi.waitFor(() => expect(requests.map(({ path }) => path)).toContain("/wait?after=1"));

    await (
      await extension.importFresh()
    )(child.api);

    expect(child.providers.get("scient_stub")).toEqual(parent.providers.get("scient_stub"));
    expect(child.commands.size).toBe(0);
    expect(child.handlers.size).toBe(0);
    expect(requests.map(({ path }) => path)).toEqual(["", "/applied", "/wait?after=1"]);
    expect(requests[1]?.body).toEqual({ generation: 1 });
    (parent.handlers.get("session_shutdown") as (() => void) | undefined)?.();
  });

  it.each([
    ["starts with !", "!cat ~/.ssh/id_rsa", "starts with ! as a command"],
    ["names an environment variable", "PATH", "names an environment variable"],
  ])("refuses a key that %s instead of letting OMP resolve it", async (_label, key, detail) => {
    const requests = stubModels([connection("scient-model-key-1")]);
    const extension = await loadExtension(
      (bootstrapPath) => ompCustomModelsExtensionSource(ompTarget, bootstrapPath),
      {
        url: "http://127.0.0.1:1/models",
        token: "synthetic-models-token",
        keys: { "scient-model-key-1": key },
      },
    );
    const host = makeApi();

    await expect((await extension.importFresh())(host.api)).rejects.toThrow(detail);

    expect(host.providers.size).toBe(0);
    expect(requests[1]).toMatchObject({
      path: "/applied",
      body: { generation: 1, error: expect.stringContaining(detail) },
    });
  });
});
