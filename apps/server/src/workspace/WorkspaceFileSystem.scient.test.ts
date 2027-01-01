// oxlint-disable effecttsgo/node-builtin-import -- FileSystem cannot create a FIFO or intercept the native open during a save.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";

import * as NodePath from "@effect/platform-node/NodePath";
import * as NodePlatformCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { it, describe, expect } from "@effect/vitest";
import { vi } from "vite-plus/test";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import { makeFakeWslHost } from "../testUtils/fakeWsl.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as KnownWorkspaces from "./KnownWorkspaces.ts";
import * as WorkspaceEntries from "./WorkspaceEntries.ts";
import * as WorkspaceFileSystem from "./WorkspaceFileSystem.ts";
import { writeWorkspaceFileBatch } from "./WorkspaceFileBatch.ts";
import * as WorkspacePaths from "./WorkspacePaths.ts";
import { fileContentRevision } from "@t3tools/shared/fileContentRevision";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import { filePublicationTestHelper } from "../scient/workspace/fileExchange.testkit.ts";
import * as WorkspaceFileMutations from "../scient/workspace/WorkspaceFileMutations.ts";
import {
  awaitWatchHint,
  syncNativeWatch,
  type NativeWatchReports,
} from "../scient/workspace/nativeFileWatch.testkit.ts";
const publicationHelper = await filePublicationTestHelper();

const watchReceipts = vi.hoisted(() => ({
  reports: new Map() as NativeWatchReports,
}));

vi.mock("node:fs", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:fs")>();
  return {
    ...original,
    watch: (...args: Parameters<typeof original.watch>): ReturnType<typeof original.watch> => {
      const listener = args.at(-1);
      if (typeof listener !== "function") return original.watch(...args);
      return Reflect.apply(original.watch, original, [
        ...args.slice(0, -1),
        (event: string, filename: string | Buffer | null) => {
          Reflect.apply(listener, undefined, [event, filename]);
          watchReceipts.reports.get(String(filename))?.();
        },
      ]);
    },
  };
});

// Interleave an outside write at the real save boundary without changing how reads resolve paths.
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFSP>();
  return { ...actual, open: vi.fn(actual.open) };
});

const UNKNOWN_WORKSPACE_PREFIX = "t3code-unknown-workspace-";
const layerKnownWorkspacesTest = Layer.mock(KnownWorkspaces.KnownWorkspaces)({
  assertContains: (cwd) =>
    cwd.includes(UNKNOWN_WORKSPACE_PREFIX)
      ? Effect.fail(new KnownWorkspaces.UnknownWorkspaceError({ cwd }))
      : Effect.void,
});

const layerProject = WorkspaceFileSystem.layer.pipe(
  Layer.provide(layerKnownWorkspacesTest),
  Layer.provide(WorkspacePaths.layer),
  Layer.provide(WorkspaceEntries.layer.pipe(Layer.provide(WorkspacePaths.layer))),
);

const layerTest = Layer.empty.pipe(
  Layer.provideMerge(layerProject),
  Layer.provideMerge(WorkspaceEntries.layer.pipe(Layer.provide(WorkspacePaths.layer))),
  Layer.provideMerge(WorkspacePaths.layer),
  Layer.provideMerge(VcsDriverRegistry.layer.pipe(Layer.provide(VcsProcess.layer))),
  Layer.provideMerge(
    Layer.unwrap(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-workspace-files-test-" });
        const canonical = yield* fs.realPath(directory);
        return ServerConfig.layerTest(
          process.cwd(),
          canonical,
          publicationHelper === undefined ? {} : { filePublicationHelperPath: publicationHelper },
        );
      }),
    ),
  ),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodePlatformCrypto.layer)),
);

const makeTempDir = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  return yield* fileSystem.makeTempDirectoryScoped({
    prefix: "t3code-workspace-files-",
  });
});

const writeTextFile = Effect.fn("writeTextFile")(function* (
  cwd: string,
  relativePath: string,
  contents = "",
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const absolutePath = path.join(cwd, relativePath);
  yield* fileSystem
    .makeDirectory(path.dirname(absolutePath), { recursive: true })
    .pipe(Effect.orDie);
  yield* fileSystem.writeFileString(absolutePath, contents).pipe(Effect.orDie);
});

const makeWslHost = Effect.gen(function* () {
  const { mountRoot, underWsl } = yield* makeFakeWslHost;
  const service = yield* underWsl(
    WorkspaceFileSystem.make.pipe(Effect.provide(layerKnownWorkspacesTest)),
  );
  return { mountRoot, service, underWsl };
});

it.layer(layerTest, { excludeTestServices: true })("WorkspaceFileSystemLive (Scient)", (it) => {
  describe("guarded group saves", () => {
    const prepare = Effect.gen(function* () {
      const service = yield* WorkspaceFileSystem.WorkspaceFileSystem;
      const cwd = yield* makeTempDir;
      const paths = ["paper.tex", "parts/section.tex"];
      const files = yield* Effect.forEach(paths, (relativePath) =>
        Effect.gen(function* () {
          yield* writeTextFile(cwd, relativePath, "\uFEFFbefore\n");
          const original = yield* service.readFile({ cwd, relativePath });
          return {
            relativePath,
            contents: "after " + relativePath,
            mutationId: NodeCrypto.randomUUID(),
            expectedRevision: original.revision,
          };
        }),
      );
      const save = (members = files, writeFile: typeof service.writeFile = service.writeFile) =>
        writeWorkspaceFileBatch({ ...service, writeFile }, { cwd, files: members }, () => ({
          failure: "operation_failed",
          publicationOutcome: "unchanged",
        }));
      const read = () =>
        Effect.forEach(paths, (relativePath) => service.readFile({ cwd, relativePath }));
      return { cwd, files, save, read, service };
    });

    it.effect(
      "preflights stale, aliased, managed and non-round-trippable members before writing",
      () =>
        Effect.gen(function* () {
          const { files, save, read } = yield* prepare;
          const first = files[0]!;
          const last = files[1]!;
          for (const extra of [
            { expectedRevision: "stale" },
            { relativePath: "./paper.tex" },
            { relativePath: ".scient/skills.lock.json" },
            { mutationId: first.mutationId },
            { contents: "binary\0" },
            { contents: "\uD800" },
          ]) {
            yield* save([first, { ...last, ...extra }], () => Effect.die("unexpected write")).pipe(
              Effect.flip,
            );
          }
          expect((yield* read()).map((file) => file.contents)).toEqual(["before\n", "before\n"]);
        }),
    );

    it.effect("returns ordered receipts, tolerates a lost response and refuses a mixed retry", () =>
      Effect.gen(function* () {
        const { cwd, files, save, read } = yield* prepare;
        const receipts = yield* save();
        expect(receipts.files.map((file) => file.mutationId)).toEqual(
          files.map((file) => file.mutationId),
        );
        expect(yield* save()).toEqual(receipts);
        yield* writeTextFile(cwd, "parts/section.tex", "outside");
        const error = yield* save().pipe(Effect.flip);
        expect(error.failure).toBe("revision_conflict");
        expect((yield* read()).map((file) => file.contents)).toEqual([
          files[0]!.contents,
          "outside",
        ]);
      }),
    );

    it.effect("undoes an acknowledged write when its verification read fails", () =>
      Effect.gen(function* () {
        const { service, cwd, files, read } = yield* prepare;
        let failNextRead = false;
        const error = yield* writeWorkspaceFileBatch(
          {
            ...service,
            writeFile: (input) =>
              service.writeFile(input).pipe(
                Effect.tap(() =>
                  Effect.sync(() => {
                    failNextRead = input.mutationId !== undefined;
                  }),
                ),
              ),
            readFile: (input) => {
              if (!failNextRead) return service.readFile(input);
              failNextRead = false;
              return Effect.fail(
                new WorkspaceFileSystem.WorkspaceFileSystemOperationError({
                  workspaceRoot: cwd,
                  relativePath: input.relativePath,
                  resolvedPath: input.relativePath,
                  operationPath: input.relativePath,
                  operation: "read",
                  cause: new Error("transient failure"),
                }),
              );
            },
          },
          { cwd, files },
          () => ({ failure: "operation_failed" }),
        ).pipe(Effect.flip);
        expect(error.failure).toBe("revision_conflict");
        expect(error.publicationOutcome).toBe("unchanged");
        expect((yield* read()).map((file) => file.revision)).toEqual(
          files.map((file) => file.expectedRevision),
        );
      }),
    );

    it.effect.each([
      { race: true, title: "leaves a concurrent edit intact and reports uncertainty" },
      { race: false, title: "rolls back byte-for-byte and rejects stale receipts" },
    ])("$title", ({ race }) =>
      Effect.gen(function* () {
        const { service, cwd, files, save, read } = yield* prepare;
        const path = yield* Path.Path;
        const fs = yield* FileSystem.FileSystem;
        const result = yield* save(files, (input) =>
          Effect.gen(function* () {
            if (input.relativePath === files[1]!.relativePath) {
              if (race)
                yield* fs
                  .writeFileString(path.join(cwd, "paper.tex"), "outside")
                  .pipe(Effect.orDie);
              return yield* new WorkspaceFileSystem.WorkspaceFileChangedError({
                workspaceRoot: cwd,
                relativePath: input.relativePath,
                resolvedPath: path.join(cwd, input.relativePath),
              });
            }
            return yield* service.writeFile(input);
          }),
        ).pipe(Effect.flip);
        const after = yield* read();
        expect(result.publicationOutcome).toBe(race ? undefined : "unchanged");
        expect(after[0]!.contents).toBe(race ? "outside" : "before\n");
        expect(after[1]!.revision).toBe(files[1]!.expectedRevision);
        if (!race) {
          expect(after[0]!.revision).toBe(files[0]!.expectedRevision);
          yield* save().pipe(Effect.flip);
          expect((yield* read()).map((file) => file.revision)).toEqual(
            files.map((file) => file.expectedRevision),
          );
        }
      }),
    );
  });

  describe("readFile", () => {
    // Windows cannot hold a file name that ends in a space.
    it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
      "reads the file a path names when a sibling differs only by a trailing space",
      () =>
        Effect.gen(function* () {
          const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
          const path = yield* Path.Path;
          const cwd = yield* makeTempDir;
          yield* writeTextFile(cwd, "notes.md", "plain\n");
          yield* writeTextFile(cwd, "notes.md ", "spaced\n");

          const spaced = yield* workspaceFileSystem.readFile({ cwd, relativePath: "notes.md " });
          const plain = yield* workspaceFileSystem.readFile({ cwd, relativePath: "notes.md" });
          const absolute = yield* workspaceFileSystem.viewFile({
            cwd,
            relativePath: path.join(cwd, "notes.md "),
          });

          expect([spaced.relativePath, spaced.contents]).toEqual(["notes.md ", "spaced\n"]);
          expect([plain.relativePath, plain.contents]).toEqual(["notes.md", "plain\n"]);
          expect(absolute.contents).toBe("spaced\n");
        }),
    );

    it.effect("keeps absent host files read-only when allowMissing is requested", () =>
      Effect.gen(function* () {
        const workspace = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const cwd = yield* makeTempDir;
        const home = yield* makeTempDir;
        const result = yield* workspace
          .readFile({
            cwd,
            relativePath: "~/missing/file.md",
            allowMissing: true,
          })
          .pipe(Effect.provideService(HostProcess.HomeDirectory, home));
        expect(result).toEqual({
          relativePath: "~/missing/file.md",
          contents: "",
          byteLength: 0,
          truncated: false,
          exists: false,
          revision: "missing",
          readOnly: true,
          outsideWorkspace: true,
        });
      }),
    );

    it.effect.skipIf(!symlinksSupported)(
      "does not mistake a dangling home symlink for an absent allowMissing file",
      () =>
        Effect.gen(function* () {
          const workspace = yield* WorkspaceFileSystem.WorkspaceFileSystem;
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const cwd = yield* makeTempDir;
          const home = yield* makeTempDir;
          yield* fs.symlink(path.join(home, "absent"), path.join(home, "dangling"));
          const error = yield* workspace
            .readFile({
              cwd,
              relativePath: "~/dangling/note.md",
              allowMissing: true,
            })
            .pipe(Effect.provideService(HostProcess.HomeDirectory, home), Effect.flip);
          expect(error._tag).toBe("WorkspaceFileSystemOperationError");
        }),
    );

    it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
      "rejects a FIFO without blocking on open",
      () =>
        Effect.gen(function* () {
          const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
          const path = yield* Path.Path;
          const cwd = yield* makeTempDir;
          const outsideDir = yield* makeTempDir;
          const fifoPath = path.join(outsideDir, "pipe");
          yield* Effect.promise(
            () =>
              new Promise<void>((resolve, reject) =>
                NodeChildProcess.execFile("mkfifo", [fifoPath], (error) =>
                  error ? reject(error) : resolve(),
                ),
              ),
          );

          const error = yield* workspaceFileSystem
            .readFile({ cwd, relativePath: fifoPath })
            .pipe(Effect.flip);

          expect(error).toBeInstanceOf(WorkspaceFileSystem.WorkspacePathNotFileError);
        }),
    );

    it.effect("refuses relative traversal to an existing outside file", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const path = yield* Path.Path;
        const root = yield* makeTempDir;
        const cwd = path.join(root, "project");
        yield* writeTextFile(cwd, "inside.md", "inside");
        yield* writeTextFile(root, "escape.md", "outside");

        const error = yield* workspaceFileSystem
          .readFile({ cwd, relativePath: "../escape.md" })
          .pipe(Effect.flip);

        expect(error).toBeInstanceOf(WorkspacePaths.WorkspacePathOutsideRootError);
        expect(error).toMatchObject({ workspaceRoot: cwd, relativePath: "../escape.md" });
      }),
    );

    // SCIENT-FORK:START — mapped host reads retain viewer authority and raw-byte revisions.
    it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
      "keeps WSL host paths read-only and marks only outside files as outside the workspace",
      () =>
        Effect.gen(function* () {
          const { mountRoot, service, underWsl } = yield* makeWslHost;
          const path = yield* Path.Path;
          const outside = yield* makeTempDir;
          const inside = path.join(mountRoot, "c/Users/me/Documents");
          yield* writeTextFile(inside, "notes.md", "# Notes\n");

          for (const relativePath of [
            "C:\\Users\\me\\Documents\\notes.md",
            "C:/Users/me/Documents/notes.md",
          ]) {
            for (const method of ["readFile", "viewFile"] as const) {
              for (const cwd of [inside, outside]) {
                const result = yield* underWsl(service[method]({ cwd, relativePath }));
                expect(result).toMatchObject({
                  relativePath,
                  contents: "# Notes\n",
                  readOnly: true,
                  revision: WorkspaceFileMutations.revisionForBytes(
                    new TextEncoder().encode("# Notes\n"),
                  ),
                });
                expect(result.outsideWorkspace === true).toBe(cwd === outside);
              }
            }
          }
        }),
    );

    it.effect("reads a large TeX file again when it changed under its open handle", () =>
      Effect.gen(function* () {
        const service = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const cwd = yield* makeTempDir;
        const relativePath = "racing.tex";
        const path = yield* Path.Path;
        const text = "a".repeat(512 * 1024) + "שלום\n";
        yield* writeTextFile(cwd, relativePath, text);
        const open = vi.mocked(NodeFSP.open);
        const original = open.getMockImplementation()!;
        let changed = false;
        open.mockImplementation(async (name, flags, mode) => {
          const handle = await original(name, flags, mode);
          if (String(name).endsWith(relativePath)) {
            const stat = handle.stat.bind(handle);
            let calls = 0;
            vi.spyOn(handle, "stat").mockImplementation(async () => {
              if (++calls === 2) {
                await NodeFSP.appendFile(path.join(cwd, relativePath), "external");
                changed = true;
              }
              return stat();
            });
          }
          return handle;
        });
        try {
          const race = yield* service.readFile({ cwd, relativePath });
          expect(changed).toBe(true);
          expect(race.truncated).toBe(false);
          expect(race.contents === text + "external").toBe(true);
        } finally {
          open.mockImplementation(original);
        }
        const fresh = yield* service.readFile({ cwd, relativePath });
        expect(fresh.truncated).toBe(false);
        expect(fresh.contents === text + "external").toBe(true);
      }),
    );

    it.effect(
      "refuses a paper or bibliography that is still being written, and shows a growing log",
      () =>
        Effect.gen(function* () {
          const service = yield* WorkspaceFileSystem.WorkspaceFileSystem;
          const cwd = yield* makeTempDir;
          yield* writeTextFile(cwd, "growing.tex", "Paper.\n");
          yield* writeTextFile(cwd, "growing.bib", "@book{a}\n");
          yield* writeTextFile(cwd, "growing.log", "Line.\n");
          const open = vi.mocked(NodeFSP.open);
          const original = open.getMockImplementation()!;
          open.mockImplementation(async (name, flags, mode) => {
            const handle = await original(name, flags, mode);
            if (/growing\.(?:tex|bib|log)$/u.test(String(name))) {
              const stat = handle.stat.bind(handle);
              // Another program writes between every look at the file.
              vi.spyOn(handle, "stat").mockImplementation(async () => {
                await NodeFSP.appendFile(String(name), "more\n");
                return stat();
              });
            }
            return handle;
          });
          try {
            for (const relativePath of ["growing.tex", "growing.bib"]) {
              const refused = yield* service.readFile({ cwd, relativePath }).pipe(Effect.flip);
              expect(refused).toMatchObject({
                _tag: "WorkspaceFileSystemOperationError",
                operation: "read",
              });
            }
            const log = yield* service.readFile({ cwd, relativePath: "growing.log" });
            expect(log.contents.startsWith("Line.\nmore\n")).toBe(true);
            // Not marked incomplete, which would close an editor's save session over a draft.
            expect(log.truncated).toBe(false);
          } finally {
            open.mockImplementation(original);
          }
          const settled = yield* service.readFile({ cwd, relativePath: "growing.tex" });
          expect(settled.truncated).toBe(false);
          expect(settled.contents.startsWith("Paper.\nmore\n")).toBe(true);
        }),
    );

    it.effect("roundtrips complete large TeX revisions and refuses a truncated prefix", () =>
      Effect.gen(function* () {
        const service = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const cwd = yield* makeTempDir;
        const relativePath = "writing.tex";
        const file = { cwd, relativePath };
        const half = 512 * 1024;
        let text = "a".repeat(half - 1) + "🙂שלום\r\n% end\n";
        yield* writeTextFile(cwd, relativePath, text);
        const first = yield* service.readFile(file);
        expect(first.truncated).toBe(false);
        for (const at of [0, half / 2, text.length - 1]) {
          const current = yield* service.readFile(file);
          expect(current.contents === text).toBe(true);
          text = text.slice(0, at) + "é" + text.slice(at);
          const result = yield* service.writeFile({
            ...file,
            contents: text,
            expectedRevision: current.revision,
            mutationId: NodeCrypto.randomUUID(),
          });
          const reopened = yield* service.readFile(file);
          expect(reopened.contents === text).toBe(true);
          expect(reopened.revision).toBe(result.revision);
        }
        const stale = yield* service
          .writeFile({
            ...file,
            contents: "wrong",
            expectedRevision: first.revision,
            mutationId: NodeCrypto.randomUUID(),
          })
          .pipe(Effect.flip);
        expect(stale).toBeDefined();
        expect((yield* service.readFile(file)).contents === text).toBe(true);
        const moved = yield* service.renameFile({
          ...file,
          destinationRelativePath: "moved.latex",
          expectedRevision: (yield* service.readFile(file)).revision,
          mutationId: NodeCrypto.randomUUID(),
        });
        const renamed = yield* service.readFile({
          cwd,
          relativePath: moved.destinationRelativePath,
        });
        expect(renamed.truncated).toBe(false);
        expect(renamed.contents === text).toBe(true);
        const tooLarge = "a".repeat(half * 2 - 1) + "🙂שלום";
        yield* writeTextFile(cwd, relativePath, tooLarge);
        const partial = yield* service.readFile(file);
        expect(partial.truncated).toBe(true);
        expect(partial.contents.length).toBe(half * 2 - 1);
        yield* service
          .writeFile({
            ...file,
            contents: partial.contents,
            expectedRevision: partial.revision,
            mutationId: NodeCrypto.randomUUID(),
          })
          .pipe(Effect.flip);
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        expect((yield* fs.readFileString(path.join(cwd, relativePath))) === tooLarge).toBe(true);
      }),
    );

    it.effect("keeps a BOM through revision-checked saves and mutation replay", () =>
      Effect.gen(function* () {
        const service = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        yield* writeTextFile(cwd, "bom.ts", "\uFEFFexport const answer = 42;\n");
        const read = yield* service.readFile({ cwd, relativePath: "bom.ts" });
        expect(read.contents).toBe("export const answer = 42;\n");
        const input = {
          cwd,
          relativePath: "bom.ts",
          contents: read.contents.replace("42", "43"),
          expectedRevision: read.revision,
          mutationId: NodeCrypto.randomUUID(),
        };
        const saved = yield* service.writeFile(input);
        // Another program drops the BOM before the retry arrives; the retry still replays.
        const written = yield* fs.readFile(path.join(cwd, "bom.ts"));
        yield* fs.writeFile(path.join(cwd, "bom.ts"), written.subarray(3));
        const replay = yield* service.writeFile(input);
        yield* fs.writeFile(path.join(cwd, "bom.ts"), written);
        const bytes = yield* fs.readFile(path.join(cwd, "bom.ts"));
        expect([...bytes]).toEqual([
          ...new TextEncoder().encode("\uFEFFexport const answer = 43;\n"),
        ]);
        expect(saved.revision).toBe(WorkspaceFileMutations.revisionForBytes(bytes));
        expect(replay).toEqual(saved);
        const alreadyPrefixed = "\uFEFFexport const answer = 44;\n";
        yield* service.writeFile({
          cwd,
          relativePath: "bom.ts",
          contents: alreadyPrefixed,
          expectedRevision: saved.revision,
        });
        // Compare bytes: decoding to a string drops a leading BOM.
        expect([...(yield* fs.readFile(path.join(cwd, "bom.ts")))]).toEqual([
          ...new TextEncoder().encode(alreadyPrefixed),
        ]);
      }),
    );
    // SCIENT-FORK:END

    // This resolves inside the project, but Windows reads `\\?\` paths as
    // written, so realpath on the raw string signed in to attacker.test.
    it.effect.each(["readFile", "viewFile"] as const)(
      "%s reads the network path it checked",
      (method) =>
        Effect.gen(function* () {
          const resources = yield* Effect.acquireRelease(
            Effect.sync(() => new DisposableStack()),
            (stack) => Effect.sync(() => stack.dispose()),
          );
          // Native settlement is covered separately; this Win32 probe must not touch its UNC root.
          const makeMutations = WorkspaceFileMutations.makeWorkspaceFileMutations;
          resources.use(
            vi
              .spyOn(WorkspaceFileMutations, "makeWorkspaceFileMutations")
              .mockImplementation((deps) =>
                makeMutations(deps).pipe(
                  Effect.map(
                    (methods) =>
                      ({
                        ...methods,
                        withSettledWorkspaceRead: (_input, read) =>
                          read(null, { currentMissing: false }),
                      }) satisfies typeof methods,
                  ),
                ),
              ),
          );
          const fs = yield* FileSystem.FileSystem;
          const workspaceFileSystem = yield* WorkspaceFileSystem.make.pipe(
            Effect.provideService(
              FileSystem.FileSystem,
              FileSystem.FileSystem.of({ ...fs, exists: () => Effect.succeed(false) }),
            ),
            Effect.provide(Layer.merge(layerKnownWorkspacesTest, NodePath.layerWin32)),
          );
          const targets: Array<string> = [];
          // Rejects without touching the filesystem, so a Windows runner never looks the share up.
          yield* workspaceFileSystem[method]({
            cwd: "\\\\?\\UNC\\nas.test\\share\\project",
            relativePath: "\\\\?\\UNC\\attacker.test\\s\\..\\..\\nas.test\\share\\project\\a.md",
          }).pipe(
            Effect.provideService(WorkspaceFileSystem.Realpath, (target) => {
              targets.push(target);
              return Promise.reject(Object.assign(new Error("ENOENT"), { code: "ENOENT" }));
            }),
            Effect.exit,
          );

          expect(targets).toEqual(["\\\\?\\UNC\\nas.test\\share\\project\\a.md"]);
        }).pipe(Effect.scoped),
    );

    it.effect("requires a known workspace and an absolute path to offer host editing", () =>
      Effect.gen(function* () {
        const service = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        const unknown = yield* fs.makeTempDirectoryScoped({ prefix: UNKNOWN_WORKSPACE_PREFIX });
        const relativePath = path.join(yield* makeTempDir, "notes.txt");
        yield* fs.writeFileString(relativePath, "draft");
        const known = yield* service.viewFile({ cwd, relativePath }, true);
        expect(known.readOnly).toBe(false);
        expect((yield* service.viewFile({ cwd: unknown, relativePath }, true)).readOnly).toBe(true);
        const climbing = { cwd, relativePath: path.relative(cwd, relativePath) };
        expect((yield* service.viewFile(climbing, true)).readOnly).toBe(true);
        yield* service
          .writeFile({ ...climbing, contents: "changed", expectedRevision: known.revision }, true)
          .pipe(Effect.flip);
        expect(yield* fs.readFileString(relativePath)).toBe("draft");
      }),
    );

    // regression: a pending draft saved as UTF-8 over a Latin-1 file, turning é (E9) into C3 A9.
    it.effect("refuses a text save over a file that is not UTF-8, up to the last check", () =>
      Effect.gen(function* () {
        const service = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        const latin1 = Uint8Array.from([0x43, 0x61, 0x66, 0xe9, 0x0a]); // "Café\n"
        const revision = `sha256:${NodeCrypto.createHash("sha256").update(latin1).digest("hex")}`;
        const file = path.join(cwd, "latin1.css");
        yield* fs.writeFile(file, latin1);
        const save = (input: { relativePath: string; expectedRevision?: string }, host = false) =>
          service.writeFile({ cwd, contents: "Café\n", ...input }, host).pipe(Effect.flip);

        // The editor's save, and the conflict's overwrite against the revision it was shown.
        expect(
          yield* save({ relativePath: "latin1.css", expectedRevision: revision }),
        ).toBeInstanceOf(WorkspaceFileSystem.WorkspaceBinaryFileError);
        // Host editing of an outside file.
        const outside = path.join(yield* makeTempDir, "latin1.css");
        yield* fs.writeFile(outside, latin1);
        expect(
          yield* save({ relativePath: outside, expectedRevision: revision }, true),
        ).toBeInstanceOf(WorkspaceFileSystem.WorkspaceBinaryFileError);
        expect(Uint8Array.from(yield* fs.readFile(file))).toEqual(latin1);
        expect(Uint8Array.from(yield* fs.readFile(outside))).toEqual(latin1);

        // Another program writes Latin-1 just after the save's first look found UTF-8:
        // the check on the bytes being replaced still refuses.
        const raced = path.join(cwd, "raced.css");
        yield* fs.writeFile(raced, new TextEncoder().encode("Cafe\n"));
        const racedPaths = new Set([raced, yield* fs.realPath(raced)]);
        const open = vi.mocked(NodeFSP.open);
        const actualOpen = open.getMockImplementation()!;
        let swapped = false;
        open.mockImplementation(async (...args: Parameters<typeof NodeFSP.open>) => {
          const handle = await actualOpen(...args);
          if (swapped || !racedPaths.has(String(args[0]))) return handle;
          const stat = handle.stat.bind(handle);
          const close = handle.close.bind(handle);
          let inspected = false;
          handle.stat = ((options?: { bigint?: boolean }) => {
            inspected = true;
            return stat(options as never);
          }) as typeof handle.stat;
          handle.close = async () => {
            await close();
            if (inspected && !swapped) {
              swapped = true;
              await NodeFSP.writeFile(raced, latin1);
            }
          };
          return handle;
        });
        const racedSave = yield* service
          .writeFile({
            cwd,
            relativePath: "raced.css",
            expectedRevision: `sha256:${NodeCrypto.createHash("sha256").update("Cafe\n").digest("hex")}`,
            contents: "Café\n",
          })
          .pipe(
            Effect.result,
            Effect.ensuring(Effect.sync(() => open.mockImplementation(actualOpen))),
          );
        expect(swapped).toBe(true);
        expect(racedSave._tag).toBe("Failure");
        expect(Uint8Array.from(yield* fs.readFile(raced))).toEqual(latin1);
      }),
    );

    it.effect("keeps unguarded plan saves while protecting revision-checked editor saves", () =>
      Effect.gen(function* () {
        const service = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        for (const bytes of [
          Uint8Array.of(0x43, 0x61, 0x66, 0xe9),
          Uint8Array.of(0x6e, 0, 0x6f, 0),
          new Uint8Array(1_048_577).fill(0x61),
        ]) {
          const file = path.join(cwd, "plan.md");
          const input = { cwd, relativePath: "plan.md", contents: "# Plan\n" };
          yield* fs.writeFile(file, bytes);
          const expectedRevision = `sha256:${NodeCrypto.createHash("sha256").update(bytes).digest("hex")}`;
          const refused = yield* service
            .writeFile({ ...input, expectedRevision })
            .pipe(Effect.flip);
          expect(refused).toBeInstanceOf(WorkspaceFileSystem.WorkspaceBinaryFileError);
          expect(Buffer.from(yield* fs.readFile(file)).equals(bytes)).toBe(true);
          yield* service.writeFile(input);
          expect(yield* fs.readFileString(file)).toBe(input.contents);
        }
      }),
    );

    // Explicit creates must still refuse an intervening file.
    it.effect("creates a new file exclusively, never replacing one that appeared meanwhile", () =>
      Effect.gen(function* () {
        const service = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        const latin1 = Uint8Array.from([0x43, 0x61, 0x66, 0xe9, 0x0a]); // "Café\n"
        const target = path.join(cwd, "plan.md");
        const open = vi.mocked(NodeFSP.open);
        const actualOpen = open.getMockImplementation()!;
        let created = false;
        open.mockImplementation(async (...args: Parameters<typeof NodeFSP.open>) => {
          const handle = await actualOpen(...args);
          // Another program creates the file as the save's temporary file opens.
          if (!created && args[1] === "wx" && String(args[0]).includes("plan.md")) {
            created = true;
            await NodeFSP.writeFile(target, latin1);
          }
          return handle;
        });
        const saved = yield* service
          .writeFile({ cwd, relativePath: "plan.md", createOnly: true, contents: "# Plan\n" })
          .pipe(
            Effect.flip,
            Effect.ensuring(Effect.sync(() => open.mockImplementation(actualOpen))),
          );
        expect(created).toBe(true);
        expect(saved).toBeInstanceOf(WorkspaceFileSystem.WorkspaceFileExistsError);
        expect(Uint8Array.from(yield* fs.readFile(target))).toEqual(latin1);
      }),
    );

    // Without host editing, every spelling of an external path is read-only.
    it.effect("reads an outside file read-only through a path that climbs out of the root", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        const outsideDir = yield* makeTempDir;
        yield* writeTextFile(outsideDir, "review-notes.md", "# Notes\n");
        const absolutePath = path.join(outsideDir, "review-notes.md");
        const climbingPath = path.relative(cwd, absolutePath);
        expect(climbingPath.startsWith("..")).toBe(true);

        const byAbsolutePath = yield* workspaceFileSystem.viewFile({
          cwd,
          relativePath: absolutePath,
        });
        const byClimbingPath = yield* workspaceFileSystem.viewFile({
          cwd,
          relativePath: climbingPath,
        });

        expect(byClimbingPath).toEqual({ ...byAbsolutePath, relativePath: climbingPath });
        expect(byClimbingPath).toMatchObject({ contents: "# Notes\n", readOnly: true });
      }),
    );

    it.effect.skipIf(!symlinksSupported)(
      "reads a symlink that leads out of the root as its target, read-only",
      () =>
        Effect.gen(function* () {
          const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const cwd = yield* makeTempDir;
          const outsideDir = yield* makeTempDir;
          yield* writeTextFile(outsideDir, "notes.txt", "outside\n");
          const absolutePath = path.join(outsideDir, "notes.txt");
          yield* fileSystem.symlink(absolutePath, path.join(cwd, "linked-notes.txt"));

          const byAbsolutePath = yield* workspaceFileSystem.viewFile({
            cwd,
            relativePath: absolutePath,
          });
          const bySymlink = yield* workspaceFileSystem.viewFile({
            cwd,
            relativePath: "linked-notes.txt",
          });

          expect(bySymlink).toEqual({ ...byAbsolutePath, relativePath: "linked-notes.txt" });
          expect(bySymlink).toMatchObject({ contents: "outside\n", readOnly: true });
        }),
    );
  });

  describe("watchFile", () => {
    it.effect("emits a coalesced hint only when the selected file changes", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const cwd = yield* makeTempDir;
        yield* writeTextFile(cwd, "analysis.m", "answer = 1;\n");
        yield* writeTextFile(cwd, "notes.txt", "unchanged\n");

        const event = yield* awaitWatchHint(
          {
            hint: "The hint for analysis.m",
            reported: "analysis.m",
            reports: watchReceipts.reports,
            directory: cwd,
          },
          workspaceFileSystem.watchFile({ cwd, relativePath: "analysis.m" }).pipe(
            Stream.tap((event) =>
              event._tag === "watch-ready"
                ? Effect.gen(function* () {
                    yield* syncNativeWatch(watchReceipts.reports, cwd);
                    yield* writeTextFile(cwd, "notes.txt", "unrelated\n");
                    yield* writeTextFile(cwd, "analysis.m", "answer = 2;\n");
                  })
                : Effect.void,
            ),
            Stream.filter((event) => event._tag === "file-changed"),
            Stream.runHead,
          ),
        );

        expect(event).toEqual(Option.some({ _tag: "file-changed", relativePath: "analysis.m" }));
      }),
    );

    it.effect("continues watching across deletion and recreation", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        const absolutePath = path.join(cwd, "analysis.m");
        yield* writeTextFile(cwd, "analysis.m", "answer = 1;\n");
        let observedChanges = 0;

        const events = yield* awaitWatchHint(
          {
            hint: "The hints for deleting and recreating analysis.m",
            reported: "analysis.m",
            reports: watchReceipts.reports,
            directory: cwd,
          },
          workspaceFileSystem.watchFile({ cwd, relativePath: "analysis.m" }).pipe(
            Stream.tap((event) => {
              if (event._tag === "watch-ready")
                return syncNativeWatch(watchReceipts.reports, cwd).pipe(
                  Effect.andThen(fileSystem.remove(absolutePath)),
                );
              observedChanges += 1;
              return observedChanges === 1
                ? writeTextFile(cwd, "analysis.m", "answer = 2;\n")
                : Effect.void;
            }),
            Stream.filter((event) => event._tag === "file-changed"),
            Stream.take(2),
            Stream.runCollect,
          ),
        );

        expect([...events]).toEqual([
          { _tag: "file-changed", relativePath: "analysis.m" },
          { _tag: "file-changed", relativePath: "analysis.m" },
        ]);
        expect(yield* fileSystem.readFileString(absolutePath)).toBe("answer = 2;\n");
      }),
    );

    it.effect("finds its file again after the folder is deleted and comes back", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        const relativePath = "paper/main.tex";
        yield* writeTextFile(cwd, relativePath, "first\n");
        let step = 0;

        yield* workspaceFileSystem.watchFile({ cwd, relativePath }).pipe(
          Stream.tap((event) => {
            if (step === 0 && event._tag === "watch-ready") {
              step = 1;
              return fileSystem.remove(path.join(cwd, "paper"), { recursive: true });
            }
            if (step === 1 && event._tag === "file-changed") {
              step = 2;
              return writeTextFile(cwd, relativePath, "back\n");
            }
            if (step === 2 && event._tag === "watch-ready") step = 3;
            else if (step === 3 && event._tag === "file-changed") {
              step = 4;
              return writeTextFile(cwd, relativePath, "edited after coming back\n");
            } else if (step === 4 && event._tag === "file-changed") step = 5;
            return Effect.void;
          }),
          Stream.takeUntil(() => step === 5),
          Stream.runDrain,
        );

        expect(step).toBe(5);
      }),
    );

    it.effect("watches files outside the workspace however the path is spelled", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        const outsideDir = yield* makeTempDir;
        yield* writeTextFile(outsideDir, "analysis.m", "answer = 1;\n");
        const absolutePath = path.join(outsideDir, "analysis.m");
        const spellings = [absolutePath, path.relative(cwd, absolutePath)];
        if (symlinksSupported) {
          yield* fileSystem.symlink(absolutePath, path.join(cwd, "analysis.m"));
          spellings.push("analysis.m");
        }

        for (const [index, relativePath] of spellings.entries()) {
          const event = yield* awaitWatchHint(
            {
              hint: `The hint for ${relativePath}`,
              reported: "analysis.m",
              reports: watchReceipts.reports,
              directory: outsideDir,
            },
            workspaceFileSystem.watchFile({ cwd, relativePath }).pipe(
              Stream.tap((event) =>
                event._tag === "watch-ready"
                  ? syncNativeWatch(watchReceipts.reports, outsideDir).pipe(
                      Effect.andThen(
                        writeTextFile(outsideDir, "analysis.m", `answer = ${index + 2};\n`),
                      ),
                    )
                  : Effect.void,
              ),
              Stream.filter((event) => event._tag === "file-changed"),
              Stream.runHead,
            ),
          );

          expect(event).toEqual(Option.some({ _tag: "file-changed", relativePath }));
        }
      }),
    );
  });

  describe("writeFile", () => {
    it.effect("creates exclusively and refuses to replace an existing file", () =>
      Effect.gen(function* () {
        const api = yield* WorkspaceFileSystem.WorkspaceFileSystem,
          fs = yield* FileSystem.FileSystem,
          path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        const result = yield* api
          .writeFile({
            cwd,
            relativePath: "nested/main.tex",
            contents: "A",
            createOnly: true,
            mutationId: "create",
          })
          .pipe(Effect.result);
        expect(result._tag).toBe("Success");
        expect(yield* fs.readFileString(path.join(cwd, "nested/main.tex"))).toBe("A");
        const refused = yield* api
          .writeFile({
            cwd,
            relativePath: "nested/main.tex",
            contents: "B",
            createOnly: true,
            mutationId: "other",
          })
          .pipe(Effect.result);
        expect(refused._tag).toBe("Failure");
        if (refused._tag === "Failure")
          expect(refused.failure).toMatchObject({ _tag: "WorkspaceFileExistsError" });
        expect(yield* fs.readFileString(path.join(cwd, "nested/main.tex"))).toBe("A");
      }),
    );
    // Stands in for T3's test of the same name. Scient's saves write a temporary file and rename
    // it, and own their workspace meanwhile, so the other saves here are in another workspace.
    it.effect("lets a client leave while the disk hangs, and keeps the next save waiting", () =>
      Effect.gen(function* () {
        const service = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        const otherWorkspace = yield* makeTempDir;
        const file = path.join(cwd, "notes.md");
        yield* writeTextFile(cwd, "notes.md", "one\n");
        yield* writeTextFile(otherWorkspace, "other.md", "one\n");
        const save = (contents: string) =>
          service.writeFile({
            cwd,
            relativePath: "notes.md",
            contents,
            ifRevisions: [fileContentRevision("one\n")],
          });

        const open = vi.mocked(NodeFSP.open);
        const actualOpen = open.getMockImplementation()!;
        const hung = Promise.withResolvers<void>();
        const disk = Promise.withResolvers<void>();
        let temporaries = 0;
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            open.mockImplementation(async (...args: Parameters<typeof NodeFSP.open>) => {
              const temporary = args[1] === "wx" && String(args[0]).includes("notes.md");
              if (temporary && ++temporaries === 1) {
                hung.resolve();
                await disk.promise;
              }
              return actualOpen(...args);
            });
          }),
          () =>
            Effect.sync(() => {
              disk.resolve();
              open.mockImplementation(actualOpen);
            }),
        );

        const first = yield* Effect.forkChild(save("first\n"));
        yield* Effect.promise(() => hung.promise);
        // Returns although the disk still hangs, and the save it left behind goes on.
        yield* Fiber.interrupt(first);
        const next = yield* Effect.forkChild(Effect.flip(save("next\n")));
        // Two whole saves elsewhere take longer than the way to the disk that `next` has.
        for (const contents of ["two\n", "three\n"]) {
          yield* service.writeFile({ cwd: otherWorkspace, relativePath: "other.md", contents });
        }
        expect(next.pollUnsafe()).toBeUndefined();
        expect(temporaries).toBe(1);
        expect(yield* fs.readFileString(file)).toBe("one\n");

        disk.resolve();
        expect((yield* Fiber.join(next))._tag).toBe("WorkspaceFileChangedError");
        expect(yield* fs.readFileString(file)).toBe("first\n");
      }),
    );

    it.effect("rejects absolute and escaping targets without creating an outside file", () =>
      Effect.gen(function* () {
        const api = yield* WorkspaceFileSystem.WorkspaceFileSystem,
          fs = yield* FileSystem.FileSystem,
          path = yield* Path.Path;
        const cwd = yield* makeTempDir,
          outside = yield* makeTempDir;
        const absolute = yield* api
          .writeFile({ cwd, relativePath: path.join(outside, "main.tex"), contents: "C" })
          .pipe(Effect.result);
        expect(absolute._tag).toBe("Failure");
        const escaping = yield* api
          .writeFile({ cwd, relativePath: "../escape.tex", contents: "C" })
          .pipe(Effect.result);
        expect(escaping._tag).toBe("Failure");
        expect(yield* fs.exists(path.join(outside, "main.tex"))).toBe(false);
      }),
    );
  });

  describe("renameFile", () => {
    it.effect.each(
      (["root", "parent"] as const).map((aliasKind) => ({
        caseTitle: `serializes saves and renames through a ${aliasKind} alias`,
        aliasKind,
      })),
    )("$caseTitle", ({ aliasKind }) =>
      Effect.gen(function* () {
        if ((yield* HostProcess.Platform) === "win32") return;
        const api = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const temporaryRoot = yield* makeTempDir;
        const cwd = yield* fileSystem.realPath(temporaryRoot);
        const actualRoot = path.join(cwd, "actual");
        const aliasRoot = path.join(cwd, "alias");
        yield* fileSystem.makeDirectory(actualRoot);
        yield* fileSystem.symlink(actualRoot, aliasRoot);

        for (let round = 0; round < 3; round += 1) {
          const relativePath = `${round}.md`;
          const destinationRelativePath = `${round}-renamed.md`;
          const baseline = yield* api.writeFile({
            cwd: actualRoot,
            relativePath,
            contents: "before",
          });
          const [edit, rename] = yield* Effect.all(
            [
              api
                .writeFile({
                  cwd: actualRoot,
                  relativePath,
                  contents: "edited 😀",
                  expectedRevision: baseline.revision,
                })
                .pipe(Effect.result),
              api
                .renameFile({
                  cwd: aliasKind === "root" ? aliasRoot : cwd,
                  relativePath: aliasKind === "root" ? relativePath : `alias/${relativePath}`,
                  destinationRelativePath:
                    aliasKind === "root"
                      ? destinationRelativePath
                      : `alias/${destinationRelativePath}`,
                  expectedRevision: baseline.revision,
                })
                .pipe(Effect.result),
            ],
            { concurrency: 2 },
          );

          expect([edit, rename].filter((result) => result._tag === "Success")).toHaveLength(1);
          if (edit._tag === "Success") {
            const saved = yield* api.readFile({ cwd: actualRoot, relativePath });
            expect(saved.contents).toBe("edited 😀");
            expect(saved.revision).toBe(edit.success.revision);
            expect(yield* fileSystem.exists(path.join(actualRoot, destinationRelativePath))).toBe(
              false,
            );
          } else {
            expect(rename._tag).toBe("Success");
            const moved = yield* api.readFile({
              cwd: actualRoot,
              relativePath: destinationRelativePath,
            });
            expect(moved.contents).toBe("before");
            expect(moved.revision).toBe(baseline.revision);
            expect(yield* fileSystem.exists(path.join(actualRoot, relativePath))).toBe(false);
          }
        }
      }),
    );

    it.effect("rejects a rename onto the same canonical file through an alias", () =>
      Effect.gen(function* () {
        if ((yield* HostProcess.Platform) === "win32") return;
        const api = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        yield* writeTextFile(cwd, "actual/source.md", "unchanged");
        yield* fileSystem.symlink(path.join(cwd, "actual"), path.join(cwd, "alias"));
        const baseline = yield* api.readFile({ cwd, relativePath: "actual/source.md" });
        const error = yield* api
          .renameFile({
            cwd,
            relativePath: "actual/source.md",
            destinationRelativePath: "alias/source.md",
            expectedRevision: baseline.revision,
          })
          .pipe(Effect.flip);
        expect(error).toBeInstanceOf(WorkspaceFileSystem.WorkspaceFileExistsError);
        expect((yield* api.readFile({ cwd, relativePath: "actual/source.md" })).contents).toBe(
          "unchanged",
        );
      }),
    );

    it.effect("renames only the expected revision and never replaces a destination", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        yield* writeTextFile(cwd, "notes/draft.md", "# Draft\n");
        const opened = yield* workspaceFileSystem.readFile({
          cwd,
          relativePath: "notes/draft.md",
        });

        const renamed = yield* workspaceFileSystem.renameFile({
          cwd,
          relativePath: "notes/draft.md",
          destinationRelativePath: "papers/final.md",
          expectedRevision: opened.revision,
        });
        expect(renamed).toEqual({
          relativePath: "notes/draft.md",
          destinationRelativePath: "papers/final.md",
          revision: opened.revision,
        });
        expect(yield* fileSystem.readFileString(path.join(cwd, "papers/final.md"))).toBe(
          "# Draft\n",
        );
        expect(
          yield* fileSystem.stat(path.join(cwd, "notes/draft.md")).pipe(
            Effect.as(true),
            Effect.orElseSucceed(() => false),
          ),
        ).toBe(false);

        yield* writeTextFile(cwd, "notes/second.md", "# Second\n");
        const second = yield* workspaceFileSystem.readFile({
          cwd,
          relativePath: "notes/second.md",
        });
        const collision = yield* workspaceFileSystem
          .renameFile({
            cwd,
            relativePath: "notes/second.md",
            destinationRelativePath: "papers/final.md",
            expectedRevision: second.revision,
          })
          .pipe(Effect.flip);
        expect(collision).toBeInstanceOf(WorkspaceFileSystem.WorkspaceFileExistsError);
        expect(yield* fileSystem.readFileString(path.join(cwd, "notes/second.md"))).toBe(
          "# Second\n",
        );
        expect(yield* fileSystem.readFileString(path.join(cwd, "papers/final.md"))).toBe(
          "# Draft\n",
        );
      }),
    );

    it.effect("refuses a rename after an external content change", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        yield* writeTextFile(cwd, "draft.md", "# One\n");
        const opened = yield* workspaceFileSystem.readFile({ cwd, relativePath: "draft.md" });
        yield* fileSystem.writeFileString(path.join(cwd, "draft.md"), "# Two\n");

        const error = yield* workspaceFileSystem
          .renameFile({
            cwd,
            relativePath: "draft.md",
            destinationRelativePath: "final.md",
            expectedRevision: opened.revision,
          })
          .pipe(Effect.flip);

        expect(error).toBeInstanceOf(WorkspaceFileSystem.WorkspaceFileRevisionConflictError);
        expect(yield* fileSystem.readFileString(path.join(cwd, "draft.md"))).toBe("# Two\n");
        expect(
          yield* fileSystem.stat(path.join(cwd, "final.md")).pipe(
            Effect.as(true),
            Effect.orElseSucceed(() => false),
          ),
        ).toBe(false);
      }),
    );

    it.effect("renames a file it cannot read whole without a revision, never replacing", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        const bytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0, 1, 2, 3]);
        yield* fileSystem.writeFile(path.join(cwd, "figure.pdf"), bytes);
        yield* writeTextFile(cwd, "taken.pdf", "keep");

        const refused = yield* workspaceFileSystem
          .renameFile({ cwd, relativePath: "figure.pdf", destinationRelativePath: "taken.pdf" })
          .pipe(Effect.flip);
        expect(refused).toBeInstanceOf(WorkspaceFileSystem.WorkspaceFileExistsError);
        expect(yield* fileSystem.readFileString(path.join(cwd, "taken.pdf"))).toBe("keep");

        const renamed = yield* workspaceFileSystem.renameFile({
          cwd,
          relativePath: "figure.pdf",
          destinationRelativePath: "figures/final.pdf",
        });
        expect(renamed.destinationRelativePath).toBe("figures/final.pdf");
        expect(renamed.revision).toMatch(/^sha256:/u);
        expect([...(yield* fileSystem.readFile(path.join(cwd, "figures/final.pdf")))]).toEqual([
          ...bytes,
        ]);
        expect(
          yield* fileSystem.stat(path.join(cwd, "figure.pdf")).pipe(
            Effect.as(true),
            Effect.orElseSucceed(() => false),
          ),
        ).toBe(false);
      }),
    );

    it.effect("renames a truncated text file without a revision, reporting its leading bytes", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        const contents = "x".repeat(1024 * 1024 + 4096);
        yield* writeTextFile(cwd, "big.log", contents);
        const opened = yield* workspaceFileSystem.readFile({ cwd, relativePath: "big.log" });
        expect(opened.truncated).toBe(true);

        const renamed = yield* workspaceFileSystem.renameFile({
          cwd,
          relativePath: "big.log",
          destinationRelativePath: "big-renamed.log",
        });
        const leading = new TextEncoder().encode(contents).subarray(0, 1024 * 1024);
        expect(renamed.revision).toBe(
          `sha256:${NodeCrypto.createHash("sha256").update(leading).digest("hex")}`,
        );
        expect(renamed.revision).toBe(opened.revision);
        expect(yield* fileSystem.readFileString(path.join(cwd, "big-renamed.log"))).toBe(contents);
      }),
    );

    it.effect("allows only one concurrent rename of the same source", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        yield* writeTextFile(cwd, "draft.md", "# Draft\n");
        const opened = yield* workspaceFileSystem.readFile({ cwd, relativePath: "draft.md" });

        const results = yield* Effect.all(
          [
            workspaceFileSystem
              .renameFile({
                cwd,
                relativePath: "draft.md",
                destinationRelativePath: "final-a.md",
                expectedRevision: opened.revision,
              })
              .pipe(Effect.result),
            workspaceFileSystem
              .renameFile({
                cwd,
                relativePath: "draft.md",
                destinationRelativePath: "final-b.md",
                expectedRevision: opened.revision,
              })
              .pipe(Effect.result),
          ],
          { concurrency: 2 },
        );

        expect(results.filter((result) => result._tag === "Success")).toHaveLength(1);
        const existingDestinations: string[] = [];
        for (const relativePath of ["final-a.md", "final-b.md"]) {
          const exists = yield* fileSystem.stat(path.join(cwd, relativePath)).pipe(
            Effect.as(true),
            Effect.orElseSucceed(() => false),
          );
          if (exists) existingDestinations.push(relativePath);
        }
        expect(existingDestinations).toHaveLength(1);
        expect(yield* fileSystem.readFileString(path.join(cwd, existingDestinations[0]!))).toBe(
          "# Draft\n",
        );
        expect(
          yield* fileSystem.stat(path.join(cwd, "draft.md")).pipe(
            Effect.as(true),
            Effect.orElseSucceed(() => false),
          ),
        ).toBe(false);
      }),
    );
  });
  describe("deleteFile", () => {
    it.effect("deletes only the revision the client read", () =>
      Effect.gen(function* () {
        const api = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        yield* writeTextFile(cwd, "notes/draft.tex", "first");
        const opened = yield* api.readFile({ cwd, relativePath: "notes/draft.tex" });
        yield* writeTextFile(cwd, "notes/draft.tex", "edited elsewhere");

        const error = yield* api
          .deleteFile({ cwd, relativePath: "notes/draft.tex", expectedRevision: opened.revision })
          .pipe(Effect.flip);
        expect(error).toBeInstanceOf(WorkspaceFileSystem.WorkspaceFileRevisionConflictError);
        expect(yield* fileSystem.readFileString(path.join(cwd, "notes/draft.tex"))).toBe(
          "edited elsewhere",
        );

        const current = yield* api.readFile({ cwd, relativePath: "notes/draft.tex" });
        const deleted = yield* api.deleteFile({
          cwd,
          relativePath: "notes/draft.tex",
          expectedRevision: current.revision,
        });
        expect(deleted).toEqual({ relativePath: "notes/draft.tex" });
        expect(yield* fileSystem.exists(path.join(cwd, "notes/draft.tex"))).toBe(false);
        // Folders stay unless asked for.
        expect(yield* fileSystem.exists(path.join(cwd, "notes"))).toBe(true);
      }),
    );

    it.effect("removes the folders a file leaves empty, never the root or a folder in use", () =>
      Effect.gen(function* () {
        const api = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        yield* writeTextFile(cwd, "thesis/chapters/introduction.tex", "intro");
        yield* writeTextFile(cwd, "thesis/main.tex", "main");
        yield* writeTextFile(cwd, "only/deep/file.tex", "alone");

        const intro = yield* api.readFile({
          cwd,
          relativePath: "thesis/chapters/introduction.tex",
        });
        yield* api.deleteFile({
          cwd,
          relativePath: "thesis/chapters/introduction.tex",
          expectedRevision: intro.revision,
          removeEmptyFolders: true,
        });
        expect(yield* fileSystem.exists(path.join(cwd, "thesis/chapters"))).toBe(false);
        expect(yield* fileSystem.readFileString(path.join(cwd, "thesis/main.tex"))).toBe("main");

        const alone = yield* api.readFile({ cwd, relativePath: "only/deep/file.tex" });
        yield* api.deleteFile({
          cwd,
          relativePath: "only/deep/file.tex",
          expectedRevision: alone.revision,
          removeEmptyFolders: true,
        });
        expect(yield* fileSystem.exists(path.join(cwd, "only"))).toBe(false);
        expect(yield* fileSystem.exists(cwd)).toBe(true);
      }),
    );

    it.effect("refuses a folder or a link", () =>
      Effect.gen(function* () {
        if ((yield* HostProcess.Platform) === "win32") return;
        const api = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        yield* writeTextFile(cwd, "target.tex", "kept");
        const target = yield* api.readFile({ cwd, relativePath: "target.tex" });
        yield* fileSystem.symlink(path.join(cwd, "target.tex"), path.join(cwd, "link.tex"));

        const viaLink = yield* api
          .deleteFile({ cwd, relativePath: "link.tex", expectedRevision: target.revision })
          .pipe(Effect.result);
        expect(viaLink._tag).toBe("Failure");
        expect(yield* fileSystem.readFileString(path.join(cwd, "target.tex"))).toBe("kept");

        yield* fileSystem.makeDirectory(path.join(cwd, "folder"));
        const folder = yield* api
          .deleteFile({ cwd, relativePath: "folder", expectedRevision: target.revision })
          .pipe(Effect.result);
        expect(folder._tag).toBe("Failure");
        expect(yield* fileSystem.exists(path.join(cwd, "folder"))).toBe(true);
      }),
    );
  });
});
