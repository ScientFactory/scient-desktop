import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import {
  discoverClaudeSkills,
  mergeClaudeReportedSkills,
  setClaudeSkillEnabled,
} from "./ClaudeSkills.ts";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { makeProviderRegistryMock } from "../testUtils/providerRegistryMock.ts";
import { makeProviderSkillManagement } from "../../scient/skills/ProviderSkillManagement.ts";

it.effect(
  "reads synced and plugin cards and lists direct skill links without following nested links outside the root",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      const home = path.join(root, "claude");
      const org = "11111111-1111-4111-8111-111111111111";
      const account = "22222222-2222-4222-8222-222222222222";
      const synced = path.join(home, "skills", "synced");
      const skillFolder = path.join(synced, `${org}_${account}`, "docs");
      yield* fs.makeDirectory(skillFolder, { recursive: true });
      yield* fs.writeFileString(path.join(synced, `.bucket-${org}_${account}`), "");
      yield* fs.writeFileString(
        path.join(home, ".claude.json"),
        JSON.stringify({ oauthAccount: { organizationUuid: org, accountUuid: account } }),
      );
      yield* fs.writeFileString(
        path.join(skillFolder, "SKILL.md"),
        "---\nname: docs\ndescription: Write docs\n---\n# Documents",
      );
      const outside = path.join(root, "outside");
      yield* fs.makeDirectory(outside);
      yield* fs.writeFileString(path.join(outside, "SKILL.md"), "# Outside");
      // T3 checks SKILL.md on direct links. Only Scient walks nested directories.
      const project = path.join(root, "project");
      const projectSkills = path.join(project, ".claude", "skills");
      yield* fs.makeDirectory(projectSkills, { recursive: true });
      yield* fs.symlink(outside, path.join(projectSkills, "team"));
      yield* fs.symlink(outside, path.join(home, "skills", "personal"));
      const nested = path.join(home, "skills", "nested");
      yield* fs.makeDirectory(path.join(nested, "tools"), { recursive: true });
      yield* fs.writeFileString(path.join(nested, "tools", "SKILL.md"), "# Nested");
      yield* fs.symlink(outside, path.join(nested, "escape"));
      yield* fs.symlink(path.join(home, "skills"), path.join(home, "skills", "cycle"));
      const plugin = path.join(home, "plugins", "cache", "shop", "writing", "1");
      yield* fs.makeDirectory(path.join(plugin, "skills", "review"), { recursive: true });
      yield* fs.writeFileString(
        path.join(plugin, "skills", "review", "SKILL.md"),
        "# Plugin review",
      );
      yield* fs.writeFileString(
        path.join(home, "plugins", "installed_plugins.json"),
        JSON.stringify({ plugins: { "writing@shop": [{ scope: "user", installPath: plugin }] } }),
      );
      yield* fs.writeFileString(
        path.join(home, "settings.json"),
        JSON.stringify({ enabledPlugins: { "writing@shop": true } }),
      );
      const discovered = yield* discoverClaudeSkills({ homePath: home }, project, {});
      assert.deepEqual(
        discovered.map((skill) => skill.name),
        ["anthropic-skills:docs", "personal", "team", "tools", "writing:review"],
      );
      const skills = mergeClaudeReportedSkills(discovered, [
        { name: "anthropic-skills:docs" },
        { name: "writing:review" },
        { name: "simplify" },
      ]);
      const instanceId = ProviderInstanceId.make("claude");
      const management = makeProviderSkillManagement(
        makeProviderRegistryMock([
          {
            instanceId,
            driver: ProviderDriverKind.make("claudeAgent"),
            enabled: true,
            installed: true,
            version: "1",
            status: "ready",
            auth: { status: "authenticated" },
            checkedAt: "2026-10-27T00:00:00Z",
            models: [],
            slashCommands: [],
            skills,
          },
        ]),
      );
      for (const [name, text] of [
        ["anthropic-skills:docs", "# Documents"],
        ["writing:review", "# Plugin review"],
      ]) {
        const skill = skills.find((skill) => skill.name === name)!;
        assert.equal((yield* management.readDocument({ instanceId, ...skill })).instructions, text);
      }
      const bundled = skills.find((skill) => skill.name === "simplify")!;
      assert.deepEqual(yield* management.readDocument({ instanceId, ...bundled }), {
        instructions: "",
        unavailableReason: "Bundled with Claude Code; its full text isn't available.",
      });
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("keeps direct Claude skills but does not search inside hidden folders", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const homePath = yield* fs.makeTempDirectoryScoped();
    for (const entry of [".direct", ".archive/old", ".git/metadata", "group/current"]) {
      const folder = path.join(homePath, "skills", entry);
      yield* fs.makeDirectory(folder, { recursive: true });
      yield* fs.writeFileString(path.join(folder, "SKILL.md"), "# Skill");
    }
    const skills = yield* discoverClaudeSkills({ homePath }, undefined, {});
    assert.deepEqual(
      skills.map((skill) => skill.name),
      [".direct", "current"],
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.layer(NodeServices.layer)("Claude skill overrides (Scient)", (it) => {
  it.effect("updates one user override while preserving unrelated JSONC settings", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-claude-skills-" });
      const configDir = path.join(tempDir, "claude-home");
      yield* fs.makeDirectory(configDir, { recursive: true });
      yield* fs.writeFileString(
        path.join(configDir, "settings.json"),
        [
          "{",
          "  // keep this comment",
          '  "theme": "dark",',
          '  "skillOverrides": {',
          '    "kept": "name-only",',
          "  },",
          "}",
          "",
        ].join("\n"),
      );

      yield* setClaudeSkillEnabled({
        config: { homePath: configDir },
        environment: {},
        name: "review",
        scope: "user",
        enabled: false,
      });

      const updated = yield* fs.readFileString(path.join(configDir, "settings.json"));
      assert.match(updated, /\/\/ keep this comment/);
      assert.match(updated, /"theme": "dark"/);
      assert.match(updated, /"kept": "name-only"/);
      assert.match(updated, /"review": "off"/);
    }),
  );

  it.effect("refuses malformed settings without overwriting them", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-claude-skills-" });
      const configDir = path.join(tempDir, "claude-home");
      yield* fs.makeDirectory(configDir, { recursive: true });
      const settingsPath = path.join(configDir, "settings.json");
      yield* fs.writeFileString(settingsPath, "{ invalid");

      const exit = yield* setClaudeSkillEnabled({
        config: { homePath: configDir },
        environment: {},
        name: "review",
        scope: "user",
        enabled: true,
      }).pipe(Effect.exit);

      assert.equal(exit._tag, "Failure");
      assert.equal(yield* fs.readFileString(settingsPath), "{ invalid");
    }),
  );
});
