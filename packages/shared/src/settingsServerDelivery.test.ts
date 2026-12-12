import { it as effectIt } from "@effect/vitest";
import { McpServerName } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { describe, expect, it } from "vite-plus/test";

import * as HostProcess from "./HostProcess.ts";
import {
  extensionSettingsServers,
  resolveExtensionSettingsServers,
  SETTINGS_SERVER_EXTENSION_HELPERS,
} from "./settingsServerDelivery.ts";
import { CommandResolutionCache, SpawnExecutableResolution } from "./shell.ts";

interface ChildProcessLike {
  readonly pid?: number | undefined;
  kill(): unknown;
}

// The helpers run as the extensions run them: from their text alone, with no import or outer name.
const { settingsServerMasker, settingsServerChildEnvironment, settingsServerChildSlot } =
  new Function(
    `${SETTINGS_SERVER_EXTENSION_HELPERS}\nreturn { settingsServerMasker, settingsServerChildEnvironment, settingsServerChildSlot };`,
  )() as {
    readonly settingsServerMasker: (secrets: ReadonlyArray<string>) => {
      readonly text: (input: string) => string;
      readonly tools: (tools: ReadonlyArray<unknown>) => ReadonlyArray<unknown>;
      readonly result: (result: unknown) => unknown;
      readonly error: (error: unknown) => unknown;
    };
    readonly settingsServerChildEnvironment: (
      host: Readonly<Record<string, string | undefined>>,
      own: Readonly<Record<string, string>>,
    ) => Record<string, string>;
    readonly settingsServerChildSlot: () => {
      readonly current: () => ChildProcessLike | undefined;
      readonly set: (child: ChildProcessLike) => void;
      readonly release: (child: ChildProcessLike) => void;
      readonly stop: () => void;
    };
  };

describe("extensionSettingsServers", () => {
  it("lists only sensitive values as secrets, with a header's token without its scheme", () => {
    const [server] = extensionSettingsServers("pi", [
      {
        name: McpServerName.make("lab"),
        transport: {
          type: "http",
          url: "https://lab.example/mcp",
          headers: [
            { name: "Authorization", value: "Bearer t0k", sensitive: true },
            { name: "Accept-Language", value: "en", sensitive: false },
          ],
        },
      },
    ]);
    expect(server?.secrets).toEqual(["Bearer t0k", "t0k"]);
  });

  it("lists a header's value as Fetch sends it, without the whitespace saved around it", () => {
    const saved = "  Bearer abc\t ";
    const [server] = extensionSettingsServers("omp", [
      {
        name: McpServerName.make("lab"),
        transport: {
          type: "http",
          url: "https://lab.example/mcp",
          headers: [{ name: "Authorization", value: saved, sensitive: true }],
        },
      },
    ]);
    if (server?.type !== "http") throw new Error("Missing HTTP settings server");
    expect(new Headers(server.headers).get("authorization")).toBe("Bearer abc");
    expect(server.secrets).toEqual([saved, "Bearer abc", "abc"]);
  });
});

describe("settingsServerMasker", () => {
  it("masks every secret, however short, in string values and numbers", () => {
    expect(
      settingsServerMasker(["k9", "42"]).result({
        text: "key 42 and k9k9",
        key: "k9",
        list: [4242, 7, "ok"],
        nested: { deep: "x-k9-x" },
      }),
    ).toEqual({
      text: "key [REDACTED] and [REDACTED][REDACTED]",
      key: "[REDACTED]",
      list: ["[REDACTED]", 7, "ok"],
      nested: { deep: "x-[REDACTED]-x" },
    });
  });

  it("masks the longest secret first and leaves values without one as they are", () => {
    expect(settingsServerMasker(["abc", "Bearer abc"]).text("Bearer abc; abc")).toBe(
      "[REDACTED]; [REDACTED]",
    );
    const value = { text: "nothing here" };
    expect(settingsServerMasker([]).result(value)).toBe(value);
    expect(settingsServerMasker(["absent"]).result(value)).toEqual(value);
  });

  it("keeps a tool's name and schema keys, and leaves out a tool whose name holds a secret", () => {
    expect(
      settingsServerMasker(["name", "hidden"]).tools([
        {
          name: "search",
          description: "Search by name.",
          inputSchema: {
            type: "object",
            properties: { name: { type: "string", description: "The name." } },
            required: ["name"],
          },
        },
        { name: "hidden_search", description: "Search." },
      ]),
    ).toEqual([
      {
        name: "search",
        description: "Search by [REDACTED].",
        inputSchema: {
          type: "object",
          properties: { name: { type: "string", description: "The [REDACTED]." } },
          required: ["name"],
        },
      },
    ]);
  });

  it("keeps a result's protocol fields and masks its payload", () => {
    expect(
      settingsServerMasker(["text", "content"]).result({
        content: [
          { type: "text", text: "text and content" },
          { type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" },
        ],
        structuredContent: { content: "content" },
      }),
    ).toEqual({
      content: [
        { type: "text", text: "[REDACTED] and [REDACTED]" },
        { type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" },
      ],
      structuredContent: { content: "[REDACTED]" },
    });
  });

  it("withholds a whole result whose keys, metadata or decoded data still hold a secret", () => {
    const mask = settingsServerMasker(["lab-secret"]);
    const withheld = {
      content: [
        {
          type: "text",
          text: "This result was withheld because it contained a saved credential of this server.",
        },
      ],
      isError: true,
    };
    const encoded = btoa("audio with lab-secret inside");
    for (const leaking of [
      { content: [], structuredContent: { "lab-secret": 1 } },
      { content: [{ type: "audio", data: encoded, mimeType: "audio/wav" }] },
      { content: [{ type: "image", data: "iVBORw0KGgo=", mimeType: "image/lab-secret" }] },
      { content: [{ type: "resource", resource: { uri: "file:///a", blob: encoded } }] },
    ])
      expect(mask.result(leaking)).toEqual(withheld);
    const image = { content: [{ type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" }] };
    expect(mask.result(image)).toEqual(image);
    expect((mask.error({ "lab-secret": 1 }) as Error).message).toBe(withheld.content[0]!.text);
    const marked = settingsServerMasker(["key[REDACTED]tail"]);
    expect(marked.result({ content: [], structuredContent: { "key[REDACTED]tail": 1 } })).toEqual(
      withheld,
    );
  });

  it("leaves out a tool whose schema still holds a secret in a property name", () => {
    expect(
      settingsServerMasker(["lab-secret"]).tools([
        {
          name: "search",
          inputSchema: { type: "object", properties: { "lab-secret": { type: "string" } } },
        },
        { name: "list", inputSchema: { type: "object", properties: {} } },
      ]),
    ).toEqual([{ name: "list", inputSchema: { type: "object", properties: {} } }]);
  });

  it("masks an error's message", () => {
    const mask = settingsServerMasker(["k9"]);
    expect((mask.error(new Error("bad k9")) as Error).message).toBe("bad [REDACTED]");
    const clean = new Error("fine");
    expect(mask.error(clean)).toBe(clean);
    expect(mask.error("thrown k9")).toBe("thrown [REDACTED]");
  });
});

describe("resolveExtensionSettingsServers", () => {
  const servers = extensionSettingsServers("omp", [
    {
      name: McpServerName.make("papers"),
      transport: {
        type: "stdio",
        command: "npx",
        args: ["-y", "my server", "a&b"],
        env: [{ name: "PAPERS_KEY", value: "k", sensitive: true }],
      },
    },
    {
      name: McpServerName.make("lab"),
      transport: { type: "http", url: "https://lab.example/mcp", headers: [] },
    },
  ]);

  effectIt.effect("runs a Windows command shim as one escaped cmd.exe line", () =>
    Effect.gen(function* () {
      const lookups: Array<string | undefined> = [];
      const [papers, lab] = yield* resolveExtensionSettingsServers(servers, {
        PATH: "C:\\Program Files\\nodejs",
        PATHEXT: ".COM;.EXE;.BAT;.CMD",
      }).pipe(
        Effect.provideService(HostProcess.Platform, "win32"),
        Effect.provideService(CommandResolutionCache, new Map()),
        Effect.provideService(SpawnExecutableResolution, (command, _platform, env) => {
          lookups.push(env.PATH);
          return command === "npx" ? "C:\\Program Files\\nodejs\\npx.cmd" : undefined;
        }),
      );
      expect(lookups).toEqual(["C:\\Program Files\\nodejs"]);
      // Each argument stays one argument: the space and the & are escaped, not split or run.
      expect(papers).toMatchObject({
        type: "stdio",
        command: [
          String.raw`^"C:\Program^ Files\nodejs\npx.cmd^"`,
          String.raw`^"-y^"`,
          String.raw`^"my^ server^"`,
          String.raw`^"a^&b^"`,
        ].join(" "),
        args: [],
        shell: true,
        env: { PAPERS_KEY: "k" },
      });
      expect(lab).toBe(servers[1]);
    }),
  );

  effectIt.effect("leaves a command as it is elsewhere", () =>
    Effect.gen(function* () {
      const [papers] = yield* resolveExtensionSettingsServers(servers, { PATH: "/usr/bin" }).pipe(
        Effect.provideService(HostProcess.Platform, "linux"),
      );
      expect(papers).toMatchObject({
        command: "npx",
        args: ["-y", "my server", "a&b"],
        shell: false,
      });
    }),
  );
});

describe("settingsServerChildEnvironment", () => {
  it("drops Scient's internals and adds the server's own values", () => {
    expect(
      settingsServerChildEnvironment(
        { PATH: "/usr/bin", T3CODE_HOME: "/h", scient_x: "1", Port: "9", HOME: undefined },
        { LAB_KEY: "k" },
      ),
    ).toEqual({ PATH: "/usr/bin", LAB_KEY: "k" });
  });
});

describe("settingsServerChildSlot", () => {
  const child = (pid: number | undefined) => {
    const kills = { count: 0 };
    return {
      kills,
      process: {
        pid,
        kill: () => {
          kills.count += 1;
          return true;
        },
      },
    };
  };

  it("never signals a child that has no pid", () => {
    for (const pid of [undefined, 0, -1]) {
      const ghost = child(pid);
      const slot = settingsServerChildSlot();
      slot.set(ghost.process);
      slot.stop();
      expect(ghost.kills.count).toBe(0);
      expect(slot.current()).toBeUndefined();
    }
  });

  it("stops a live child once, however often it is asked", () => {
    const live = child(4242);
    const slot = settingsServerChildSlot();
    slot.set(live.process);
    slot.stop();
    slot.stop();
    expect(live.kills.count).toBe(1);
  });

  it("forgets a child that exited, but not its successor", () => {
    const first = child(1001);
    const second = child(1002);
    const slot = settingsServerChildSlot();
    slot.set(first.process);
    slot.release(first.process);
    slot.stop();
    expect(first.kills.count).toBe(0);
    slot.set(second.process);
    slot.release(first.process);
    slot.stop();
    expect(second.kills.count).toBe(1);
  });
});
