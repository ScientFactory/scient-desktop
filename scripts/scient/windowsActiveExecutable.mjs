import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

/**
 * Resolves the active Electron executable under Windows versioned layout
 * (`$INSTDIR\current.json` -> `$INSTDIR\app-<activeVersion>\Scient.exe`),
 * falling back cleanly to the top-level flat executable.
 */
export function resolveWindowsActiveExecutable(executable) {
  const installDir = NodePath.dirname(executable);
  const pointerPath = NodePath.join(installDir, "current.json");
  try {
    if (NodeFS.existsSync(pointerPath)) {
      const ptr = JSON.parse(NodeFS.readFileSync(pointerPath, "utf8"));
      if (
        typeof ptr?.activeVersion === "string" &&
        /^[0-9][0-9A-Za-z.+-]*$/.test(ptr.activeVersion)
      ) {
        for (const root of [installDir, NodePath.join(installDir, "releases")]) {
          const versioned = NodePath.join(
            root,
            `app-${ptr.activeVersion}`,
            NodePath.basename(executable),
          );
          if (NodeFS.existsSync(versioned)) {
            return { executable: versioned, versioned: true, activeVersion: ptr.activeVersion };
          }
        }
      }
    }
  } catch {
    // Fall back to top-level executable.
  }
  return { executable, versioned: false, activeVersion: null };
}
