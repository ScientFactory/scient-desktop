import * as HostProcess from "@t3tools/shared/HostProcess";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Node exposes the Windows directory link type.
import * as NodeFSP from "node:fs/promises";

// Keep testing real directory redirection on Windows accounts without the
// privilege to create symbolic links. A junction also resolves outside its path.
export async function directoryLink(target: string, link: string) {
  try {
    await NodeFSP.symlink(target, link, "dir");
  } catch (error) {
    if (!linkPrivilegeDenied(error)) throw error;
    await NodeFSP.symlink(target, link, "junction");
  }
}

function linkPrivilegeDenied(error: unknown) {
  return (
    HostProcess.Platform.defaultValue() === "win32" &&
    error instanceof Error &&
    "code" in error &&
    error.code === "EPERM"
  );
}

// Prefer a leaf symlink. If Windows refuses one, make the caller exercise
// the same readable file through a linked directory.
export async function fileLink(target: string, link: string) {
  try {
    await NodeFSP.symlink(target, link, "file");
    return true;
  } catch (error) {
    if (!linkPrivilegeDenied(error)) throw error;
    return false;
  }
}
