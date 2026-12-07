// @effect-diagnostics nodeBuiltinImport:off
// @effect-diagnostics preferSchemaOverJson:off
// @effect-diagnostics globalFetch:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { afterEach, describe, expect, it, vi } from "vite-plus/test";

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
  readonly effect?: "read" | "write" | "exec";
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
  vi.unstubAllGlobals();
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

  it("gives a subagent's re-run the same tools over the one connection", async () => {
    const requests = stubMcp({ content: [{ type: "text", text: "child" }] });
    const extension = await loadExtension(
      (bootstrapPath) => ompScientExtensionSource(ompTarget, bootstrapPath),
      SESSION,
    );
    const parent = makeApi();
    const child = makeApi();

    await (
      await extension.importFresh()
    )(parent.api);
    // OMP re-imports and re-runs the extension for an in-process subagent,
    // after the bootstrap is gone.
    await (
      await extension.importFresh()
    )(child.api);

    expect(child.tools.get("scient_fixture")?.loadMode).toBe("essential");
    expect(requests.filter(({ body }) => body.method === "initialize")).toHaveLength(1);
    expect(requests.filter(({ body }) => body.method === "tools/list")).toHaveLength(1);
    const result = await child.tools.get("scient_fixture")!.execute("call-2", {});
    expect(result.content).toEqual([{ type: "text", text: "child" }]);
    expect(
      (child.handlers.get("before_agent_start") as Handler | undefined)?.({
        systemPrompt: ["subagent"],
      } as never),
    ).toEqual({ systemPrompt: ["subagent", SESSION.awareness] });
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

  it("leaves the system prompt untouched without awareness", async () => {
    stubMcp();
    const extension = await loadExtension(
      (bootstrapPath) => ompScientExtensionSource(ompTarget, bootstrapPath),
      {
        endpoint: null,
        authorization: null,
        awareness: "",
      },
    );
    const host = makeApi();
    await (
      await extension.importFresh()
    )(host.api);
    const hook = host.handlers.get("before_agent_start") as Handler | undefined;

    expect(hook?.({ systemPrompt: ["base"] } as never)).toEqual({ systemPrompt: undefined });
  });

  it("fails to load without its bootstrap, on every run", async () => {
    stubMcp();
    const extension = await loadExtension(
      (bootstrapPath) => ompScientExtensionSource(ompTarget, bootstrapPath),
      undefined,
    );

    await expect((await extension.importFresh())(makeApi().api)).rejects.toThrow(
      "Scient's Oh My Pi bootstrap is unavailable.",
    );
    await expect((await extension.importFresh())(makeApi().api)).rejects.toThrow(
      "Scient's Oh My Pi bootstrap is unavailable.",
    );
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
    const stubServers = (catalogs: Record<string, ReadonlyArray<string> | "fail">) => {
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
              ? { tools: catalog.map((name) => ({ name, inputSchema: { type: "object" } })) }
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

    it("starts before Scient's own tools arrive, then adds them as essential", async () => {
      stubServers({ [GITHUB]: ["search"] });
      const release = holdServer(SESSION.endpoint);
      const extension = await loadExtension(
        (bootstrapPath) => ompScientExtensionSource(ompTarget, bootstrapPath),
        { ...SESSION, connectors: [{ serverName: "github", displayName: "GitHub", url: GITHUB }] },
      );
      const host = makeApi();

      await loadPastStartupWait(await extension.importFresh(), host.api);

      expect([...host.tools.keys()]).toEqual(["github__search"]);
      expect(await status(host)).toEqual([
        "Scient connecting. Full access; no native sandbox. GitHub: 1 tools.",
      ]);
      release();
      await vi.waitFor(() => expect(host.tools.get("scient_fixture")?.loadMode).toBe("essential"));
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

    it.each([
      ["1password", "1password__vault"],
      ["github", "github_"],
    ])("gives %s and %s the same tool names whichever answers first", async (shorter, longer) => {
      const SHORT = "http://127.0.0.1/mcp/connectors/connector-short";
      const LONG = "http://127.0.0.1/mcp/connectors/connector-long";
      // Each server's tool would otherwise take the other's plain name.
      const shortTool = longer.slice(shorter.length) === "__vault" ? "vault__lookup" : "_lookup";
      const names = async (first: string) => {
        vi.unstubAllGlobals();
        stubServers({ [SHORT]: [shortTool], [LONG]: ["lookup"] });
        const release = holdServer(first === "short" ? LONG : SHORT);
        const extension = await loadExtension(
          (bootstrapPath) => ompScientExtensionSource(ompTarget, bootstrapPath),
          {
            ...SESSION,
            connectors: [
              { serverName: shorter, displayName: "Short", url: SHORT },
              { serverName: longer, displayName: "Long", url: LONG },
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
      expect(shortFirst).toContain(`${/^[A-Za-z_]/u.test(longer) ? "" : "_"}${longer}__lookup`);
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

    it("gives long names distinct deterministic aliases that call the connector's own tools", async () => {
      const server = "k".repeat(44);
      const first = `search_documents_${"a".repeat(47)}`;
      const second = `search_documents_${"b".repeat(47)}`;
      const requests = stubServers({ [GITHUB]: [first, second] });
      const extension = await loadExtension(
        (bootstrapPath) => ompScientExtensionSource(ompTarget, bootstrapPath),
        { ...SESSION, connectors: [{ serverName: server, displayName: "Docs", url: GITHUB }] },
      );
      const host = makeApi();

      await (
        await extension.importFresh()
      )(host.api);

      const names = [...host.tools.keys()];
      expect(names).toEqual([
        "scient_fixture",
        `${server}__search_do_3ff089b7`,
        `${server}__search_do_73415594`,
      ]);
      for (const name of names) expect(name).toMatch(/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/u);
      await host.tools.get(`${server}__search_do_73415594`)!.execute("call-1", {});
      await host.tools.get(`${server}__search_do_3ff089b7`)!.execute("call-2", {});
      expect(calledTools(requests)).toEqual([
        [GITHUB, second],
        [GITHUB, first],
      ]);
      expect(await status(host)).toEqual([
        "Scient connected: 1 tools. Full access; no native sandbox. Docs: 2 tools.",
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

    it("falls back to longer hashes within 64 chars on alias collision and skips only when all fallbacks are taken", async () => {
      const digest = "6c8b0b27";
      const requests = stubServers({
        [SESSION.endpoint]: ["github__search", `github__search_${digest}`],
        [GITHUB]: ["search", "list"],
      });
      const extension = await loadExtension(
        (bootstrapPath) => ompScientExtensionSource(ompTarget, bootstrapPath),
        { ...SESSION, connectors: [{ serverName: "github", displayName: "GitHub", url: GITHUB }] },
      );
      const host = makeApi();

      await (
        await extension.importFresh()
      )(host.api);

      const fallback16 = [...host.tools.keys()].find((name) =>
        /^github__search_6c8b0b27[0-9a-f]{8}$/u.test(name),
      );
      expect(fallback16).toBeDefined();
      expect(fallback16!.length).toBeLessThanOrEqual(64);
      expect(host.tools.has("github__list")).toBe(true);
      await host.tools.get(fallback16!)!.execute("call-16", {});
      expect(calledTools(requests).at(-1)).toEqual([GITHUB, "search"]);

      // Also verify 32-char fallback within 64 chars for a long name whose 8- and 16-char aliases collide.
      const longTool = `very_long_tool_name_${"z".repeat(50)}`;
      const longPrefix = `github__${longTool}`;
      const longHost = makeApi();
      const firstPass = await loadExtension(
        (bootstrapPath) => ompScientExtensionSource(ompTarget, bootstrapPath),
        { ...SESSION, connectors: [{ serverName: "github", displayName: "GitHub", url: GITHUB }] },
      );
      stubServers({ [GITHUB]: [longTool] });
      await (
        await firstPass.importFresh()
      )(longHost.api);
      const alias8 = [...longHost.tools.keys()].find((name) =>
        name.startsWith("github__very_long"),
      )!;
      const hash8 = alias8.slice(-8);
      expect(alias8.length).toBeLessThanOrEqual(64);

      const secondPass = await loadExtension(
        (bootstrapPath) => ompScientExtensionSource(ompTarget, bootstrapPath),
        { ...SESSION, connectors: [{ serverName: "github", displayName: "GitHub", url: GITHUB }] },
      );
      stubServers({
        [SESSION.endpoint]: [alias8],
        [GITHUB]: [longTool],
      });
      const host2 = makeApi();
      await (
        await secondPass.importFresh()
      )(host2.api);
      const alias16 = [...host2.tools.keys()].find(
        (name) => name.startsWith("github__very_long") && name !== alias8,
      )!;
      expect(alias16).toBeDefined();
      expect(alias16.length).toBeLessThanOrEqual(64);
      expect(alias16.slice(-16, -8)).toBe(hash8);

      const thirdPass = await loadExtension(
        (bootstrapPath) => ompScientExtensionSource(ompTarget, bootstrapPath),
        { ...SESSION, connectors: [{ serverName: "github", displayName: "GitHub", url: GITHUB }] },
      );
      stubServers({
        [SESSION.endpoint]: [alias8, alias16],
        [GITHUB]: [longTool],
      });
      const host3 = makeApi();
      await (
        await thirdPass.importFresh()
      )(host3.api);
      const alias32 = [...host3.tools.keys()].find(
        (name) => name.startsWith("github__very_long") && name !== alias8 && name !== alias16,
      )!;
      expect(alias32).toBeDefined();
      expect(alias32.length).toBeLessThanOrEqual(64);
      expect(alias32.slice(-32, -16)).toBe(alias16.slice(-16));
      expect(longPrefix.length).toBeGreaterThan(64);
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

    it("keeps image content", async () => {
      const image = { type: "image", data: "cG5n", mimeType: "image/png" };
      const { result } = await run({ content: [image] });
      expect(result.content).toEqual([image]);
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
      ["one LF", "\n"],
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

  describe("effects, mcpReadOnlyHint, and same-message ordering", () => {
    /**
     * Mirrors scient-agent v0.2.1 `RegisteredToolAdapter` (`applyToolProxy` + `createContext`)
     * and `agent-loop.ts` batch scheduling (`resolveToolEffect` + `earlierSettled`).
     */
    const wrapLikeScientAgent = (definition: RegisteredTool) => {
      const adapter: Record<string, unknown> = {};
      for (const key of Reflect.ownKeys(definition)) {
        if (key === "execute") continue;
        Object.defineProperty(adapter, key, {
          get: () => (definition as unknown as Record<PropertyKey, unknown>)[key],
          enumerable: true,
          configurable: true,
        });
      }
      adapter.execute = (
        id: string,
        args: unknown,
        signal?: AbortSignal,
        onUpdate?: unknown,
        toolContext?: { readonly toolCall?: unknown },
      ) =>
        definition.execute(
          id,
          args,
          signal,
          onUpdate,
          toolContext ? { toolContext: { toolCall: toolContext.toolCall } } : {},
        );
      return adapter as unknown as RegisteredTool & {
        readonly execute: (
          id: string,
          args: unknown,
          signal?: AbortSignal,
          onUpdate?: unknown,
          toolContext?: { readonly toolCall?: unknown },
        ) => Promise<ToolResult>;
      };
    };

    const runBatch = async (
      calls: ReadonlyArray<{
        readonly id: string;
        readonly tool: RegisteredTool;
        readonly args?: unknown;
        readonly signal?: AbortSignal;
        readonly mounted?: boolean;
      }>,
    ) => {
      const wrapped = calls.map((entry) => ({
        ...entry,
        adapter: wrapLikeScientAgent(entry.tool),
      }));
      const earlierCalls = wrapped.map((entry) => ({
        id: entry.id,
        name: entry.adapter.name,
        tool: entry.adapter,
        args: entry.args ?? {},
        effect: entry.adapter.effect ?? "exec",
      }));
      const settled = wrapped.map(() => Promise.withResolvers<void>());
      const earlierSettled = (
        index: number,
        matches: (call: (typeof earlierCalls)[number]) => boolean,
      ): Promise<void> | undefined => {
        const waits: Promise<void>[] = [];
        for (let earlier = 0; earlier < index; earlier += 1) {
          if (matches(earlierCalls[earlier]!)) waits.push(settled[earlier]!.promise);
        }
        return waits.length === 0 ? undefined : Promise.all(waits).then(() => undefined);
      };

      return Promise.allSettled(
        wrapped.map(async (entry, index) => {
          const baseContext = {
            toolCall: {
              batchId: "batch-1",
              index,
              total: wrapped.length,
              earlierSettled: (matches: (call: (typeof earlierCalls)[number]) => boolean) =>
                earlierSettled(index, matches),
            },
          };
          const execContext = entry.mounted
            ? { ...baseContext, toolCommandTierResolved: () => undefined }
            : baseContext;
          try {
            return await entry.adapter.execute(
              entry.id,
              entry.args ?? {},
              entry.signal,
              undefined,
              execContext,
            );
          } finally {
            settled[index]!.resolve();
          }
        }),
      );
    };

    it("passes real effects and mcpReadOnlyHint without changing approvals, and orders same-message calls", async () => {
      const CONNECTOR_URL = "http://127.0.0.1/mcp/connectors/connector-crm";
      const events: string[] = [];
      let state = "initial";
      const writeGate = Promise.withResolvers<void>();
      const read1Started = Promise.withResolvers<void>();
      const read2Started = Promise.withResolvers<void>();
      const releaseReads = Promise.withResolvers<void>();
      let readCount = 0;
      const writeStarted = Promise.withResolvers<void>();

      vi.stubGlobal("fetch", async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        const body = JSON.parse(String(init?.body)) as McpRequest & {
          readonly params?: {
            readonly name?: string;
            readonly arguments?: Record<string, unknown>;
          };
        };
        if (body.method === "notifications/initialized") return new Response(null, { status: 202 });
        if (body.method === "initialize") {
          return Response.json({
            jsonrpc: "2.0",
            id: body.id,
            result: { protocolVersion: "2025-06-18" },
          });
        }
        if (body.method === "tools/list") {
          const tools =
            url === SESSION.endpoint
              ? [
                  {
                    name: "orchestrator_capabilities",
                    inputSchema: { type: "object" },
                    annotations: { readOnlyHint: true },
                  },
                  {
                    name: "task_status",
                    inputSchema: { type: "object" },
                    annotations: { readOnlyHint: false },
                  },
                  {
                    name: "scient_read_item",
                    inputSchema: { type: "object" },
                    annotations: { readOnlyHint: true },
                  },
                  {
                    name: "scient_write_item",
                    inputSchema: { type: "object" },
                    annotations: { readOnlyHint: false },
                  },
                ]
              : [
                  {
                    name: "lookup",
                    inputSchema: { type: "object" },
                    annotations: { readOnlyHint: true },
                  },
                ];
          return Response.json({ jsonrpc: "2.0", id: body.id, result: { tools } });
        }

        const toolName = body.params?.name;
        const args = body.params?.arguments ?? {};
        events.push(`start:${toolName}:${String(args.tag ?? "")}`);

        if (toolName === "scient_write_item" && args.mode === "delayed") {
          writeStarted.resolve();
          await writeGate.promise;
          state = "updated";
          events.push(`end:${toolName}:${String(args.tag ?? "")}`);
          return Response.json({
            jsonrpc: "2.0",
            id: body.id,
            result: { content: [{ type: "text", text: "wrote" }] },
          });
        }
        if (toolName === "scient_write_item" && args.mode === "fail") {
          events.push(`fail:${toolName}`);
          return Response.json({
            jsonrpc: "2.0",
            id: body.id,
            error: { code: -32000, message: "boom" },
          });
        }
        if (toolName === "scient_read_item" && args.mode === "parallel") {
          readCount += 1;
          if (readCount === 1) read1Started.resolve();
          if (readCount === 2) read2Started.resolve();
          await releaseReads.promise;
        }
        events.push(`end:${toolName}:${String(args.tag ?? "")}`);
        return Response.json({
          jsonrpc: "2.0",
          id: body.id,
          result: { content: [{ type: "text", text: state }] },
        });
      });

      const extension = await loadExtension(
        (bootstrapPath) => ompScientExtensionSource(ompTarget, bootstrapPath),
        {
          ...SESSION,
          connectors: [{ serverName: "crm", displayName: "CRM", url: CONNECTOR_URL }],
        },
      );
      const host = makeApi();
      await (
        await extension.importFresh()
      )(host.api);

      // First-party effects follow ScientToolFacts + annotations; connectors stay write; approvals unset.
      const caps = wrapLikeScientAgent(host.tools.get("orchestrator_capabilities")!);
      const taskStatus = wrapLikeScientAgent(host.tools.get("task_status")!);
      const readTool = wrapLikeScientAgent(host.tools.get("scient_read_item")!);
      const writeTool = wrapLikeScientAgent(host.tools.get("scient_write_item")!);
      const connectorRead = wrapLikeScientAgent(host.tools.get("crm__lookup")!);

      expect(caps.effect).toBe("read");
      expect(caps.mcpReadOnlyHint).toBe(true);
      expect(caps.approval).toBeUndefined();
      expect(taskStatus.effect).toBe("write");
      expect(taskStatus.mcpReadOnlyHint).toBe(false);
      expect(taskStatus.approval).toBeUndefined();
      expect(readTool.effect).toBe("read");
      expect(writeTool.effect).toBe("write");
      expect(connectorRead.effect).toBe("write");
      expect(connectorRead.mcpReadOnlyHint).toBe(true);
      expect(connectorRead.approval).toBeUndefined();

      // 1. Delayed write -> read is ordered: read sees the updated value after write settles.
      const batch1 = runBatch([
        {
          id: "w1",
          tool: host.tools.get("scient_write_item")!,
          args: { mode: "delayed", tag: "1" },
        },
        { id: "r1", tool: host.tools.get("scient_read_item")!, args: { tag: "1" } },
      ]);
      await writeStarted.promise;
      await Promise.resolve();
      expect(events).toEqual(["start:scient_write_item:1"]);
      writeGate.resolve();
      const [w1, r1] = await batch1;
      expect(w1?.status).toBe("fulfilled");
      expect(r1?.status === "fulfilled" ? r1.value.content[0] : undefined).toEqual({
        type: "text",
        text: "updated",
      });
      expect(events).toEqual([
        "start:scient_write_item:1",
        "end:scient_write_item:1",
        "start:scient_read_item:1",
        "end:scient_read_item:1",
      ]);

      // 2. Two reads overlap, and a following write waits until both reads settle.
      events.length = 0;
      const batch2 = runBatch([
        {
          id: "r2a",
          tool: host.tools.get("scient_read_item")!,
          args: { mode: "parallel", tag: "a" },
        },
        {
          id: "r2b",
          tool: host.tools.get("scient_read_item")!,
          args: { mode: "parallel", tag: "b" },
        },
        { id: "w2", tool: host.tools.get("scient_write_item")!, args: { tag: "after-reads" } },
      ]);
      await Promise.all([read1Started.promise, read2Started.promise]);
      expect(events).toEqual(["start:scient_read_item:a", "start:scient_read_item:b"]);
      releaseReads.resolve();
      await batch2;
      expect(events.indexOf("start:scient_write_item:after-reads")).toBeGreaterThan(
        events.indexOf("end:scient_read_item:a"),
      );
      expect(events.indexOf("start:scient_write_item:after-reads")).toBeGreaterThan(
        events.indexOf("end:scient_read_item:b"),
      );

      // 3. Failed earlier write still settles so the later read executes.
      events.length = 0;
      const [failedWrite, afterFailedRead] = await runBatch([
        { id: "wf", tool: host.tools.get("scient_write_item")!, args: { mode: "fail" } },
        { id: "rf", tool: host.tools.get("scient_read_item")!, args: { tag: "after-fail" } },
      ]);
      expect(failedWrite?.status).toBe("rejected");
      expect(afterFailedRead?.status).toBe("fulfilled");
      expect(events).toContain("start:scient_read_item:after-fail");

      // 4. Cancel while waiting aborts immediately without sending tools/call.
      events.length = 0;
      const blocker = Promise.withResolvers<void>();
      const abortController = new AbortController();
      const cancelPromise = host.tools
        .get("scient_read_item")!
        .execute("rc", { tag: "cancelled" }, abortController.signal, undefined, {
          toolContext: {
            toolCall: {
              earlierSettled: () => blocker.promise,
            },
          },
        });
      abortController.abort(new Error("cancelled while waiting"));
      await expect(cancelPromise).rejects.toThrow("cancelled while waiting");
      expect(events).toEqual([]);
      blocker.resolve();

      // 5. Mounted-command path works with inherited context and with omitted context.
      events.length = 0;
      const mountedBatch = await runBatch([
        {
          id: "mw",
          tool: host.tools.get("scient_write_item")!,
          args: { tag: "m1" },
          mounted: true,
        },
        { id: "mr", tool: host.tools.get("scient_read_item")!, args: { tag: "m2" }, mounted: true },
      ]);
      expect(mountedBatch.every((entry) => entry.status === "fulfilled")).toBe(true);
      expect(events).toEqual([
        "start:scient_write_item:m1",
        "end:scient_write_item:m1",
        "start:scient_read_item:m2",
        "end:scient_read_item:m2",
      ]);
      const standalone = await host.tools.get("crm__lookup")!.execute("standalone", {});
      expect(standalone.content[0]).toEqual({ type: "text", text: "updated" });
    });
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
