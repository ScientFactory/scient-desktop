// oxlint-disable effecttsgo/node-builtin-import -- Native link identity and streaming verification across volumes.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

async function fingerprint(file: string) {
  const hash = NodeCrypto.createHash("sha256");
  for await (const chunk of NodeFS.createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

const sameFile = (a: NodeFS.BigIntStats, b: NodeFS.BigIntStats) =>
  a.ino !== 0n && a.dev === b.dev && a.ino === b.ino;

// Walk only real directories. A virtual environment can contain absolute interpreter
// links and npm installs relative bin links. Never copy the contents of their targets.
export async function stageScratch(source: string, destination: string) {
  async function visit(from: string, to: string) {
    if (!(await NodeFSP.lstat(from)).isDirectory()) throw new Error("Expected a plain folder.");
    await NodeFSP.mkdir(to, { mode: 0o700 });
    for (const name of await NodeFSP.readdir(from)) {
      const file = NodePath.join(from, name);
      const target = NodePath.join(to, name);
      const stat = await NodeFSP.lstat(file);
      if (stat.isDirectory()) {
        await visit(file, target);
      } else if (stat.isSymbolicLink()) {
        const link = await NodeFSP.readlink(file);
        const relative = NodePath.relative(source, NodePath.resolve(from, link));
        if (
          !NodePath.isAbsolute(link) &&
          (relative === ".." || relative.startsWith(".." + NodePath.sep))
        )
          throw new Error("A relative link would change target.");
        // On Windows a symlink has a file/directory type. Copy the link verbatim.
        await NodeFSP.cp(file, target, {
          verbatimSymlinks: true,
          force: false,
          errorOnExist: true,
        });
      } else if (stat.isFile()) {
        // Preserve open file handles. Setup only creates missing files. On a volume
        // without hard links we verify a copy and retain the original for recovery.
        try {
          await NodeFSP.link(file, target);
        } catch {
          await NodeFSP.copyFile(file, target, NodeFS.constants.COPYFILE_EXCL);
        }
      } else throw new Error("Unsupported file type.");
    }
  }
  await visit(source, destination);
}

// Setup can add files. Every original directory, link and file must still be represented.
// Independent copies are never safe to unlink while a writer may hold the original open.
export async function verifyProjectFiles(source: string, destination: string) {
  const entries: string[] = [];
  let linked = true;
  async function visit(from: string, to: string) {
    const a = await NodeFSP.lstat(from, { bigint: true });
    const b = await NodeFSP.lstat(to, { bigint: true });
    if (a.isDirectory() && b.isDirectory()) {
      for (const name of await NodeFSP.readdir(from))
        await visit(NodePath.join(from, name), NodePath.join(to, name));
    } else if (a.isSymbolicLink() && b.isSymbolicLink()) {
      if ((await NodeFSP.readlink(from)) !== (await NodeFSP.readlink(to)))
        throw new Error("Link changed during the move.");
    } else if (a.isFile() && b.isFile()) {
      if (!sameFile(a, b)) {
        linked = false;
        if (a.size !== b.size || (await fingerprint(from)) !== (await fingerprint(to)))
          throw new Error("File changed during the move.");
      }
    } else throw new Error("Entry changed during the move.");
    entries.push(from);
  }
  if (
    !(await NodeFSP.lstat(source)).isDirectory() ||
    !(await NodeFSP.lstat(destination)).isDirectory()
  )
    throw new Error("The folder changed during the move.");
  await visit(source, destination);
  return linked ? entries : undefined;
}

// On POSIX rename can overwrite an unrelated empty folder. Reserve the name first.
// Windows rejects a directory rename onto an existing directory, even an empty one.
export async function publishProject(staging: string, root: string, platform: NodeJS.Platform) {
  if (platform === "win32") return NodeFSP.rename(staging, root);
  await NodeFSP.mkdir(root, { mode: 0o700 });
  try {
    await NodeFSP.rename(staging, root);
  } catch (error) {
    await NodeFSP.rmdir(root).catch(() => {});
    throw error;
  }
}

export async function retireScratch(
  source: string,
  destination: string,
  platform: NodeJS.Platform,
) {
  const recovery = await NodeFSP.mkdtemp(NodePath.join(NodePath.dirname(source), ".scient-move-"));
  const original = NodePath.join(recovery, "original");
  try {
    await NodeFSP.rename(source, original);
  } catch (error) {
    await NodeFSP.rmdir(recovery).catch(() => {});
    throw error;
  }
  try {
    await NodeFSP.symlink(destination, source, platform === "win32" ? "junction" : "dir");
    const entries = await verifyProjectFiles(original, destination);
    if (!entries) return recovery;
    for (const old of entries) {
      const target = NodePath.join(destination, NodePath.relative(original, old));
      const a = await NodeFSP.lstat(old, { bigint: true });
      if (a.isDirectory()) {
        await NodeFSP.rmdir(old);
      } else {
        const b = await NodeFSP.lstat(target, { bigint: true });
        if (
          a.isSymbolicLink()
            ? !b.isSymbolicLink() ||
              (await NodeFSP.readlink(old)) !== (await NodeFSP.readlink(target))
            : !a.isFile() || !sameFile(a, b)
        )
          return recovery;
        await NodeFSP.unlink(old);
      }
    }
    await NodeFSP.rmdir(recovery);
    return undefined;
  } catch {
    return recovery;
  }
}
