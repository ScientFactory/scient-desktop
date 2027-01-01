// oxlint-disable effecttsgo/node-builtin-import -- reason not recorded before the move to Oxlint
import * as NodeFSP from "node:fs/promises";
import { initializeScientProject } from "@scientfactory/project-init";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it, describe, expect } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import { vi } from "vite-plus/test";

import * as ServerConfig from "../config.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as WorkspaceEntries from "./WorkspaceEntries.ts";
import * as WorkspacePaths from "./WorkspacePaths.ts";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, readdir: vi.fn(actual.readdir) };
});

const layerTest = Layer.empty.pipe(
  Layer.provideMerge(WorkspaceEntries.layer.pipe(Layer.provide(WorkspacePaths.layer))),
  Layer.provideMerge(WorkspacePaths.layer),
  Layer.provideMerge(VcsProcess.layer),
  Layer.provide(
    ServerConfig.ServerConfig.layerTest(process.cwd(), {
      prefix: "t3-workspace-entries-test-",
    }),
  ),
  Layer.provideMerge(NodeServices.layer),
);

const makeTempDir = Effect.fn(function* (opts?: { prefix?: string; git?: boolean }) {
  const fileSystem = yield* FileSystem.FileSystem;
  const dir = yield* fileSystem.makeTempDirectoryScoped({
    prefix: opts?.prefix ?? "t3code-workspace-entries-",
  });
  if (opts?.git) {
    yield* git(dir, ["init"]);
  }
  return dir;
});

function writeTextFile(
  cwd: string,
  relativePath: string,
  contents = "",
): Effect.Effect<void, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const absolutePath = path.join(cwd, relativePath);
    yield* fileSystem.makeDirectory(path.dirname(absolutePath), { recursive: true });
    yield* fileSystem.writeFileString(absolutePath, contents);
  });
}

const git = (cwd: string, args: ReadonlyArray<string>, env?: NodeJS.ProcessEnv) =>
  Effect.gen(function* () {
    const process = yield* VcsProcess.VcsProcess;
    const result = yield* process.run({
      operation: "WorkspaceEntries.test.git",
      command: "git",
      cwd,
      args,
      ...(env ? { env } : {}),
      timeoutMs: 10_000,
    });
    return result.stdout.trim();
  });

it.layer(layerTest, { excludeTestServices: true })("WorkspaceEntries (Scient)", (it) => {
  describe("listDirectory", () => {
    it.effect(
      "tracks an Inbox by project identity across renames and counts top-level materials only",
      () =>
        Effect.gen(function* () {
          const cwd = yield* makeTempDir();
          const path = yield* Path.Path;
          const service = yield* WorkspaceEntries.WorkspaceEntries;
          const list = (relativeDirectory = "") =>
            service.listDirectory({ cwd, relativeDirectory, view: "ordinary" });
          yield* Effect.promise(() => initializeScientProject({ root: cwd, title: "Demo" }));
          expect((yield* list()).entries.find((e) => e.name === "Inbox - Demo")?.inboxCount).toBe(
            0,
          );
          yield* Effect.promise(() =>
            NodeFSP.rename(path.join(cwd, "Inbox - Demo"), path.join(cwd, "Intake")),
          );
          yield* writeTextFile(cwd, "Inbox - Demo/.scient-inbox", "some other project");
          yield* writeTextFile(cwd, "Intake/AGENTS.md", "My rules");
          yield* writeTextFile(cwd, "Intake/.DS_Store");
          yield* writeTextFile(cwd, "Intake/Slides/part1");
          yield* writeTextFile(cwd, "Intake/Slides/part2");
          yield* writeTextFile(cwd, "Intake/Notes.pdf");
          expect((yield* list()).entries.filter((e) => e.inboxCount !== undefined)).toMatchObject([
            { name: "Intake", inboxCount: 2 },
          ]);
          expect((yield* list("Intake")).entries.map((e) => e.name)).toEqual([
            "Slides",
            "AGENTS.md",
            "Notes.pdf",
          ]);
        }),
    );
    // Windows cannot hold a folder name that ends in a space.
    it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
      "lists the folder a path names when a sibling differs only by a trailing space",
      () =>
        Effect.gen(function* () {
          const cwd = yield* makeTempDir({ prefix: "scient-workspace-directory-spaced-" });
          yield* writeTextFile(cwd, "notes/plain.txt", "plain\n");
          yield* writeTextFile(cwd, "notes /spaced.txt", "spaced\n");

          const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
          const spaced = yield* workspaceEntries.listDirectory({
            cwd,
            relativeDirectory: "notes ",
            view: "ordinary",
          });

          expect(spaced.entries).toEqual([
            {
              name: "spaced.txt",
              relativePath: "notes /spaced.txt",
              kind: "file",
              readOnly: false,
            },
          ]);
        }),
    );

    it.effect("shows durable Scient data while hiding technical workspace internals", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTempDir({ prefix: "scient-workspace-directory-internals-" });
        yield* writeTextFile(cwd, ".git/config", "[core]\n");
        yield* writeTextFile(cwd, "node_modules/pkg/index.js", "module.exports = {};\n");
        yield* writeTextFile(cwd, ".scient/sources/records/source.json", "{}\n");
        yield* writeTextFile(cwd, ".scient/sources/files/sha256/ab/paper.pdf", "paper\n");
        yield* writeTextFile(cwd, ".scient/sources/history/source/1.json", "{}\n");
        yield* writeTextFile(cwd, ".scient/sources/receipts/receipt.json", "{}\n");
        yield* writeTextFile(cwd, ".scient/sources/operations/import.json", "{}\n");
        yield* writeTextFile(cwd, ".scient/sources/staging/import/paper.pdf", "staged\n");

        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        const managedRoot = yield* workspaceEntries.listDirectory({
          cwd,
          relativeDirectory: "",
          view: "ordinary",
        });
        expect(managedRoot.entries.some((entry) => entry.relativePath === ".scient")).toBe(true);
        expect(managedRoot.entries.some((entry) => entry.relativePath === ".git")).toBe(false);
        expect(managedRoot.entries.some((entry) => entry.relativePath === "node_modules")).toBe(
          false,
        );

        const managedScient = yield* workspaceEntries.listDirectory({
          cwd,
          relativeDirectory: ".scient",
          view: "ordinary",
        });
        expect(managedScient.entries).toContainEqual({
          name: "sources",
          relativePath: ".scient/sources",
          kind: "directory",
          readOnly: true,
        });

        const managedSources = yield* workspaceEntries.listDirectory({
          cwd,
          relativeDirectory: ".scient/sources",
          view: "ordinary",
        });
        expect(managedSources.entries.map((entry) => entry.name)).toEqual([
          "files",
          "history",
          "receipts",
          "records",
        ]);

        const managedRuntimeError = yield* workspaceEntries
          .listDirectory({
            cwd,
            relativeDirectory: ".scient/sources/operations",
            view: "ordinary",
          })
          .pipe(Effect.flip);
        expect(managedRuntimeError).toMatchObject({
          _tag: "WorkspaceDirectoryError",
          failure: "path_not_visible",
        });

        const root = yield* workspaceEntries.listDirectory({
          cwd,
          relativeDirectory: "",
          view: "with-internals",
        });

        expect(root.entries).toEqual(
          expect.arrayContaining([
            { name: ".git", relativePath: ".git", kind: "directory", readOnly: true },
            {
              name: "node_modules",
              relativePath: "node_modules",
              kind: "directory",
              readOnly: true,
            },
          ]),
        );

        const scient = yield* workspaceEntries.listDirectory({
          cwd,
          relativeDirectory: ".scient",
          view: "with-internals",
        });
        expect(scient.entries).toContainEqual({
          name: "sources",
          relativePath: ".scient/sources",
          kind: "directory",
          readOnly: true,
        });

        const allSources = yield* workspaceEntries.listDirectory({
          cwd,
          relativeDirectory: ".scient/sources",
          view: "with-internals",
        });
        expect(allSources.entries.map((entry) => entry.name)).toEqual([
          "files",
          "history",
          "operations",
          "receipts",
          "records",
          "staging",
        ]);
      }),
    );

    it.effect(
      "does not follow a directory symlink or expose canonical internals through aliases",
      () =>
        Effect.gen(function* () {
          const cwd = yield* makeTempDir({ prefix: "scient-workspace-directory-symlink-" });
          const outside = yield* makeTempDir({ prefix: "scient-workspace-directory-outside-" });
          yield* writeTextFile(cwd, ".git/objects/item", "internal\n");
          yield* writeTextFile(outside, "secret.txt", "outside\n");
          yield* Effect.promise(() => NodeFSP.symlink(outside, `${cwd}/outside-link`));
          yield* Effect.promise(() => NodeFSP.symlink(`${cwd}/.git`, `${cwd}/git-link`));

          const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
          const root = yield* workspaceEntries.listDirectory({
            cwd,
            relativeDirectory: "",
            view: "ordinary",
          });
          expect(root.entries).toEqual(
            expect.arrayContaining([
              {
                name: "git-link",
                relativePath: "git-link",
                kind: "symlink",
                readOnly: true,
              },
              {
                name: "outside-link",
                relativePath: "outside-link",
                kind: "symlink",
                readOnly: true,
              },
            ]),
          );

          const symlinkError = yield* workspaceEntries
            .listDirectory({ cwd, relativeDirectory: "outside-link", view: "with-internals" })
            .pipe(Effect.flip);
          expect(symlinkError).toMatchObject({
            _tag: "WorkspaceDirectoryError",
            failure: "path_not_directory",
          });

          const canonicalInternalError = yield* workspaceEntries
            .listDirectory({ cwd, relativeDirectory: "git-link/objects", view: "ordinary" })
            .pipe(Effect.flip);
          expect(canonicalInternalError).toMatchObject({
            _tag: "WorkspaceDirectoryError",
            failure: "path_not_visible",
          });
        }),
    );

    it.effect("rejects traversal and non-directory targets", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTempDir({ prefix: "scient-workspace-directory-errors-" });
        yield* writeTextFile(cwd, "README.md", "# Project\n");

        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        const traversal = yield* workspaceEntries
          .listDirectory({ cwd, relativeDirectory: "../outside", view: "ordinary" })
          .pipe(Effect.flip);
        expect(traversal._tag).toBe("WorkspacePathOutsideRootError");

        const file = yield* workspaceEntries
          .listDirectory({ cwd, relativeDirectory: "README.md", view: "ordinary" })
          .pipe(Effect.flip);
        expect(file).toMatchObject({
          _tag: "WorkspaceDirectoryError",
          failure: "path_not_directory",
        });
      }),
    );
  });
});
