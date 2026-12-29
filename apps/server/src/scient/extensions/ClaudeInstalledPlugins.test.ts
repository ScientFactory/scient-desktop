import { readLocalPluginContents } from "./LocalPluginContents.ts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import {
  pluginRowHooks,
  readClaudeInstalledPlugins,
  readScientClaudePlugins,
  uninstallClaudePlugin,
} from "./ClaudeInstalledPlugins.ts";
const encode = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

describe("Claude plugin source compatibility", () => {
  it.effect(
    "removes only the selected user-scope plugin, retaining its data and other scopes",
    () =>
      Effect.gen(function* () {
        const calls: ReadonlyArray<string>[] = [];
        const user = {
          id: "claude:user:review@official:0",
          name: "review@official",
          scope: "user",
          enabled: true,
          source: "local" as const,
          canUninstall: true,
        };
        const project = {
          ...user,
          id: "claude:project:review@official:0",
          scope: "project",
          canUninstall: false,
        };
        const list = () => Effect.succeed({ sequence: 1, plugins: [user, project] });
        const run = (args: ReadonlyArray<string>) =>
          Effect.sync(() => {
            calls.push(args);
            return "";
          });
        yield* uninstallClaudePlugin(list, run, { pluginId: user.id });
        expect(calls).toEqual([
          ["plugin", "uninstall", user.name, "--scope", "user", "--keep-data", "--json"],
        ]);
        yield* uninstallClaudePlugin(list, run, { pluginId: project.id }).pipe(Effect.flip);
        yield* uninstallClaudePlugin(list, run, { pluginId: "missing" }).pipe(Effect.flip);
        expect(calls).toHaveLength(1);
      }),
  );
  it.effect("reads the owner's registry and enablement without granting mutation authority", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* fs.makeTempDirectoryScoped();
        const root = path.join(home, "review");
        yield* fs.makeDirectory(path.join(root, "hooks"), { recursive: true });
        yield* fs.writeFileString(path.join(root, "hooks.json"), encode({ hooks: { Stop: [] } }));
        yield* fs.writeFileString(
          path.join(root, "hooks", "hooks.json"),
          encode({ hooks: { " Stop ": [], "": [], Notification: [] } }),
        );
        yield* fs.makeDirectory(path.join(home, "plugins"));
        yield* fs.writeFileString(
          path.join(home, "plugins", "installed_plugins.json"),
          encode({
            version: 2,
            plugins: {
              "review@official": [{ scope: "user", installPath: root, version: "1.0.0" }],
              "project@official": [
                { scope: "project", projectPath: "/other", installPath: "/other-plugin" },
              ],
            },
          }),
        );
        yield* fs.writeFileString(
          path.join(home, "settings.json"),
          encode({ enabledPlugins: { "review@official": false } }),
        );
        const plugins = yield* readClaudeInstalledPlugins(home);
        expect(plugins).toHaveLength(1);
        // Only Claude Code's own file: a root hooks.json counts in a portable package alone.
        expect(plugins[0]?.hookEvents).toEqual(["Stop", "Notification"]);
        expect((yield* Effect.promise(() => readLocalPluginContents(root))).hooks).toEqual(
          plugins[0]?.hookEvents,
        );
        expect(plugins[0]).toMatchObject({
          name: "review@official",
          enabled: false,
          sourceLabel: "Claude Code's plugins",
        });
        expect(plugins[0]?.canUninstall).toBe(false);
        expect((yield* readClaudeInstalledPlugins(home, undefined, true))[0]).toMatchObject({
          canUninstall: true,
          displayName: "Review",
        });
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );
});

it.effect(
  "uses project overrides, preserves distinct installed roots, and keeps disabled discovery sources off",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* fs.makeTempDirectoryScoped();
        const project = path.join(home, "project");
        yield* fs.makeDirectory(path.join(home, "plugins"));
        yield* fs.makeDirectory(path.join(project, ".git"), { recursive: true });
        yield* fs.makeDirectory(path.join(project, ".claude"));
        yield* fs.writeFileString(
          path.join(home, "plugins", "installed_plugins.json"),
          encode({
            version: 2,
            plugins: {
              "review@official": [
                { scope: "user", installPath: "/v1" },
                { scope: "user", installPath: "/v2" },
              ],
            },
          }),
        );
        yield* fs.writeFileString(
          path.join(project, ".claude", "settings.local.json"),
          encode({ enabledPlugins: { "review@official": false } }),
        );
        const entries = yield* readClaudeInstalledPlugins(home, project);
        expect(new Set(entries.map((entry) => entry.id)).size).toBe(2);
        expect(entries.every((entry) => !entry.enabled)).toBe(true);
        let disabled: string[] = ["claude-plugins"];
        const run = (args: ReadonlyArray<string>) =>
          Effect.succeed(
            args[0] === "--runtime-info"
              ? encode({
                  product: "scient-agent",
                  version: "0.1.3",
                  upstream: { name: "oh-my-pi", version: "18.3.1" },
                  rpcProtocolVersions: [2],
                })
              : encode({ value: disabled }),
          );
        expect(yield* readScientClaudePlugins(run, home, project)).toEqual([]);
        disabled = [];
        expect(yield* readScientClaudePlugins(run, home, project)).toHaveLength(2);
        yield* fs.writeFileString(
          path.join(home, "plugins", "installed_plugins.json"),
          "broken JSON",
        );
        expect((yield* readClaudeInstalledPlugins(home).pipe(Effect.result))._tag).toBe("Failure");
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("tells a plugin's Claude Code hooks from its Agent Plugins package's", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      const schemas = "https://agent-plugins.org/schemas/1.1.0";
      yield* fs.makeDirectory(path.join(root, "hooks"));
      yield* fs.writeFileString(
        path.join(root, "hooks", "hooks.json"),
        encode({ hooks: { PreToolUse: [{ hooks: [{ type: "command", command: "check" }] }] } }),
      );
      expect(yield* pluginRowHooks(root)).toEqual({ hookEvents: ["PreToolUse"] });
      yield* fs.writeFileString(
        path.join(root, "plugin.json"),
        encode({
          $schema: `${schemas}/plugin.schema.json`,
          name: "lab-tools",
          version: "2.0.0",
          author: { name: "Acme" },
        }),
      );
      yield* fs.writeFileString(
        path.join(root, "hooks.json"),
        encode({
          $schema: `${schemas}/hooks.schema.json`,
          hooks: { SessionStart: [{ command: "./bin/start" }] },
        }),
      );
      expect(yield* pluginRowHooks(root)).toEqual({
        hookEvents: ["PreToolUse"],
        agentPlugin: {
          name: "lab-tools",
          specVersion: "1.1.0",
          author: "Acme",
          hookEvents: ["SessionStart"],
        },
      });
      // The plugin's page compares this version with Scient's copy.
      const contents = yield* Effect.promise(() => readLocalPluginContents(root));
      expect(contents.agentPlugin).toEqual({
        name: "lab-tools",
        specVersion: "1.1.0",
        author: "Acme",
        version: "2.0.0",
      });
      // Another app's plugin.json does not make the folder an Agent Plugins package.
      yield* fs.writeFileString(path.join(root, "plugin.json"), encode({ name: "lab-tools" }));
      expect(yield* pluginRowHooks(root)).toEqual({ hookEvents: ["PreToolUse"] });
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);
