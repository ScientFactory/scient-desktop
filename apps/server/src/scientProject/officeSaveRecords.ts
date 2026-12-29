// oxlint-disable effecttsgo/node-builtin-import -- The record has to be on disk before the file is written.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { syncDirectory } from "../scient/workspace/RetainedFileMutation.ts";

// A draft can be retried months later. Keep one empty marker per published or
// uncertain request across server restarts. Only its exclusive creator may write.
// Existing markers (including an in-flight save) allow a read-back check only.
export async function claimOfficeSave(stateDir: string, mutationId: string) {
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
  if (!file) return undefined;
  const release = () => NodeFSP.rm(path, { force: true });
  try {
    await file.sync().finally(() => file.close());
    await syncDirectory(folder);
    return release;
  } catch (cause) {
    await release();
    throw cause;
  }
}
