import { describe, expect, it } from "vite-plus/test";

import { renderWindowsVersionedLayoutMacros } from "./windowsVersionedLayout.ts";

describe("renderWindowsVersionedLayoutMacros", () => {
  it("migrates flat NSIS installs into releases/app-<version> with stable launcher and atomic current.json", () => {
    const nsh = renderWindowsVersionedLayoutMacros();
    expect(nsh).toContain("!macro scientVersionedLayoutInstall");
    expect(nsh).toContain('CreateDirectory "$INSTDIR\\releases\\app-${VERSION}"');
    expect(nsh).toContain("scient-win-launcher.exe");
    expect(nsh).toContain('Rename "$INSTDIR\\current.json.tmp" "$INSTDIR\\current.json"');
    expect(nsh).toContain("!macro scientVersionedLayoutUninstall");
    expect(nsh).toContain('RMDir /r "$INSTDIR\\releases"');
  });
});
