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
const { maskSettingsServerSecrets, settingsServerChildEnvironment, settingsServerChildSlot } =
  new Function(
    `${SETTINGS_SERVER_EXTENSION_HELPERS}\nreturn { maskSettingsServerSecrets, settingsServerChildEnvironment, settingsServerChildSlot };`,
  )() as {
    readonly maskSettingsServerSecrets: <A>(value: A, secrets: ReadonlyArray<string>) => A;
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
});

describe("maskSettingsServerSecrets", () => {
  it("masks every secret, however short, in strings, keys and numbers", () => {
    expect(
      maskSettingsServerSecrets(
        { text: "key 42 and k9k9", 42: "k9", list: [4242, 7, "ok"], nested: { deep: "x-k9-x" } },
        ["k9", "42"],
      ),
    ).toEqual({
      text: "key [REDACTED] and [REDACTED][REDACTED]",
      "[REDACTED]": "[REDACTED]",
      list: ["[REDACTED]", 7, "ok"],
      nested: { deep: "x-[REDACTED]-x" },
    });
  });

  it("masks the longest secret first and leaves values without one as they are", () => {
    expect(maskSettingsServerSecrets("Bearer abc; abc", ["abc", "Bearer abc"])).toBe(
      "[REDACTED]; [REDACTED]",
    );
    const value = { text: "nothing here" };
    expect(maskSettingsServerSecrets(value, [])).toBe(value);
    expect(maskSettingsServerSecrets(value, ["absent"])).toEqual(value);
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
