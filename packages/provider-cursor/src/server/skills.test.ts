import * as NodeOS from "node:os";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it as effectIt } from "@effect/vitest";
import { describe, expect, it } from "vite-plus/test";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import type * as Scope from "effect/Scope";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";

// SCIENT-FORK: Scient discovers skills through probeCursorSkills and its machine catalog, so there is
// no discoverCursorSkills and machine built-ins are covered by the catalog cases below.
import {
  cursorSlashSkillNames,
  hasCursorSkillMention,
  makeCursorMachineSkillCatalog,
  probeCursorSkills,
  rewriteCursorSkillMentions,
} from "./skills.ts";

const runNode = <A, E>(
  effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | Scope.Scope>,
) => effect.pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.runPromise);

describe("Cursor skills", () => {
  it("discovers project skills up to the Git root, then user and built-in skills by precedence", async () =>
    await runNode(
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const userHome = yield* fileSystem
          .makeTempDirectoryScoped({
            directory: NodeOS.tmpdir(),
            prefix: "cursor-skills-home-",
          })
          .pipe(Effect.flatMap((directory) => fileSystem.realPath(directory)));
        const outside = yield* fileSystem
          .makeTempDirectoryScoped({
            directory: NodeOS.tmpdir(),
            prefix: "cursor-skills-workspace-",
          })
          .pipe(Effect.flatMap((directory) => fileSystem.realPath(directory)));
        const repoRoot = path.join(outside, "repo");
        const workspace = path.join(repoRoot, "packages", "app");
        const writeSkill = Effect.fn("writeCursorSkill")(function* (
          root: string,
          name: string,
          contents: string,
        ) {
          const skillDirectory = path.join(root, name);
          yield* fileSystem.makeDirectory(skillDirectory, { recursive: true });
          yield* fileSystem.writeFileString(path.join(skillDirectory, "SKILL.md"), contents);
        });

        yield* writeSkill(
          path.join(userHome, ".cursor", "skills"),
          "review",
          "---\ndescription: user review\n---\n",
        );
        yield* writeSkill(
          path.join(userHome, ".cursor", "skills"),
          "release",
          "---\ndescription: user release\n---\n",
        );
        yield* writeSkill(path.join(outside, ".agents", "skills"), "outside-repo", "Outside");
        yield* writeSkill(
          path.join(repoRoot, ".cursor", "skills"),
          "review",
          "---\ndescription: repo review\n---\n",
        );
        yield* writeSkill(
          path.join(repoRoot, ".agents", "skills"),
          "release",
          "---\ndescription: repo release\n---\n",
        );
        yield* writeSkill(
          path.join(repoRoot, "packages", ".agents", "skills"),
          "packages",
          "Between",
        );
        // Linked worktrees and submodules have a `.git` file instead of a directory.
        yield* fileSystem.writeFileString(path.join(repoRoot, ".git"), "gitdir: elsewhere\n");
        yield* writeSkill(
          path.join(workspace, ".agents", "skills", "nested"),
          "review",
          "---\nname: Review changes\ndescription: project review\n---\n",
        );
        yield* writeSkill(
          path.join(workspace, ".cursor", "skills"),
          "internal",
          "---\nuser-invocable: false\n---\n",
        );
        yield* writeSkill(
          path.join(workspace, ".cursor", "skills"),
          "oversized",
          "x".repeat(1_000_001),
        );

        const skills = yield* probeCursorSkills(workspace, { HOME: userHome }); // SCIENT-FORK
        expect(skills).toEqual([
          {
            name: "internal",
            path: path.join(workspace, ".cursor", "skills", "internal", "SKILL.md"),
            scope: "project",
            enabled: true,
            userInvocable: false,
          },
          {
            name: "packages",
            path: path.join(repoRoot, "packages", ".agents", "skills", "packages", "SKILL.md"),
            scope: "project",
            enabled: true,
          },
          {
            name: "release",
            description: "repo release",
            path: path.join(repoRoot, ".agents", "skills", "release", "SKILL.md"),
            scope: "project",
            enabled: true,
          },
          {
            name: "review",
            displayName: "Review changes",
            description: "project review",
            path: path.join(workspace, ".agents", "skills", "nested", "review", "SKILL.md"),
            scope: "project",
            enabled: true,
          },
        ]);
        yield* fileSystem.makeDirectory(path.join(userHome, ".codex"), { recursive: true });
        yield* fileSystem.writeFileString(
          path.join(userHome, ".codex", "skills"),
          "not a directory",
        );
        expect(
          (yield* probeCursorSkills(workspace, { HOME: userHome }).pipe(Effect.result))._tag,
        ).toBe("Failure");
      }),
    ));

  it.skipIf(!symlinksSupported)(
    "follows the first in-root alias and treats outside skills as package boundaries",
    async () =>
      await runNode(
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const userHome = yield* fileSystem.makeTempDirectoryScoped({
            directory: NodeOS.tmpdir(),
            prefix: "cursor-skills-home-",
          });
          const workspace = yield* fileSystem
            .makeTempDirectoryScoped({
              directory: NodeOS.tmpdir(),
              prefix: "cursor-skills-workspace-",
            })
            .pipe(Effect.flatMap((directory) => fileSystem.realPath(directory)));
          const library = yield* fileSystem.makeTempDirectoryScoped({
            directory: NodeOS.tmpdir(),
            prefix: "cursor-skills-library-",
          });
          const writeSkill = Effect.fn("writeCursorSkill")(function* (
            directory: string,
            contents: string,
          ) {
            yield* fileSystem.makeDirectory(directory, { recursive: true });
            yield* fileSystem.writeFileString(path.join(directory, "SKILL.md"), contents);
          });

          yield* writeSkill(path.join(library, "shared-review"), "---\ndescription: shared\n---\n");
          yield* writeSkill(path.join(library, "shared-review", "hidden"), "---\n---\n");
          const root = path.join(workspace, ".cursor", "skills");
          const collection = path.join(root, "collection");
          yield* writeSkill(path.join(collection, "nested"), "Nested skill");
          yield* fileSystem.symlink(collection, path.join(root, "alias"));
          yield* fileSystem.symlink(path.join(collection, "nested"), path.join(root, "copy"));
          yield* fileSystem.symlink(path.join(library, "shared-review"), path.join(root, "review"));

          const skills = yield* probeCursorSkills(workspace, { HOME: userHome }); // SCIENT-FORK
          expect(skills).toEqual([
            {
              name: "nested",
              path: path.join(root, "alias", "nested", "SKILL.md"),
              scope: "project",
              enabled: true,
            },
            {
              name: "review",
              description: "shared",
              path: path.join(root, "review", "SKILL.md"),
              scope: "project",
              enabled: true,
            },
          ]);
          expect(
            (yield* probeCursorSkills(workspace, { HOME: userHome }).pipe(Effect.result))._tag,
          ).toBe("Success");
        }),
      ),
  );

  it("rewrites only discovered skill mentions into Cursor slash invocations", () => {
    expect(hasCursorSkillMention("use $Review_Pr:V2 here")).toBe(true);
    expect(hasCursorSkillMention("please $review this")).toBe(true);
    expect(
      rewriteCursorSkillMentions("use $review, keep $HOME and 5$review", new Set(["review"])),
    ).toBe("use /review, keep $HOME and 5$review");
    expect(rewriteCursorSkillMentions("please $review this", new Set(["review"]))).toBe(
      "please /review this",
    );
    const rewritten = rewriteCursorSkillMentions("请用，$review。", new Set(["review"]));
    expect(rewritten).toBe("请用，/review。");
    expect(cursorSlashSkillNames(rewritten)).toEqual(new Set(["review"]));
  });
});

const writeMachineSkill = Effect.fn("writeMachineSkill")(function* (
  directory: string,
  frontmatter: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fileSystem.makeDirectory(directory, { recursive: true });
  const skillPath = path.join(directory, "SKILL.md");
  yield* fileSystem.writeFileString(skillPath, `---\n${frontmatter}\n---\n# Skill\n`);
  return yield* fileSystem.realPath(skillPath);
});

effectIt.layer(NodeServices.layer)("Cursor machine skill catalog", (it) => {
  // SCIENT-FORK:START — Scient keeps one machine skill catalog with global compatibility roots
  // and provider-managed built-ins, and keeps the last complete catalog when a read fails.
  it.effect("discovers global compatibility roots and provider-managed built-ins", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const userHome = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-cursor-skills-" });
      const cursorPath = yield* writeMachineSkill(
        path.join(userHome, ".cursor", "skills", "cursor-skill"),
        "description: Cursor skill.",
      );
      const codexPath = yield* writeMachineSkill(
        path.join(userHome, ".codex", "skills", "codex-skill"),
        "description: Codex compatibility skill.",
      );
      yield* writeMachineSkill(
        path.join(userHome, ".cursor", "skills-cursor", "goal"),
        "description: Replaced by the goal command.",
      );
      const builtinPath = yield* writeMachineSkill(
        path.join(userHome, ".cursor", "skills-cursor", "builtin-skill"),
        "name: Built-in skill\ndescription: Cursor built-in.\nmetadata:\n  surfaces: [cli]",
      );
      yield* writeMachineSkill(
        path.join(userHome, ".cursor", "skills-cursor", "ide-only"),
        "description: IDE-only.\nmetadata:\n  surfaces: [ide]",
      );

      assert.deepEqual(yield* probeCursorSkills(undefined, { HOME: userHome }), [
        {
          name: "builtin-skill",
          displayName: "Built-in skill",
          description: "Cursor built-in.",
          path: builtinPath,
          scope: "system",
          enabled: true,
        },
        {
          name: "codex-skill",
          description: "Codex compatibility skill.",
          path: codexPath,
          scope: "user",
          enabled: true,
        },
        {
          name: "cursor-skill",
          description: "Cursor skill.",
          path: cursorPath,
          scope: "user",
          enabled: true,
        },
      ]);
    }),
  );

  it.effect("rejects a file read failure and keeps the last complete machine catalog", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const userHome = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-cursor-read-failure-",
      });
      const skillPath = yield* writeMachineSkill(
        path.join(userHome, ".cursor", "skills", "review"),
        "description: Review skill.",
      );
      let failureReason: "PermissionDenied" | "NotFound" | undefined;
      const failingFileSystem = FileSystem.FileSystem.of({
        ...fileSystem,
        readFileString: (filePath, options) =>
          failureReason && filePath === skillPath
            ? Effect.fail(
                PlatformError.systemError({
                  _tag: failureReason,
                  module: "FileSystem",
                  method: "readFileString",
                  pathOrDescriptor: filePath,
                }),
              )
            : fileSystem.readFileString(filePath, options),
      });
      const catalog = yield* makeCursorMachineSkillCatalog({ HOME: userHome });
      const read = catalog.pipe(Effect.provideService(FileSystem.FileSystem, failingFileSystem));
      const initial = yield* read;
      assert.equal(initial.length, 1);

      failureReason = "PermissionDenied";
      assert.deepEqual(yield* read, initial);
      const freshCatalog = yield* makeCursorMachineSkillCatalog({ HOME: userHome });
      const failed = yield* freshCatalog.pipe(
        Effect.provideService(FileSystem.FileSystem, failingFileSystem),
        Effect.result,
      );
      assert.equal(failed._tag, "Failure");

      failureReason = "NotFound";
      assert.deepEqual(yield* read, initial);
      failureReason = undefined;
      assert.deepEqual(
        yield* freshCatalog.pipe(Effect.provideService(FileSystem.FileSystem, failingFileSystem)),
        initial,
      );
    }),
  );
  // SCIENT-FORK:END
});
