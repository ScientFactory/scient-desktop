import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";

import { isHardLinkTo, linkProjectEntry, ProjectFolderLinkError } from "./ProjectFolderLinks.ts";

const systemError = (method: string, path: string, code: string) =>
  PlatformError.systemError({
    _tag: code === "EPERM" ? "PermissionDenied" : "Unknown",
    module: "FileSystem",
    method,
    pathOrDescriptor: path,
    cause: Object.assign(new Error(`${code}: ${method} '${path}'`), { code }),
  });

/** What Windows answers a process without Developer Mode that asks for a symbolic link. */
const refusingSymlinks = (fileSystem: FileSystem.FileSystem): FileSystem.FileSystem => ({
  ...fileSystem,
  symlink: (_target, path) => Effect.fail(systemError("symlink", path, "EPERM")),
});

const fixture = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const tmp = yield* fileSystem.realPath(
    yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-project-links-" }),
  );
  const project = path.join(tmp, "project");
  const worktree = path.join(tmp, "worktree");
  yield* fileSystem.makeDirectory(path.join(project, ".scient", "skills"), { recursive: true });
  yield* fileSystem.writeFileString(path.join(project, ".scient", "skills", "keep.md"), "keep\n");
  yield* fileSystem.writeFileString(path.join(project, "AGENTS.md"), "guidance\n");
  yield* fileSystem.makeDirectory(worktree);
  return { fileSystem, path, project, worktree };
});

it.layer(NodeServices.layer)("linkProjectEntry", (it) => {
  it.effect("leaves the refusal as it was off Windows", () =>
    Effect.gen(function* () {
      const { fileSystem, path, project, worktree } = yield* fixture;
      const exit = yield* linkProjectEntry({
        fileSystem: refusingSymlinks(fileSystem),
        onWindows: false,
        source: path.join(project, ".scient"),
        link: path.join(worktree, ".scient"),
      }).pipe(Effect.exit);
      assert.isTrue(Exit.isFailure(exit));
      assert.include(String(Exit.isFailure(exit) && exit.cause), "PermissionDenied");
      assert.isFalse(yield* fileSystem.exists(path.join(worktree, ".scient")));
    }).pipe(Effect.scoped),
  );

  it.effect("links a folder another way when Windows refuses a symbolic link", () =>
    Effect.gen(function* () {
      const { fileSystem, path, project, worktree } = yield* fixture;
      const link = path.join(worktree, ".scient");
      yield* linkProjectEntry({
        fileSystem: refusingSymlinks(fileSystem),
        onWindows: true,
        source: path.join(project, ".scient"),
        link,
      });
      // A link, as a symbolic one was: it resolves to the original and shares its contents.
      assert.strictEqual(yield* fileSystem.realPath(link), path.join(project, ".scient"));
      assert.strictEqual(yield* fileSystem.readLink(link), path.join(project, ".scient"));
      yield* fileSystem.writeFileString(path.join(link, "from-child.md"), "child\n");
      assert.strictEqual(
        yield* fileSystem.readFileString(path.join(project, ".scient", "from-child.md")),
        "child\n",
      );
      // Removing it, alone or with the folder that holds it, never removes what it leads to.
      yield* fileSystem.remove(link);
      assert.isTrue(yield* fileSystem.exists(path.join(project, ".scient", "skills", "keep.md")));
      yield* linkProjectEntry({
        fileSystem: refusingSymlinks(fileSystem),
        onWindows: true,
        source: path.join(project, ".scient"),
        link,
      });
      yield* fileSystem.remove(worktree, { recursive: true, force: true });
      assert.strictEqual(
        yield* fileSystem.readFileString(path.join(project, ".scient", "skills", "keep.md")),
        "keep\n",
      );
    }).pipe(Effect.scoped),
  );

  it.effect("links a file as the same file under another name", () =>
    Effect.gen(function* () {
      const { fileSystem, path, project, worktree } = yield* fixture;
      const link = path.join(worktree, "AGENTS.md");
      const original = path.join(project, "AGENTS.md");
      yield* linkProjectEntry({
        fileSystem: refusingSymlinks(fileSystem),
        onWindows: true,
        source: original,
        link,
      });
      assert.isTrue(yield* isHardLinkTo(link, original));
      // Written in place, a change shows in both.
      yield* fileSystem.writeFileString(link, "edited\n");
      assert.strictEqual(yield* fileSystem.readFileString(original), "edited\n");
      yield* fileSystem.remove(link);
      assert.strictEqual(yield* fileSystem.readFileString(original), "edited\n");
    }).pipe(Effect.scoped),
  );

  it.effect("tells a file of its own from a hard link", () =>
    Effect.gen(function* () {
      const { fileSystem, path, project, worktree } = yield* fixture;
      const original = path.join(project, "AGENTS.md");
      const copy = path.join(worktree, "AGENTS.md");
      yield* fileSystem.copyFile(original, copy);
      assert.isFalse(yield* isHardLinkTo(copy, original));
      assert.isFalse(yield* isHardLinkTo(path.join(worktree, "missing.md"), original));
      // Replaced rather than written in place, a linked file is the thread's own.
      yield* fileSystem.remove(copy);
      yield* fileSystem.link(original, copy);
      assert.isTrue(yield* isHardLinkTo(copy, original));
      yield* fileSystem.writeFileString(`${copy}.tmp`, "replaced\n");
      yield* fileSystem.rename(`${copy}.tmp`, copy);
      assert.isFalse(yield* isHardLinkTo(copy, original));
      assert.strictEqual(yield* fileSystem.readFileString(original), "guidance\n");
    }).pipe(Effect.scoped),
  );

  it.effect("says how to fix a file that cannot be linked across drives", () =>
    Effect.gen(function* () {
      const { fileSystem, path, project, worktree } = yield* fixture;
      const error = yield* linkProjectEntry({
        fileSystem: {
          ...refusingSymlinks(fileSystem),
          link: (_from, to) => Effect.fail(systemError("link", to, "EXDEV")),
        },
        onWindows: true,
        source: path.join(project, "AGENTS.md"),
        link: path.join(worktree, "AGENTS.md"),
      }).pipe(Effect.flip);
      assert.instanceOf(error, ProjectFolderLinkError);
      assert.include(error.message, "AGENTS.md");
      assert.include(error.message, "Developer Mode");
      assert.include(error.message, "Settings → Worktrees");
    }).pipe(Effect.scoped),
  );

  it.effect("refuses a junction to a network folder, which would lead nowhere", () =>
    Effect.gen(function* () {
      const { fileSystem, path, project, worktree } = yield* fixture;
      const share = "\\\\server\\share\\project\\.scient";
      const error = yield* linkProjectEntry({
        fileSystem: {
          ...refusingSymlinks(fileSystem),
          stat: (target) =>
            fileSystem.stat(target === share ? path.join(project, ".scient") : target),
        },
        onWindows: true,
        source: share,
        link: path.join(worktree, ".scient"),
      }).pipe(Effect.flip);
      assert.instanceOf(error, ProjectFolderLinkError);
      assert.include(error.message, "network folder");
      assert.include(error.message, "Developer Mode");
      assert.isFalse(yield* fileSystem.exists(path.join(worktree, ".scient")));
    }).pipe(Effect.scoped),
  );

  it.effect("keeps a refusal that is not about the privilege", () =>
    Effect.gen(function* () {
      const { fileSystem, path, project, worktree } = yield* fixture;
      yield* fileSystem.makeDirectory(path.join(worktree, ".scient"));
      const exit = yield* linkProjectEntry({
        fileSystem: {
          ...fileSystem,
          symlink: (_target, link) =>
            Effect.fail(
              PlatformError.systemError({
                _tag: "AlreadyExists",
                module: "FileSystem",
                method: "symlink",
                pathOrDescriptor: link,
              }),
            ),
        },
        onWindows: true,
        source: path.join(project, ".scient"),
        link: path.join(worktree, ".scient"),
      }).pipe(Effect.exit);
      assert.include(String(Exit.isFailure(exit) && exit.cause), "AlreadyExists");
    }).pipe(Effect.scoped),
  );
});
