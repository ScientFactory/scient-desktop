// @effect-diagnostics nodeBuiltinImport:off -- Verify actual file contents across volumes and preserve links to the old location.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

async function fingerprint(file: string) {
  const hash = NodeCrypto.createHash("sha256");
  for await (const chunk of NodeFS.createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

async function walk(root: string, directory = "", entries = new Map<string, string | null>()) {
  for (const name of await NodeFSP.readdir(NodePath.join(root, directory))) {
    const relative = NodePath.join(directory, name);
    const file = NodePath.join(root, relative);
    const stat = await NodeFSP.lstat(file);
    if (stat.isDirectory()) {
      entries.set(relative, null);
      await walk(root, relative, entries);
    } else if (stat.isFile()) {
      entries.set(relative, await fingerprint(file));
    } else throw new Error("Only ordinary files and folders can be moved.");
  }
  return entries;
}

export async function copyProjectFiles(source: string, destination: string) {
  const from = await NodeFSP.realpath(source);
  const to = await NodeFSP.realpath(destination);
  const relative = NodePath.relative(from, to);
  if (
    !(await NodeFSP.lstat(source)).isDirectory() ||
    !relative ||
    !(
      relative === ".." ||
      relative.startsWith(".." + NodePath.sep) ||
      NodePath.isAbsolute(relative)
    )
  )
    throw new Error("Choose a destination outside the original folder.");
  for (const name of await NodeFSP.readdir(from))
    await NodeFSP.cp(NodePath.join(from, name), NodePath.join(to, name), {
      recursive: true,
      force: false,
      errorOnExist: true,
      preserveTimestamps: true,
      mode: NodeFS.constants.COPYFILE_FICLONE,
      filter: async (file) => {
        const stat = await NodeFSP.lstat(file);
        if (!stat.isFile() && !stat.isDirectory()) throw new Error("Unsupported file or link.");
        return true;
      },
    });
}

// Setup can add files to the destination. Every original name and byte must still be there.
export async function verifyProjectFiles(source: string, destination: string) {
  if (
    !(await NodeFSP.lstat(source)).isDirectory() ||
    !(await NodeFSP.lstat(destination)).isDirectory()
  )
    throw new Error("The folder changed while moving.");
  const entries = await walk(source);
  for (const [relative, hash] of entries) {
    const target = NodePath.join(destination, relative);
    const stat = await NodeFSP.lstat(target);
    if (
      hash === null ? !stat.isDirectory() : !stat.isFile() || (await fingerprint(target)) !== hash
    )
      throw new Error("Files changed during the move.");
  }
  return entries;
}

// Keep old absolute file links in messages working. Only retire files checked in the
// private recovery folder. Never recursively remove a folder people can still write to.
export async function retireScratch(
  source: string,
  destination: string,
  platform: NodeJS.Platform,
) {
  const recovery = await NodeFSP.mkdtemp(NodePath.join(NodePath.dirname(source), ".scient-move-"));
  const original = NodePath.join(recovery, "original");
  await NodeFSP.rename(source, original);
  try {
    await NodeFSP.symlink(destination, source, platform === "win32" ? "junction" : "dir");
  } catch {
    // A new writer might have claimed the old name. Never replace it.
    return recovery;
  }
  try {
    const entries = await verifyProjectFiles(original, destination);
    for (const [relative, hash] of [...entries].reverse()) {
      const old = NodePath.join(original, relative);
      if (hash === null) await NodeFSP.rmdir(old);
      else {
        if (
          !(await NodeFSP.lstat(old)).isFile() ||
          (await fingerprint(old)) !== hash ||
          (await fingerprint(NodePath.join(destination, relative))) !== hash
        )
          return recovery;
        await NodeFSP.unlink(old);
      }
    }
    await NodeFSP.rmdir(original);
    await NodeFSP.rmdir(recovery);
    return undefined;
  } catch {
    return recovery;
  }
}
