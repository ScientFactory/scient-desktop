import { KeybindingRule, KeybindingsConfig } from "@t3tools/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as ServerConfig from "./config.ts";
import * as Keybindings from "./keybindings.ts";

const KeybindingsConfigJson = Schema.fromJsonString(KeybindingsConfig);
const encodeKeybindingsConfigJson = Schema.encodeEffect(KeybindingsConfigJson);
const decodeKeybindingsConfigJson = Schema.decodeUnknownEffect(KeybindingsConfigJson);
const layerKeybindings = () => {
  return Keybindings.layer.pipe(
    Layer.provideMerge(
      Layer.fresh(
        ServerConfig.layerTest(process.cwd(), {
          prefix: "t3code-keybindings-test-",
        }),
      ),
    ),
  );
};

const writeKeybindingsConfig = (configPath: string, rules: readonly KeybindingRule[]) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const encoded = yield* encodeKeybindingsConfigJson(rules);
    yield* fileSystem.makeDirectory(path.dirname(configPath), { recursive: true });
    yield* fileSystem.writeFileString(configPath, encoded);
  });

const readKeybindingsConfig = (configPath: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const rawConfig = yield* fileSystem.readFileString(configPath);
    return yield* decodeKeybindingsConfigJson(rawConfig);
  });

// Scient's keybinding migrations reach existing configs once and never take a key in use.
it.layer(NodeServices.layer)("keybindings (Scient migrations)", (it) => {
  it.effect("adds the closed-panel new-tab rule beside an unchanged new-tab rule once", () =>
    Effect.gen(function* () {
      const { keybindingsConfigPath } = yield* ServerConfig.ServerConfig;
      const keybindings = yield* Keybindings.Keybindings;
      const openPanel = {
        key: "mod+t",
        command: "rightPanel.new",
        when: "rightPanelOpen && !terminalFocus",
      } as const;
      const closedPanel = {
        key: "mod+t",
        command: "rightPanel.new",
        when: "!rightPanelOpen && !terminalFocus",
      } as const;
      const newTabRules = Effect.map(readKeybindingsConfig(keybindingsConfigPath), (rules) =>
        rules.filter((entry) => entry.command === "rightPanel.new"),
      );
      yield* writeKeybindingsConfig(keybindingsConfigPath, [openPanel]);

      yield* keybindings.syncDefaultKeybindingsOnStartup;
      assert.sameDeepMembers(yield* newTabRules, [openPanel, closedPanel]);

      yield* writeKeybindingsConfig(keybindingsConfigPath, [openPanel]);
      yield* keybindings.syncDefaultKeybindingsOnStartup;
      assert.deepStrictEqual(yield* newTabRules, [openPanel]);
    }).pipe(Effect.provide(layerKeybindings())),
  );
  it.effect("leaves a rebound new-tab shortcut without the closed-panel rule", () =>
    Effect.gen(function* () {
      const { keybindingsConfigPath } = yield* ServerConfig.ServerConfig;
      const keybindings = yield* Keybindings.Keybindings;
      const rebound = {
        key: "mod+shift+t",
        command: "rightPanel.new",
        when: "rightPanelOpen && !terminalFocus",
      } as const;
      yield* writeKeybindingsConfig(keybindingsConfigPath, [rebound]);

      yield* keybindings.syncDefaultKeybindingsOnStartup;
      const persisted = yield* readKeybindingsConfig(keybindingsConfigPath);
      assert.deepStrictEqual(
        persisted.filter((entry) => entry.command === "rightPanel.new"),
        [rebound],
      );
    }).pipe(Effect.provide(layerKeybindings())),
  );
  it.effect("swaps the file list and maximize shortcuts still on their old keys once", () =>
    Effect.gen(function* () {
      const { keybindingsConfigPath } = yield* ServerConfig.ServerConfig;
      const keybindings = yield* Keybindings.Keybindings;
      const panelRules = Effect.map(readKeybindingsConfig(keybindingsConfigPath), (rules) =>
        rules.filter(
          (entry) =>
            entry.command === "rightPanel.toggleFiles" ||
            entry.command === "rightPanel.toggleMaximized",
        ),
      );
      const oldFiles = {
        key: "mod+alt+e",
        command: "rightPanel.toggleFiles",
        when: "!terminalFocus",
      } as const;
      const oldMaximize = {
        key: "mod+alt+shift+e",
        command: "rightPanel.toggleMaximized",
      } as const;
      yield* writeKeybindingsConfig(keybindingsConfigPath, [oldFiles, oldMaximize]);

      yield* keybindings.syncDefaultKeybindingsOnStartup;
      assert.sameDeepMembers(yield* panelRules, [
        { ...oldFiles, key: "mod+alt+shift+e" },
        { ...oldMaximize, key: "mod+alt+e" },
      ]);

      // Choosing the old keys again afterwards sticks.
      yield* writeKeybindingsConfig(keybindingsConfigPath, [oldFiles, oldMaximize]);
      yield* keybindings.syncDefaultKeybindingsOnStartup;
      assert.sameDeepMembers(yield* panelRules, [oldFiles, oldMaximize]);
    }).pipe(Effect.provide(layerKeybindings())),
  );
  it.effect("gives a released config's file list the new key and maximize the freed one", () =>
    Effect.gen(function* () {
      const { keybindingsConfigPath } = yield* ServerConfig.ServerConfig;
      const keybindings = yield* Keybindings.Keybindings;
      yield* writeKeybindingsConfig(keybindingsConfigPath, [
        { key: "mod+alt+e", command: "rightPanel.toggleFiles", when: "!terminalFocus" },
      ]);

      yield* keybindings.syncDefaultKeybindingsOnStartup;
      const persisted = yield* readKeybindingsConfig(keybindingsConfigPath);
      assert.sameDeepMembers(
        persisted.filter(
          (entry) =>
            entry.command === "rightPanel.toggleFiles" ||
            entry.command === "rightPanel.toggleMaximized",
        ),
        [
          { key: "mod+alt+shift+e", command: "rightPanel.toggleFiles", when: "!terminalFocus" },
          { key: "mod+alt+e", command: "rightPanel.toggleMaximized" },
        ],
      );
    }).pipe(Effect.provide(layerKeybindings())),
  );
  it.effect("keeps the file list and maximize off a taken key until it is free", () =>
    Effect.gen(function* () {
      const { keybindingsConfigPath } = yield* ServerConfig.ServerConfig;
      const keybindings = yield* Keybindings.Keybindings;
      const panelRules = Effect.map(readKeybindingsConfig(keybindingsConfigPath), (rules) =>
        rules.filter(
          (entry) =>
            entry.command === "rightPanel.toggleFiles" ||
            entry.command === "rightPanel.toggleMaximized",
        ),
      );
      const oldFiles = {
        key: "mod+alt+e",
        command: "rightPanel.toggleFiles",
        when: "!terminalFocus",
      } as const;
      // No condition, so it overlaps Files' !terminalFocus on the same key.
      const custom = { key: "mod+alt+shift+e", command: "sidebar.toggle" } as const;
      yield* writeKeybindingsConfig(keybindingsConfigPath, [oldFiles, custom]);

      yield* keybindings.syncDefaultKeybindingsOnStartup;
      assert.sameDeepMembers(yield* panelRules, [oldFiles]);

      yield* writeKeybindingsConfig(keybindingsConfigPath, [oldFiles]);
      yield* keybindings.syncDefaultKeybindingsOnStartup;
      assert.sameDeepMembers(yield* panelRules, [
        { ...oldFiles, key: "mod+alt+shift+e" },
        { key: "mod+alt+e", command: "rightPanel.toggleMaximized" },
      ]);
    }).pipe(Effect.provide(layerKeybindings())),
  );
  it.effect("treats a Ctrl or Command rule as taking the mod key it presses", () =>
    Effect.gen(function* () {
      const { keybindingsConfigPath } = yield* ServerConfig.ServerConfig;
      const keybindings = yield* Keybindings.Keybindings;
      const oldFiles = {
        key: "mod+alt+e",
        command: "rightPanel.toggleFiles",
        when: "!terminalFocus",
      } as const;
      // Ctrl+Alt+Shift+E is mod+alt+shift+e on Linux and Windows.
      const custom = { key: "ctrl+alt+shift+e", command: "sidebar.toggle" } as const;
      yield* writeKeybindingsConfig(keybindingsConfigPath, [custom, oldFiles]);

      yield* keybindings.syncDefaultKeybindingsOnStartup;
      const persisted = yield* readKeybindingsConfig(keybindingsConfigPath);
      assert.sameDeepMembers(
        persisted.filter((entry) => entry.command === "rightPanel.toggleFiles"),
        [oldFiles],
      );
    }).pipe(Effect.provide(layerKeybindings())),
  );
});
