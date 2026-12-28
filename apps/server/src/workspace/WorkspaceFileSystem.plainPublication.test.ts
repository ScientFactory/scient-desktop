import * as HostProcess from "@t3tools/shared/HostProcess";
// oxlint-disable effecttsgo/node-builtin-import -- reason not recorded before the move to Oxlint
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { describe, expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import {
  fileMutationFixture,
  filePublicationHelperWithout,
} from "../scient/workspace/fileExchange.testkit.ts";
import { bytesRevision, plainTemporaryName } from "../scient/workspace/RetainedFileMutation.ts";

/**
 * Faults for a save: `refuse` answers the rename, `partial` fails a write through the file,
 * `before` runs once ahead of a step, and `mount` is a folder's second path, as a bind mount
 * would give it.
 */
const faults = vi.hoisted(() => ({
  refuse: null as (() => Promise<NodeJS.ErrnoException>) | null,
  partial: false,
  before: null as { step: "write" | "rename" | "link"; run: () => Promise<unknown> } | null,
  mount: null as { path: string; folder: string } | null,
}));
vi.mock("node:fs/promises", async (original) => {
  const actual = await original<typeof NodeFSP>();
  const reach = async (step: "write" | "rename" | "link", path: unknown) => {
    const { before } = faults;
    if (before?.step !== step || !String(path).endsWith(".scient-tmp")) return;
    faults.before = null;
    await before.run();
  };
  const lstat = ((path: string, ...rest: []) =>
    actual.lstat(
      path === faults.mount?.path ? faults.mount.folder : path,
      ...rest,
    )) as typeof actual.lstat;
  const link: typeof actual.link = async (from, to) => {
    if (faults.before?.step === "link" && String(from).endsWith(".scient-tmp")) {
      await reach("link", from);
      throw Object.assign(new Error("No hard links"), { code: "ENOTSUP" });
    }
    return actual.link(from, to);
  };
  const rename: typeof actual.rename = async (from, to) => {
    await reach("rename", from);
    if (faults.refuse && String(from).endsWith(".scient-tmp")) throw await faults.refuse();
    return actual.rename(from, to);
  };
  const open = (async (...args: Parameters<typeof actual.open>) => {
    await reach("write", args[0]);
    const handle = await actual.open(...args);
    if (!faults.partial || typeof args[1] !== "number") return handle;
    const write = handle.write.bind(handle) as (...args: unknown[]) => Promise<unknown>;
    handle.write = (async (bytes: Uint8Array, ...rest: unknown[]) => {
      if (!faults.partial) return write(bytes, ...rest);
      faults.partial = false;
      await write(bytes, 0, 2, 0);
      throw Object.assign(new Error("disk"), { code: "EIO" });
    }) as typeof handle.write;
    return handle;
  }) as typeof actual.open;
  const mock = { ...actual, link, rename, open, lstat };
  return { ...mock, default: mock };
});
const held = async () => Object.assign(new Error("held"), { code: "EBUSY" });

const revision = (text: string) => bytesRevision(Buffer.from(text));
const leftovers = async (directory: string) =>
  (await NodeFSP.readdir(directory)).filter((name) => name.endsWith(".scient-tmp"));
const posix = HostProcess.Platform.defaultValue() !== "win32";

/**
 * Plain publication in each way a host reaches it: a fully native helper, the Windows helper
 * (no shared leases, no one-step replace or create), a native host whose volume cannot
 * publish in one step, and no helper at all. Where no helper can be compiled every mode runs without one.
 */
const modes = [
  ["a helper that could publish natively", async (helper: string) => helper],
  [
    "a Windows-like helper",
    (helper: string) =>
      filePublicationHelperWithout(helper, [
        "sharedPublicationLease",
        "atomicExchange",
        "atomicCreateMetadata",
        "atomicPublicationMetadata",
      ]),
  ],
  [
    "a native helper without one-step publication",
    (helper: string) =>
      filePublicationHelperWithout(helper, [
        "atomicExchange",
        "atomicCreateMetadata",
        "atomicPublicationMetadata",
      ]),
  ],
  ["no helper", async () => undefined],
] as const;

describe.each(modes)("plain publication with %s", (_name, wrap) => {
  const plain = (body: Parameters<typeof fileMutationFixture>[0]) =>
    fileMutationFixture(body, {}, null, wrap);

  it.live("keeps a large file's read revision through rename and receipt replay", () =>
    plain(async (h) => {
      const contents = "x".repeat(1024 * 1024 + 4096);
      await NodeFSP.writeFile(NodePath.join(h.cwd, "big.log"), contents);
      const opened = await h.settledRead("big.log");
      expect(opened.truncated).toBe(true);
      const intent = {
        cwd: h.cwd,
        relativePath: "big.log",
        destinationRelativePath: "big-renamed.log",
        mutationId: "large-file-rename",
      };
      const renamed = await h.run(h.methods.renameFile(intent));
      expect(renamed.revision).toBe(opened.revision);
      expect(await h.run(h.methods.renameFile(intent))).toEqual(renamed);
      expect(await NodeFSP.readFile(NodePath.join(h.cwd, "big-renamed.log"), "utf8")).toBe(
        contents,
      );
      await expect(NodeFSP.stat(NodePath.join(h.cwd, "big.log"))).rejects.toMatchObject({
        code: "ENOENT",
      });
    }),
  );

  it.live("saves changed bytes, keeps permissions and leaves no temporary file", () =>
    plain(async (h) => {
      const target = NodePath.join(h.cwd, "main.tex");
      await NodeFSP.writeFile(target, "A");
      await NodeFSP.chmod(target, 0o664);
      const saved = await h.run(
        h.methods.writeFile({
          cwd: h.cwd,
          relativePath: "main.tex",
          contents: "C",
          expectedRevision: revision("A"),
        }),
      );
      expect(saved).toMatchObject({ relativePath: "main.tex", revision: revision("C") });
      expect(await NodeFSP.readFile(target, "utf8")).toBe("C");
      if (posix) expect((await NodeFSP.stat(target)).mode & 0o777).toBe(0o664);
      expect(await leftovers(h.cwd)).toEqual([]);
      expect(await h.settledRead("main.tex")).toMatchObject({ contents: "C" });
    }),
  );

  // macOS and Windows count a name's characters, Linux its UTF-8 bytes; each limit is 255.
  it.live.each(["a".repeat(251) + ".tex", "論".repeat(85)])(
    "saves a file whose name is as long as the system allows",
    (name) =>
      plain(async (h) => {
        await NodeFSP.writeFile(NodePath.join(h.cwd, name), "A");
        await h.run(
          h.methods.writeFile({
            cwd: h.cwd,
            relativePath: name,
            contents: "C",
            expectedRevision: revision("A"),
          }),
        );
        expect(await NodeFSP.readFile(NodePath.join(h.cwd, name), "utf8")).toBe("C");
        expect(await leftovers(h.cwd)).toEqual([]);
      }),
  );

  it.live("removes temporary files a killed save left, keeping their text, and nothing else", () =>
    plain(async (h) => {
      const long = "論".repeat(85);
      const uuid = "0f8fad5b-d9cb-469f-a165-70867728950e";
      const other = "1f8fad5b-d9cb-469f-a165-70867728950e";
      const kept = [
        `.other.tex.${uuid}.scient-tmp`,
        `.main.tex.${uuid}.scient-tmp.bak`,
        `.main.tex.not-a-uuid.scient-tmp`,
        `.main.tex.${other.toUpperCase()}.scient-tmp`,
      ];
      const unsaved = `.main.tex.${uuid.replace("0f8f", "3f8f")}.scient-tmp`;
      // Two long names that share their first 206 characters, and a save that may still be running.
      const sibling = long.slice(0, -1) + "x";
      const recent = `.main.tex.${uuid.replace("0f8f", "4f8f")}.scient-tmp`;
      kept.push(plainTemporaryName(sibling), recent);
      const stale = [`.main.tex.${uuid}.scient-tmp`, plainTemporaryName(long), unsaved];
      for (const name of ["main.tex", long, ...kept, ...stale])
        await NodeFSP.writeFile(NodePath.join(h.cwd, name), "A");
      await NodeFSP.writeFile(NodePath.join(h.cwd, unsaved), "text the save never placed");
      const written = (await NodeFSP.stat(NodePath.join(h.cwd, "main.tex"))).mtimeMs;
      const hourEarlier = (written - 60 * 60_000) / 1000;
      for (const name of [...kept, ...stale])
        if (name !== recent)
          await NodeFSP.utimes(NodePath.join(h.cwd, name), hourEarlier, hourEarlier);
      const folder = `.main.tex.${uuid.replace("0f8f", "2f8f")}.scient-tmp`;
      await NodeFSP.mkdir(NodePath.join(h.cwd, folder));
      for (const relativePath of ["main.tex", long])
        await h.run(
          h.methods.writeFile({
            cwd: h.cwd,
            relativePath,
            contents: "C",
            expectedRevision: revision("A"),
          }),
        );
      expect((await NodeFSP.readdir(h.cwd)).toSorted()).toEqual(
        ["main.tex", long, ...kept, folder].toSorted(),
      );
      const history = await h.run(
        h.methods.listFileVersions({ cwd: h.cwd, relativePath: "main.tex" }),
      );
      expect(history.versions.map((version) => version.revision)).toContain(
        revision("text the save never placed"),
      );
    }),
  );

  it.live("refuses a stale revision without touching the file", () =>
    plain(async (h) => {
      const target = NodePath.join(h.cwd, "main.tex");
      await NodeFSP.writeFile(target, "outside B");
      await expect(
        h.run(
          h.methods.writeFile({
            cwd: h.cwd,
            relativePath: "main.tex",
            contents: "C",
            expectedRevision: revision("A"),
          }),
        ),
      ).rejects.toMatchObject({
        _tag: "WorkspaceFileRevisionConflictError",
        currentRevision: revision("outside B"),
      });
      expect(await NodeFSP.readFile(target, "utf8")).toBe("outside B");
      expect(await leftovers(h.cwd)).toEqual([]);
    }),
  );

  it.live("writes through a file another program won't let be replaced", () =>
    plain(async (h) => {
      const target = NodePath.join(h.cwd, "main.tex");
      await NodeFSP.writeFile(target, "the longer earlier text");
      faults.refuse = held;
      try {
        const saved = await h.run(
          h.methods.writeFile({
            cwd: h.cwd,
            relativePath: "main.tex",
            contents: "C",
            expectedRevision: revision("the longer earlier text"),
          }),
        );
        expect(saved.revision).toBe(revision("C"));
      } finally {
        faults.refuse = null;
      }
      expect(await NodeFSP.readFile(target, "utf8")).toBe("C");
      expect(await leftovers(h.cwd)).toEqual([]);
    }),
  );

  it.live("keeps every name of a hard-linked file", () =>
    plain(async (h) => {
      const target = NodePath.join(h.cwd, "main.tex");
      const other = NodePath.join(h.cwd, "other-name.tex");
      await NodeFSP.writeFile(target, "A");
      await NodeFSP.link(target, other);
      await h.run(
        h.methods.writeFile({
          cwd: h.cwd,
          relativePath: "main.tex",
          contents: "C",
          expectedRevision: revision("A"),
        }),
      );
      expect(await NodeFSP.readFile(other, "utf8")).toBe("C");
      expect(await leftovers(h.cwd)).toEqual([]);
    }),
  );

  it.live("puts the file back when writing through it fails partway", () =>
    plain(async (h) => {
      const target = NodePath.join(h.cwd, "main.tex");
      await NodeFSP.writeFile(target, "ORIGINAL");
      faults.refuse = held;
      faults.partial = true;
      try {
        await expect(
          h.run(
            h.methods.writeFile({
              cwd: h.cwd,
              relativePath: "main.tex",
              contents: "NEW",
              expectedRevision: revision("ORIGINAL"),
            }),
          ),
        ).rejects.toMatchObject({ publicationOutcome: "unchanged", cause: { code: "EIO" } });
      } finally {
        faults.refuse = null;
        faults.partial = false;
      }
      expect(await NodeFSP.readFile(target, "utf8")).toBe("ORIGINAL");
    }),
  );

  it.live.skipIf(!posix)("never writes through a link put in the file's place", () =>
    plain(async (h) => {
      const target = NodePath.join(h.cwd, "main.tex");
      const elsewhere = NodePath.join(h.root, "elsewhere.tex");
      await NodeFSP.writeFile(target, "A");
      await NodeFSP.writeFile(elsewhere, "A");
      faults.refuse = async () => {
        await NodeFSP.rm(target);
        await NodeFSP.symlink(elsewhere, target);
        return held();
      };
      try {
        await expect(
          h.run(
            h.methods.writeFile({
              cwd: h.cwd,
              relativePath: "main.tex",
              contents: "C",
              expectedRevision: revision("A"),
            }),
          ),
        ).rejects.toMatchObject({ _tag: "WorkspaceFileTargetChangedError" });
      } finally {
        faults.refuse = null;
      }
      expect(await NodeFSP.readFile(elsewhere, "utf8")).toBe("A");
    }),
  );

  it.live("leaves bytes another program wrote after the check", () =>
    plain(async (h) => {
      const target = NodePath.join(h.cwd, "main.tex");
      await NodeFSP.writeFile(target, "A");
      faults.refuse = async () => {
        await NodeFSP.writeFile(target, "theirs");
        return held();
      };
      try {
        await expect(
          h.run(
            h.methods.writeFile({
              cwd: h.cwd,
              relativePath: "main.tex",
              contents: "C",
              expectedRevision: revision("A"),
            }),
          ),
        ).rejects.toMatchObject({ _tag: "WorkspaceFileTargetChangedError" });
      } finally {
        faults.refuse = null;
      }
      expect(await NodeFSP.readFile(target, "utf8")).toBe("theirs");
    }),
  );

  it.live.skipIf(!posix)("saves a writable file in a folder that refuses new files", () =>
    plain(async (h) => {
      const folder = NodePath.join(h.cwd, "locked");
      await NodeFSP.mkdir(folder);
      await NodeFSP.writeFile(NodePath.join(folder, "main.tex"), "A");
      await NodeFSP.chmod(folder, 0o555);
      try {
        await h.run(
          h.methods.writeFile({
            cwd: h.cwd,
            relativePath: "locked/main.tex",
            contents: "C",
            expectedRevision: revision("A"),
          }),
        );
      } finally {
        await NodeFSP.chmod(folder, 0o755);
      }
      expect(await NodeFSP.readFile(NodePath.join(folder, "main.tex"), "utf8")).toBe("C");
    }),
  );

  it.live.skipIf(!posix)(
    "reports a file that can't be written as unchanged, with the system's error",
    () =>
      plain(async (h) => {
        const folder = NodePath.join(h.cwd, "locked");
        await NodeFSP.mkdir(folder);
        const target = NodePath.join(folder, "main.tex");
        await NodeFSP.writeFile(target, "A");
        await NodeFSP.chmod(target, 0o444);
        await NodeFSP.chmod(folder, 0o555);
        try {
          await expect(
            h.run(
              h.methods.writeFile({
                cwd: h.cwd,
                relativePath: "locked/main.tex",
                contents: "C",
                expectedRevision: revision("A"),
              }),
            ),
          ).rejects.toMatchObject({
            _tag: "WorkspaceFileSystemOperationError",
            publicationOutcome: "unchanged",
            cause: { code: "EACCES" },
          });
        } finally {
          await NodeFSP.chmod(folder, 0o755);
        }
        expect(await NodeFSP.readFile(target, "utf8")).toBe("A");
        expect(await leftovers(folder)).toEqual([]);
      }),
  );

  it.live("lists the earlier text, and can discard it", () =>
    plain(async (h) => {
      const target = NodePath.join(h.cwd, "main.tex");
      await NodeFSP.writeFile(target, "first draft");
      const request = { cwd: h.cwd, relativePath: "main.tex" };
      await h.run(
        h.methods.writeFile({
          ...request,
          contents: "second draft",
          expectedRevision: revision("first draft"),
        }),
      );
      const [kept] = (await h.run(h.methods.listFileVersions(request))).versions;
      expect(kept).toMatchObject({ revision: revision("first draft"), byteLength: 11 });
      expect(await NodeFSP.readFile(kept!.retainedPath, "utf8")).toBe("first draft");

      await h.run(h.methods.discardFileVersion({ ...request, versionId: kept!.versionId }));
      expect((await h.run(h.methods.listFileVersions(request))).versions).toEqual([]);
    }),
  );

  it.live("keeps an outside change but not each of its own autosaves", () =>
    plain(async (h) => {
      const target = NodePath.join(h.cwd, "main.tex");
      await NodeFSP.writeFile(target, "A");
      const request = { cwd: h.cwd, relativePath: "main.tex" };
      const save = (contents: string, before: string) =>
        h.run(h.methods.writeFile({ ...request, contents, expectedRevision: revision(before) }));
      await save("B", "A");
      await save("C", "B");
      await NodeFSP.writeFile(target, "theirs");
      await save("D", "theirs");
      const { versions } = await h.run(h.methods.listFileVersions(request));
      expect(versions.map((version) => version.revision)).toEqual([
        revision("theirs"),
        revision("A"),
      ]);
    }),
  );

  it.live("goes on with its own saves but won't replace other text it can't keep", () =>
    plain(async (h) => {
      const target = NodePath.join(h.cwd, "main.tex");
      await NodeFSP.writeFile(target, "A");
      const save = (contents: string, before: string) =>
        h.run(
          h.methods.writeFile({
            cwd: h.cwd,
            relativePath: "main.tex",
            contents,
            expectedRevision: revision(before),
          }),
        );
      await save("B", "A");
      const history = NodePath.join(h.root, "file-history");
      await NodeFSP.rm(history, { recursive: true });
      await NodeFSP.writeFile(history, "not a folder");
      await save("C", "B");
      expect(await NodeFSP.readFile(target, "utf8")).toBe("C");

      await NodeFSP.writeFile(target, "theirs");
      await expect(save("D", "theirs")).rejects.toMatchObject({ publicationOutcome: "unchanged" });
      expect(await NodeFSP.readFile(target, "utf8")).toBe("theirs");
    }),
  );

  it.live("takes a file's history along when it's renamed", () =>
    plain(async (h) => {
      await NodeFSP.writeFile(NodePath.join(h.cwd, "a.tex"), "first");
      await h.run(
        h.methods.writeFile({
          cwd: h.cwd,
          relativePath: "a.tex",
          contents: "second",
          expectedRevision: revision("first"),
        }),
      );
      await h.run(
        h.methods.renameFile({
          cwd: h.cwd,
          relativePath: "a.tex",
          destinationRelativePath: "b.tex",
        }),
      );
      const { versions } = await h.run(
        h.methods.listFileVersions({ cwd: h.cwd, relativePath: "b.tex" }),
      );
      expect(versions.map((version) => version.revision)).toEqual([revision("first")]);
    }),
  );

  it.live("keeps epochs stable between service instances and advances them on each save", () =>
    plain(async (h) => {
      await NodeFSP.writeFile(NodePath.join(h.cwd, "main.tex"), "A");
      const untouched = await h.run(h.methods.getMutationEpoch({ cwd: h.cwd }));
      let methods = await h.restart();
      // Instances in one process share the run's count, so their epochs agree.
      expect(await h.run(methods.getMutationEpoch({ cwd: h.cwd }))).toBe(untouched);
      await h.run(
        methods.writeFile({
          cwd: h.cwd,
          relativePath: "main.tex",
          contents: "B",
          expectedRevision: revision("A"),
        }),
      );
      const saved = await h.run(methods.getMutationEpoch({ cwd: h.cwd }));
      methods = await h.restart();
      await h.run(
        methods.writeFile({
          cwd: h.cwd,
          relativePath: "main.tex",
          contents: "C",
          expectedRevision: revision("B"),
        }),
      );
      // Every save advances the epoch past every earlier one.
      const later = await h.run(methods.getMutationEpoch({ cwd: h.cwd }));
      expect(later).not.toBe(saved);
      expect(later).not.toBe(untouched);
    }),
  );

  it.live.skipIf(!posix)("reports a refused read of the current file as unchanged", () =>
    plain(async (h) => {
      const target = NodePath.join(h.cwd, "main.tex");
      await NodeFSP.writeFile(target, "A");
      await NodeFSP.chmod(target, 0o000);
      try {
        await expect(
          h.run(
            h.methods.writeFile({
              cwd: h.cwd,
              relativePath: "main.tex",
              contents: "C",
              expectedRevision: revision("A"),
            }),
          ),
        ).rejects.toMatchObject({
          _tag: "WorkspaceFileSystemOperationError",
          publicationOutcome: "unchanged",
          cause: { code: "EACCES" },
        });
      } finally {
        await NodeFSP.chmod(target, 0o644);
      }
      expect(await NodeFSP.readFile(target, "utf8")).toBe("A");
    }),
  );

  it.live("replays a retried save, converges after a restart and refuses a reused identity", () =>
    plain(async (h) => {
      const target = NodePath.join(h.cwd, "main.tex");
      await NodeFSP.writeFile(target, "A");
      const input = {
        cwd: h.cwd,
        relativePath: "main.tex",
        contents: "C",
        expectedRevision: revision("A"),
        mutationId: "save",
      };
      const first = await h.run(h.methods.writeFile(input));
      expect(await h.run(h.methods.writeFile(input))).toEqual(first);
      await expect(h.run(h.methods.writeFile({ ...input, contents: "D" }))).rejects.toMatchObject({
        _tag: "WorkspaceFileMutationIntentConflictError",
      });
      // A lost reply: the bytes are already on disk, so a new server converges without writing.
      const methods = await h.restart();
      expect(await h.run(methods.writeFile(input))).toMatchObject({ revision: revision("C") });
      expect(await NodeFSP.readFile(target, "utf8")).toBe("C");
    }),
  );

  it.live("creates exclusively, including missing folders, and refuses an existing file", () =>
    plain(async (h) => {
      const created = await h.run(
        h.methods.createBinaryFile({
          cwd: h.cwd,
          relativePath: "chapters/one/intro.tex",
          bytes: Buffer.from("Intro"),
        }),
      );
      expect(created).toMatchObject({ revision: revision("Intro") });
      const target = NodePath.join(h.cwd, "chapters/one/intro.tex");
      expect(await NodeFSP.readFile(target, "utf8")).toBe("Intro");
      await expect(
        h.run(
          h.methods.writeFile({
            cwd: h.cwd,
            relativePath: "chapters/one/intro.tex",
            contents: "Other",
            createOnly: true,
          }),
        ),
      ).rejects.toMatchObject({ _tag: "WorkspaceFileExistsError" });
      expect(await NodeFSP.readFile(target, "utf8")).toBe("Intro");
      expect(await leftovers(NodePath.dirname(target))).toEqual([]);
      await h.run(
        h.methods.writeFile({ cwd: h.cwd, relativePath: "notes.md", contents: "Unguarded" }),
      );
      expect(await NodeFSP.readFile(NodePath.join(h.cwd, "notes.md"), "utf8")).toBe("Unguarded");
    }),
  );

  it.live(
    "advances the saved workspace's epoch alone, so stale build fences and exports refuse",
    () =>
      plain(async (h) => {
        await NodeFSP.writeFile(NodePath.join(h.cwd, "main.tex"), "A");
        const before = await h.run(h.methods.getMutationEpoch({ cwd: h.cwd }));
        expect(await h.run(h.methods.getMutationEpoch({ cwd: h.cwd }))).toBe(before);
        await h.run(
          h.methods.writeFile({
            cwd: h.cwd,
            relativePath: "main.tex",
            contents: "B",
            expectedRevision: revision("A"),
          }),
        );
        const after = await h.run(h.methods.getMutationEpoch({ cwd: h.cwd }));
        expect(after).not.toBe(before);
        const artifact = NodePath.join(h.root, "artifact");
        await expect(
          h.run(
            h.methods.withWorkspacePublicationFence({ cwd: h.cwd, expectedEpoch: before }, () =>
              Effect.promise(() => NodeFSP.writeFile(artifact, "stale")),
            ),
          ),
        ).rejects.toMatchObject({ _tag: "WorkspaceFileTargetChangedError" });
        await expect(NodeFSP.lstat(artifact)).rejects.toMatchObject({ code: "ENOENT" });
        await h.run(
          h.methods.withWorkspacePublicationFence({ cwd: h.cwd, expectedEpoch: after }, () =>
            Effect.promise(() => NodeFSP.writeFile(artifact, "current")),
          ),
        );
        expect(await NodeFSP.readFile(artifact, "utf8")).toBe("current");
        const pdf = Buffer.from("%PDF-1.7\0binary");
        const exported = await h.run(
          h.methods.writeBinaryFile({
            cwd: h.cwd,
            relativePath: "main.pdf",
            bytes: pdf,
            mutationId: "pdf",
            expectedMutationEpoch: after,
          }),
        );
        expect(exported.publicationEpoch).toBe(
          await h.run(h.methods.getMutationEpoch({ cwd: h.cwd })),
        );
        expect(exported.publicationEpoch).not.toBe(after);
        expect(await NodeFSP.readFile(NodePath.join(h.cwd, "main.pdf"))).toEqual(pdf);
        await expect(
          h.run(
            h.methods.writeBinaryFile({
              cwd: h.cwd,
              relativePath: "main.pdf",
              bytes: Buffer.from("%PDF-1.7\0again"),
              mutationId: "pdf-stale",
              expectedMutationEpoch: after,
            }),
          ),
        ).rejects.toMatchObject({ _tag: "WorkspaceFileTargetChangedError" });
        // A save under a nested root advances the enclosing root's epoch too.
        await NodeFSP.mkdir(NodePath.join(h.cwd, "chapter"));
        const outer = await h.run(h.methods.getMutationEpoch({ scope: "declared", cwd: h.cwd }));
        await h.run(
          h.methods.writeFile({
            cwd: NodePath.join(h.cwd, "chapter"),
            relativePath: "one.tex",
            contents: "One",
          }),
        );
        expect(await h.run(h.methods.getMutationEpoch({ scope: "declared", cwd: h.cwd }))).not.toBe(
          outer,
        );
        // And one through the enclosing root advances the nested root's.
        const inner = await h.run(
          h.methods.getMutationEpoch({ scope: "declared", cwd: NodePath.join(h.cwd, "chapter") }),
        );
        await h.run(
          h.methods.writeFile({ cwd: h.cwd, relativePath: "chapter/two.tex", contents: "Two" }),
        );
        expect(
          await h.run(
            h.methods.getMutationEpoch({ scope: "declared", cwd: NodePath.join(h.cwd, "chapter") }),
          ),
        ).not.toBe(inner);
      }),
  );

  /** Another workspace beside `h.cwd`, and what its saves do to `h.cwd`'s epoch and fence. */
  const beside = async (
    h: Parameters<Parameters<typeof plain>[0]>[0],
    scope: { readonly scope?: "declared" } = { scope: "declared" },
  ) => {
    const cwd = NodePath.join(h.root, "other");
    await NodeFSP.mkdir(cwd);
    const epoch = () => h.run(h.methods.getMutationEpoch({ cwd: h.cwd, ...scope }));
    const save = (relativePath: string, contents: string) =>
      h.run(h.methods.writeFile({ cwd, relativePath, contents }));
    return {
      cwd,
      epoch,
      save,
      /** Whether an export admitted before `change` is still let through after it. */
      admits: async (change: () => Promise<unknown>) => {
        const expectedEpoch = await epoch();
        await change();
        return h
          .run(
            h.methods.withWorkspacePublicationFence(
              { cwd: h.cwd, expectedEpoch },
              () => Effect.void,
            ),
          )
          .then(
            () => true,
            () => false,
          );
      },
    };
  };

  // An HTML page or a Word file names no inputs, and one may have a second path elsewhere.
  it.live("makes an export that declared no reads stale with any save in the app", () =>
    plain(async (h) => {
      const other = await beside(h, {});
      await other.save("x.tex", "X");
      expect(await other.admits(() => other.save("x.tex", "Y"))).toBe(false);
      expect(await other.admits(async () => undefined)).toBe(true);
    }),
  );

  it.live("leaves a declared epoch alone for every kind of change in another workspace", () =>
    plain(async (h) => {
      const other = await beside(h);
      expect(await other.admits(() => other.save("x.tex", "X"))).toBe(true);
      expect(await other.admits(() => other.save("x.tex", "Y"))).toBe(true);
      expect(
        await other.admits(() =>
          h.run(
            h.methods.renameFile({
              cwd: other.cwd,
              relativePath: "x.tex",
              destinationRelativePath: "sub/y.tex",
            }),
          ),
        ),
      ).toBe(true);
      expect(
        await other.admits(() =>
          h.run(
            h.methods.deleteFile({
              cwd: other.cwd,
              relativePath: "sub/y.tex",
              expectedRevision: revision("Y"),
            }),
          ),
        ),
      ).toBe(true);
    }),
  );

  it.live("makes exports stale everywhere when a save reaches a file's other names", () =>
    plain(async (h) => {
      const other = await beside(h);
      const mine = NodePath.join(h.cwd, "shared.tex");
      await NodeFSP.writeFile(mine, "A");
      await NodeFSP.link(mine, NodePath.join(other.cwd, "shared.tex"));
      expect(await other.admits(() => other.save("shared.tex", "B"))).toBe(false);
      expect(await NodeFSP.readFile(mine, "utf8")).toBe("B");
      // Once the names part, a save on one side is that side's alone again.
      await NodeFSP.rm(mine);
      await NodeFSP.writeFile(mine, "mine");
      expect(await other.admits(() => other.save("shared.tex", "C"))).toBe(true);
    }),
  );

  // A program holding the file makes the save go through it, but no other folder changes.
  it.live("keeps a save through a held file with one name to its own workspace", () =>
    plain(async (h) => {
      const other = await beside(h);
      await other.save("held.tex", "A");
      faults.refuse = held;
      try {
        expect(await other.admits(() => other.save("held.tex", "B"))).toBe(true);
      } finally {
        faults.refuse = null;
      }
      expect(await NodeFSP.readFile(NodePath.join(other.cwd, "held.tex"), "utf8")).toBe("B");
    }),
  );

  // macOS gives every folder a second path; Linux and Windows have bind mounts and aliases.
  it.live.skipIf(HostProcess.Platform.defaultValue() !== "darwin")(
    "advances a workspace opened under another path to the same folder",
    () =>
      plain(async (h) => {
        const alias = NodePath.join("/System/Volumes/Data", h.cwd);
        expect(await NodeFSP.realpath(alias)).toBe(alias);
        const before = await h.run(h.methods.getMutationEpoch({ scope: "declared", cwd: h.cwd }));
        await h.run(h.methods.writeFile({ cwd: alias, relativePath: "x.tex", contents: "X" }));
        expect(await h.run(h.methods.getMutationEpoch({ scope: "declared", cwd: h.cwd }))).not.toBe(
          before,
        );
      }),
  );

  it.live("refuses a build whose outside input was saved while it ran", () =>
    plain(async (h) => {
      const other = await beside(h);
      const shared = NodePath.join(h.cwd, "..", "other", "shared.tex");
      // Saved before the build began: nothing it read is stale, and nor is its epoch.
      await other.save("shared.tex", "A");
      await other.save("deeper/notes.tex", "A");
      const before = await other.epoch();
      const first = await h.run(h.methods.watchOutsideReads({ cwd: h.cwd }));
      await other.save("deeper/notes.tex", "unrelated");
      expect(await h.run(first.settle([shared]))).toBe(true);
      expect(await other.epoch()).toBe(before);
      // Saved during a build that had not read it before.
      const fresh = NodePath.join(h.root, "fresh");
      await NodeFSP.mkdir(fresh);
      await h.run(h.methods.writeFile({ cwd: fresh, relativePath: "refs.bib", contents: "A" }));
      const second = await h.run(h.methods.watchOutsideReads({ cwd: h.cwd }));
      await h.run(h.methods.writeFile({ cwd: fresh, relativePath: "refs.bib", contents: "B" }));
      expect(await h.run(second.settle([NodePath.join(fresh, "refs.bib")]))).toBe(false);
      // From then on such a save reaches the epoch, so a finished build's export refuses too.
      expect(await other.admits(() => other.save("shared.tex", "B"))).toBe(false);
      expect(await other.admits(() => other.save("deeper/notes.tex", "still unrelated"))).toBe(
        true,
      );
    }),
  );

  it.live("refuses a build that started while an outside save was landing", () =>
    plain(async (h) => {
      const other = await beside(h);
      await other.save("shared.tex", "A");
      let reads: Effect.Success<ReturnType<typeof h.methods.watchOutsideReads>> | undefined;
      // The save is under way, but the file still holds its old bytes when the build starts.
      faults.refuse = async () => {
        reads = await h.run(h.methods.watchOutsideReads({ cwd: h.cwd }));
        return held();
      };
      try {
        await other.save("shared.tex", "B");
      } finally {
        faults.refuse = null;
      }
      expect(await h.run(reads!.settle([NodePath.join(other.cwd, "shared.tex")]))).toBe(false);
    }),
  );

  // `\IfFileExists{../other/optional.tex}` leaves nothing in any record.
  it.live("counts files added, moved or deleted anywhere for a build that may look for them", () =>
    plain(async (h) => {
      const other = await beside(h);
      await other.save("kept.tex", "A");
      const during = await h.run(h.methods.watchOutsideReads({ cwd: h.cwd }));
      await other.save("optional.tex", "A");
      expect(await h.run(during.settle([]))).toBe(false);
      const quiet = await h.run(h.methods.watchOutsideReads({ cwd: h.cwd }));
      await other.save("kept.tex", "B");
      expect(await h.run(quiet.settle([]))).toBe(true);
      // After the build: only new contents in a file that stays let its export through.
      expect(await other.admits(() => other.save("kept.tex", "C"))).toBe(true);
      expect(await other.admits(() => other.save("later.tex", "A"))).toBe(false);
      expect(
        await other.admits(() =>
          h.run(
            h.methods.renameFile({
              cwd: other.cwd,
              relativePath: "later.tex",
              destinationRelativePath: "moved.tex",
            }),
          ),
        ),
      ).toBe(false);
      expect(
        await other.admits(() =>
          h.run(
            h.methods.deleteFile({
              cwd: other.cwd,
              relativePath: "moved.tex",
              expectedRevision: revision("A"),
            }),
          ),
        ),
      ).toBe(false);
      const expectedMutationEpoch = await other.epoch();
      await other.save("last.tex", "A");
      await expect(
        h.run(
          h.methods.writeBinaryFile({
            cwd: h.cwd,
            relativePath: "main.pdf",
            bytes: Buffer.from("%PDF-1.7"),
            expectedMutationEpoch,
          }),
        ),
      ).rejects.toMatchObject({ _tag: "WorkspaceFileTargetChangedError" });
    }),
  );

  it.live("follows links and replaced folders to what a build read outside", () =>
    plain(async (h) => {
      const other = await beside(h);
      await NodeFSP.mkdir(NodePath.join(other.cwd, "sub"));
      await other.save("sub/shared.tex", "A");
      await NodeFSP.symlink(
        NodePath.join(other.cwd, "sub"),
        NodePath.join(h.cwd, "linked"),
        posix ? "dir" : "junction",
      );
      const linked = await h.run(h.methods.watchOutsideReads({ cwd: h.cwd }));
      expect(await h.run(linked.settle([NodePath.join(h.cwd, "linked", "shared.tex")]))).toBe(true);
      expect(await other.admits(() => other.save("sub/shared.tex", "B"))).toBe(false);
      // A branch switch puts a new folder at the same path.
      await NodeFSP.rm(NodePath.join(other.cwd, "sub"), { recursive: true });
      await NodeFSP.mkdir(NodePath.join(other.cwd, "sub"));
      await NodeFSP.writeFile(NodePath.join(other.cwd, "sub", "shared.tex"), "switched");
      expect(await other.admits(() => other.save("sub/shared.tex", "C"))).toBe(false);
    }),
  );

  it.live("follows a folder inside the workspace to a second path outside it", () =>
    plain(async (h) => {
      const other = await beside(h);
      const chart = NodePath.join(h.cwd, "figures", "chart.png");
      await NodeFSP.mkdir(NodePath.dirname(chart));
      await NodeFSP.writeFile(chart, "A");
      await other.save("chart.png", "A");
      await other.save("deeper/notes.tex", "A");
      faults.mount = { path: other.cwd, folder: NodePath.dirname(chart) };
      try {
        const during = await h.run(h.methods.watchOutsideReads({ cwd: h.cwd }));
        await other.save("chart.png", "B");
        expect(await h.run(during.settle([chart]))).toBe(false);
        expect(await other.admits(() => other.save("chart.png", "C"))).toBe(false);
        expect(await other.admits(() => other.save("deeper/notes.tex", "B"))).toBe(true);
        // If a new build cannot identify a folder, its aliases cannot be ruled out.
        faults.mount = { path: NodePath.dirname(chart), folder: NodePath.join(h.root, "missing") };
        const unknown = await h.run(h.methods.watchOutsideReads({ cwd: h.cwd }));
        expect(await h.run(unknown.settle([chart]))).toBe(true);
        expect(await other.admits(() => other.save("deeper/notes.tex", "C"))).toBe(false);
      } finally {
        faults.mount = null;
      }
    }),
  );

  describe("an export admitted before another change lands", () => {
    const pdf = Buffer.from("%PDF-1.7\0new");
    /** `h.cwd` built from `other/refs.bib` and exports over an earlier `main.pdf`. */
    const exporting = async (h: Parameters<Parameters<typeof plain>[0]>[0]) => {
      const other = await beside(h);
      await other.save("refs.bib", "A");
      await other.save("deeper/notes.tex", "A");
      const target = NodePath.join(h.cwd, "main.pdf");
      await NodeFSP.writeFile(target, "old");
      const reads = await h.run(h.methods.watchOutsideReads({ cwd: h.cwd }));
      expect(await h.run(reads.settle([NodePath.join(other.cwd, "refs.bib")]))).toBe(true);
      const expectedMutationEpoch = await other.epoch();
      const intent = {
        cwd: h.cwd,
        relativePath: "main.pdf",
        bytes: pdf,
        mutationId: "export",
        expectedMutationEpoch,
      };
      return { other, target, publish: () => h.run(h.methods.writeBinaryFile(intent)) };
    };

    it.live("is refused with the file untouched when the change lands before its own", () =>
      plain(async (h) => {
        const { other, target, publish } = await exporting(h);
        faults.before = { step: "write", run: () => other.save("refs.bib", "B") };
        await expect(publish()).rejects.toMatchObject({
          _tag: "WorkspaceFileTargetChangedError",
          publicationOutcome: "unchanged",
        });
        expect(faults.before).toBeNull();
        expect(await NodeFSP.readFile(target, "utf8")).toBe("old");
        expect(await leftovers(h.cwd)).toEqual([]);
      }),
    );

    it.live("is refused when the change lands while a program holds the file", () =>
      plain(async (h) => {
        const { other, target, publish } = await exporting(h);
        let tries = 0;
        faults.refuse = async () => {
          faults.refuse = null;
          tries += 1;
          await other.save("refs.bib", "B");
          return held();
        };
        try {
          await expect(publish()).rejects.toMatchObject({ publicationOutcome: "unchanged" });
        } finally {
          faults.refuse = null;
        }
        expect(tries).toBe(1);
        expect(await NodeFSP.readFile(target, "utf8")).toBe("old");
      }),
    );

    it.live("rechecks inputs before fallback creation on a volume without hard links", () =>
      plain(async (h) => {
        const { other } = await exporting(h);
        const target = NodePath.join(h.cwd, "first.pdf");
        const create = async () =>
          h.run(
            h.methods.writeBinaryFile({
              cwd: h.cwd,
              relativePath: "first.pdf",
              bytes: pdf,
              createOnly: true,
              expectedMutationEpoch: await other.epoch(),
            }),
          );
        try {
          faults.before = { step: "link", run: () => other.save("refs.bib", "B") };
          await expect(create()).rejects.toMatchObject({
            _tag: "WorkspaceFileTargetChangedError",
            publicationOutcome: "unchanged",
          });
          expect(faults.before).toBeNull();
          await expect(NodeFSP.stat(target)).rejects.toMatchObject({ code: "ENOENT" });
          faults.before = { step: "link", run: async () => undefined };
          const receipt = await create();
          expect(faults.before).toBeNull();
          expect(receipt.publicationEpoch).toBe(await other.epoch());
          expect(await NodeFSP.readFile(target)).toEqual(pdf);
        } finally {
          faults.before = null;
        }
      }),
    );

    it.live("never answers with an epoch that covers a change made during its own", () =>
      plain(async (h) => {
        const { other, target, publish } = await exporting(h);
        faults.before = { step: "rename", run: () => other.save("refs.bib", "B") };
        const receipt = await publish();
        expect(faults.before).toBeNull();
        expect(await NodeFSP.readFile(target)).toEqual(pdf);
        const current = await other.epoch();
        expect(receipt.publicationEpoch).toEqual(expect.any(String));
        expect(receipt.publicationEpoch).not.toBe(current);
        // A second file guarded by the receipt is refused too.
        await expect(
          h.run(
            h.methods.writeBinaryFile({
              cwd: h.cwd,
              relativePath: "second.pdf",
              bytes: pdf,
              expectedMutationEpoch: receipt.publicationEpoch!,
            }),
          ),
        ).rejects.toMatchObject({ _tag: "WorkspaceFileTargetChangedError" });
        // Asking again gets the same answer and writes nothing.
        await NodeFSP.writeFile(target, "later");
        expect(await publish()).toEqual(receipt);
        expect(await NodeFSP.readFile(target, "utf8")).toBe("later");
        expect(await other.epoch()).toBe(current);
      }),
    );

    it.live("answers with a stale epoch once a change already under way lands", () =>
      plain(async (h) => {
        const { other, publish } = await exporting(h);
        let receipt: Awaited<ReturnType<typeof publish>> | undefined;
        // The export is admitted and done between the save's two counts.
        faults.before = {
          step: "rename",
          run: async () => {
            const expectedMutationEpoch = await other.epoch();
            receipt = await h.run(
              h.methods.writeBinaryFile({
                cwd: h.cwd,
                relativePath: "main.pdf",
                bytes: pdf,
                expectedMutationEpoch,
              }),
            );
            expect(receipt.publicationEpoch).toBe(await other.epoch());
          },
        };
        await other.save("refs.bib", "B");
        expect(receipt!.publicationEpoch).not.toBe(await other.epoch());
      }),
    );

    it.live("answers with the current epoch when the change can't have reached it", () =>
      plain(async (h) => {
        const { other, target, publish } = await exporting(h);
        faults.before = { step: "rename", run: () => other.save("deeper/notes.tex", "B") };
        const receipt = await publish();
        expect(faults.before).toBeNull();
        expect(await NodeFSP.readFile(target)).toEqual(pdf);
        expect(receipt.publicationEpoch).toBe(await other.epoch());
      }),
    );
  });

  it.live("counts every save for a build whose reads are unknown", () =>
    plain(async (h) => {
      const other = await beside(h);
      await other.save("x.tex", "W");
      const quiet = await h.run(h.methods.watchOutsideReads({ cwd: h.cwd }));
      expect(await h.run(quiet.settle(null))).toBe(true);
      expect(await other.admits(() => other.save("x.tex", "X"))).toBe(false);
      const busy = await h.run(h.methods.watchOutsideReads({ cwd: h.cwd }));
      await other.save("x.tex", "Y");
      expect(await h.run(busy.settle(null))).toBe(false);
    }),
  );
});

describe.each(modes.filter(([name]) => name !== "a native helper without one-step publication"))(
  "plain moves and deletes with %s",
  (_name, wrap) => {
    const plain = (body: Parameters<typeof fileMutationFixture>[0]) =>
      fileMutationFixture(body, {}, null, wrap);

    it.live("moves a file only when its revision is current and never over another file", () =>
      plain(async (h) => {
        await NodeFSP.writeFile(NodePath.join(h.cwd, "a.tex"), "A");
        await NodeFSP.writeFile(NodePath.join(h.cwd, "taken.tex"), "T");
        await expect(
          h.run(
            h.methods.renameFile({
              cwd: h.cwd,
              relativePath: "a.tex",
              destinationRelativePath: "taken.tex",
              expectedRevision: revision("A"),
            }),
          ),
        ).rejects.toMatchObject({ _tag: "WorkspaceFileExistsError" });
        await expect(
          h.run(
            h.methods.renameFile({
              cwd: h.cwd,
              relativePath: "a.tex",
              destinationRelativePath: "b.tex",
              expectedRevision: revision("stale"),
            }),
          ),
        ).rejects.toMatchObject({ _tag: "WorkspaceFileRevisionConflictError" });
        const moved = await h.run(
          h.methods.renameFile({
            cwd: h.cwd,
            relativePath: "a.tex",
            destinationRelativePath: "parts/b.tex",
            expectedRevision: revision("A"),
            mutationId: "move",
          }),
        );
        expect(moved).toMatchObject({
          destinationRelativePath: "parts/b.tex",
          revision: revision("A"),
          mutationId: "move",
        });
        await expect(NodeFSP.lstat(NodePath.join(h.cwd, "a.tex"))).rejects.toMatchObject({
          code: "ENOENT",
        });
        expect(await NodeFSP.readFile(NodePath.join(h.cwd, "parts/b.tex"), "utf8")).toBe("A");
        expect(await NodeFSP.readFile(NodePath.join(h.cwd, "taken.tex"), "utf8")).toBe("T");
      }),
    );

    it.live("lets a callback owning one workspace use another, unrelated one", () =>
      plain(async (h) => {
        const other = NodePath.join(h.root, "other");
        await NodeFSP.mkdir(other);
        const epoch = await h.run(h.methods.getMutationEpoch({ cwd: h.cwd }));
        await h.run(
          h.methods.withWorkspacePublicationFence({ cwd: h.cwd, expectedEpoch: epoch }, () =>
            Effect.gen(function* () {
              yield* h.methods.getMutationEpoch({ cwd: other });
              yield* h.methods.writeFile({ cwd: other, relativePath: "x.tex", contents: "X" });
            }),
          ),
        );
        expect(await NodeFSP.readFile(NodePath.join(other, "x.tex"), "utf8")).toBe("X");
      }),
    );

    it.live("lets a held callback take a sibling while their parent waits", () =>
      plain(async (h) => {
        const parent = NodePath.join(h.cwd, "paper");
        const a = NodePath.join(parent, "a"),
          b = NodePath.join(parent, "b");
        await NodeFSP.mkdir(a, { recursive: true });
        await NodeFSP.mkdir(b);
        const epoch = await h.run(h.methods.getMutationEpoch({ cwd: a }));
        const parentQueued = Promise.withResolvers<void>();
        const held = Promise.withResolvers<void>();
        const fence = h.run(
          h.methods.withWorkspacePublicationFence({ cwd: a, expectedEpoch: epoch }, () =>
            Effect.gen(function* () {
              held.resolve();
              yield* Effect.promise(() => parentQueued.promise);
              yield* h.methods.writeFile({ cwd: b, relativePath: "x.tex", contents: "B" });
            }),
          ),
        );
        await held.promise;
        const parentSave = h.run(
          h.methods.writeFile({ cwd: parent, relativePath: "p.tex", contents: "P" }),
        );
        await h.publication.waiting(parent);
        parentQueued.resolve();
        await fence;
        await parentSave;
        expect(await NodeFSP.readFile(NodePath.join(b, "x.tex"), "utf8")).toBe("B");
        expect(await NodeFSP.readFile(NodePath.join(parent, "p.tex"), "utf8")).toBe("P");
      }),
    );

    it.live("refuses one mutation id used for two different saves at once", () =>
      plain(async (h) => {
        const other = NodePath.join(h.root, "other");
        await NodeFSP.mkdir(other);
        const epoch = await h.run(h.methods.getMutationEpoch({ cwd: h.cwd }));
        const gate = Promise.withResolvers<void>();
        const held = Promise.withResolvers<void>();
        const fence = h.run(
          h.methods.withWorkspacePublicationFence({ cwd: h.cwd, expectedEpoch: epoch }, () =>
            Effect.promise(() => {
              held.resolve();
              return gate.promise;
            }),
          ),
        );
        await held.promise;
        // The first save holds its id while it waits behind the fence.
        const waiting = h.run(
          h.methods.writeFile({
            cwd: h.cwd,
            relativePath: "a.tex",
            contents: "A",
            mutationId: "shared",
          }),
        );
        await h.publication.waiting(h.cwd);
        await expect(
          h.run(
            h.methods.writeFile({
              cwd: other,
              relativePath: "b.tex",
              contents: "B",
              mutationId: "shared",
            }),
          ),
        ).rejects.toMatchObject({ _tag: "WorkspaceFileMutationIntentConflictError" });
        gate.resolve();
        await fence;
        await waiting;
        expect(await NodeFSP.readFile(NodePath.join(h.cwd, "a.tex"), "utf8")).toBe("A");
        await expect(NodeFSP.lstat(NodePath.join(other, "b.tex"))).rejects.toMatchObject({
          code: "ENOENT",
        });
      }),
    );

    it.live("keeps an id claimed while an identical retry still waits", () =>
      plain(async (h) => {
        const other = NodePath.join(h.root, "other");
        await NodeFSP.mkdir(other);
        const epoch = await h.run(h.methods.getMutationEpoch({ cwd: h.cwd }));
        const gate = Promise.withResolvers<void>();
        const held = Promise.withResolvers<void>();
        const fence = h.run(
          h.methods.withWorkspacePublicationFence({ cwd: h.cwd, expectedEpoch: epoch }, () =>
            Effect.promise(() => {
              held.resolve();
              return gate.promise;
            }),
          ),
        );
        await held.promise;
        const save = h.methods.writeFile({
          cwd: h.cwd,
          relativePath: "a.tex",
          contents: "A",
          mutationId: "retried",
        });
        // The original claims first and waits; its retry joins; then the original is cancelled.
        const originalWaiting = Promise.withResolvers<void>(),
          cancelNow = Promise.withResolvers<void>();
        const cancelling = h.run(
          Effect.gen(function* () {
            const original = yield* Effect.forkChild(save);
            yield* Effect.promise(() => h.publication.waiting(h.cwd));
            originalWaiting.resolve();
            yield* Effect.promise(() => cancelNow.promise);
            yield* Fiber.interrupt(original);
          }),
        );
        await originalWaiting.promise;
        const retry = h.run(save);
        await h.publication.waiting(h.cwd);
        cancelNow.resolve();
        await cancelling;
        await expect(
          h.run(
            h.methods.writeFile({
              cwd: other,
              relativePath: "b.tex",
              contents: "B",
              mutationId: "retried",
            }),
          ),
        ).rejects.toMatchObject({ _tag: "WorkspaceFileMutationIntentConflictError" });
        gate.resolve();
        await fence;
        expect(await retry).toMatchObject({ revision: revision("A") });
      }),
    );

    it.live("makes reads and epoch reads wait while a fence owns the workspace", () =>
      plain(async (h) => {
        await NodeFSP.writeFile(NodePath.join(h.cwd, "main.tex"), "A");
        const epoch = await h.run(h.methods.getMutationEpoch({ cwd: h.cwd }));
        const gate = Promise.withResolvers<void>();
        const held = Promise.withResolvers<void>();
        const fence = h.run(
          h.methods.withWorkspacePublicationFence({ cwd: h.cwd, expectedEpoch: epoch }, () =>
            Effect.promise(() => {
              held.resolve();
              return gate.promise;
            }),
          ),
        );
        await held.promise;
        let settled = false,
          epochRead = false;
        const read = h.settledRead("main.tex").then((value) => {
          settled = true;
          return value;
        });
        const reread = h.run(h.methods.getMutationEpoch({ cwd: h.cwd })).then((value) => {
          epochRead = true;
          return value;
        });
        await h.publication.waiting(h.cwd);
        await h.publication.waiting(h.cwd);
        expect([settled, epochRead]).toEqual([false, false]);
        gate.resolve();
        await fence;
        expect(await read).toMatchObject({ contents: "A" });
        expect(await reread).toBe(epoch);
      }),
    );

    it.live("never runs a save cancelled while it waited for the lock", () =>
      plain(async (h) => {
        const target = NodePath.join(h.cwd, "main.tex");
        await NodeFSP.writeFile(target, "A");
        const epoch = await h.run(h.methods.getMutationEpoch({ cwd: h.cwd }));
        const gate = Promise.withResolvers<void>();
        const held = Promise.withResolvers<void>();
        const fence = h.run(
          h.methods.withWorkspacePublicationFence({ cwd: h.cwd, expectedEpoch: epoch }, () =>
            Effect.promise(() => {
              held.resolve();
              return gate.promise;
            }),
          ),
        );
        await held.promise;
        // Queue a save behind the held fence, then cancel it before it gets the lock.
        const cancelled = h.run(
          Effect.gen(function* () {
            const save = yield* Effect.forkChild(
              h.methods.writeFile({
                cwd: h.cwd,
                relativePath: "main.tex",
                contents: "C",
                expectedRevision: revision("A"),
              }),
            );
            yield* Effect.promise(() => h.publication.waiting(h.cwd));
            yield* Fiber.interrupt(save);
          }),
        );
        await cancelled;
        gate.resolve();
        await fence;
        expect(await NodeFSP.readFile(target, "utf8")).toBe("A");
      }),
    );

    it.live("deletes only the current revision and removes folders it empties", () =>
      plain(async (h) => {
        await NodeFSP.mkdir(NodePath.join(h.cwd, "old/deep"), { recursive: true });
        const target = NodePath.join(h.cwd, "old/deep/x.tex");
        await NodeFSP.writeFile(target, "X");
        await expect(
          h.run(
            h.methods.deleteFile({
              cwd: h.cwd,
              relativePath: "old/deep/x.tex",
              expectedRevision: revision("stale"),
            }),
          ),
        ).rejects.toMatchObject({ _tag: "WorkspaceFileRevisionConflictError" });
        expect(await NodeFSP.readFile(target, "utf8")).toBe("X");
        await h.run(
          h.methods.deleteFile({
            cwd: h.cwd,
            relativePath: "old/deep/x.tex",
            expectedRevision: revision("X"),
            removeEmptyFolders: true,
          }),
        );
        await expect(NodeFSP.lstat(NodePath.join(h.cwd, "old"))).rejects.toMatchObject({
          code: "ENOENT",
        });
        const history = await h.run(
          h.methods.listFileVersions({ cwd: h.cwd, relativePath: "old/deep/x.tex" }),
        );
        expect(history.versions.map((version) => version.revision)).toEqual([revision("X")]);
        expect(history.attention).toBeNull();
      }),
    );

    it.live("publishes when passive observation has already closed", () =>
      plain(async (h) => {
        await h.publication.close();
        await NodeFSP.writeFile(NodePath.join(h.cwd, "main.tex"), "A");
        const saved = await h.run(
          h.methods.writeFile({
            cwd: h.cwd,
            relativePath: "main.tex",
            contents: "B",
            expectedRevision: revision("A"),
          }),
        );
        expect(saved).toMatchObject({ revision: revision("B") });
        expect(await NodeFSP.readFile(NodePath.join(h.cwd, "main.tex"), "utf8")).toBe("B");
      }),
    );
  },
);

describe("plain creation on a native host", () => {
  it.live("refuses a later move or delete that reuses the creation's identity", () =>
    fileMutationFixture(
      async (h) => {
        await h.run(
          h.methods.createBinaryFile({
            cwd: h.cwd,
            relativePath: "new.tex",
            bytes: Buffer.from("N"),
            mutationId: "shared-identity",
          }),
        );
        await expect(
          h.run(
            h.methods.deleteFile({
              cwd: h.cwd,
              relativePath: "new.tex",
              expectedRevision: revision("N"),
              mutationId: "shared-identity",
            }),
          ),
        ).rejects.toMatchObject({ _tag: "WorkspaceFileMutationIntentConflictError" });
        await expect(
          h.run(
            h.methods.renameFile({
              cwd: h.cwd,
              relativePath: "new.tex",
              destinationRelativePath: "moved.tex",
              expectedRevision: revision("N"),
              mutationId: "shared-identity",
            }),
          ),
        ).rejects.toMatchObject({ _tag: "WorkspaceFileMutationIntentConflictError" });
        expect(await NodeFSP.readFile(NodePath.join(h.cwd, "new.tex"), "utf8")).toBe("N");
      },
      {},
      null,
      modes[1][1],
    ),
  );
});

describe("plain creation beside native replacement", () => {
  it.live("refuses a plain creation reusing an id a waiting native save holds", () =>
    fileMutationFixture(
      async (h) => {
        const other = NodePath.join(h.root, "other");
        await NodeFSP.mkdir(other);
        await NodeFSP.writeFile(NodePath.join(h.cwd, "a.tex"), "A");
        const hold = (cwd: string, gate: Promise<void>, entered: () => void) =>
          h.run(h.methods.getMutationEpoch({ cwd })).then((expectedEpoch) =>
            h.run(
              h.methods.withWorkspacePublicationFence({ cwd, expectedEpoch }, () =>
                Effect.promise(() => {
                  entered();
                  return gate;
                }),
              ),
            ),
          );
        const gateA = Promise.withResolvers<void>(),
          gateB = Promise.withResolvers<void>();
        const heldA = Promise.withResolvers<void>(),
          heldB = Promise.withResolvers<void>();
        const fenceA = hold(h.cwd, gateA.promise, heldA.resolve),
          fenceB = hold(other, gateB.promise, heldB.resolve);
        await Promise.all([heldA.promise, heldB.promise]);
        // The native replacement holds its id while it waits behind the first fence.
        const replaced = h.run(
          h.methods.writeFile({
            cwd: h.cwd,
            relativePath: "a.tex",
            contents: "C",
            expectedRevision: revision("A"),
            mutationId: "shared",
          }),
        );
        await h.publication.claimed("shared");
        await expect(
          h.run(
            h.methods.createBinaryFile({
              cwd: other,
              relativePath: "new.tex",
              bytes: Buffer.from("N"),
              mutationId: "shared",
            }),
          ),
        ).rejects.toMatchObject({ _tag: "WorkspaceFileMutationIntentConflictError" });
        gateA.resolve();
        gateB.resolve();
        await Promise.all([fenceA, fenceB]);
        expect(await replaced).toMatchObject({ revision: revision("C") });
        await expect(NodeFSP.lstat(NodePath.join(other, "new.tex"))).rejects.toMatchObject({
          code: "ENOENT",
        });
      },
      {},
      null,
      (helper) => filePublicationHelperWithout(helper, ["atomicCreateMetadata"]),
    ),
  );

  it.live("refuses a native save reusing an id a waiting plain creation holds", () =>
    fileMutationFixture(
      async (h) => {
        const other = NodePath.join(h.root, "other");
        await NodeFSP.mkdir(other);
        await NodeFSP.writeFile(NodePath.join(other, "b.tex"), "B");
        const epoch = await h.run(h.methods.getMutationEpoch({ cwd: h.cwd }));
        const gate = Promise.withResolvers<void>();
        const held = Promise.withResolvers<void>();
        const fence = h.run(
          h.methods.withWorkspacePublicationFence({ cwd: h.cwd, expectedEpoch: epoch }, () =>
            Effect.promise(() => {
              held.resolve();
              return gate.promise;
            }),
          ),
        );
        await held.promise;
        // Creation is plain on this volume and waits behind the fence, holding its id.
        const created = h.run(
          h.methods.createBinaryFile({
            cwd: h.cwd,
            relativePath: "new.tex",
            bytes: Buffer.from("N"),
            mutationId: "shared",
          }),
        );
        await h.publication.claimed("shared");
        await expect(
          h.run(
            h.methods.writeFile({
              cwd: other,
              relativePath: "b.tex",
              contents: "C",
              expectedRevision: revision("B"),
              mutationId: "shared",
            }),
          ),
        ).rejects.toMatchObject({ _tag: "WorkspaceFileMutationIntentConflictError" });
        expect(await NodeFSP.readFile(NodePath.join(other, "b.tex"), "utf8")).toBe("B");
        gate.resolve();
        await fence;
        expect(await created).toMatchObject({ revision: revision("N") });
      },
      {},
      null,
      (helper) => filePublicationHelperWithout(helper, ["atomicCreateMetadata"]),
    ),
  );
});

describe("a file too large to keep a copy of", () => {
  it.live("isn't replaced, since nothing could bring it back", () =>
    fileMutationFixture(
      async (h) => {
        const target = NodePath.join(h.cwd, "huge.log");
        await NodeFSP.writeFile(target, "");
        await NodeFSP.truncate(target, 1024 ** 3 + 1);
        await expect(
          h.run(h.methods.writeFile({ cwd: h.cwd, relativePath: "huge.log", contents: "x" })),
        ).rejects.toMatchObject({ publicationOutcome: "unchanged" });
        expect((await NodeFSP.stat(target)).size).toBe(1024 ** 3 + 1);
      },
      {},
      null,
      async (helper) => helper,
    ),
  );
});

describe("an Overleaf step", () => {
  it.live("stays inside the kept copies' limit, changing nothing", () =>
    fileMutationFixture(
      async (h) => {
        const target = NodePath.join(h.cwd, "main.tex");
        const contents = "x".repeat(10_000);
        await NodeFSP.writeFile(target, contents);
        const retentionDirectory = NodePath.join(h.root, "vault");
        await NodeFSP.mkdir(retentionDirectory, { mode: 0o700 });
        await expect(
          h.run(
            h.methods.replaceFileRetained({
              cwd: h.cwd,
              relativePath: "main.tex",
              retentionDirectory,
              id: "step-0",
              expectedRevision: revision(contents),
              bytes: Buffer.from("new"),
            }),
          ),
        ).rejects.toMatchObject({ _tag: "WorkspaceFileMutationUnavailableError" });
        expect(await NodeFSP.readFile(target, "utf8")).toBe(contents);
      },
      {},
      1,
      async (helper) => helper,
    ),
  );
});

describe("a save after an older build left a file stuck", () => {
  it.live("goes ahead, and nothing asks about the stuck publication again", () => {
    let target = "",
      outside = "",
      conflict = true;
    return fileMutationFixture(
      async (h) => {
        target = NodePath.join(h.cwd, "main.tex");
        outside = NodePath.join(h.root, "writer");
        await NodeFSP.writeFile(target, "A");
        const request = { cwd: h.cwd, relativePath: "main.tex" };
        await expect(
          h.run(
            h.methods.deleteFile({
              ...request,
              expectedRevision: revision("A"),
              mutationId: "stuck",
            }),
          ),
        ).rejects.toMatchObject({ _tag: "WorkspaceFileRecoveryRequiredError" });

        const methods = await h.restart({ nativeSaves: false });
        expect((await h.run(methods.listFileVersions(request))).attention).toBeNull();
        expect(
          await h.run(
            methods.withSettledFileRead(request, (attention) => Effect.succeed(attention)),
          ),
        ).toBeNull();
        await h.run(
          methods.writeFile({
            ...request,
            contents: "my text",
            expectedRevision: revision("D"),
          }),
        );
        expect(await NodeFSP.readFile(target, "utf8")).toBe("my text");
      },
      {
        at: async (point) => {
          if (point === "checked" && conflict) {
            await NodeFSP.writeFile(outside, "B");
            await NodeFSP.rename(outside, target);
          }
          if (point === "restore-intent" && conflict) {
            conflict = false;
            await NodeFSP.writeFile(outside, "D");
            await NodeFSP.rename(outside, target);
          }
        },
      },
    );
  });
});
