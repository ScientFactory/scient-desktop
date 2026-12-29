// oxlint-disable effecttsgo/node-builtin-import -- The record has to be on disk before the file is written.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { syncDirectory } from "../scient/workspace/RetainedFileMutation.ts";

const keptForMs = 90 * 24 * 60 * 60 * 1000;
/** The requests this process is working on, with how many of each. */
const underWay = new Map<string, number>();
const tidied = new Set<string>();

/** Records nobody can still ask about are let go of, once for each run of the server. */
async function tidy(folder: string, now: number) {
  if (tidied.has(folder)) return;
  tidied.add(folder);
  for (const name of await NodeFSP.readdir(folder)) {
    const path = NodePath.join(folder, name);
    const stat = await NodeFSP.stat(path).catch(() => undefined);
    if (stat && now - stat.mtimeMs > keptForMs) await NodeFSP.rm(path, { force: true });
  }
}

/**
 * Notes that a request is about to be written. The writer remembers what it wrote only until the server ends, and
 * a repeated request must not be written over what was put back in the file since.
 */
export async function recordOfficeSave(stateDir: string, mutationId: string, now: number) {
  const folder = NodePath.join(stateDir, "office-saves");
  const path = NodePath.join(
    folder,
    NodeCrypto.createHash("sha256").update(mutationId).digest("hex"),
  );
  await NodeFSP.mkdir(folder, { recursive: true, mode: 0o700 });
  const file = await NodeFSP.open(path, "wx", 0o600).catch((cause: NodeJS.ErrnoException) => {
    if (cause.code === "EEXIST") return undefined;
    throw cause;
  });
  if (file) {
    await file.sync().finally(() => file.close());
    await syncDirectory(folder);
    await tidy(folder, now).catch(() => undefined);
  }
  const others = underWay.get(path) ?? 0;
  underWay.set(path, others + 1);
  return {
    /** An earlier request with this ID has ended, and may have been written. */
    repeated: file === undefined && others === 0,
    /** This request ended. With `unwritten` it surely left the file as it was. */
    ended: async (unwritten: boolean) => {
      const left = (underWay.get(path) ?? 1) - 1;
      if (left > 0) underWay.set(path, left);
      else underWay.delete(path);
      if (file && unwritten) await NodeFSP.rm(path, { force: true });
    },
  };
}
