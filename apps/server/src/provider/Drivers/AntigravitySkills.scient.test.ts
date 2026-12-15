import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { discoverAntigravitySkills } from "./AntigravitySkills.ts";

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const writeSkill = Effect.fn("writeSkill")(function* (directory: string, contents: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fileSystem.makeDirectory(directory, { recursive: true });
  const skillPath = path.join(directory, "SKILL.md");
  yield* fileSystem.writeFileString(skillPath, contents);
  return skillPath;
});

const makeWorkspace = Effect.fn("makeWorkspace")(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const temporaryDirectory = yield* fileSystem.makeTempDirectoryScoped({
    prefix: "t3-antigravity-skills-",
  });
  return {
    expandsHome: true,
    cwd: path.join(temporaryDirectory, "workspace"),
    userHome: path.join(temporaryDirectory, "home"),
    profileDirectory: path.join(temporaryDirectory, "profile"),
  };
});

it.layer(NodeServices.layer)("discoverAntigravitySkills (Scient)", (it) => {
  it.effect("discovers only global roots when no workspace is supplied", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const input = yield* makeWorkspace();
      const globalPath = yield* writeSkill(
        path.join(input.userHome, ".gemini", "config", "skills", "global-review"),
        "---\nname: global-review\ndescription: Review everywhere.\n---\n",
      );
      yield* writeSkill(
        path.join(input.cwd, ".agents", "skills", "project-review"),
        "---\nname: project-review\n---\n",
      );

      assert.deepEqual(
        yield* discoverAntigravitySkills({
          expandsHome: true,
          userHome: input.userHome,
          profileDirectory: input.profileDirectory,
        }),
        [
          {
            name: "global-review",
            description: "Review everywhere.",
            path: globalPath,
            scope: "user",
            enabled: true,
          },
        ],
      );
    }),
  );

  // A profile config Scient cannot read leaves out only the profile's plugins.
  it.effect("keeps other skills when the profile's plugin config is too large", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const workspace = yield* makeWorkspace();
      const profileDirectory = path.join(workspace.userHome, "t3", "providers", "antigravity", "p");
      const plugins = path.join(profileDirectory, "config", "plugins");
      yield* writeSkill(
        path.join(plugins, "demo", "skills", "demo-skill"),
        "---\nname: demo-skill\ndescription: From demo.\n---\n",
      );
      yield* fileSystem.writeFileString(
        path.join(plugins, "demo", "plugin.json"),
        JSON.stringify({ name: "demo" }),
      );
      yield* fileSystem.writeFileString(
        path.join(profileDirectory, "config", "config.json"),
        `{"padding":"${"x".repeat(1_000_000)}"}`,
      );
      yield* writeSkill(
        path.join(workspace.cwd, ".agents", "skills", "review"),
        "---\nname: review\ndescription: Project skill.\n---\n",
      );
      const input = { ...workspace, profileDirectory };

      assert.deepEqual(
        (yield* discoverAntigravitySkills(input)).map((skill) => skill.name),
        ["review"],
      );
    }),
  );

  it.effect("hides a global plugin's skills once `agy plugin disable` turns it off", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "scient-agy-skills-" });
      const userHome = path.join(root, "home");
      const profileDirectory = path.join(root, "profile");
      const userConfig = path.join(userHome, ".gemini", "config");
      for (const name of ["science", "gmail"]) {
        const plugin = path.join(userConfig, "plugins", name);
        yield* fs.makeDirectory(path.join(plugin, "skills", "use"), { recursive: true });
        yield* fs.writeFileString(path.join(plugin, "plugin.json"), encodeJson({ name }));
        yield* fs.writeFileString(
          path.join(plugin, "skills", "use", "SKILL.md"),
          `---\nname: use\ndescription: Use ${name}.\n---\n`,
        );
      }
      // A paired runtime's stale projection of the same plugin does not bring it back.
      const projected = path.join(profileDirectory, "config", "plugins", "gmail");
      yield* fs.makeDirectory(path.join(projected, "skills", "use"), { recursive: true });
      yield* fs.writeFileString(path.join(projected, "plugin.json"), encodeJson({ name: "gmail" }));
      yield* fs.writeFileString(
        path.join(projected, "skills", "use", "SKILL.md"),
        "---\nname: use\ndescription: Use gmail.\n---\n",
      );
      const names = () =>
        discoverAntigravitySkills({ userHome, profileDirectory, expandsHome: true }).pipe(
          Effect.map((skills) => skills.map((skill) => skill.name)),
        );

      expect(yield* names()).toEqual(["gmail:use", "science:use"]);
      yield* fs.writeFileString(
        path.join(userConfig, "config.json"),
        encodeJson({ plugins: { gmail: { enabled: false }, science: { enabled: true } } }),
      );
      expect(yield* names()).toEqual(["science:use"]);
      // Switches that cannot be read leave plugins out rather than guessing they are on.
      yield* fs.writeFileString(
        path.join(userConfig, "config.json"),
        `{"pad":"${"x".repeat(1_000_000)}"}`,
      );
      expect(yield* names()).toEqual([]);
    }),
  );
});
