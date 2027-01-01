// oxlint-disable effecttsgo/node-builtin-import -- Check whether macOS lets this app open the database, without reading its contents.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

/** Privacy & Security → Full Disk Access, on every macOS that has it. */
export const FULL_DISK_ACCESS_URL =
  "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles";

/** The app bundle a person drags into Full Disk Access: the outermost `.app` the app runs from. */
export function appBundleOf(executablePath: string) {
  const at = executablePath.indexOf(".app/");
  return at === -1 ? undefined : executablePath.slice(0, at + ".app".length);
}

/**
 * Check whether Messages is readable. macOS refuses it without Full Disk Access, and lists the app
 * in that pane once it has asked, so the person finds it there to switch on.
 */
export async function askForMessages(home = NodeOS.homedir()) {
  try {
    const file = await NodeFSP.open(NodePath.join(home, "Library/Messages/chat.db"), "r");
    await file.close();
    return true;
  } catch {
    return false;
  }
}
