import { assert, it as effectIt } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { CommandId, ProjectId, ThreadId } from "./baseSchemas.ts";
import { VcsStatusInput } from "./git.ts";
import { OrchestrationProjectShell } from "./orchestrationProject.ts";
import {
  TaskFolderRepository,
  WorkspaceAddTaskFolderRepositoryInput,
  WorkspaceListFoldersResult,
} from "./workspaceFolders.ts";

import {
  ProjectFaviconPath,
  ReceivedProjectIcon,
  ProjectReadFileError,
  ProjectReadFileInput,
  ProjectReadFileResult,
  ProjectMutation,
  ProjectTrackedFolders,
  ProjectWriteFileError,
  ProjectWriteFileInput,
  ProjectWriteFileResult,
} from "./project.ts";

describe("project RPC errors", () => {
  it("keeps whitespace in file paths across the wire", () => {
    const roundTrip = <S extends Schema.Codec<unknown, unknown>>(schema: S, value: S["Type"]) =>
      Schema.decodeUnknownSync(schema)(Schema.encodeSync(schema)(value));
    const storedRepositories = Schema.fromJsonString(Schema.Array(TaskFolderRepository));

    // SCIENT-FORK: Scient rejects an all-blank path (see project.scient.test.ts), so " " is left out.
    for (const relativePath of [" report.txt", "report.txt\t"]) {
      const cwd = "/workspace";
      const resolvedPath = `${cwd}/${relativePath}`;
      expect(roundTrip(ProjectReadFileInput, { cwd, relativePath }).relativePath).toBe(
        relativePath,
      );
      expect(
        roundTrip(ProjectWriteFileInput, { cwd, relativePath, contents: "" }).relativePath,
      ).toBe(relativePath);
      expect(
        roundTrip(ProjectReadFileResult, {
          relativePath,
          contents: "",
          byteLength: 0,
          truncated: false,
          // SCIENT-FORK: Scient's read result also carries the file revision.
          revision: "sha256:abc",
        }).relativePath,
      ).toBe(relativePath);
      expect(
        // SCIENT-FORK: Scient's write result also carries the saved revision.
        roundTrip(ProjectWriteFileResult, { relativePath, revision: "sha256:abc" }).relativePath,
      ).toBe(relativePath);
      const folderPath = `${cwd}/${relativePath}`;
      const folder = { path: folderPath, name: "deps" };
      expect(roundTrip(ProjectTrackedFolders, [folder])).toEqual([folder]);
      const listing = { folders: [{ ...folder, state: "plain" as const }] };
      expect(roundTrip(WorkspaceListFoldersResult, listing)).toEqual(listing);
      const addRepository = { threadId: ThreadId.make("thread-1"), repositoryPath: folderPath };
      expect(roundTrip(WorkspaceAddTaskFolderRepositoryInput, addRepository)).toEqual(
        addRepository,
      );
      const repositories = [
        { repositoryPath: folderPath, worktreePath: `/task/${relativePath}`, name: folder.name },
      ];
      expect(roundTrip(storedRepositories, repositories)).toEqual(repositories);
      const status = { cwd: repositories[0]!.worktreePath };
      expect(roundTrip(VcsStatusInput, status)).toEqual(status);
      const untrack = {
        type: "project.update" as const,
        commandId: CommandId.make("untrack-folder"),
        projectId: ProjectId.make("project-1"),
        untrackFolders: [folderPath],
      };
      expect(roundTrip(ProjectMutation, untrack)).toEqual(untrack);
      for (const FileError of [ProjectReadFileError, ProjectWriteFileError]) {
        const error = new FileError({
          cwd,
          relativePath,
          failure: "operation_failed",
          resolvedPath,
          operationPath: resolvedPath,
        });
        expect(roundTrip(FileError, error)).toMatchObject({
          relativePath,
          resolvedPath,
          operationPath: resolvedPath,
        });
      }
    }
  });
});

const decodeFaviconPath = Schema.decodeUnknownEffect(ProjectFaviconPath);

effectIt.effect("project favicon paths accept only supported image files", () =>
  Effect.gen(function* () {
    assert.strictEqual(yield* decodeFaviconPath("brand/icon.svg"), "brand/icon.svg");
    assert.strictEqual(
      yield* decodeFaviconPath("Resources/AppIcon.icns"),
      "Resources/AppIcon.icns",
    );
    assert.strictEqual((yield* Effect.exit(decodeFaviconPath(".env")))._tag, "Failure");
  }),
);
const decodeReceivedIcon = Schema.decodeUnknownEffect(ReceivedProjectIcon);
const decodeProjectShell = Schema.decodeUnknownEffect(OrchestrationProjectShell);

effectIt.effect("an icon kind from a newer server shows the default icon", () =>
  Effect.gen(function* () {
    assert.isNull(yield* decodeReceivedIcon({ kind: "image", url: "https://example.com/a.png" }));
    const shell = yield* decodeProjectShell({
      id: "project-1",
      title: "Project",
      workspaceRoot: "/tmp/project",
      defaultModelSelection: null,
      scripts: [],
      projectIcon: { kind: "image", url: "https://example.com/a.png" },
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    assert.isNull(shell.projectIcon);
    const broken = yield* Effect.exit(decodeReceivedIcon({ kind: "emoji" }));
    assert.strictEqual(broken._tag, "Failure");
  }),
);
