// oxlint-disable effecttsgo/node-builtin-import -- Called synchronously while the app hands over to the launcher.
import * as NodePath from "node:path";
import type { Shell } from "electron";

/**
 * Points Scient's Start Menu and taskbar shortcuts back at the launcher. On each start, Electron
 * writes the running release's own executable into the Start Menu shortcut: it looks for a stable
 * one only a single folder up. After a fast update that shortcut would open the old release.
 */
export function pointShortcutsAtLauncher(input: {
  readonly installDir: string;
  readonly appDataDirectory: string;
  readonly appName: string;
  readonly shell: Pick<Shell, "readShortcutLink" | "writeShortcutLink">;
}): void {
  const { win32 } = NodePath;
  const releases = `${win32.join(input.installDir, "releases")}\\`.toLowerCase();
  for (const folder of [
    "Microsoft\\Windows\\Start Menu\\Programs",
    "Microsoft\\Internet Explorer\\Quick Launch\\User Pinned\\TaskBar",
  ]) {
    const shortcut = win32.join(input.appDataDirectory, folder, `${input.appName}.lnk`);
    try {
      if (!input.shell.readShortcutLink(shortcut).target.toLowerCase().startsWith(releases))
        continue;
      input.shell.writeShortcutLink(shortcut, "update", {
        target: win32.join(input.installDir, "Scient.exe"),
        cwd: input.installDir,
      });
    } catch {
      // No such shortcut: a person may have removed or never pinned it.
    }
  }
}
